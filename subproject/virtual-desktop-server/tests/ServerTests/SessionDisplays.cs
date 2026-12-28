using System.Security.Cryptography.X509Certificates;
using VirtualDesktop.Server.Config;
using VirtualDesktop.Server.Desktop;
using VirtualDesktop.Server.Gateway;
using VirtualDesktop.Server.Platform;
using VirtualDesktopClient.Shared;

namespace ServerTests;

internal static partial class Suite
{
    private static async Task SessionDisplaysAsync(string root, CancellationToken cancel)
    {
        Reject(() => new DesktopOptions { VirtualOutput = "HDMI-1" }.Validate(), "禁止使用实体输出名");
        Reject(() => new DesktopOptions { VirtualOutput = "--output" }.Validate(), "禁止把参数当输出名");
        new DesktopOptions { VirtualOutput = "DUMMY1" }.Validate();
        using PrivateDirectory dir = new(Path.Combine(root, "display-temporary"), true);
        int port = FreeTcpPort();
        await Setup.ConfigureAsync(dir, new(["setup", "--lan-address", Lan.ToString(), "--lan-port", port.ToString(),
            "--desktop", "true", "--session-display", "true", "--audio", "false", "--fps", "10",
            "--desktop-scopes", "media,input,display"]), cancel);
        using X509Certificate2 gateway = new Identities(dir).Gateway("gateway.local");
        ForwardOnlyRequest request = ForwardOnlyRequest.Lan(Lan.ToString(), port.ToString(), Identities.Fingerprint(gateway),
            new(Path.Combine(root, "temporary-controller")), new(Path.Combine(root, "empty")), false, "");
        ServerConfig config = ServerConfig.Load(dir);
        (config with { Desktop = config.Desktop with { AllowedControllerPins = [request.ControllerId] } }).Save(dir);
        using CancellationTokenSource running = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        DesktopHost host = new(dir, config.Desktop);
        Task service = ForwardGatewayHost.RunAsync(dir, running.Token, host);
        try
        {
            if (service.IsCompleted) await service;
            DesktopProbe probe = new();
            await using (LegacyDesktopClient session = probe.Session)
            {
                DesktopDisplays screens = new();
                SessionDisplayClient display = new(session.SendAsync, () => { });
                session.Message += message =>
                {
                    string? type = message.GetProperty("type").GetString();
                    if (type == "session.ready") display.Bind(ClientUi.Capability(message, "sessionDisplay"));
                    if (type is "session.ready" or "desktop.displays") screens.Bind(message);
                    else if (!display.Receive(message)) screens.Receive(message);
                };
                await session.ConnectDesktopAsync(request, cancel);
                Check(display.Supported && await display.ExecuteAsync("status") && display.CanAdd, "临时显示器状态 " + display.Note);
                Check(await display.ExecuteAsync("add", 800, 600), "创建临时屏 " + display.Note);
                Check(DesktopScreen.List() is [{ Left: 0, Width: 800 }, { Left: 800, Width: 800 }] &&
                    display.Active && screens.CanSelect && screens.Labels.Length == 2, "副屏列表刷新");
                await using (LegacyDesktopClient other = new())
                {
                    bool rejected = false;
                    try { await other.ConnectDesktopAsync(request, cancel); }
                    catch (IOException ex) when (ex.Message.Contains("临时副屏")) { rejected = true; }
                    Check(rejected, "其他连接不能加入临时屏会话");
                }
                await session.SendAsync(new { type = "monitor.session.end", id = "other-target", target = "unowned" });
                await probe.ExpectAsync("operation.error", "other-target", cancel);
                Check(await display.ExecuteAsync("mode", 640, 480), "设置临时屏分辨率 " + display.Note);
                await screens.ChangeAsync(1, session.SendAsync);
                Check(screens.Selected == 1 && dir.TryRead("desktop-settings.json") == null, "临时屏序号不落盘");
                await session.SendAsync(new { type = "video.start", id = "temporary-video" });
                await probe.ExpectAsync("video.ready", "temporary-video", cancel);
                Check(await probe.First.Task.WaitAsync(TimeSpan.FromSeconds(5), cancel) is { Width: 640, Height: 480 }, "临时屏采集分辨率");
                await session.SendAsync(new { type = "input.send", kind = "MouseMove", x = .5, y = .5, id = "temp-cursor" });
                await probe.ExpectAsync("input.accepted", "temp-cursor", cancel);
                (int x, int y, _) = Pointer();
                Check(x == 1120 && y == 240, $"副屏鼠标视口 ({x},{y})");
                await session.SendAsync(new { type = "monitor.session.end", id = "reject-busy", target = display.Target });
                await probe.ExpectAsync("operation.error", "reject-busy", cancel);
                await session.StopMediaAsync();
                Check(await display.ExecuteAsync("end") && !display.Active && !screens.CanSelect &&
                    DesktopScreen.List() is [{Width: 800, Height: 600}], "主动结束恢复原屏 " + display.Note);
                Check(await display.ExecuteAsync("add", 960, 720), "二次添加副屏 " + display.Note);
                Check(DesktopScreen.List() is [_, { Width: 960, Height: 720 }], "扩展纵向画布");
            }
            // 删除副屏与恢复根窗口分属两步。等会话的回收流程完全结束再核对原屏及注册模式。
            await UntilAsync(() => host.Count == 0, cancel, 15);
            Check(DesktopScreen.List() is [{Width: 800, Height: 600}], "断线恢复原监视器");
            byte[] randr = await LocalProcess.ReadAsync("/usr/bin/xrandr", ["--current"], 16384, cancel);
            string actual = System.Text.Encoding.ASCII.GetString(randr);
            Check(actual.Contains("current 800 x 600") && !actual.Contains("vd_"), "断线回收原画布和模式");
            Console.WriteLine("通过  D16 真实 XRandR 副屏创建、独占、切换、改尺寸、画面与输入、主动及断线回收");
        }
        finally
        {
            running.Cancel();
            await service.WaitAsync(TimeSpan.FromSeconds(12));
        }
    }
}
