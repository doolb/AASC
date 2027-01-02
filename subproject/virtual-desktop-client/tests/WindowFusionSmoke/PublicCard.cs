using System.IO;
using System.Reflection;
using System.Text.Json;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using VirtualDesktopClient;
using VirtualDesktopClient.Media;
using VirtualDesktopClient.Sessions;
using VirtualDesktopClient.Shared;

internal static partial class FusionSmoke
{
    // 用独立目录做真实的目录查询和按钮点击。反射仅读取状态和关闭测试时的剪贴板同步，
    // 不绕过目标、权限或握手校验，不连接用户账号，不同步当前桌面的剪贴板。
    private static async Task TestPublicCardAsync(string directory, bool fusion)
    {
        using JsonDocument doc = JsonDocument.Parse(File.ReadAllBytes(Path.Combine(directory, "office-client.json")));
        string Value(string key) => doc.RootElement.GetProperty(key).GetString()!;
        string root = Directory.CreateDirectory(Path.Combine(directory, Guid.NewGuid().ToString("N"))).FullName;
        string Local(string file) => Path.Combine(root, file);
        var store = new RelayAccountStore(root);
        NativeVideoWindow? window = null;
        FieldInfo Field(string key) => typeof(NativeVideoWindow).GetField(key,
            BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic) ?? throw new MissingFieldException(key);
        T Read<T>(string key) => (T)Field(key).GetValue(window)!;
        static void Click(Button button) => button.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
        static IEnumerable<Button> Buttons(DependencyObject node)
        {
            if (node is Button found) yield return found;
            foreach (object child in LogicalTreeHelper.GetChildren(node))
                if (child is DependencyObject nested)
                    foreach (var button in Buttons(nested)) yield return button;
        }
        try
        {
            File.Copy(Path.Combine(directory, "gui.pfx"), store.CertificatePath);
            File.Copy(Path.Combine(directory, "password"), Local("device.pwd"));
            var (cert, id) = store.EnsureCertificate();
            using (cert)
            using (var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(15)))
            {
                var account = await RelayDirectoryClient.GetAccountProfileAsync(new Uri(Value("relay")), Value("pin"), cert, timeout.Token);
                var profile = new RelayAccountProfile(1, Value("relay"), Value("pin"), Value("stun"),
                    account.Account ?? throw new InvalidDataException("隔离设备未绑定"), id, "WPF",
                    new Dictionary<string, string> { [Value("host")] = Value("gatewayPin") });
                File.WriteAllBytes(Local("profile.json"), JsonSerializer.SerializeToUtf8Bytes(profile));
            }
            window = new NativeVideoWindow("127.0.0.1", 38960, "fixture", false, null, null, root)
                { Width = 980, Height = 655 };
            Field("syncClipboard").SetValue(window, false);
            window.Show();
            Check(Read<ScrollViewer>("HomePanel").IsVisible,"统一设备页首屏可见");
            var list = Read<ListBox>("PublicHostsList");
            await Until(() => !Read<bool>("publicRelayBusy"), "公网目录查询完成", 17000);
            var target = list.Items.OfType<ListBoxItem>().Single(item => item.Tag is RelayDevice device &&
                device.Id == Value("host") && device.Gateway?.Fingerprint == Value("gatewayPin"));
            Button office = Buttons(target).Single(button => AutomationProperties.GetAutomationId(button) == "publicOfficeHost");
            Check(office.IsEnabled && Read<TextBox>("PublicStreamerAccountBox").Text.Length == 0, "公网办公入口无需填写原协议账号");
            Click(office);
            await Until(() => !Read<bool>("publicRelayBusy"), "公网办公完成协商", 68000);
            Check(Read<PluginRemoteSession?>("session") is { IsPublicOffice:true, ControlPath:"QUIC" } current &&
                !current.ActiveRoute.Contains("TURN") && Read<ClientNavigation>("pages").Current == ClientPage.Workspace,
                "点击后进入直连工作台");
            await Until(() => Read<NativePlayback?>("playback") is { IsOffice:true, Frames: > 0, OfficeTier:"economy" }
                && Read<long>("audioBytes") > 0, "默认极致省流自动收到画面和声音", 12000);
            NativePlayback playback = Read<NativePlayback>("playback");
            if (Environment.GetEnvironmentVariable("VD_ISOLATED_TASKBAR_TEST") is "1" or "denied")
                await ExerciseWindowsTaskbarAsync(window);
            Console.WriteLine($"QUIC WPF {playback.Width}x{playback.Height} frames={playback.Frames} audio={Read<long>("audioBytes")}");
            bool verifyLinks = Environment.GetEnvironmentVariable("VD_TEST_UNIFIED_ADDRESS") != null;
            if (fusion || verifyLinks)
            {
                JsonElement ready = Read<PluginRemoteSession>("session").Capabilities;
                Check(ClientUi.Permitted(ready, "apps") && ClientUi.Capability(ready, "windowSwitch") &&
                    Read<bool>("fusionAvailable"), "授权包含 apps，实际会话可切换应用");
            }
            var officeSession = Read<PluginRemoteSession>("session");
            bool rfx = officeSession.SupportsOfficeRfx;
            bool yuv = officeSession.SupportsOfficeYuv;
            string? expectedFirst = rfx ? "Clear+RFX" : yuv ? "4:2:0" : null;
            Check(playback.OfficeSampling == expectedFirst, "首屏实收格式 " + (playback.OfficeSampling ?? "兼容格式"));
            if (Environment.GetEnvironmentVariable("VD_TEST_EXPECT_YUV") == "1")
                Check(yuv || rfx, "测试宿主已声明办公扩展能力");
            if (fusion || yuv || rfx)
            {
                if (fusion) await ExerciseFusionAsync(window, playback, true);
                foreach (string tier in new[] { "balanced", "lossless" })
                {
                    Click(Read<Button>("VideoStopButton"));
                    await Until(() => Read<NativePlayback?>("playback") == null && Read<Button>("VideoStartButton").IsEnabled,
                        "只停止办公画面，授权连接保持");
                    Read<ComboBox>("OfficeChoice").SelectedIndex = VideoTransport.TierIndex(tier);
                    Click(Read<Button>("VideoStartButton"));
                    await Until(() => Read<NativePlayback?>("playback") is { Frames: > 0 } p && p.OfficeTier == tier,
                        "同一公网连接收到新档位画面 " + tier, 12000);
                    NativePlayback active = Read<NativePlayback>("playback");
                    string? sampling = rfx ? (tier == "lossless" ? "Clear+RFX 无损" : "Clear+RFX")
                        : yuv ? (tier == "balanced" ? "4:2:2" : "4:4:4") : null;
                    Check(active.OfficeSampling == sampling, "重选实收格式 " + (sampling ?? "兼容格式"));
                    if (fusion) await ExerciseFusionAsync(window, active, true);
                }
            }
            ComboBox transport = Read<ComboBox>("TransportChoice");
            Check(!transport.IsEnabled && transport.SelectedIndex == 3, "会话期间锁定办公传输");
            Read<ComboBox>("OfficeChoice").SelectedIndex = 1;
            using var saved = JsonDocument.Parse(File.ReadAllBytes(Local("device.json")));
            Check(saved.RootElement.GetProperty("Address").GetString() == "" &&
                saved.RootElement.GetProperty("OfficeTier").GetString() == "balanced", "首次使用只保存办公画质");
            Click(Read<Button>("DisconnectButton"));
            await Until(() => !Read<bool>("disconnecting") && Read<ClientNavigation>("pages").Current == ClientPage.Devices,
                "断开回到统一设备页", 12000);
            window.UpdateLayout();
            TextBlock mainStatus = Read<TextBlock>("Status"), notice = Read<TextBlock>("PublicRelayStatus");
            Check(mainStatus.IsVisible && mainStatus.Text=="已断开连接 · "+((RelayDevice)target.Tag).Name &&
                !notice.IsVisible && notice.Visibility==Visibility.Collapsed && notice.Text.Length==0,
                "真实公网办公断开只显示一行带设备名的状态，旧目录进度已清除");
            Check(transport.IsEnabled && transport.SelectedIndex == 0, "断开后恢复本地传输偏好");
            // 只在显式指定插件地址的隔离主机上检查。重新从磁盘读回，避免仅验证界面的临时提示。
            if (Environment.GetEnvironmentVariable("VD_TEST_EXPECT_LAN_HINT") is { Length: > 0 } expected)
            {
                var links = new DeviceLinks(Local("device-links.json"));
                links.Load();
                DeviceLink? suggestion = links.Find(DeviceLinks.Scope(store.LoadProfile()!), Value("host"));
                Check(suggestion is { Confirmed: false } && suggestion.Endpoint.Display == expected,
                    "公网协商的本地地址已按身份保存，等待用户确认");
            }
            if (verifyLinks) await TestLocalLinkAsync(window, list, Value("host"), root);
        }
        finally
        {
            window?.Close();
            if (window != null) await Until(() => !window.IsVisible, "办公窗口正常关闭", 12000);
            foreach (string name in new[] { "device.pfx", "device.pwd", "device.json", "windows.json", "profile.json",
                "devices.json", "device-links.json", "port-forwards.json", "enhancement.json", "inwindow-enhancement.json" })
                File.Delete(Local(name));
            if (!Directory.EnumerateFileSystemEntries(root).Any()) Directory.Delete(root);
        }
    }
}
