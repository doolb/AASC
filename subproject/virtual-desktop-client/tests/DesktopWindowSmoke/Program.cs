using System.IO;
using System.Reflection;
using System.Text.Json;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Media;
using VirtualDesktopClient;

// 在空白的 Windows 测试用户或隔离 Wine 前缀中运行。只让真实 XAML 处理能力消息，
// 不连接目录、宿主和媒体。只有额外启用的隔离指针检查会在本窗口内操作系统鼠标。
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
                if (!string.IsNullOrEmpty(fixtureFont)) window.FontFamily = new FontFamily(fixtureFont);
                if (Environment.GetEnvironmentVariable("VD_SKIP_WINDOW_SHOW") != "1") window.Show();
                Console.WriteLine(window.IsVisible ? "WPF window visible" : "WPF controls only");
                await TestAsync(window);
                window.Close();
                Console.WriteLine($"WPF 独立桌面实际窗口检查通过 {checks}");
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
        Select("Forward");
        Check(Buttons(window).Any(button => AutomationProperties.GetAutomationId(button) == "lanStandaloneDesktop"), "LAN 卡片入口");
        string pin = new('1', 64);
        string fixture = JsonSerializer.Serialize(new[] { new { Id = pin, Name = "测试主机", Role = "host", Online = true,
            ReverseOnline = true, Gateway = new { Name = "gateway.local", Port = 38961, Fingerprint = pin } } });
        FieldInfo hosts = Field(window, "publicHosts");
        hosts.SetValue(window, JsonSerializer.Deserialize(fixture, hosts.FieldType));
        Select("Public");
        Invoke(window, "RenderPublicHosts");
        ListBox list = Widget<ListBox>("PublicHostsList");
        Check(list.Items.Count == 1, "公网设备卡片");
        string[] actions = Buttons((DependencyObject)list.Items[0]).Select(AutomationProperties.GetAutomationId).ToArray();
        foreach (string action in new[] { "publicConnectHost", "publicStandaloneDesktop", "publicForwardOnly" })
            Check(actions.Contains(action), "公网入口 " + action);

        object store = New("Shared.RelayAccountStore", Path.Combine(Path.GetTempPath(), "unused-vd-identity"));
        object settings = New("Shared.TunnelSettings", new Uri("wss://127.0.0.1:38961/original"), pin, null!, "", "", "", false);
        object request = New("Shared.ForwardOnlyRequest", settings, store, pin, false);
        object path = New("Shared.DesktopRoutePlan", request, "测试主机", Enum.Parse(Client.GetType("VirtualDesktopClient.Shared.DesktopPath", true)!, "Automatic"));
        foreach (string origin in new[] { "Public", "Forward" })
        {
            Select(origin);
            Select("Workspace");
            object viewer = New("Sessions.PluginRemoteSession", path, false);
            Field(window, "session").SetValue(window, viewer);
            object client = Get(viewer, "client");
            void Notify(bool input, bool display, bool realtime)
            {
                JsonElement caps = JsonSerializer.SerializeToElement(new
                {
                    type = "session.ready", protocol = 2, desktop = true, input, textInput = input, video = true,
                    webrtc = realtime, monitor = 0, access = display ? new[] { "media", "input", "display" } : new[] { "media" },
                    screens = new[] { new { index = 0, width = 1920, height = 1080, primary = true },
                        new { index = 1, width = 1024, height = 768, primary = false } }
                });
                client.GetType().GetProperty("Capabilities", Access)!.SetValue(client, caps);
                Invoke(window, "OnMessage", caps);
                window.UpdateLayout();
            }
            Notify(false, false, false);
            Check(!Control("InputToggle").IsEnabled && !Visible("desktopPanel") && !Control("TransportChoice").IsEnabled, "只读与旧传输");
            Check(!Visible("EncodingSource") && !Visible("NativeEncoderFields") && !Visible("TunnelRoute"), "独立桌面隐藏不支持的选项");
            Notify(true, true, true);
            Check(Control("InputToggle").IsEnabled && Visible("desktopPanel") && Control("TransportChoice").IsEnabled, "授权与实时媒体");
            if (origin == "Public" && Environment.GetEnvironmentVariable("VD_ISOLATED_POINTER_TEST") == "1")
                await CheckPointerAsync(window, client);
            ComboBox screens = Widget<ComboBox>("desktopPicker");
            Check(screens.Items.Count == 2 && screens.SelectedIndex == 0, "显示器列表");
            Invoke(window, "OnMessage", JsonSerializer.SerializeToElement(new
            {
                type = "config.current", scope = "desktop.monitor", data = "{\"monitor\":1}"
            }));
            Check(screens.SelectedIndex == 1, "切屏广播");
            await (Task)Invoke(window, "DisconnectAsync", "已断开连接", false)!;
            Check(Visible(origin == "Public" ? "PublicRelayPanel" : "ForwardPanel") && !Visible("WorkspacePanel"), "断开返回 " + origin);
            Check(!Visible("desktopPanel") && Visible("EncodingSource") && Visible("NativeEncoderFields"), "恢复旧插件控件");
        }
    }
}
