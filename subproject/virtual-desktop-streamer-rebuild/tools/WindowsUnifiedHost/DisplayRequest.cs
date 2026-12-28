using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Threading;

namespace Aasc.WindowsUnifiedHost;

/// <summary>
/// 屏幕省电时部分显卡的 DXGI 不再更新，GDI 也可能每次等待 250ms。
/// 只让主动开启保活的用户或隔离验收请求显示器工作，不修改系统电源策略和登录状态。
/// 所有请求和释放都在同一个 WPF 线程上执行。
/// </summary>
internal sealed class DisplayRequest : IDisposable
{
    private const uint Continuous = 0x80000000;
    private const uint DisplayRequired = 2;
    private readonly Window? clock;
    private readonly DispatcherTimer? timer;
    private readonly DispatcherTimer keepDisplay = new() { Interval = TimeSpan.FromMilliseconds(700) };
    private bool held;
    [DllImport("kernel32.dll")] private static extern uint SetThreadExecutionState(uint flags);
    [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW")]
    private static extern nint SendMessageTimeout(nint window, uint message, nint command, nint value,
        uint flags, uint milliseconds, out nint result);

    public DisplayRequest(Window owner, bool verify)
    {
        owner.VerifyAccess();
        if (SetThreadExecutionState(Continuous | DisplayRequired) == 0) throw new IOException("display_request_failed");
        held = true;
        try
        {
            Window target = owner;
            if (verify)
            {
                // 在真实桌面放一个动态时钟。即使没有其他窗口更新，也能验证采集与实际显示，时钟不接收输入。
                TextBlock time = new()
                {
                    FontSize = 24, Foreground = Brushes.White, FontFamily = new FontFamily("Consolas"),
                    VerticalAlignment = VerticalAlignment.Center, HorizontalAlignment = HorizontalAlignment.Center
                };
                clock = new Window
                {
                    Title = "Virtual Desktop · 隔离验收", Left = 16, Top = 16, Width = 295, Height = 56,
                    WindowStyle = WindowStyle.None, ResizeMode = ResizeMode.NoResize, ShowActivated = false,
                    ShowInTaskbar = false, Topmost = true, IsHitTestVisible = false,
                    Content = time, Background = new SolidColorBrush(Color.FromRgb(13, 33, 52))
                };
                clock.Show();
                target = clock;
                timer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(30) };
                timer.Tick += (_, _) => time.Text = DateTime.Now.ToString("'VD  'HH:mm:ss.fff");
                timer.Start();
            }
            // WM_SYSCOMMAND / SC_MONITORPOWER / -1 仅发送到本进程窗口。无广播、无模拟输入。
            SendMessageTimeout(new WindowInteropHelper(target).EnsureHandle(), 0x112, 0xF170, -1, 2, 1000, out _);
            // 某些驱动在机器已超过显示空闲阈值时只暂时响应首次唤醒。
            // 这里仅续期显示请求，不改变系统睡眠策略，也不重复投递窗口消息。
            keepDisplay.Tick += RenewDisplay;
            keepDisplay.Start();
        }
        catch { Dispose(); throw; }
    }

    private static void RenewDisplay(object? sender, EventArgs args) => SetThreadExecutionState(DisplayRequired);

    public void Dispose()
    {
        if (!held) return;
        held = false;
        try
        {
            keepDisplay.Stop();
            keepDisplay.Tick -= RenewDisplay;
            timer?.Stop();
            clock?.Close();
        }
        finally { SetThreadExecutionState(Continuous); }
    }
}
