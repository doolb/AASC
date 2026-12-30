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
    private bool remoteTaskbarAvailable;
    private long fusionNoticeUntil;
    private Popup? fusionPopup;

    [DllImport("user32.dll", EntryPoint = "ShowWindow")]
    private static extern bool RestoreFusionPlayer(nint window, int command);

    // 原协议的画面和辅助插件分别认证。办公则由播放画面的插件承载窗口消息。
    // 保留不可用的原因，用户可以区分授权、宿主能力和本机的只读开关。
    private string fusionUnavailable = "";
    private string fusionRenderedReason = "";

    private string CheckFusionHost(JsonElement? ready)
    {
        if (session?.Direct == true && (!auxPluginReady || auxPlugin == null))
            return "原协议还需连接同一宿主的辅助插件。请检查插件和端口。";
        if (ready is not { ValueKind: JsonValueKind.Object } caps) return "等待宿主确认窗口切换能力";
        if (!ClientUi.Permitted(caps, "media")) return "当前授权缺少画面权限（media）";
        if (!ClientUi.CanInput(caps) || !hostInputAllowed) return "当前连接没有键鼠输入权限";
        if (!ClientUi.Permitted(caps, "apps")) return "请让宿主管理员授予应用权限（apps），再重新连接";
        if (!ClientUi.Capability(caps, "windowSwitch")) return "宿主未提供窗口切换。请检查插件版本和桌面会话。";
        return "";
    }

    private string FusionReason()
    {
        if (!fusionAvailable) return fusionUnavailable;
        if (closing || disconnecting || !sessionReady || session == null) return "等待连接就绪";
        if (session.Direct && (auxPlugin == null || !auxPluginReady)) return "等待辅助插件连接";
        if (!hostInputAllowed || !inputEnabled) return "请在「键盘 / 鼠标」开启键鼠控制";
        if (StillPanel.Visibility == Visibility.Visible) return "请先关闭截图并返回实时画面";
        if (playback == null) return "请先开始视频或办公画面";
        // 办公画面可以长时间没有脏块。只检查本轮已呈现的首帧，不根据瞬时刷新率判断。
        if (Interlocked.Read(ref playback.Frames) == 0)
            return playback.IsOffice ? "等待第一幅完整办公画面" : "等待第一帧视频";
        return "";
    }

    private bool FusionReady => fusionAvailable && FusionReason().Length == 0;

    private void BindFusion(JsonElement? ready = null)
    {
        bool visible = !closing && !disconnecting;
        fusionUnavailable = visible ? CheckFusionHost(ready) : "等待连接";
        fusionAvailable = visible && fusionUnavailable.Length == 0;
        // 只认本轮已授权窗口连接的能力。原协议使用辅助插件，不能借用其他连接的设置权限。
        remoteTaskbarAvailable = fusionAvailable && ready is { ValueKind: JsonValueKind.Object } caps &&
            ClientUi.Capability(caps, "taskbarAutoHide") && ClientUi.Permitted(caps, "settings");
        FusionPanel.Visibility = visible ? Visibility.Visible : Visibility.Collapsed;
        if (!fusionAvailable) StopFusion(false);
        else if (fusion?.Running == true && fusion.CanAutoHide != remoteTaskbarAvailable) StopFusion();
        else RenderFusion("");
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
        if (FusionToggle.IsEnabled != ready || fusionRenderedReason != FusionReason()) RenderFusion("");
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
        fusionRenderedReason = FusionReason();
        FusionToggle.IsEnabled = fusionAvailable && fusionRenderedReason.Length == 0;
        FusionToggle.IsChecked = running;
        RemoteTaskbarPanel.Visibility = running && remoteTaskbarAvailable ? Visibility.Visible : Visibility.Collapsed;
        RemoteTaskbarToggle.IsChecked = running && fusion?.AutoHide == true;
        RemoteTaskbarNotice.Text = running ? fusion!.TaskbarNotice : "";
        FusionRestore.Visibility = hidden > 0 ? Visibility.Visible : Visibility.Collapsed;
        // 读取中的文案与清单状态共用同一处，返回清单后立即替换，不占用切换结果提示。
        FusionNotice.Text = fusion switch
        {
            { Running: true, HasList: false } => "正在读取已打开的应用…",
            { Running: true, Count: 0, Hidden: 0 } => "宿主当前没有可切换的应用",
            { Running: true } => $"当前显示 {fusion.Count} 个，已隐藏 {hidden} 个。关闭入口不会关闭远程应用。",
            _ when !FusionReady => fusionRenderedReason,
            _ => playback?.IsOffice == true ? "办公画面已就绪，可用任务栏或 Alt+Tab 切换应用" : "开启后可用 Alt+Tab 切换已打开的应用"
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
        fusion = new TaskbarFusion(send, PrepareFusionPlayer, FocusFusionPlayer, RenderFusion)
        {
            PlayerInFront = FusionPlayerInFront,
            CanAutoHide = remoteTaskbarAvailable
        };
        fusion.Start();
    }

    private void RemoteTaskbarClick(object sender, RoutedEventArgs e)
    {
        if (!FusionReady || !remoteTaskbarAvailable || fusion?.Running != true)
        {
            RenderFusion("");
            return;
        }
        fusion.SetAutoHide(RemoteTaskbarToggle.IsChecked == true);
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

    // 切换期间 AllowInput 本身被临时关闭，复核时只检查授权、可见性和真实的 Win32 前台。
    // 不能把另一个应用、同进程的弹窗或仅有 WPF 激活标记的窗口当作播放器。
    private bool FusionPlayerInFront()
    {
        Window player = enhancementView ?? this;
        if (!FusionReady || !WorkspacePanel.IsVisible || annotations?.Drawing == true || movingSmallWindow ||
            mappingPanel?.IsEditing == true || !player.IsVisible || !player.IsEnabled || !player.IsActive ||
            player.WindowState == WindowState.Minimized) return false;
        nint handle = new WindowInteropHelper(player).Handle;
        return handle != 0 && GetForegroundWindow() == handle;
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
        long deadline = Environment.TickCount64 + 450;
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
