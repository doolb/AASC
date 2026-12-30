using System.IO;
using System.Net.WebSockets;
using System.Runtime.CompilerServices;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Threading;
using VirtualDesktopClient;

internal static partial class WindowSmoke
{
    // 这里只验证 XAML、能力与控制消息路由。首帧计数是界面测试条件，不作为媒体解码验证。
    // 远程侧真实窗口和图标的 Win32 操作由独立的 WindowFusionSmoke 程序检查。
    private static async Task CheckFusionUiAsync(NativeVideoWindow window)
    {
        ((DispatcherTimer)Get(window, "poll")).Stop();
        CheckBox toggle = (CheckBox)Get(window, "FusionToggle");
        FrameworkElement taskbarPanel = (FrameworkElement)Get(window, "RemoteTaskbarPanel");
        CheckBox autoHide = (CheckBox)Get(window, "RemoteTaskbarToggle");
        Button restore = (Button)Get(window, "FusionRestore");
        TextBlock notice = (TextBlock)Get(window, "FusionNotice");
        TextBlock feedback = (TextBlock)Get(window, "FusionFeedback");
        bool Offered() => ((FrameworkElement)Get(window, "FusionPanel")).Visibility == Visibility.Visible;
        Window[] Entries() => Application.Current.Windows.Cast<Window>().Where(w => w.GetType().Name == "TaskbarEntry").ToArray();
        object pages = Get(window, "pages");
        Type page = pages.GetType().GetProperty("Current", Access)!.PropertyType;
        foreach (bool direct in new[] { false, true })
        {
            Invoke(window, "SelectPage", Enum.Parse(page, "Workspace"));
            object session = direct ? New("Sessions.DirectRemoteSession", new object[] { null! }) : New("Sessions.PluginRemoteSession");
            Field(window, "session").SetValue(window, session);
            object transport = direct ? Invoke(window, "CreateAuxiliaryPluginClient")! : Get(session, "client");
            ((WebSocket)Get(transport, "socket")).Dispose();
            InputRecorder sink = new();
            Field(transport, "socket").SetValue(transport, sink);
            string receive = direct ? "OnAuxiliaryMessage" : "OnMessage";
            void Ready(bool input, bool apps, bool taskbar = false, bool settings = false)
            {
                JsonElement capabilities = JsonSerializer.SerializeToElement(new
                {
                    type = "session.ready", protocol = 2, windowSwitch = true, input, video = true,
                    taskbarAutoHide = taskbar,
                    access = settings ? new[] { "media", "input", "apps", "settings" } :
                        apps ? new[] { "media", "input", "apps" } : new[] { "media", "input" }
                });
                Invoke(window, receive, capabilities);
            }

            try
            {
                if (direct)
                {
                    Invoke(window, "OnMessage", JsonSerializer.SerializeToElement(new { type = "session.ready", input = true, video = true }));
                    Ready(true, true);
                    Check(Offered() && !toggle.IsEnabled && notice.Text.Contains("辅助插件"), "辅助插件未确认就绪前提示原因");
                    Field(window, "auxPluginReady").SetValue(window, true);
                }
                Ready(false, true);
                Check(Offered() && !toggle.IsEnabled && notice.Text.Contains("输入权限"), "只有画面时解释输入权限不足");
                Ready(true, false);
                Check(Offered() && !toggle.IsEnabled && notice.Text.Contains("apps") && sink.WindowEvents.Count == 0, "融合明确提示缺少应用权限且不访问窗口");
                Ready(true, true, taskbar: direct, settings: direct);
                Check(Offered() && !toggle.IsEnabled && toggle.IsChecked == false, "首帧前不允许开启融合");
                Check(taskbarPanel.Visibility == Visibility.Collapsed, "未开启融合时不显示自动隐藏");
                Invoke(window, "SetDrawer", true);
                window.UpdateLayout();
                if (window.IsVisible) Check(toggle.IsVisible && toggle.ActualWidth > 120 && toggle.ActualHeight > 0,
                    "控制中心可见的融合开关");
                Field(window, "sessionReady").SetValue(window, true);
                object playback = RuntimeHelpers.GetUninitializedObject(Field(window, "playback").FieldType);
                Field(window, "playback").SetValue(window, playback);
                if (!direct)
                {
                    System.Reflection.FieldInfo canvas = Field(playback, "canvas");
                    canvas.SetValue(playback, RuntimeHelpers.GetUninitializedObject(canvas.FieldType));
                    Invoke(window, "TickFusion");
                    Check(!toggle.IsEnabled && notice.Text.Contains("办公画面"), "办公模式等待第一幅完整画面");
                }
                Field(playback, "Frames").SetValue(playback, 1L);
                Invoke(window, "TickFusion");
                Check(toggle.IsEnabled && sink.WindowEvents.Count == 0, "未主动开启时不读取远程应用");
                toggle.IsChecked = true;
                toggle.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
                Check(notice.Text.Contains("正在读取") && feedback.Visibility == Visibility.Collapsed,
                    "首次读取与切换提示分开");
                JsonElement request = sink.WindowEvents.Single();
                Check((taskbarPanel.Visibility == Visibility.Visible) == direct && autoHide.IsChecked == false &&
                    !request.TryGetProperty("taskbarAutoHide",out _), "按辅助插件能力显示，默认关闭且不发送设置，旧宿主不显示");
                Check(request.GetProperty("type").GetString() == "window.list", direct ? "原协议走辅助插件" : "插件会话走现有连接");
                string id = request.GetProperty("id").GetString()!;
                JsonElement reply = JsonSerializer.SerializeToElement(new
                {
                    type = "window.current", id, windowRevision = Guid.NewGuid().ToString("N"),
                    windows = new[] { new { id = Guid.NewGuid().ToString("N"), title = "测试应用" } }
                });
                Invoke(window, receive, reply);
                Check(notice.Text.Contains("显示 1 个") && feedback.Visibility == Visibility.Collapsed,
                    "清单返回后立即结束等待提示");
                Window entry = Entries().Single();
                Check(entry.ShowInTaskbar && !entry.ShowActivated && entry.WindowState == WindowState.Minimized &&
                    entry.Title == "[远程] 测试应用", "只创建初始最小化的独立远程入口");
                if (window.IsVisible && direct)
                {
                    toggle.BringIntoView();
                    window.UpdateLayout();
                    await Dispatcher.Yield(DispatcherPriority.ApplicationIdle);
                    Check(toggle.IsVisible && toggle.TranslatePoint(new Point(), window).Y < window.ActualHeight,
                        "融合开关可滚动至可见区");
                    Console.WriteLine("WPF 融合控件已显示");
                    await Task.Delay(900);
                }
                entry.Close();
                Check(notice.Text.Contains("已隐藏 1 个"), "全部隐藏与空目录区别显示");
                Check(Entries().Length == 0 && restore.Visibility == Visibility.Visible && sink.WindowEvents.Count == 1,
                    "关闭入口不会关闭远端");
                restore.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
                Check(Entries().Length == 1 && restore.Visibility == Visibility.Collapsed, "手动重显隐藏入口");
                if (window.IsVisible)
                {
                    Invoke(window, "SetDrawer", false);
                    SystemCommands.RestoreWindow(Entries().Single());
                    for (int i = 0; i < 70 && sink.WindowEvents.Count < 2; i++) await Task.Delay(30);
                    JsonElement activate = sink.WindowEvents.Last();
                    Check(activate.GetProperty("type").GetString() == "window.activate" &&
                        activate.GetProperty("target").GetString() == reply.GetProperty("windows")[0].GetProperty("id").GetString(),
                        "通过本次插件发送当前窗口标识");
                    bool CanControl() => (bool)window.GetType().GetProperty("AllowInput", Access)!.GetValue(window)!;
                    Check(!CanControl(), "切换确认期间暂缓输入");
                    Invoke(window, receive, JsonSerializer.SerializeToElement(new
                    {
                        type = "operation.error", id = activate.GetProperty("id").GetString(), error = "window_focus",
                        data = direct ? "rejected" : null
                    }));
                    await Dispatcher.Yield(DispatcherPriority.ApplicationIdle);
                    Popup hint = (Popup)Get(window, "fusionPopup");
                    Check(hint.IsOpen && !hint.IsHitTestVisible && !hint.Focusable && CanControl() &&
                        (hint.Child as Border)?.Child is TextBlock text && text.Text.Contains(direct ? "Windows 未允许" : "宿主未将"),
                        "控制中心收起时前台失败有提示且不拦截输入");
                    Field(window, "fusionNoticeUntil").SetValue(window, Environment.TickCount64 - 1);
                    Invoke(window, "TickFusion");
                    Check(!hint.IsOpen && hint.PlacementTarget == null, "超时移除提示浮层并解除与播放器的关联");
                }
                if (direct)
                {
                    autoHide.IsChecked = true;
                    autoHide.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
                    Check(autoHide.IsChecked == true && ((TextBlock)Get(window,"RemoteTaskbarNotice")).Text.Contains("请求"),
                        "自动隐藏单独显示确认进度");
                    Action<Exception> failed = (Action<Exception>)transport.GetType().GetProperty("Failed", Access)!.GetValue(transport)!;
                    failed(new IOException());
                    await Dispatcher.Yield(DispatcherPriority.ApplicationIdle);
                    Check(Offered() && !toggle.IsEnabled && notice.Text.Contains("辅助插件") && Entries().Length == 0, "辅助插件失效回收入口并保留原因");
                }
                else
                {
                    ((CheckBox)Get(window, "InputToggle")).IsChecked = false;
                    Check(!toggle.IsEnabled && toggle.IsChecked == false && Entries().Length == 0 &&
                        sink.WindowEvents.Last().GetProperty("type").GetString() == "window.release", "用户关闭控制后释放清单");
                    ((CheckBox)Get(window, "InputToggle")).IsChecked = true;
                }
                Invoke(window, receive, reply);
                Check(Entries().Length == 0, "停用后迟到的回复不重建入口");
                Check(autoHide.IsChecked == false && taskbarPanel.Visibility == Visibility.Collapsed,
                    "切离或辅助插件断开时清空自动隐藏选项");
            }
            finally
            {
                Field(window, "playback").SetValue(window, null);
                Field(window, "sessionReady").SetValue(window, false);
                await (Task)Invoke(window, "DisconnectAsync", "已断开连接", false)!;
            }
            Check(!Offered() && Entries().Length == 0, "融合状态不跨连接保留");
        }
        Console.WriteLine("WPF 融合入口与两种会话路由检查通过");
    }
}
