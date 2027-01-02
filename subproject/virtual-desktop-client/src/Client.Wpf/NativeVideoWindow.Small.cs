using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Shell;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient;

public partial class NativeVideoWindow
{
    private sealed record WindowSnapshot(Rect Position, WindowState State, WindowStyle Style,
        double MinW, double MinH, bool Pinned, bool Tools, ResizeMode Resize, WindowChrome? Chrome,
        string Title, ImageSource? Icon);
    private WindowSnapshot? previousWindow;
    private bool SmallWindow => previousWindow != null;
    private bool SingleWindowSmallActive =>
        SmallWindow && fusion?.SingleWindowMode == true && activeSingleTarget != null && playback != null;
    // 普通画中画小窗保持屏蔽剪贴板；单窗口 RemoteApp 模式行为与本地应用一致，保留双向剪贴板同步。
    private bool SuppressClipboardForSmallWindow => SmallWindow && !SingleWindowSmallActive;
    private SmallWindowGeometry smallGeometry = new(16d / 9);
    private bool movingSmallWindow;
    private bool smallResizedDuringDrag;
    private bool singleEnteredSmallWindow;
    private bool singleUserRestoredSmall;
    private bool singlePixelExact = true;
    private bool applyingRemoteBounds;
    private OfficeCropRect? lastAppliedUnionBounds;
    private OfficeCropRect? lastAppliedMainBounds;
    private string? appliedSingleAppId;
    private SmallWindowRect? smallResizeStart;

    private const int CmdRestoreCenter = 0x2100;
    private const int CmdToggleTopmost = 0x2110;
    private const int CmdExitSingle = 0x2120;

    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(nint hwnd, out SmallWindowRect bounds);

    [DllImport("user32.dll")]
    private static extern nint SendMessage(nint hwnd, int msg, nint wParam, nint lParam);

    [DllImport("user32.dll")]
    private static extern short GetAsyncKeyState(int vKey);

    [DllImport("user32.dll")]
    private static extern nint GetSystemMenu(nint hwnd, bool revert);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern bool AppendMenuW(nint menu, uint flags, nuint id, string? text);

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(nint hwnd, int attribute, ref int value, int size);

    private bool IsLocalLeftButtonPressed => (GetAsyncKeyState(0x01) & 0x8000) != 0;

    private void InstallSingleSystemMenu()
    {
        if (windowSource == null || windowSource.Handle == 0) return;
        try
        {
            // 先重置再向 Alt+Space / 任务栏右键系统菜单注入常用控制入口，避免用户只靠 F11 退出。
            _ = GetSystemMenu(windowSource.Handle, revert: true);
            nint menu = GetSystemMenu(windowSource.Handle, revert: false);
            if (menu == 0) return;
            const uint MfString = 0x0000, MfSeparator = 0x0800;
            AppendMenuW(menu, MfSeparator, 0, null);
            AppendMenuW(menu, MfString, CmdRestoreCenter, "返回控制中心 (F11)");
            AppendMenuW(menu, MfString, CmdToggleTopmost, "切换窗口置顶 (Ctrl+Shift+T)");
            AppendMenuW(menu, MfString, CmdExitSingle, "退出单窗口恢复整屏");
        }
        catch { }
    }

    private void RestoreSystemMenu()
    {
        if (windowSource == null || windowSource.Handle == 0) return;
        try { _ = GetSystemMenu(windowSource.Handle, revert: true); } catch { }
    }

    private void ToggleSingleTopmost()
    {
        if (!SingleWindowSmallActive) return;
        Topmost = !Topmost;
        RenderFusion(Topmost ? "已置顶当前单窗口（Ctrl+Shift+T 可取消）" : "已取消单窗口置顶");
    }

    private void ApplyNativeWindowCorners(bool rounded)
    {
        if (windowSource == null || windowSource.Handle == 0) return;
        // Windows 11 原生圆角与阴影（DWMWA_WINDOW_CORNER_PREFERENCE=33: 2=Round, 0=Default）；Windows 10 自动忽略。
        int preference = rounded ? 2 : 0;
        try { _ = DwmSetWindowAttribute(windowSource.Handle, 33, ref preference, sizeof(int)); }
        catch { }
    }

    private void SmallWindowClick(object sender, RoutedEventArgs e)
    {
        if (SmallWindow) { RestoreWindow(userInitiated: true); return; }
        if (playback == null || Interlocked.Read(ref playback.Frames) < 1 || enhancementView != null || mappingPanel?.IsEditing == true)
        {
            TransportStatus.Text = "请等待画面就绪，并先退出增强窗口和映射编辑";
            return;
        }
        bool singleActive = fusion?.SingleWindowMode == true && activeSingleTarget != null;
        singleUserRestoredSmall = false;
        EnterSmallWindow(playback.Width, playback.Height, autoSingleWindow: singleActive, initialBounds: playback.OfficeCrop);
    }

    private void EnterSmallWindow(int frameWidth, int frameHeight, bool autoSingleWindow = false, OfficeCropRect? initialBounds = null, OfficeCropRect? initialMainBounds = null)
    {
        annotations?.Leave();
        ReleaseInput();
        ClearPendingTitleDrag();
        clipboardEpoch++;
        clipboardImages.Reset();
        pendingClipboardPullId = null;
        Rect position = WindowState == WindowState.Normal ? new Rect(Left, Top, ActualWidth, ActualHeight) : RestoreBounds;
        previousWindow = new WindowSnapshot(position, WindowState, WindowStyle, MinWidth, MinHeight, Topmost,
            drawerOpen, ResizeMode, WindowChrome.GetWindowChrome(this), Title, Icon);
        singleEnteredSmallWindow = autoSingleWindow;
        smallResizedDuringDrag = false;
        lastAppliedUnionBounds = null;
        lastAppliedMainBounds = null;
        SetDrawer(false);
        WindowState = WindowState.Normal;
        WindowStyle = WindowStyle.None;
        ResizeMode = ResizeMode.CanResize;
        WindowChrome.SetWindowChrome(this, new WindowChrome
        {
            CornerRadius = new CornerRadius(0), GlassFrameThickness = new Thickness(0),
            CaptionHeight = 0, ResizeBorderThickness = new Thickness(SmallWindowGeometry.Grip),
            UseAeroCaptionButtons = false
        });
        windowSource?.AddHook(SmallWindowHook);
        video.SmallWindowHitTest = HitSmallWindow;
        if (autoSingleWindow && initialBounds is { Empty: false } bounds)
        {
            ApplySingleWindowBoundsToLocal(bounds, initialMainBounds);
            ApplyNativeWindowCorners(true);
            InstallSingleSystemMenu();
            // 单窗口自动进入小窗时不强制置顶，便于像本机普通应用一样与本地窗口自然叠放。
            Topmost = false;
        }
        else
        {
            UpdateSmallAspect(frameWidth, frameHeight, initial: true);
            Topmost = true;
        }
        LayoutWorkspace();
        syncSessionHandle?.Invoke();
        // 工具面板已隐藏，键盘和中文合成必须由原来的视频子窗口接收。
        if (IsActive && video.VideoHandle != 0)
        {
            video.Focus();
            FocusEnhancementVideo(video.VideoHandle);
        }
    }

    /// <summary>
    /// 在单窗口小窗模式下将本机窗口宽高同步为与远程窗口等大；当仅因右键菜单或下拉框向边缘外扩/收起时，
    /// 通过 AnchorExpandedWindow 反向补偿 Left/Top，避免主应用画面跳动。
    /// </summary>
    private void ApplySingleWindowBoundsToLocal(OfficeCropRect bounds, OfficeCropRect? mainBounds = null)
    {
        if (!SmallWindow || movingSmallWindow || bounds.Empty) return;
        DpiScale dpi = VisualTreeHelper.GetDpi(this);
        Rect work = SystemParameters.WorkArea;
        OfficeCropRect resolvedMain = mainBounds is { Empty: false } mb ? mb : bounds;
        SingleWindowGeometry.FitLocalWindowSize(
            bounds.Width, bounds.Height, dpi.DpiScaleX, dpi.DpiScaleY, work.Width, work.Height,
            out double dipW, out double dipH, singlePixelExact);
        SingleWindowGeometry.AnchorExpandedWindow(
            Left, Top,
            lastAppliedUnionBounds ?? bounds, lastAppliedMainBounds ?? resolvedMain,
            bounds, resolvedMain,
            dpi.DpiScaleX, dpi.DpiScaleY, singlePixelExact,
            work.Left, work.Top, work.Right, work.Bottom,
            dipW, dipH,
            out double newLeft, out double newTop);
        lastAppliedUnionBounds = bounds;
        lastAppliedMainBounds = resolvedMain;
        double minW = SingleWindowGeometry.MinWindowWidth / Math.Max(1d, dpi.DpiScaleX);
        double minH = SingleWindowGeometry.MinWindowHeight / Math.Max(1d, dpi.DpiScaleY);
        if (Math.Abs(Width - dipW) <= 1.5 && Math.Abs(Height - dipH) <= 1.5 &&
            Math.Abs(Left - newLeft) <= 1.5 && Math.Abs(Top - newTop) <= 1.5 &&
            Math.Abs(MinWidth - minW) <= 1.5 && Math.Abs(MinHeight - minH) <= 1.5) return;

        applyingRemoteBounds = true;
        try
        {
            MinWidth = minW;
            MinHeight = minH;
            Left = newLeft;
            Top = newTop;
            Width = dipW;
            Height = dipH;
        }
        finally
        {
            applyingRemoteBounds = false;
        }
    }

    /// <summary>
    /// 单窗口小窗模式下同步本机窗口标题、图标与按进程分组的 AppUserModelID，并通知任务栏立即重建按钮。
    /// 返回 true 表示任务栏已成功以该远程进程独立呈现，可安全收起对应重复占位入口。
    /// </summary>
    private bool SyncSingleWindowIdentity(string title, ImageSource? icon, string? appId)
    {
        if (!SingleWindowSmallActive) return false;
        if (!string.IsNullOrWhiteSpace(title) && Title != title) Title = title;
        ImageSource targetIcon = icon ?? TaskbarEntry.FallbackIcon;
        if (!ReferenceEquals(Icon, targetIcon)) Icon = targetIcon;
        ShowInTaskbar = true;
        if (string.IsNullOrEmpty(appId) || windowSource == null || windowSource.Handle == 0)
            return appliedSingleAppId != null;
        if (appliedSingleAppId == appId) return true;
        if (TaskbarIdentity.Apply(windowSource.Handle, appId) &&
            TaskbarIdentity.Refresh(windowSource.Handle, activate: IsActive))
        {
            appliedSingleAppId = appId;
            return true;
        }
        return false;
    }

    private void ClearSingleWindowTaskbarIdentity()
    {
        if (appliedSingleAppId == null) return;
        appliedSingleAppId = null;
        if (windowSource == null || windowSource.Handle == 0) return;
        TaskbarIdentity.Apply(windowSource.Handle, null);
        TaskbarIdentity.Refresh(windowSource.Handle, activate: IsActive);
    }

    /// <summary>单窗口拖动远程标题栏热区时，释放子窗口捕获并交给本机主窗口执行原生拖动。</summary>
    private void BeginTitleBarDragMove()
    {
        if (!SingleWindowSmallActive || windowSource == null) return;
        video.CancelMouseCapture();
        SendMessage(windowSource.Handle, 0x00A1, (nint)SmallWindowGeometry.Caption, 0);
    }

    private void UpdateSmallAspect(int frameWidth, int frameHeight, bool initial = false)
    {
        if (!SmallWindow || movingSmallWindow || SingleWindowSmallActive) return;
        double ratio = frameWidth > 0 && frameHeight > 0 ? (double)frameWidth / frameHeight : smallGeometry.Aspect;
        if (!initial && ratio == smallGeometry.Aspect) return;
        smallGeometry = new(ratio);
        // 分辨率切换但比例未变时保留用户手动设置的大小。横竖屏互换时在原范围内重新适配。
        (double width, double height) = smallGeometry.Fit(initial ? 496 : ActualWidth, initial ? 500 : ActualHeight);
        MinWidth = smallGeometry.MinimumWidth;
        MinHeight = smallGeometry.MinimumHeight;
        Width = width;
        Height = height;
    }

    private int HitSmallWindow(nint coordinates)
    {
        if (windowSource == null || !GetWindowRect(windowSource.Handle, out SmallWindowRect bounds))
            return SmallWindowGeometry.Client;
        int x = (short)(long)coordinates, y = (short)((long)coordinates >> 16);
        bool allowTopCaption = !(SingleWindowSmallActive && windowMoveAvailable);
        return SmallWindowGeometry.HitTest(bounds, x, y, VisualTreeHelper.GetDpi(this).DpiScaleX, allowTopCaption);
    }

    private nint SmallWindowHook(nint hwnd, int message, nint wParam, nint lParam, ref bool handled)
    {
        if (!SmallWindow) return 0;
        switch (message)
        {
            case 0x84: // WM_NCHITTEST，和视频子窗口使用同一个屏幕坐标系
                handled = true;
                return HitSmallWindow(lParam);
            case 0x20 when ((long)lParam & 0xffff) == SmallWindowGeometry.Caption: // WM_SETCURSOR
                handled = Mouse.SetCursor(Cursors.SizeAll);
                return handled ? 1 : 0;
            case 0xA3 when wParam == SmallWindowGeometry.Caption: // 只在上沿中央双击还原
                handled = true;
                Dispatcher.BeginInvoke(() => RestoreWindow(userInitiated: true));
                break;
            case 0x0112 when SingleWindowSmallActive: // WM_SYSCOMMAND 处理单窗口系统菜单快捷项
                int sysCmd = (int)wParam & 0xFFF0;
                if (sysCmd == CmdRestoreCenter) { handled = true; Dispatcher.BeginInvoke(() => RestoreWindow(userInitiated: true)); }
                else if (sysCmd == CmdToggleTopmost) { handled = true; Dispatcher.BeginInvoke(ToggleSingleTopmost); }
                else if (sysCmd == CmdExitSingle)
                {
                    handled = true;
                    Dispatcher.BeginInvoke(() =>
                    {
                        if (fusion != null) fusion.SingleWindowMode = false;
                        ExitSingleWindowCrop(clearHostCrop: true);
                        RenderFusion("已恢复整屏显示");
                    });
                }
                break;
            case 0x231: // WM_ENTERSIZEMOVE，系统拖动时暂停轮询输入，避免手柄重新按下
                smallResizeStart = GetWindowRect(hwnd, out SmallWindowRect start) ? start : null;
                smallResizedDuringDrag = false;
                movingSmallWindow = true;
                ClearPendingTitleDrag();
                ReleaseInput();
                break;
            case 0x232: // WM_EXITSIZEMOVE
                bool resized = smallResizedDuringDrag;
                smallResizedDuringDrag = false;
                smallResizeStart = null;
                movingSmallWindow = false;
                // 单窗口小窗手动拖边缩放结束后，立即将最新客户区尺寸同步到远端窗口。
                if (resized && SingleWindowSmallActive)
                    Dispatcher.BeginInvoke(SyncMainWindowSizeToRemote);
                break;
            case 0x214 when lParam != 0 && wParam is >= 1 and <= 8: // WM_SIZING
                smallResizedDuringDrag = true;
                // 单窗口模式下允许自由缩放宽高（松手后由 window.resize 同步远端尺寸），不锁定宽高比。
                if (SingleWindowSmallActive) break;
                if (!GetWindowRect(hwnd, out SmallWindowRect outer) || !GetClientRect(hwnd, out Vortice.RawRect client)) break;
                SmallWindowRect proposed = Marshal.PtrToStructure<SmallWindowRect>(lParam);
                SmallWindowRect result = smallGeometry.Resize(proposed, (int)wParam, VisualTreeHelper.GetDpi(this).DpiScaleX,
                    Math.Max(0, outer.Width - client.Right), Math.Max(0, outer.Height - client.Bottom), smallResizeStart);
                Marshal.StructureToPtr(result, lParam, false);
                handled = true;
                return 1;
        }
        return 0;
    }

    private void RestoreWindow(bool userInitiated = false)
    {
        if (previousWindow is not { } snapshot) return;
        ReleaseInput();
        ClearPendingTitleDrag();
        clipboardEpoch++;
        clipboardImages.Reset();
        pendingClipboardPullId = null;
        windowSource?.RemoveHook(SmallWindowHook);
        video.SmallWindowHitTest = null;
        smallResizeStart = null;
        smallResizedDuringDrag = false;
        movingSmallWindow = false;
        lastAppliedUnionBounds = null;
        lastAppliedMainBounds = null;
        if (userInitiated && activeSingleTarget != null) singleUserRestoredSmall = true;
        singleEnteredSmallWindow = false;
        previousWindow = null;
        RestoreSystemMenu();
        ApplyNativeWindowCorners(false);
        WindowState = WindowState.Normal;
        WindowChrome.SetWindowChrome(this, snapshot.Chrome);
        ResizeMode = snapshot.Resize;
        WindowStyle = snapshot.Style;
        Topmost = snapshot.Pinned;
        Title = snapshot.Title;
        Icon = snapshot.Icon;
        ClearSingleWindowTaskbarIdentity();
        MinWidth = snapshot.MinW;
        MinHeight = snapshot.MinH;
        if (!snapshot.Position.IsEmpty)
        {
            Left = snapshot.Position.Left;
            Top = snapshot.Position.Top;
            Width = snapshot.Position.Width;
            Height = snapshot.Position.Height;
        }
        WindowState = snapshot.State;
        SetDrawer(snapshot.Tools);
        syncSessionHandle?.Invoke();
    }
}
