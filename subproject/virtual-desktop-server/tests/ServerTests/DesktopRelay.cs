using System.Diagnostics;
using System.Net;
using System.Security.Cryptography.X509Certificates;
using VirtualDesktop.Server.Config;
using VirtualDesktop.Server.Gateway;
using VirtualDesktopClient.Shared;

namespace ServerTests;

internal static partial class Suite
{
    // 使用本地临时 Node 目录、真实双重签名和 TURN。即便公网服务不可达，测试仍然可以运行。
    private static async Task DesktopRelayAsync(string root, CancellationToken cancel)
    {
        await using Fixture relay = await Fixture.StartAsync(root, cancel);
        string folder = Path.Combine(root, "public-desktop");
        int port = FreeTcpPort();
        await CliAsync(folder, ["setup", "--bind-uri-stdin", "--grant-pub", relay.PublicKey, "--name", "vd-test",
            "--desktop", "true", "--desktop-scopes", "media,input", "--fps", "10", "--max-width", "640",
            "--audio", "false", "--gateway-port", port.ToString(), "--allow-turn", "true"], cancel, relay.HostBind);
        using PrivateDirectory dir = new(folder);
        ServerConfig config = ServerConfig.Load(dir);
        using X509Certificate2 gateway = new Identities(dir).Gateway(config.GatewayName);
        string id = config.Relay.HostId;
        await relay.PermissionAsync(id, ["media", "clipboard"], cancel);
        using CancellationTokenSource running = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        Task service = ForwardGatewayHost.RunAsync(dir, running.Token);
        try
        {
            if (service.IsCompleted) await service;
            RelayDevice online = await relay.OnlineAsync(id, cancel);
            RelayGatewayInfo meta = online.Gateway!;
            Check(meta.Fingerprint == Identities.Fingerprint(gateway) && meta.Port == port, "独立网关元数据");
            TunnelSettings settings = TunnelSettings.Parse(IPAddress.Loopback, true, meta.Name, meta.Port.ToString(),
                meta.Fingerprint, relay.Devices.AbsoluteUri, relay.Pin, id, config.Relay.Stun);
            ForwardOnlyRequest request = new(settings, relay.Profile, relay.ControllerId);
            DesktopProbe readOnly = new();
            await using (PluginSessionClient session = readOnly.Session)
            {
                await session.ConnectDesktopAsync(request, cancel);
                Check(session.DesktopSwitch == null, "未允许中转时不能从工作台改为中转");
                Check(session.DesktopTunnel is { IcePathCode: "udp-direct", PortForward: null, PortForwardSupported: false } &&
                    !ClientUi.Capability(session.Capabilities, "clipboard") && !ClientUi.CanInput(session.Capabilities),
                    "公网双方权限交集且不要求 port.forward");
                await session.SendAsync(new { type = "video.start", id = "direct" });
                await readOnly.ExpectAsync("video.ready", "direct", cancel);
                Check((await readOnly.First.Task.WaitAsync(TimeSpan.FromSeconds(6), cancel)).KeyFrame, "公网只读关键帧");
                await relay.PermissionAsync(id, ["media", "input", "port.forward"], cancel);
                await readOnly.Failure.WaitAsync(TimeSpan.FromSeconds(5), cancel);
            }
            Console.WriteLine("通过  D7 公网反向配对、只读桌面与本机上限、权限变更终止旧连接");
            await Task.Delay(400, cancel);
            DesktopRoutePlan path = new(request with { AllowTurn = true }, "test");
            await using (PluginSessionClient blocked = new())
            {
                try
                {
                    await blocked.ConnectDesktopRouteAsync(new(request, "test", DesktopPath.Relay), cancel);
                    throw new Exception("未授权中转不应开始切换");
                }
                catch (InvalidOperationException ex) when (ex.Message.Contains("未允许公网中转", StringComparison.Ordinal)) { }
            }
            bool fallback = Environment.GetEnvironmentVariable("VD_TEST_FALLBACK") == "1";
            string via = fallback ? "turn-tcp" : "turn-udp";
            async Task<int> UdpCountAsync() => fallback
                ? (await relay.CommandAsync("turn-attempts", cancel)).GetProperty("udpAttempts").GetInt32() : 0;
            foreach (string expected in new[] { "udp-direct", via, "udp-direct" })
            {
                int before = await UdpCountAsync();
                await using (PluginSessionClient change = new())
                {
                    await change.ConnectDesktopRouteAsync(path, cancel);
                    Check(change.DesktopTunnel?.IcePathCode == expected && change.DesktopTunnel.PortForward != null, "实际选用路径 " + expected);
                    if (fallback && expected == via)
                        Check(await UdpCountAsync() > before, "首次切换时收到实际 UDP 中转请求");
                    path = change.DesktopSwitch ?? throw new Exception("授权中转缺失切换操作");
                    Check(path.Name == "test" && path.Request.Settings == settings && path.Request.ControllerId == request.ControllerId &&
                        path.RequireTurn == (expected == "udp-direct") && path.PermitTurn == path.RequireTurn, "路径切换保持原目标、身份和回退边界");
                }
                await Task.Delay(400, cancel);
            }
            Console.WriteLine("通过  D23 公网工作台同一宿主直达、中转、切回直达和再次中转的实际候选对与授权边界");
            DesktopProbe probe = new(realtime: true);
            await using PluginSessionClient controlled = probe.Session;
            int previousAttempts = await UdpCountAsync();
            await controlled.ConnectDesktopRouteAsync(path, cancel);
            Check(controlled.DesktopTunnel is { Relayed: true, PortForward: not null } active && active.IcePathCode == via &&
                ClientUi.CanInput(controlled.Capabilities), "已授权公网中转");
            if (fallback) Check(await UdpCountAsync() > previousAttempts, "再切换时也先尝试 UDP 中转");
            await controlled.StartDesktopVideoAsync(true, false, "turn");
            await probe.ExpectAsync("video.ready", "turn", cancel);
            await UntilAsync(() => probe.Realtime.Count >= 3, cancel, 10);
            Check(probe.Realtime.First().KeyFrame && probe.Reader.SampleCount == 0, "TURN 实时轨首帧，不重复传输 fMP4");
            await EchoAsync(controlled.DesktopTunnel!, cancel);
            await controlled.SendAsync(new { type = "input.send", kind = "KeyDown", code = 16, id = "remote" });
            await probe.ExpectAsync("input.accepted", "remote", cancel);
            Check((Pointer().Mask & 1) != 0, "TURN 键盘");
            Stopwatch timer = Stopwatch.StartNew();
            await relay.PermissionAsync(id, ["port.forward"], cancel);
            await probe.Failure.WaitAsync(TimeSpan.FromSeconds(5), cancel);
            await UntilAsync(() => (Pointer().Mask & 1) == 0, cancel);
            long elapsed = timer.ElapsedMilliseconds;
            await Task.Delay(400, cancel);
            await using PluginSessionClient denied = new();
            bool rejected = false;
            try { await denied.ConnectDesktopAsync(request, cancel); }
            catch (IOException) { rejected = true; }
            Check(rejected, "保留转发权限不能重新控制桌面");
            string label = fallback ? "D26 UDP 静默后回退 TURN/TCP" : "D8 TURN/UDP";
            Console.WriteLine($"通过  {label} 画面、键盘和转发，watch 撤销桌面并释放按键 {elapsed} ms");
        }
        finally
        {
            running.Cancel();
            await service.WaitAsync(TimeSpan.FromSeconds(15));
        }
    }
}
