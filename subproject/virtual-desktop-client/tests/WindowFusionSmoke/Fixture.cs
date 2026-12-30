using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;

internal static partial class FusionSmoke
{
    private const int FixtureMessage = 0x8000 + 421;
    private enum Step { Rename = 1, OpenModal, CloseModal, CloseEditor, Exit, SlowRestore }

    // 在子进程创建真实窗口。只响应这组固定测试动作，无任意程序启动或输入注入接口。
    private static void CreateFixture(Application app, string stamp)
    {
        byte[] color = new byte[24 * 24 * 4];
        for (int i = 0; i < color.Length; i += 4)
        {
            color[i] = 48;
            color[i + 1] = 140;
            color[i + 2] = 220;
            color[i + 3] = 255;
        }
        BitmapSource icon = BitmapSource.Create(24, 24, 96, 96, PixelFormats.Pbgra32, null, color, 96);
        icon.Freeze();
        Window Make(string name) => new()
        {
            Title = stamp + name, Icon = icon, Width = 420, Height = 250, Background = Brushes.SteelBlue,
            ShowActivated = false, WindowStartupLocation = WindowStartupLocation.CenterScreen
        };
        Window editor = Make("Editor"), fixedWindow = Make("Fixed"), tool = Make("Tool");
        Window? modal = null;
        editor.WindowState = WindowState.Minimized;
        fixedWindow.ResizeMode = ResizeMode.CanMinimize;
        tool.WindowStyle = WindowStyle.ToolWindow;
        tool.ShowInTaskbar = false;
        editor.Show();
        fixedWindow.Show();
        tool.Show();
        Window owned = Make("Owned");
        owned.ShowInTaskbar = false;
        owned.Owner = fixedWindow;
        owned.Show();
        HwndSource source = HwndSource.FromHwnd(new WindowInteropHelper(fixedWindow).Handle)!;
        source.AddHook(Handle);
        nint Handle(nint handle, int message, nint wParam, nint lParam, ref bool handled)
        {
            if (message != FixtureMessage) return 0;
            handled = true;
            switch ((Step)(int)wParam)
            {
                case Step.SlowRestore when Environment.GetEnvironmentVariable("VD_FUSION_SLOW_RESTORE") == "1":
                    // 仅暂停独立测试应用的 UI 线程，模拟应用短时繁忙。测试宿主和客户端继续收发。
                    using (EventWaitHandle signal = EventWaitHandle.OpenExisting("Local\\VD.Restore." + stamp))
                    {
                        signal.Set();
                        Thread.Sleep(540);
                    }
                    break;
                case Step.Rename: editor.Title = stamp + "Saved"; break;
                case Step.OpenModal:
                    modal = Make("Modal");
                    modal.Owner = editor;
                    modal.ShowInTaskbar = false;
                    modal.ShowActivated = true;
                    modal.ResizeMode = ResizeMode.NoResize;
                    // 使用真实的 WPF 对话框及嵌套消息循环，确保所有者被禁用。
                    app.Dispatcher.BeginInvoke(new Action(() => modal.ShowDialog()));
                    break;
                case Step.CloseModal: modal?.Close(); break;
                case Step.CloseEditor: editor.Close(); break;
                case Step.Exit: app.Shutdown(0); break;
            }
            return 0;
        }
        // 即使父进程意外退出，本次测试桌面也不会留下常驻窗口。
        DispatcherTimer expiry = new() { Interval = TimeSpan.FromSeconds(55) };
        expiry.Tick += (_, _) => app.Shutdown(3);
        expiry.Start();
    }

    private static Process Launch(string stamp,string mode="--fixture",bool allowSlow=false)
    {
        // 子进程无须控制台，额外的 conhost 窗口会抢走本测试正在核对的真实桌面前台。
        ProcessStartInfo child = new(Environment.ProcessPath!) { UseShellExecute = false, CreateNoWindow = true };
        if (allowSlow) child.Environment["VD_FUSION_SLOW_RESTORE"]="1";
        if (System.IO.Path.GetFileNameWithoutExtension(child.FileName).Equals("dotnet", StringComparison.OrdinalIgnoreCase))
            child.ArgumentList.Add(typeof(FusionSmoke).Assembly.Location);
        child.ArgumentList.Add(mode);
        child.ArgumentList.Add(stamp);
        return Process.Start(child) ?? throw new InvalidOperationException("无法启动测试窗口");
    }

    private static void SendStep(nint handle, Process child, Step step)
    {
        GetWindowThreadProcessId(handle, out uint pid);
        if (pid != child.Id || child.HasExited || !PostMessageW(handle, FixtureMessage, (nint)step, 0))
            throw new InvalidOperationException("测试窗口不再属于本次子进程");
    }

    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(nint handle, out uint process);
    [DllImport("user32.dll")] private static extern bool PostMessageW(nint handle, int message, nint wParam, nint lParam);
    [DllImport("user32.dll")] private static extern nint GetForegroundWindow();
    [DllImport("user32.dll")] private static extern nint GetLastActivePopup(nint handle);
    [DllImport("user32.dll")] private static extern nint GetWindow(nint handle, int code);
    [DllImport("user32.dll")] private static extern bool IsWindowEnabled(nint handle);
    [DllImport("user32.dll")] private static extern bool IsIconic(nint handle);
    [DllImport("user32.dll")] private static extern bool IsZoomed(nint handle);
    [DllImport("user32.dll")] private static extern bool IsWindow(nint handle);
    [DllImport("user32.dll")] private static extern bool ShowWindow(nint handle, int command);
}
