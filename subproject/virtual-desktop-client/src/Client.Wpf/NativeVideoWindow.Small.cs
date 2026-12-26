using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Shell;

namespace VirtualDesktopClient;

public partial class NativeVideoWindow
{
    private sealed record WindowSnapshot(Rect Position, WindowState State, WindowStyle Style,
        double MinW, double MinH, bool Pinned, bool Tools, ResizeMode Resize, WindowChrome? Chrome);
    private WindowSnapshot? previousWindow;
    private bool SmallWindow => previousWindow != null;
    private SmallWindowGeometry smallGeometry = new(16d / 9);
    private bool movingSmallWindow;
    private SmallWindowRect? smallResizeStart;

    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(nint hwnd, out SmallWindowRect bounds);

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
        UpdateSmallAspect(frameWidth, frameHeight, initial: true);
        Topmost = true;
        LayoutWorkspace();
        syncSessionHandle?.Invoke();
        // 工具面板已隐藏，键盘和中文合成必须由原来的视频子窗口接收。
        if (IsActive && video.VideoHandle != 0)
        {
            video.Focus();
            FocusEnhancementVideo(video.VideoHandle);
        }
    }

    private void UpdateSmallAspect(int frameWidth, int frameHeight, bool initial = false)
    {
        if (!SmallWindow || movingSmallWindow) return;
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
        return SmallWindowGeometry.HitTest(bounds, x, y, VisualTreeHelper.GetDpi(this).DpiScaleX);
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
                Dispatcher.BeginInvoke(RestoreWindow);
                break;
            case 0x231: // WM_ENTERSIZEMOVE，系统拖动时暂停轮询输入，避免手柄重新按下
                smallResizeStart = GetWindowRect(hwnd, out SmallWindowRect start) ? start : null;
                movingSmallWindow = true;
                ReleaseInput();
                break;
            case 0x232: // WM_EXITSIZEMOVE
                smallResizeStart = null;
                movingSmallWindow = false;
                break;
            case 0x214 when lParam != 0 && wParam is >= 1 and <= 8: // WM_SIZING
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

    private void RestoreWindow()
    {
        if (previousWindow is not { } snapshot) return;
        ReleaseInput();
        clipboardEpoch++;
        clipboardImages.Reset();
        pendingClipboardPullId = null;
        windowSource?.RemoveHook(SmallWindowHook);
        video.SmallWindowHitTest = null;
        smallResizeStart = null;
        movingSmallWindow = false;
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
