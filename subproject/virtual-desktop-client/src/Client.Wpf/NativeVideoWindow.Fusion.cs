using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Threading;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient;

public partial class NativeVideoWindow
{
    private TaskbarFusion? fusion;
    private bool fusionAvailable;
    private bool remoteTaskbarAvailable;
    private bool singleWindowAvailable;
    private bool windowMoveAvailable;
    private string remoteHostName = "";
    private string? activeSingleTarget;
    private bool singleRemoteMinimized;
    private DispatcherTimer? singleResizeTimer;
    private bool singleSizeHooked;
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
        bool allowSingleWindow = !(session is Sessions.PluginRemoteSession prs && prs.IsPublicOffice && !prs.PublicOfficeExtended);
        singleWindowAvailable = fusionAvailable && allowSingleWindow && ready is { ValueKind: JsonValueKind.Object } singleCaps &&
            ClientUi.Capability(singleCaps, "windowSingle");
        windowMoveAvailable = singleWindowAvailable && ready is { ValueKind: JsonValueKind.Object } moveCaps &&
            ClientUi.Capability(moveCaps, "windowMove");
        remoteHostName = visible && ready is { ValueKind: JsonValueKind.Object } hostCaps &&
            hostCaps.TryGetProperty("hostName", out JsonElement hnEl) && hnEl.ValueKind == JsonValueKind.String
            ? (hnEl.GetString() ?? "").Trim()
            : "";
        FusionPanel.Visibility = visible ? Visibility.Visible : Visibility.Collapsed;
        if (!fusionAvailable) StopFusion(false);
        else if (fusion?.Running == true && fusion.CanAutoHide != remoteTaskbarAvailable) StopFusion();
        else RenderFusion("");
    }

    private void StopFusion(bool release = true)
    {
        ExitSingleWindowCrop(clearHostCrop: false);
        fusion?.Stop(release);
        fusion = null;
        FusionToggle.IsChecked = false;
        if (SingleWindowToggle != null) SingleWindowToggle.IsChecked = false;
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
        bool canSingle = running && singleWindowAvailable && playback != null;
        if (SingleWindowPanel != null) SingleWindowPanel.Visibility = canSingle ? Visibility.Visible : Visibility.Collapsed;
        if (SingleWindowToggle != null) SingleWindowToggle.IsChecked = canSingle && fusion?.SingleWindowMode == true;
        if (SinglePixelExactToggle != null)
        {
            SinglePixelExactToggle.Visibility = canSingle && fusion?.SingleWindowMode == true ? Visibility.Visible : Visibility.Collapsed;
            SinglePixelExactToggle.IsChecked = singlePixelExact;
        }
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

    private string ResolveFusionPrefix()
    {
        string name = !string.IsNullOrWhiteSpace(activePublicHost)
            ? activePublicHost
            : !string.IsNullOrWhiteSpace(remoteHostName) ? remoteHostName : "";
        return TaskbarEntry.FormatPrefix(name);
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
        EnsureSingleResizeHook();
        fusion = new TaskbarFusion(send, PrepareFusionPlayer, FocusFusionPlayer, RenderFusion)
        {
            PlayerInFront = FusionPlayerInFront,
            CanAutoHide = remoteTaskbarAvailable,
            CanSingleWindow = singleWindowAvailable && playback != null,
            TitlePrefix = ResolveFusionPrefix(),
            OnSingleWindowOpen = SelectSingleWindowInMainPlayer,
            OnSingleWindowUpdated = UpdateSingleWindowInMainPlayer,
            OnSingleWindowRemoved = RemoveSingleWindowInMainPlayer,
            OnSingleWindowMoveStart = HandleSingleWindowRemoteMoveStart,
            OnSingleWindowCursor = HandleSingleWindowCursor
        };
        fusion.Start();
    }

    private void EnsureSingleResizeHook()
    {
        if (singleSizeHooked) return;
        singleSizeHooked = true;
        singleResizeTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(180) };
        singleResizeTimer.Tick += (_, _) =>
        {
            singleResizeTimer.Stop();
            SyncMainWindowSizeToRemote();
        };
        VideoContainer.SizeChanged += (_, _) =>
        {
            // 小窗模式在 WM_EXITSIZEMOVE 结束时统一同步；同步远端尺寸期间不反向回发 window.resize。
            if (applyingRemoteBounds || movingSmallWindow || SmallWindow ||
                fusion?.SingleWindowMode != true || activeSingleTarget == null || playback == null ||
                WindowState == WindowState.Minimized) return;
            singleResizeTimer?.Stop();
            singleResizeTimer?.Start();
        };
        // 监听本机窗口从最小化还原，若远端目标仍处于最小化则自动补发非最大化激活以同步还原远端窗口。
        StateChanged += (_, _) =>
        {
            if (WindowState != WindowState.Minimized && SingleWindowSmallActive &&
                singleRemoteMinimized && activeSingleTarget != null)
            {
                singleRemoteMinimized = false;
                fusion?.RestoreSingleWindow(activeSingleTarget);
            }
        };
    }

    private void SyncMainWindowSizeToRemote()
    {
        if (applyingRemoteBounds || movingSmallWindow ||
            fusion?.SingleWindowMode != true || activeSingleTarget == null || playback == null ||
            WindowState == WindowState.Minimized || video.VideoHandle == 0) return;
        GetClientRect(video.VideoHandle, out Vortice.RawRect rect);
        int physW = rect.Right - rect.Left;
        int physH = rect.Bottom - rect.Top;
        if (physW < SingleWindowGeometry.MinWindowWidth || physH < SingleWindowGeometry.MinWindowHeight) return;
        if (playback.OfficeCrop is { } existing &&
            Math.Abs(existing.Width - physW) <= 12 && Math.Abs(existing.Height - physH) <= 12) return;
        fusion.ResizeSingleWindow(activeSingleTarget, physW, physH);
    }

    private void EnterSingleSmallWindowIfNeeded(OfficeCropRect bounds, OfficeCropRect? mainBounds = null)
    {
        if (bounds.Empty || playback == null || fusion?.SingleWindowMode != true) return;
        if (enhancementView != null || mappingPanel?.IsEditing == true) return;
        if (!SmallWindow)
        {
            if (singleUserRestoredSmall) return;
            EnterSmallWindow(playback.Width, playback.Height, autoSingleWindow: true, initialBounds: bounds, initialMainBounds: mainBounds);
            return;
        }
        ApplySingleWindowBoundsToLocal(bounds, mainBounds);
    }

    private void SingleWindowClick(object sender, RoutedEventArgs e)
    {
        if (!FusionReady || fusion?.Running != true || !singleWindowAvailable || playback == null)
        {
            ExitSingleWindowCrop(clearHostCrop: true);
            RenderFusion("");
            return;
        }
        bool enabled = SingleWindowToggle.IsChecked == true;
        fusion.SingleWindowMode = enabled;
        singleUserRestoredSmall = false;
        if (!enabled)
        {
            fusion.CancelPendingForegroundSingle();
            ExitSingleWindowCrop(clearHostCrop: true);
            RenderFusion("已恢复整屏显示");
            return;
        }
        if (fusion.SelectForegroundForSingleWindow())
            RenderFusion("已进入当前前台应用单窗口小窗模式");
        else
            RenderFusion("已开启单窗口显示，正在定位远程当前前台应用…");
    }

    private void SinglePixelExactClick(object sender, RoutedEventArgs e)
    {
        singlePixelExact = SinglePixelExactToggle?.IsChecked != false;
        if (SingleWindowSmallActive && playback?.OfficeCrop is { Empty: false } crop)
        {
            lastAppliedUnionBounds = null;
            lastAppliedMainBounds = null;
            ApplySingleWindowBoundsToLocal(crop);
        }
    }

    private void SelectSingleWindowInMainPlayer(string targetId, string? group, string title, ImageSource? icon, OfficeCropRect? bounds, OfficeCropRect? mainBounds, int desktopW, int desktopH)
    {
        if (playback == null || fusion?.SingleWindowMode != true) return;
        bool switched = activeSingleTarget != targetId;
        // 切换目标前先恢复上一个应用的任务栏占位入口（此时主窗口仍在旧进程组中），
        // 锚定旧槽位顺序，避免旧应用图标离开原位跳到任务栏最右侧。
        if (switched && activeSingleTarget != null)
            fusion.SuppressActiveEntry(null);
        activeSingleTarget = targetId;
        singleRemoteMinimized = false;
        singleUserRestoredSmall = false;
        if (switched) { lastAppliedUnionBounds = null; lastAppliedMainBounds = null; }
        ClearPendingTitleDrag();
        singleResizeTimer?.Stop();
        if (bounds is { Empty: false } validBounds)
        {
            playback.SetOfficeCrop(validBounds, desktopW, desktopH);
            EnterSingleSmallWindowIfNeeded(validBounds, mainBounds);
            if (SingleWindowSmallActive && WindowState == WindowState.Minimized)
                WindowState = WindowState.Normal;
        }
        string displayTitle = fusion.TitlePrefix + title;
        bool taskbarSynced = SyncSingleWindowIdentity(displayTitle, icon, TaskbarIdentity.BuildAppId(targetId, group));
        // 仅在主窗口已成功合并到目标进程的任务栏图标槽位后，才收起重复的占位入口。
        fusion.SuppressActiveEntry(taskbarSynced ? targetId : null);
        if (WorkspaceTarget != null && WorkspaceTargetBadge != null)
        {
            WorkspaceTarget.Text = displayTitle;
            WorkspaceTargetBadge.Visibility = Visibility.Visible;
        }
    }

    private void UpdateSingleWindowInMainPlayer(string targetId, string? group, string title, ImageSource? icon, OfficeCropRect? bounds, OfficeCropRect? mainBounds, int desktopW, int desktopH, bool minimized)
    {
        if (activeSingleTarget != targetId || playback == null || fusion?.SingleWindowMode != true) return;
        // 远端窗口被用户点击最小化按钮时，本机单窗口同步最小化，保持与本地窗口一致的交互体验。
        bool becameMinimized = minimized && !singleRemoteMinimized;
        singleRemoteMinimized = minimized;
        if (becameMinimized && SingleWindowSmallActive && WindowState != WindowState.Minimized)
        {
            WindowState = WindowState.Minimized;
            return;
        }
        if (!minimized && bounds is { Empty: false } validBounds)
        {
            playback.SetOfficeCrop(validBounds, desktopW, desktopH);
            EnterSingleSmallWindowIfNeeded(validBounds, mainBounds);
        }
        string displayTitle = fusion.TitlePrefix + title;
        bool taskbarSynced = SyncSingleWindowIdentity(displayTitle, icon, TaskbarIdentity.BuildAppId(targetId, group));
        fusion.SuppressActiveEntry(taskbarSynced ? targetId : null);
        if (WorkspaceTarget != null) WorkspaceTarget.Text = displayTitle;
    }

    private void HandleSingleWindowCursor(string targetId, int cursorId)
    {
        if (!SingleWindowSmallActive || activeSingleTarget != targetId) return;
        video.SetRemoteCursor(cursorId);
    }

    private void HandleSingleWindowRemoteMoveStart(string targetId)
    {
        // 仅当宿主确认当前聚焦窗口触发真实标题栏拖动且本机鼠标左键仍处于按下状态时，无缝转交本机窗口移动。
        if (!SingleWindowSmallActive || activeSingleTarget != targetId || movingSmallWindow || !IsLocalLeftButtonPressed)
            return;
        ClearPendingTitleDrag();
        left = false;
        Button(1, false);
        Dispatcher.BeginInvoke(BeginTitleBarDragMove);
    }

    private void RemoveSingleWindowInMainPlayer(string targetId)
    {
        if (activeSingleTarget != targetId) return;
        // 方案 B：远程应用关闭后绝不突然展开整屏桌面，清理已关闭窗口状态并最小化本机小窗，
        // 等用户点击任务栏其他远程应用图标时直接弹出对应小窗。
        singleResizeTimer?.Stop();
        ClearPendingTitleDrag();
        video.SetRemoteCursor(0);
        fusion?.SuppressActiveEntry(null);
        activeSingleTarget = null;
        singleRemoteMinimized = false;
        lastAppliedUnionBounds = null;
        lastAppliedMainBounds = null;
        playback?.SetOfficeCrop(null);
        fusion?.ClearCrop();
        ClearSingleWindowTaskbarIdentity();
        if (previousWindow != null)
        {
            Title = previousWindow.Title;
            Icon = previousWindow.Icon;
        }
        if (SingleWindowSmallActive && WindowState != WindowState.Minimized)
            WindowState = WindowState.Minimized;
        RenderFusion("当前远程窗口已关闭，已最小化隐藏，点击任务栏其他远程应用即可打开");
    }

    private void ExitSingleWindowCrop(bool clearHostCrop)
    {
        singleResizeTimer?.Stop();
        ClearPendingTitleDrag();
        video.SetRemoteCursor(0);
        fusion?.SuppressActiveEntry(null);
        activeSingleTarget = null;
        singleRemoteMinimized = false;
        singleUserRestoredSmall = false;
        lastAppliedUnionBounds = null;
        lastAppliedMainBounds = null;
        playback?.SetOfficeCrop(null);
        if (clearHostCrop) fusion?.ClearCrop();
        if (singleEnteredSmallWindow && SmallWindow) RestoreWindow();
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
