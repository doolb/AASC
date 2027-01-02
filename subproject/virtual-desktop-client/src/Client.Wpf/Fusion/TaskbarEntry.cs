using System.ComponentModel;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;

namespace VirtualDesktopClient;

/// <summary>
/// 每个入口是独立、没有所有者的最小化顶层窗口。它只持有远程窗口的本次会话标识，
/// 没有播放器或网络资源。关闭按钮仅隐藏本机入口，绝不向远端发送关闭命令。
/// </summary>
internal sealed class TaskbarEntry : Window
{
    private static readonly Lazy<ImageSource> DefaultIcon = new(MakeDefaultIcon);
    internal static ImageSource FallbackIcon => DefaultIcon.Value;
    private readonly string id;
    private string? group;
    private readonly string prefix;
    private readonly Action<string> selected;
    private readonly Action<string> hidden;
    private bool listening;
    private bool suppressed;
    private DispatcherOperation? queued;
    private HwndSource? source;

    /// <summary>将远程计算机名转换为任务栏短前缀「[首字] 」（如 SteamDeck -> [S] 、办公电脑 -> [办] ），未知时兜底 [远程] 。</summary>
    internal static string FormatPrefix(string? hostName)
    {
        string trimmed = (hostName ?? "").Trim();
        if (trimmed.Length == 0) return "[远程] ";
        string first = StringInfo.GetNextTextElement(trimmed);
        if (first.Length == 1 && first[0] is >= 'a' and <= 'z')
            first = char.ToUpperInvariant(first[0]).ToString();
        return "[" + first + "] ";
    }

    internal TaskbarEntry(string id, string? group, Action<string> selected, Action<string> hidden, string titlePrefix = "[远程] ")
    {
        this.id = id;
        this.group = group;
        prefix = string.IsNullOrEmpty(titlePrefix) ? "[远程] " : titlePrefix;
        this.selected = selected;
        this.hidden = hidden;
        ShowInTaskbar = true;
        ShowActivated = false;
        WindowState = WindowState.Minimized;
        ResizeMode = ResizeMode.CanMinimize;
        Width = 320;
        Height = 86;
        WindowStartupLocation = WindowStartupLocation.CenterScreen;
    }

    internal void Update(string title, ImageSource? icon)
    {
        // 前缀始终在标题最前面，即使任务栏把长标题截断也能识别远程来源。
        string caption = prefix + title;
        if (Title != caption) Title = caption;
        ImageSource actual = icon ?? DefaultIcon.Value;
        if (Icon != actual) Icon = actual;
    }

    private static ImageSource MakeDefaultIcon()
    {
        // 有些程序没有公开窗口图标。复用一个本地图标，不查询可执行文件或网络地址。
        DrawingVisual visual = new();
        using (DrawingContext drawing = visual.RenderOpen())
        {
            drawing.DrawRoundedRectangle(Brushes.RoyalBlue, null, new Rect(1, 2, 22, 16), 3, 3);
            drawing.DrawRectangle(Brushes.White, null, new Rect(4, 5, 16, 10));
            drawing.DrawRectangle(Brushes.RoyalBlue, null, new Rect(10, 18, 4, 2));
            drawing.DrawRoundedRectangle(Brushes.RoyalBlue, null, new Rect(6, 20, 12, 2), 1, 1);
        }
        RenderTargetBitmap image = new(24, 24, 96, 96, PixelFormats.Pbgra32);
        image.Render(visual);
        image.Freeze();
        return image;
    }

    internal void Display()
    {
        if (suppressed) return;
        Show();
        // 首次显示时产生的消息不是用户切换。必须先完成 Show 才响应任务栏操作。
        listening = true;
    }

    internal void SetSuppressed(bool value)
    {
        // 单窗口模式下当前主窗口已变身为目标应用标题与图标，临时隐藏对应 [远程] 占位入口实现任务栏去重。
        if (suppressed == value) return;
        suppressed = value;
        if (value)
        {
            listening = false;
            ShowInTaskbar = false;
            if (IsVisible) Hide();
            return;
        }
        ShowInTaskbar = true;
        WindowState = WindowState.Minimized;
        Show();
        listening = true;
    }

    internal void Retire()
    {
        listening = false;
        Close();
    }

    protected override void OnSourceInitialized(EventArgs e)
    {
        base.OnSourceInitialized(e);
        nint handle = new WindowInteropHelper(this).Handle;
        TaskbarIdentity.Apply(handle, TaskbarIdentity.BuildAppId(id, group));
        source = HwndSource.FromHwnd(handle);
        source?.AddHook(WindowMessage);
    }

    private nint WindowMessage(nint handle, int message, nint wParam, nint lParam, ref bool handled)
    {
        // 资源管理器有时先激活仍处于最小化状态的入口，再发送还原命令。这时已取得前台资格，
        // 不需要先显示空窗口。若本进程还在后台，继续让系统执行正常还原以完成用户激活。
        const int SystemCommand = 0x0112, Restore = 0xf120, Maximize = 0xf030;
        if (listening && message == SystemCommand && ((int)wParam & 0xfff0) is Restore or Maximize)
        {
            handled = Application.Current?.Windows.OfType<Window>().Any(w => w.IsActive) == true;
            QueueSelection(updateOrder: true);
        }
        return 0;
    }

    protected override void OnActivated(EventArgs e)
    {
        base.OnActivated(e);
        // 连点 A、B、A 时，最后的 A 可能只收到 Activated。它必须排在 B 之后。
        QueueSelection(updateOrder: true);
    }

    protected override void OnStateChanged(EventArgs e)
    {
        base.OnStateChanged(e);
        if (WindowState != WindowState.Minimized) QueueSelection();
    }

    private void QueueSelection(bool updateOrder = false)
    {
        if (!listening) return;
        if (queued != null)
        {
            // 还原和激活都代表选择，只保留该入口最后一次待派发的操作。StateChanged 可能来自
            // 更早的还原，不能让它重新排序。交还焦点时正在执行的回调也不能重入。
            if (!updateOrder || queued.Status != DispatcherOperationStatus.Pending || !queued.Abort()) return;
        }
        queued = Dispatcher.BeginInvoke(DispatcherPriority.Input, new Action(() =>
        {
            try
            {
                if (!listening) return;
                selected(id);
                // 先把前台交给播放器。提前最小化会使系统把激活资格交回上一个本机程序。
                if (listening && WindowState != WindowState.Minimized) WindowState = WindowState.Minimized;
            }
            finally { queued = null; }
        }));
    }

    protected override void OnClosing(CancelEventArgs e)
    {
        base.OnClosing(e);
        if (e.Cancel || source == null) return;
        queued?.Abort();
        queued = null;
        source.RemoveHook(WindowMessage);
        // Shell 要求在销毁 HWND 之前将该窗口设置过的属性置空。
        TaskbarIdentity.Apply(source.Handle, null);
        source = null;
    }

    protected override void OnClosed(EventArgs e)
    {
        bool userClosed = listening;
        listening = false;
        base.OnClosed(e);
        if (userClosed) hidden(id);
    }
}

/// <summary>独立的任务栏分组标识只存在于窗口属性存储，不写注册表或启动项。</summary>
internal static class TaskbarIdentity
{
    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    private struct PropertyKey(uint number)
    {
        internal Guid Format = new("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3");
        internal uint Number = number;
    }

    // PROPVARIANT 的联合体从偏移 8 开始。发布目标为 win-x64，VT_LPWSTR、VT_BOOL
    // 与清除时的 VT_EMPTY 共用相同的存储区，字符串内存在调用后由本端释放。
    [StructLayout(LayoutKind.Explicit, Size = 24)]
    private struct Value
    {
        [FieldOffset(0)] internal ushort Type;
        [FieldOffset(8)] internal nint Text;
        [FieldOffset(8)] internal short Boolean;
    }

    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IPropertyStore
    {
        void GetCount(out uint count);
        void GetAt(uint index, out PropertyKey key);
        void GetValue(in PropertyKey key, out Value value);
        void SetValue(in PropertyKey key, in Value value);
        void Commit();
    }

    [ComImport, Guid("56FDF342-FD6D-11D0-958A-006097C9A090"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface ITaskbarList
    {
        void HrInit();
        void AddTab(nint hwnd);
        void DeleteTab(nint hwnd);
        void ActivateTab(nint hwnd);
        void SetActiveAlt(nint hwnd);
    }

    private static readonly Guid TaskbarListClsid = new("56FDF344-FD6D-11D0-958A-006097C9A090");

    internal static string BuildAppId(string id, string? group) =>
        !string.IsNullOrWhiteSpace(group)
            ? "Aasc.VirtualDesktop.Remote.G" + group
            : "Aasc.VirtualDesktop.Remote.W" + id;

    [DllImport("shell32.dll", ExactSpelling = true, PreserveSig = false)]
    private static extern void SHGetPropertyStoreForWindow(nint handle, in Guid iid,
        [MarshalAs(UnmanagedType.Interface)] out IPropertyStore store);

    internal static bool Apply(nint handle, string? id)
    {
        IPropertyStore? properties = null;
        nint memory = 0;
        try
        {
            SHGetPropertyStoreForWindow(handle, typeof(IPropertyStore).GUID, out properties);
            if (properties == null) return false;
            // 先设置 PreventPinning，再设置 AppUserModel.ID。会话标识不能用于重启应用。
            PropertyKey noPin = new(9), identity = new(5);
            Value pin = id == null ? default : new Value { Type = 11, Boolean = -1 };
            properties.SetValue(noPin, pin);
            if (id != null) memory = Marshal.StringToCoTaskMemUni(id);
            Value appId = id == null ? default : new Value { Type = 31, Text = memory };
            properties.SetValue(identity, appId);
            properties.Commit();
            return true;
        }
        catch (Exception)
        {
            // 无 Shell 或不支持属性存储的环境仍可通过任务栏分组和 Alt+Tab 使用。
            return false;
        }
        finally
        {
            if (memory != 0) Marshal.FreeCoTaskMem(memory);
            if (properties != null && Marshal.IsComObject(properties)) Marshal.ReleaseComObject(properties);
        }
    }

    /// <summary>
    /// 通知 Windows 资源管理器按最新 AppUserModelID 与图标重建任务栏按钮，避免已显示窗口继续停留在旧分组。
    /// </summary>
    internal static bool Refresh(nint handle, bool activate)
    {
        if (handle == 0) return false;
        object? com = null;
        try
        {
            Type? type = Type.GetTypeFromCLSID(TaskbarListClsid);
            if (type == null) return false;
            com = Activator.CreateInstance(type);
            if (com is not ITaskbarList taskbar) return false;
            taskbar.HrInit();
            taskbar.DeleteTab(handle);
            taskbar.AddTab(handle);
            if (activate) taskbar.ActivateTab(handle);
            return true;
        }
        catch (Exception)
        {
            return false;
        }
        finally
        {
            if (com != null && Marshal.IsComObject(com)) Marshal.ReleaseComObject(com);
        }
    }
}
