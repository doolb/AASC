using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Interop;
using System.Windows.Media;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient;

public partial class NativeVideoWindow
{
    private TaskbarFusion? fusion;
    private bool fusionAvailable;
    private long fusionNoticeUntil;
    private Popup? fusionPopup;

    [DllImport("user32.dll", EntryPoint = "ShowWindow")]
    private static extern bool RestoreFusionPlayer(nint window, int command);

    // 权限由承载此功能的插件声明。原协议的画面连接不能单独开启窗口枚举。
    private static bool OffersFusion(JsonElement ready) =>
        ClientUi.Capability(ready, "windowSwitch") && ClientUi.CanInput(ready) &&
        ClientUi.Permitted(ready, "media") && ClientUi.Permitted(ready, "apps");

    private bool FusionReady => fusionAvailable && !closing && !disconnecting && sessionReady &&
        session != null && (!session.Direct || (auxPlugin != null && auxPluginReady)) &&
        hostInputAllowed && inputEnabled && StillPanel.Visibility != Visibility.Visible &&
        playback != null && Interlocked.Read(ref playback.Frames) > 0;

    private void BindFusion(bool offered)
    {
        fusionAvailable = offered && hostInputAllowed && !closing && !disconnecting;
        if (!fusionAvailable) StopFusion(false);
        FusionPanel.Visibility = fusionAvailable ? Visibility.Visible : Visibility.Collapsed;
        RenderFusion("");
    }

    private void StopFusion(bool release = true)
    {
        fusion?.Stop(release);
        fusion = null;
        FusionToggle.IsChecked = false;
        ClearFusionFeedback();
        RenderFusion("");
    }

    private void ClearFusionFeedback()
    {
        FusionFeedback.Visibility = Visibility.Collapsed;
        if (fusionPopup != null)
        {
            fusionPopup.IsOpen = false;
            fusionPopup.PlacementTarget = null;
            fusionPopup = null;
        }
        fusionNoticeUntil = 0;
    }

    private void TickFusion()
    {
        if (!fusionAvailable) return;
        bool ready = FusionReady;
        if (!ready && fusion?.Running == true) StopFusion();
        if (FusionToggle.IsEnabled != ready) RenderFusion("");
        if (fusionPopup?.IsOpen == true && (!VideoWindowActive || !WorkspacePanel.IsVisible || drawerOpen))
            fusionPopup.IsOpen = false;
        if (fusionNoticeUntil != 0 && Environment.TickCount64 >= fusionNoticeUntil)
            ClearFusionFeedback();
        if (ready) fusion?.Tick();
    }

    private void RenderFusion(string notice)
    {
        bool running = fusion?.Running == true;
        int hidden = fusion?.Hidden ?? 0;
        FusionToggle.IsEnabled = FusionReady;
        FusionToggle.IsChecked = running;
        FusionRestore.Visibility = hidden > 0 ? Visibility.Visible : Visibility.Collapsed;
        // 读取中的文案与清单状态共用同一处，返回清单后立即替换，不占用切换结果提示。
        FusionNotice.Text = fusion switch
        {
            { Running: true, HasList: false } => "正在读取已打开的应用…",
            { Running: true, Count: 0, Hidden: 0 } => "宿主当前没有可切换的应用",
            { Running: true } => $"当前显示 {fusion.Count} 个，已隐藏 {hidden} 个。关闭入口不会关闭远程应用。",
            _ => FusionReady ? "开启后可用 Alt+Tab 切换已打开的应用" : "需要先播放视频并允许键鼠控制"
        };
        if (running && fusion?.HasList == false) ClearFusionFeedback();
        if (notice.Length == 0) return;
        FusionFeedback.Text = notice;
        FusionFeedback.Visibility = running ? Visibility.Visible : Visibility.Collapsed;
        fusionNoticeUntil = Environment.TickCount64 + 5000;
        if (!running) FusionNotice.Text = notice;
        if (drawerOpen || !VideoWindowActive || !WorkspacePanel.IsVisible || closing) return;
        // 横屏时底栏也在控制中心内。视频位于原生子窗口，使用透明、不可点击的独立浮层
        // 短时反馈切换结果，不改变解码画布大小，不把远程窗口标题带入提示或日志。
        FrameworkElement anchor = (FrameworkElement?)enhancementView ?? VideoFrame;
        fusionPopup ??= new Popup
        {
            AllowsTransparency = true, Focusable = false, IsHitTestVisible = false,
            StaysOpen = true, Placement = PlacementMode.Relative, HorizontalOffset = 12, VerticalOffset = 12
        };
        fusionPopup.Child = new Border
        {
            IsHitTestVisible = false, Background = new SolidColorBrush(Color.FromArgb(230, 20, 30, 50)),
            Padding = new Thickness(12, 7, 12, 7), CornerRadius = new CornerRadius(7),
            MaxWidth = Math.Clamp(anchor.ActualWidth - 24, 100, 400),
            Child = new TextBlock { Text = notice, Foreground = Brushes.White, FontFamily = FontFamily,
                FontSize = 13, TextWrapping = TextWrapping.Wrap }
        };
        fusionPopup.PlacementTarget = anchor;
        fusionPopup.IsOpen = true;
    }

    private void FusionClick(object sender, RoutedEventArgs e)
    {
        if (FusionToggle.IsChecked != true || !FusionReady || session == null)
        {
            StopFusion();
            return;
        }
        if (fusion?.Running == true) return;
        // 捕获这一轮已认证连接的方法。异步操作完成时即使主窗口已重连，也不能发往新宿主。
        Func<object, Task> send = session.Direct ? auxPlugin!.SendAsync : session.SendAsync;
        fusion = new TaskbarFusion(send, PrepareFusionPlayer, FocusFusionPlayer, RenderFusion);
        fusion.Start();
    }

    private void FusionRestoreClick(object sender, RoutedEventArgs e)
    {
        if (FusionReady) fusion?.RestoreHidden();
    }

    private async Task<bool> PrepareFusionPlayer()
    {
        if (!FusionReady || annotations?.Drawing == true || movingSmallWindow || mappingPanel?.IsEditing == true)
            return false;
        ReleaseInput();
        ShowWorkspace();
        Window player = enhancementView ?? this;
        if (!await BringFusionPlayerForwardAsync(player)) return false;
        return FusionReady && WorkspacePanel.IsVisible && player == (enhancementView ?? this) &&
            annotations?.Drawing != true && !movingSmallWindow && mappingPanel?.IsEditing != true;
    }

    internal static async Task<bool> BringFusionPlayerForwardAsync(Window player)
    {
        if (!player.IsEnabled || !player.IsVisible) return false;
        nint handle = new WindowInteropHelper(player).Handle;
        if (handle == 0) return false;
        // 用原生还原保留最小化前的最大化状态，继续复用同一个视频窗口及解码器。
        if (player.WindowState == WindowState.Minimized)
            RestoreFusionPlayer(handle, 9);
        if (!player.IsActive || GetForegroundWindow() != handle) player.Activate();
        // Activate 的返回值并不代表前台切换已经完成。让还原消息退栈再核对，
        // 只请求一次激活，不能在等待过程中反复把用户拉回视频窗口。
        long deadline = Environment.TickCount64 + 250;
        do
        {
            await Task.Delay(20);
            if (!player.IsVisible || !player.IsEnabled) return false;
            if (player.IsActive && GetForegroundWindow() == handle) return true;
        } while (Environment.TickCount64 < deadline);
        return false;
    }

    private void FocusFusionPlayer()
    {
        // 用户在等待回执期间可能切去了本地程序。确认时不再把焦点从用户手上抢回来。
        if (!FusionReady || !AllowInput || !WorkspacePanel.IsVisible || video.VideoHandle == 0) return;
        video.Focus();
        FocusEnhancementVideo(video.VideoHandle);
    }
}
