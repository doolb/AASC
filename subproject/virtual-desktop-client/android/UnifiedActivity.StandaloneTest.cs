#if VD_TEST_PROFILE
using System.Net;
using System.Reflection;
using Android.Content.PM;
using Android.Views;
using Android.Widget;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

public sealed partial class UnifiedActivity
{
    // 只有构建验收 APK 时显式指定的单台私网宿主才能参与。ADB 只传递一次性开始和放行标志，
    // 不传地址、命令、会话凭据或私钥。测试复用实际控件和客户端握手，不能绕过网关认证。
    private async Task ProbeStandaloneAsync()
    {
        string fixture = typeof(UnifiedActivity).Assembly.GetCustomAttributes<AssemblyMetadataAttribute>()
            .Single(a => a.Key == "VD.DesktopFixture").Value ?? "";
        string[] values = fixture.Split('|');
        RequireTest(values.Length == 3 && IPAddress.TryParse(values[0], out IPAddress? address) &&
            address.ToString() == values[0] && address.GetAddressBytes() is
                [10, _, _, _] or [172, >= 16 and <= 31, _, _] or [192, 168, _, _] &&
            ushort.TryParse(values[1], out ushort port) && port >= 1024 &&
            values[2].Length == 64 && values[2].All(char.IsAsciiHexDigit));
        const string mark = "vd-desktop-";
        string root = FilesDir!.AbsolutePath;
        string pin = System.IO.Path.Combine(root, mark + "pin");
        string go = System.IO.Path.Combine(root, mark + "go");
        RequireTest(!File.Exists(pin) && !File.Exists(go));
        ScreenOrientation original = RequestedOrientation;
        idleTest = waitingFocus = true;
        try
        {
            await WaitForTest(() => foreground && HasWindowFocus && home.IsShown, 15000);
            waitingFocus = false;
            RequireTest(home.Display?.DisplayId == 0 && session == null && !forwardPage.Active);
            RequestedOrientation = ScreenOrientation.Portrait;
            await WaitForTest(() => home.Width > 0 && home.Height > home.Width);
            CardPress(navigation, "转发");
            await WaitForTest(() => pages.Current == ClientPage.Forward && forwardPage.View.IsShown);
            EditText Field(string hint) => CardViews<EditText>(forwardPage.View).Single(e => e.Hint == hint);
            Field("宿主私网 IP").Text = values[0];
            Field("网关端口").Text = values[1];
            Field("宿主网关 SHA-256 指纹（vd-server status）").Text = values[2];
            string fingerprint = ForwardOnlyRequest.OfflineFingerprint(new(System.IO.Path.Combine(root, "lan-forward-identity")));
            RequireTest(fingerprint.Length == 64 && fingerprint.All(char.IsAsciiHexDigit));
            await File.WriteAllTextAsync(pin, fingerprint);
            Record("desktop pin ready");
            await WaitForTest(() => File.Exists(go), 120000);
            File.Delete(go);
            CheckIdle();
            long start = Environment.TickCount64;
            CardPress(forwardPage.View, "独立桌面");
            await WaitForTest(() => session?.Ready == true && workspace.IsShown, 45000);
            PluginSessionClient current = session!;
            RequireTest(current.DesktopTunnel is { PortForwardSupported: false } &&
                !CanControl && !viewOnly.Enabled && !hostInput && !clipboardSupported &&
                ClientUi.Capability(current.Capabilities, "video") && !ClientUi.Capability(current.Capabilities, "audio"));
            Record("desktop read-only");
            await WaitForTest(() => pluginPlayback?.Rendered.Total > 0, 30000);
            Record($"desktop first ms={Environment.TickCount64 - start} transport={desktopTransport.SelectedItemPosition}");
            await WaitForTest(() => pluginPlayback?.Submitted >= 8);
            ShowPluginTools(true);
            await ProbeSessionPaneAsync();
            long after = pluginPlayback!.Rendered.Total;
            await WaitForTest(() => pluginPlayback?.Rendered.Total > after + 2, 20000);
            RequireTest(session == current && !CanControl && pages.Current == ClientPage.Workspace);
            Record($"desktop active submitted={pluginPlayback!.Submitted} rendered={pluginPlayback.Rendered.Total}");
            RequireTest(disconnect.Enabled && disconnect.PerformClick());
            await WaitForTest(() => session == null && !disconnecting && pages.Current == ClientPage.Forward &&
                forwardPage.View.IsShown && !workspace.IsShown, 15000);
            RequireTest(!forwardPage.Active && pluginPlayback == null && CardAction(forwardPage.View, "独立桌面").Enabled);
            Record("desktop returned");
        }
        finally
        {
            if (!IsDestroyed) RequestedOrientation = original;
            File.Delete(go);
            File.Delete(pin);
        }
    }
}
#endif
