using System.Windows;
using System.Windows.Shell;

namespace VirtualDesktopClient;

public partial class NativeVideoWindow
{
    private sealed record WindowSnapshot(Rect Position, WindowState State, WindowStyle Style,
        double MinW, double MinH, bool Pinned, bool Tools, ResizeMode Resize, WindowChrome? Chrome);
    private WindowSnapshot? previousWindow;
    private bool SmallWindow => previousWindow != null;
    private WindowChrome? smallChrome;
    private const double SmallResizeGrip = 6;

    private void SmallWindowClick(object sender, RoutedEventArgs e)
    {
        if (SmallWindow) { RestoreWindow(); return; }
        if (playback == null || Interlocked.Read(ref playback.Frames) < 1 || enhancementView != null || mappingPanel?.IsEditing == true)
        {
            TransportStatus.Text = "请等待画面就绪，并先退出增强窗口和映射编辑";
            return;
        }
        EnterSmallWindow(playback.Width, playback.Height);
    }

    private void EnterSmallWindow(int frameWidth, int frameHeight)
    {
        annotations?.Leave();
        ReleaseInput();
        clipboardEpoch++;
        clipboardImages.Reset();
        pendingClipboardPullId = null;
        Rect position = WindowState == WindowState.Normal ? new Rect(Left, Top, ActualWidth, ActualHeight) : RestoreBounds;
        previousWindow = new WindowSnapshot(position, WindowState, WindowStyle, MinWidth, MinHeight, Topmost,
            drawerOpen, ResizeMode, WindowChrome.GetWindowChrome(this));
        SetDrawer(false);
        // 透明命中只针对原生视频子窗口。由 Windows 处理移动和四周缩放，不传送本地操作。
        video.LocalWindowGestures = true;
        WindowState = WindowState.Normal;
        WindowStyle = WindowStyle.None;
        ResizeMode = ResizeMode.CanResize;
        smallChrome = new WindowChrome
        {
            CornerRadius = new CornerRadius(0), GlassFrameThickness = new Thickness(0),
            ResizeBorderThickness = new Thickness(SmallResizeGrip), UseAeroCaptionButtons = false
        };
        WindowChrome.SetWindowChrome(this, smallChrome);
        windowSource?.AddHook(SmallWindowHook);
        MinWidth = 220;
        MinHeight = 128;
        double ratio = frameWidth > 0 && frameHeight > 0 ? (double)frameWidth / frameHeight : 16d / 9;
        Width = Math.Clamp(500 * ratio, MinWidth, 496);
        Height = Math.Max(MinHeight, Width / ratio);
        Topmost = true;
        LayoutWorkspace();
        syncSessionHandle?.Invoke();
    }

    private void ResizeSmallCaption()
    {
        if (smallChrome != null)
            smallChrome.CaptionHeight = Math.Max(0, ActualHeight - 2 * SmallResizeGrip);
    }

    private nint SmallWindowHook(nint hwnd, int message, nint wParam, nint lParam, ref bool handled)
    {
        // 系统标题区域双击默认最大化。小窗把这一次操作解释为还原原工作台。
        if (SmallWindow && message == 0xA3 && wParam == 2) // WM_NCLBUTTONDBLCLK / HTCAPTION
        {
            handled = true;
            Dispatcher.BeginInvoke(RestoreWindow);
        }
        return 0;
    }

    private void RestoreWindow()
    {
        if (previousWindow is not { } snapshot) return;
        ReleaseInput();
        clipboardEpoch++;
        clipboardImages.Reset();
        pendingClipboardPullId = null;
        windowSource?.RemoveHook(SmallWindowHook);
        video.LocalWindowGestures = false;
        smallChrome = null;
        previousWindow = null;
        WindowState = WindowState.Normal;
        WindowChrome.SetWindowChrome(this, snapshot.Chrome);
        ResizeMode = snapshot.Resize;
        WindowStyle = snapshot.Style;
        Topmost = snapshot.Pinned;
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
