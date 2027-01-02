using System.IO;
using System.Reflection;
using System.Text.Json;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Media;
using VirtualDesktopClient;

// 在空白的 Windows 测试用户或隔离 Wine 前缀中运行。只让真实 XAML 处理能力消息，
// 默认不连接目录、宿主和媒体。可选的扫码检查仅访问临时回环 Relay，隔离指针检查仅操作本窗口。
internal static partial class WindowSmoke
{
    private const BindingFlags Access = BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic;
    private static readonly Assembly Client = typeof(NativeVideoWindow).Assembly;
    private static int checks;
    private static object New(string name, params object[] args) =>
        Activator.CreateInstance(Client.GetType("VirtualDesktopClient." + name, true)!, Access, null, args, null)!;
    private static FieldInfo Field(object owner, string name) => owner.GetType().GetField(name, Access)
        ?? throw new MissingFieldException(name);
    private static object Get(object owner, string name) => Field(owner, name).GetValue(owner)!;
    private static object? Invoke(object owner, string name, params object[] args) =>
        (owner.GetType().GetMethod(name, Access) ?? throw new MissingMethodException(name)).Invoke(owner, args);
    private static void Check(bool condition, string label)
    {
        if (!condition) throw new InvalidOperationException(label);
        checks++;
    }

    [STAThread]
    private static int Main()
    {
        Console.OutputEncoding = new System.Text.UTF8Encoding(false);
        string state = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AASC", "VDClient");
        if (Environment.GetEnvironmentVariable("VD_ISOLATED_DESKTOP_TEST") != "1" || Directory.Exists(state))
        {
            Console.Error.WriteLine("请在独立的空白测试用户中设置 VD_ISOLATED_DESKTOP_TEST=1 后运行");
            return 2;
        }
        string? fixtureFont = Environment.GetEnvironmentVariable("VD_WINDOWS_TEST_FONT");
        if (!string.IsNullOrEmpty(fixtureFont))
            RenderOptions.ProcessRenderMode = System.Windows.Interop.RenderMode.SoftwareOnly;
        Application app = new() { ShutdownMode = ShutdownMode.OnExplicitShutdown };
        app.Startup += async (_, _) =>
        {
            try
            {
                NativeVideoWindow window = new("127.0.0.1", 38960, "fixture") { Width = 1160, Height = 740 };
                if (!string.IsNullOrEmpty(fixtureFont))
                {
                    // 确认码和转发指纹框在 XAML 中单独指定 Windows 字体，不能继承窗口字体。
                    // 隔离 Wine 可能缺少 Consolas，在首次测量前为这两个控件也使用指定的测试字体。
                    window.FontFamily = new FontFamily(fixtureFont);
                    ((TextBlock)Get(window, "PublicJoinCodeText")).FontFamily = window.FontFamily;
                    ((TextBox)Get(window, "LanControllerPin")).FontFamily = window.FontFamily;
                }
                if (Environment.GetEnvironmentVariable("VD_SKIP_WINDOW_SHOW") != "1") window.Show();
                Console.WriteLine(window.IsVisible ? "WPF window visible" : "WPF controls only");
                if(Environment.GetEnvironmentVariable("VD_NATIVE_WINDOW_DIR") is {Length:>0} folder)
                    await TestNativeAsync(window,folder,state);
                else
                {
                    await CheckJoinWindowAsync(window);
                    await TestAsync(window);
                    await CheckFusionUiAsync(window);
                }
                // 主窗口首次 Closing 会取消本次关闭，先异步释放连接再从调度器重新关闭。
                // 等真实 Closed 后才结束应用，避免跳过最后一次清理或在关闭期间提前打印通过。
                TaskCompletionSource closed = new(TaskCreationOptions.RunContinuationsAsynchronously);
                window.Closed += (_, _) => closed.TrySetResult();
                window.Close();
                await closed.Task.WaitAsync(TimeSpan.FromSeconds(12));
                Console.WriteLine($"WPF 统一入口与插件窗口检查通过 {checks}");
                app.Shutdown(0);
            }
            catch (Exception error)
            {
                Console.Error.WriteLine(error.GetBaseException());
                app.Shutdown(1);
            }
        };
        return app.Run();
    }

    private static IEnumerable<Button> Buttons(DependencyObject element)
    {
        if (element is Button button) yield return button;
        foreach (object child in LogicalTreeHelper.GetChildren(element))
            if (child is DependencyObject item)
                foreach (Button candidate in Buttons(item)) yield return candidate;
    }

    private static async Task TestAsync(NativeVideoWindow window)
    {
        T Widget<T>(string name) where T : FrameworkElement => (T)Get(window, name);
        FrameworkElement Control(string name) => Widget<FrameworkElement>(name);
        object pages = Get(window, "pages");
        Type page = pages.GetType().GetProperty("Current", Access)!.PropertyType;
        void Select(string name) => Invoke(window, "SelectPage", Enum.Parse(page, name));
        bool Visible(string name) => Control(name).Visibility == Visibility.Visible;
        string[] modes = Widget<ComboBox>("ConnectionMode").Items.Cast<ComboBoxItem>()
            .Select(item => (string)item.Content).ToArray();
        Check(modes.SequenceEqual(new[] { "插件连接", "原协议直连", "原协议 UDP 聚合" }), "入口清单与顺序");
        Select("Forward");
        Check(Visible("LanForwardConnect") && (string)Widget<Button>("LanForwardConnect").Content == "连接局域网转发",
            "LAN 只提供获授权的转发");
        string pin = new('1', 64);
        string fixture = JsonSerializer.Serialize(new[] { new { Id = pin, Name = "测试主机", Role = "host", Online = true,
            ReverseOnline = true, Gateway = new { Name = "gateway.local", Port = 38961, Fingerprint = pin } } });
        FieldInfo hosts = Field(window, "publicHosts");
        hosts.SetValue(window, JsonSerializer.Deserialize(fixture, hosts.FieldType));
        Select("Devices");
        Check(!Enum.GetNames(page).Contains("Public") && Visible("HomePanel"), "设备入口已合并");
        // 通过实际 XAML 检查两条消息，不只比较字符串。绑定变化不能依赖重新进入页面。
        TextBlock mainStatus = Widget<TextBlock>("Status");
        TextBlock publicNotice = Widget<TextBlock>("PublicRelayStatus");
        void CheckNotices(bool secondary, string label)
        {
            window.UpdateLayout();
            Check(Visible("Status") && Visible("PublicRelayStatus")==secondary &&
                (!window.IsVisible || (mainStatus.IsVisible && publicNotice.IsVisible==secondary &&
                    (secondary ? publicNotice.ActualHeight>0 : publicNotice.RenderSize.Height==0))),label);
        }
        publicNotice.Text = "  ";
        CheckNotices(false,"空白公网提示不占设备页高度");
        mainStatus.Text = "SteamDeck · 正在连接";
        publicNotice.Text = " SteamDeck · 正在连接 ";
        CheckNotices(false,"连接进度相同只保留一行");
        publicNotice.Text = "扫码加入失败，请重试";
        CheckNotices(true,"独立扫码错误保留在第二行");
        mainStatus.Text = publicNotice.Text;
        CheckNotices(false,"通用状态变化时立即折叠重复错误");
        mainStatus.Text = "连接失败 · SteamDeck";
        CheckNotices(true,"独立错误仍然可见");
        Select("Forward");
        window.UpdateLayout();
        Check(!Visible("Status") && !Visible("PublicRelayStatus"),"离开设备页隐藏两行");
        Select("Devices");
        CheckNotices(true,"返回设备页重新判断独立错误");
        publicNotice.Text = "";
        Invoke(window, "RenderPublicHosts");
        ListBox list = Widget<ListBox>("PublicHostsList");
        Check(list.Items.Count == 1, "公网设备卡片");
        string[] actions = Buttons((DependencyObject)list.Items[0]).Select(AutomationProperties.GetAutomationId).ToArray();
        Check(actions.Where(id => !string.IsNullOrEmpty(id)).Order()
            .SequenceEqual(new[] { "publicConnectHost", "publicOfficeHost", "publicForwardOnly", "publicRemoveHost", "confirmLocal" }.Order()), "公网设备操作清单");
        var office = Buttons((DependencyObject)list.Items[0]).Single(b => AutomationProperties.GetAutomationId(b) == "publicOfficeHost");
        Check(office.IsEnabled && office.Content as string == "办公连接", "公网就绪电脑可一键办公");
        Check(Widget<TextBox>("PublicStreamerAccountBox").Text.Length==0, "办公按钮不要求原厂账号");

        // 以真实插件会话接收权限变化，避免把界面是否可用硬编码到来源页。
        // 两轮共用同一个隔离用户。首轮最后一次明确选了均衡，重连后必须保留这一选择。
        foreach ((string origin, string expectedTier, string expectedLabel) in new[] {
            ("Devices", "economy", "极致省流"), ("Forward", "balanced", "均衡办公")
        })
        {
            Select(origin);
            Select("Workspace");
            object viewer = New("Sessions.PluginRemoteSession");
            Field(window, "session").SetValue(window, viewer);
            object client = Get(viewer, "client");
            void Notify(bool input)
            {
                JsonElement caps = JsonSerializer.SerializeToElement(new
                {
                    type = "session.ready", protocol = 2, input, textInput = input, video = true,
                    webrtc = true, audio = true, access = input ? new[] { "media", "input", "apps" } : new[] { "media" }
                });
                client.GetType().GetProperty("Capabilities", Access)!.SetValue(client, caps);
                Invoke(window, "OnMessage", caps);
                window.UpdateLayout();
            }
            Notify(false);
            Check(!Control("InputToggle").IsEnabled && !Control("GamepadTools").IsEnabled, "只读禁止输入");
            Check(Control("AudioEnabled").IsEnabled && Control("VideoStartButton").IsEnabled, "只读可用音视频");
            Notify(true);
            Check(Visible("FusionPanel") && !Control("FusionToggle").IsEnabled && Widget<TextBlock>("FusionNotice").Text.Contains("宿主未提供"), "旧插件保持入口可见并解释缺少窗口能力");
            Check(Control("InputToggle").IsEnabled && Control("GamepadTools").IsEnabled, "插件获授权后允许输入");
            Check(Visible("EncodingSource") && Visible("NativeEncoderFields") && Widget<ComboBox>("TransportChoice").Items.Count == 4,
                "可用的插件编码与传输选择");
            var transport = Widget<ComboBox>("TransportChoice");
            var tier = Widget<ComboBox>("OfficeChoice");
            int before = transport.SelectedIndex;
            transport.SelectedIndex = 3;
            window.UpdateLayout();
            Check(Visible("OfficeSettings") && !Visible("HostVideoSettings") && tier.Items.Count == 3,
                "三档办公画质与编码面板互斥");
            Check(tier.SelectedItem as string == expectedLabel && (string)Get(window,"requestedOfficeTier") == expectedTier,
                origin + " 进入办公应选中" + expectedLabel);
            Check(Widget<TextBlock>("OfficeHint").Text.Contains("更新"), "不支持办公的旧插件显示更新提示");
            foreach (int index in new[]{0,2,1}) {
                tier.SelectedIndex = index;
                string chosen = new[] { "economy", "balanced", "lossless" }[index];
                Check((string)Get(window,"requestedOfficeTier") == chosen, "办公画质切换 " + chosen);
                using JsonDocument saved = JsonDocument.Parse(File.ReadAllBytes((string)Get(window, "preferences")));
                Check(saved.RootElement.GetProperty("OfficeTier").GetString() == chosen, "保存办公画质 " + chosen);
            }
            transport.SelectedIndex = before;
            window.UpdateLayout();
            Check(!Visible("OfficeSettings") && Visible("HostVideoSettings") && Visible("EncodingSource"), "切回传统视频可恢复原编码面板");
            if (origin == "Devices" && Environment.GetEnvironmentVariable("VD_ISOLATED_POINTER_TEST") == "1")
                await CheckPointerAsync(window, client);
            Notify(false);
            Check(!Control("InputToggle").IsEnabled && !(bool)Get(window, "inputEnabled"), "撤权即时停止输入");
            if (origin=="Devices") Invoke(window,"ShowPublicTarget","SteamDeck","公网已连接");
            await (Task)Invoke(window, "DisconnectAsync", "已断开连接", false)!;
            Check(Visible(origin == "Devices" ? "HomePanel" : "ForwardPanel") && !Visible("WorkspacePanel"), "断开返回 " + origin);
            Check(!Control("VideoStartButton").IsEnabled && !Control("AudioEnabled").IsEnabled, "断开后禁用媒体操作");
            if (origin=="Devices")
            {
                Check(mainStatus.Text=="已断开连接 · SteamDeck" && publicNotice.Text.Length==0,
                    "公网断开只更新通用状态，设备名称保留一次");
                CheckNotices(false,"断开 SteamDeck 只显示一行");
                mainStatus.Text = "正在连接原协议…";
                CheckNotices(false,"再次连接不显示上次断开副本");
                publicNotice.Text = "正在检查更新…";
                CheckNotices(true,"更新进度和连接状态可以并存");
            }
        }
    }
}
