using System.Diagnostics;
using System.Net;
using System.Net.WebSockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using Aasc.Streamer.BrowserMedia;
using VirtualDesktop.Server.Config;
using VirtualDesktop.Server.Gateway;
using VirtualDesktopClient.Shared;

namespace ServerTests;

internal static partial class Suite
{
    [DllImport("libc", SetLastError = true)] private static extern int kill(int pid, int signal);

    private static async Task RelayTestsAsync(string root, CancellationToken cancel)
    {
        await using Fixture relay = await Fixture.StartAsync(root, cancel);
        string key = relay.PublicKey;
        string once = Path.Combine(root, "once");
        string[] bind = ["setup", "--bind-uri-stdin", "--grant-pub", key, "--name", "bound"];
        await CliAsync(once, ["setup", "--bind-uri-stdin"], cancel, relay.HostBind, fail: true);
        await CliAsync(once, bind, cancel, relay.HostBind);
        await CliAsync(Path.Combine(root, "reused"), bind, cancel, relay.HostBind, fail: true);
        JsonElement account = await relay.CommandAsync("account", cancel);
        await CliAsync(Path.Combine(root, "account"), ["setup", "--relay", relay.Devices.AbsoluteUri, "--pin", relay.Pin,
            "--grant-pub", key, "--account", account.GetProperty("account").GetString()!, "--name", "with-totp"], cancel,
            account.GetProperty("password").GetString() + "\n" + account.GetProperty("totp").GetString());

        // 模拟用户在手机上扫描二维码并输入确认码。审批通过真实 HTTPS + mTLS /devices 完成。
        string folder = Path.Combine(root, "joined");
        int lanPort = FreeTcpPort(), gatewayPort;
        do { gatewayPort = FreeTcpPort(); } while (lanPort == gatewayPort && Lan.Equals(Loopback));
        await CliAsync(folder, ["setup", "--join", "--relay", relay.Devices.AbsoluteUri, "--pin", relay.Pin,
            "--name", "linux-test", "--allow-turn", "true", "--gateway-port", gatewayPort.ToString(),
            "--lan-address", Lan.ToString(), "--lan-port", lanPort.ToString(), "--lan-auth", "relayGrant"], cancel, approve: relay);
        using PrivateDirectory dir = new(folder);
        ServerConfig config = ServerConfig.Load(dir);
        using X509Certificate2 gateway = new Identities(dir).Gateway(config.GatewayName);
        string hostId = config.Relay.HostId;
        string gatewayPin = Identities.Fingerprint(gateway);
        Check(File.Exists(Path.Combine(folder, "grant.pub.pem")) && hostId != gatewayPin, "扫码返回公钥，网关与宿主证书分离");
        Console.WriteLine("通过  R1 目录控制端、一次性码、账号 2FA、扫码审批和带路径前缀的 /enroll");

        using CancellationTokenSource running = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        Task service = ForwardGatewayHost.RunAsync(dir, running.Token);
        try
        {
            if (service.IsCompleted) await service;
            RelayDevice host = await relay.OnlineAsync(hostId, cancel);
            Check(host.Gateway == new RelayGatewayInfo(config.GatewayName, gatewayPort, gatewayPin), "网关元数据");
            OriginalTunnelOptions reverse = new(new UriBuilder("wss", config.GatewayName, gatewayPort, "/original").Uri,
                gatewayPin, relay.Controller, relay.Devices, relay.Pin, hostId, config.Relay.Stun, true) { ForwardOnly = true };
            OriginalTunnelOptions lan = reverse with
            {
                Gateway = new UriBuilder("wss", Lan.ToString(), lanPort, "/original").Uri, ReverseRelay = false, StunServer = ""
            };
            if (Environment.GetEnvironmentVariable("VD_TEST_TURN_TCP") == "1")
            {
                await using OriginalTunnelClient tcp = await OriginalTunnelClient.ConnectAsync(
                    reverse with { AllowTurn = true, RequireTurn = true }, _ => { }, cancel);
                Check(tcp.Relayed && tcp.IcePathCode == "turn-tcp", "选中 TURN/TCP 候选对");
                if (Environment.GetEnvironmentVariable("VD_TEST_FALLBACK") == "1")
                {
                    JsonElement counts = await relay.CommandAsync("turn-attempts", cancel);
                    Check(counts.GetProperty("udpAttempts").GetInt32() > 0, "先尝试 UDP 中转");
                    Console.WriteLine("通过  R3 隔离 UDP 端口实际收到请求，重新配对后选中 TURN/TCP");
                }
                await EchoAsync(tcp, cancel);
                return;
            }
            await DenyAsync(lan with { Gateway = new Uri($"wss://127.0.0.1:{gatewayPort}/original") }, cancel);
            using OriginalConnectionGrant grants = new Identities(dir).Grants(hostId);
            using OriginalConnectionGrant otherHost = new Identities(dir).Grants(gatewayPin);
            Action expired = await RejectIncompleteAsync(lan, grants, otherHost, relay.ControllerId, cancel);
            ForwardOnlyRequest directRequest = ForwardOnlyRequest.Lan(Lan.ToString(), lanPort.ToString(), gatewayPin,
                new(Path.Combine(root, "unused")), relay.Profile, true, hostId);
            Check(directRequest.Settings is { Reverse: false, Stun: "" } && directRequest.Settings.Directory == relay.Devices &&
                directRequest.ControllerId == relay.ControllerId && !directRequest.AllowTurn, "动态直连复用已绑定身份");
            await Task.Delay(400, cancel);
            TaskCompletionSource directClosed = new(TaskCreationOptions.RunContinuationsAsynchronously);
            await using (ForwardOnlyConnection direct = await ForwardOnlyConnection.ConnectAsync(directRequest,
                _ => { }, _ => directClosed.TrySetResult(), cancel))
            {
                await EchoAsync(direct.Tunnel, cancel);
                await RevokeAsync(relay, reverse, cancel);
                await directClosed.Task.WaitAsync(TimeSpan.FromSeconds(6), cancel);
                expired();
            }
            await Task.Delay(800, cancel);
            await DenyScopeAsync(reverse, cancel);
            await relay.PermissionAsync(hostId, ["port.forward"], cancel);
            await RevokeDuringAuthAsync(relay, lan, cancel);
            await StaticAlongsideRelayAsync(relay, once, cancel);
            Check((await relay.OnlineAsync(hostId, cancel)).Gateway == host.Gateway, "Relay 重启后重报元数据");
            Console.WriteLine("通过  R2/R4 缺少独立转发凭证、撤权后重连拒绝和 Relay 自动重连");
            await Task.Delay(500, cancel);
            await using (OriginalTunnelClient turn = await OriginalTunnelClient.ConnectAsync(
                reverse with { AllowTurn = true, RequireTurn = true }, _ => { }, cancel))
            {
                Check(turn.Relayed && turn.IcePathCode == "turn-udp", "选中 TURN/UDP 候选对");
                await EchoAsync(turn, cancel);
            }
            await SilentWatchAsync(relay, lan, dir, cancel);
            await AuthorizationEndAsync(relay, lan, false, cancel);
            await AuthorizationEndAsync(relay, lan, true, cancel);
            await DenyAsync(lan, cancel);
        }
        finally { running.Cancel(); await service.WaitAsync(TimeSpan.FromSeconds(15)); }
    }

    private static async Task<Action> RejectIncompleteAsync(OriginalTunnelOptions lan, OriginalConnectionGrant grants,
        OriginalConnectionGrant other, string controller, CancellationToken cancel)
    {
        using ClientWebSocket socket = await OpenAsync(lan, cancel);
        using JsonDocument challenge = JsonDocument.Parse(await OriginalWebSocket.Receive(socket, cancel));
        JsonElement root = challenge.RootElement;
        string nonce = root.GetProperty("challenge").GetString()!;
        Check(root.GetProperty("type").GetString() == "gateway.challenge" && nonce != root.GetProperty("forwardChallenge").GetString(), "双挑战");
        string token = await RelayDirectoryClient.GrantAsync(lan.Relay!, lan.RelayFingerprint, lan.Certificate, lan.HostId, nonce, cancel);
        string forward = root.GetProperty("forwardChallenge").GetString()!;
        string scope = await RelayDirectoryClient.GrantPluginAsync(lan.Relay!, lan.RelayFingerprint, lan.Certificate, lan.HostId, forward, cancel);
        bool ValidScope() => grants.VerifyPluginScope(scope, controller, forward, "port.forward");
        Check(grants.Verify(token, controller, nonce, out _) && ValidScope(), "两种独立的准入凭证");
        Check(!grants.Verify(token, controller, forward, out _) && !grants.Verify(token, lan.HostId, nonce, out _) &&
            !other.Verify(token, controller, nonce, out _) && !grants.Verify(scope, controller, forward, out _), "主凭证绑定");
        Check(!grants.VerifyPluginScope(scope, controller, nonce, "port.forward") &&
            !grants.VerifyPluginScope(scope, lan.HostId, forward, "port.forward") &&
            !other.VerifyPluginScope(scope, controller, forward, "port.forward") &&
            !grants.VerifyPluginScope(token, controller, nonce, "port.forward"), "转发凭证绑定");
        await OriginalWebSocket.Send(socket, new { type = "gateway.authenticate", token }, null, cancel);
        using JsonDocument result = JsonDocument.Parse(await OriginalWebSocket.Receive(socket, cancel));
        Check(result.RootElement.GetProperty("type").GetString() == "gateway.ready" &&
            !result.RootElement.GetProperty("portForward").GetBoolean() && !result.RootElement.GetProperty("forwardOnly").GetBoolean(),
            "无独立凭证不得开通转发");
        return () => Check(!grants.Verify(token, controller, nonce, out _) && !ValidScope(), "两种旧凭证均过期");
    }

    private static async Task DenyScopeAsync(OriginalTunnelOptions reverse, CancellationToken cancel)
    {
        try
        {
            await using OriginalTunnelClient unexpected = await OriginalTunnelClient.ConnectAsync(reverse, _ => { }, cancel);
        }
        catch (IOException error) when (error.Message.Contains("port.forward")) { return; }
        throw new InvalidOperationException("缺少端口转发权限却允许建链");
    }

    private static async Task RevokeAsync(Fixture relay, OriginalTunnelOptions reverse, CancellationToken cancel)
    {
        TaskCompletionSource failed = new(TaskCreationOptions.RunContinuationsAsynchronously);
        await using OriginalTunnelClient tunnel = await OriginalTunnelClient.ConnectAsync(reverse, _ => failed.TrySetResult(), cancel);
        Check(tunnel.IcePathCode == "udp-direct", "反向路由直达");
        using LivePair pair = new();
        await pair.OpenAsync(tunnel, cancel);
        await pair.PingAsync(cancel);
        // 跨过短期准入凭证的有效期，验证 watch 保活不会误杀空闲会话。
        await Task.Delay(TimeSpan.FromSeconds(32), cancel);
        Check(!failed.Task.IsCompleted, "有效 watch 持续授权");
        await pair.PingAsync(cancel);
        Stopwatch clock = Stopwatch.StartNew();
        await relay.PermissionAsync(reverse.HostId, ["media"], cancel);
        long changed = clock.ElapsedMilliseconds;
        await pair.ClosedAsync(cancel);
        long target = clock.ElapsedMilliseconds;
        await failed.Task.WaitAsync(TimeSpan.FromSeconds(6), cancel);
        Console.WriteLine($"通过  L2/R4 动态 LAN 与反向路由并发 32s，授权响应 {changed} ms，目标断流 {target} ms，客户端回收 {clock.ElapsedMilliseconds} ms");
    }

    private static async Task AuthorizationEndAsync(Fixture relay, OriginalTunnelOptions lan, bool disable, CancellationToken cancel)
    {
        // 直连的 WSS 不经过 Relay。只改变目录状态，必须靠 watch 让现有目标连接真正收尾。
        TaskCompletionSource failed = new(TaskCreationOptions.RunContinuationsAsynchronously);
        await using OriginalTunnelClient tunnel = await OriginalTunnelClient.ConnectAsync(lan, _ => failed.TrySetResult(), cancel);
        using LivePair pair = new();
        await pair.OpenAsync(tunnel, cancel);
        await pair.PingAsync(cancel);
        Stopwatch clock = Stopwatch.StartNew();
        long expiry = DateTimeOffset.UtcNow.ToUnixTimeSeconds() + 4;
        if (disable)
            Check((await relay.CommandAsync("disable", cancel)).GetProperty("ok").GetBoolean(), "停用临时账号");
        else
            await relay.PermissionAsync(lan.HostId, ["port.forward"], cancel, expiry);
        await failed.Task.WaitAsync(TimeSpan.FromSeconds(9), cancel);
        await pair.ClosedAsync(cancel);
        if (!disable)
        {
            Check(DateTimeOffset.UtcNow.ToUnixTimeSeconds() >= expiry, "配对提前失效");
            await relay.PermissionAsync(lan.HostId, [], cancel, allowed: false);
            await relay.PermissionAsync(lan.HostId, ["port.forward"], cancel);
        }
        Console.WriteLine($"通过  R4 {(disable ? "停用账号" : "配对到期")}后回收，从提交起 {clock.ElapsedMilliseconds} ms");
    }

    private static async Task SilentWatchAsync(Fixture relay, OriginalTunnelOptions lan, PrivateDirectory dir, CancellationToken cancel)
    {
        TaskCompletionSource failed = new(TaskCreationOptions.RunContinuationsAsynchronously);
        await using OriginalTunnelClient tunnel = await OriginalTunnelClient.ConnectAsync(lan, _ => failed.TrySetResult(), cancel);
        using LivePair pair = new();
        await pair.OpenAsync(tunnel, cancel);
        await pair.PingAsync(cancel);
        Stopwatch clock = Stopwatch.StartNew();
        bool ReverseOnline() => JsonSerializer.Deserialize<ServiceStatus>(dir.Read("status.json"), ServerConfig.Json)!.ReverseOnline;
        await UntilAsync(ReverseOnline, cancel);
        // 仅暂停自测创建的独立 Node 子进程。LAN 信令本身不依赖该进程，唯一终止原因是 watch 静默。
        clock.Restart();
        Check(kill(relay.NodeId, 19) == 0, "暂停测试 Relay");
        try
        {
            await failed.Task.WaitAsync(TimeSpan.FromSeconds(15), cancel);
            await pair.ClosedAsync(cancel);
            Check(clock.ElapsedMilliseconds is >= 6500 and <= 15000, "watch 超时范围");
            Console.WriteLine($"通过  R4 watch 停止发送心跳后回收 {clock.ElapsedMilliseconds} ms");
            // 继续静默，检查没有活动反向路由时宿主也能检测到控制连接失效。
            await UntilAsync(() => !ReverseOnline(), cancel, 30);
            Console.WriteLine($"通过  R4 反向控制心跳失效，运行快照在 {clock.ElapsedMilliseconds} ms 后显示离线");
        }
        finally { kill(relay.NodeId, 18); }
        await relay.OnlineAsync(lan.HostId, cancel);
        await UntilAsync(ReverseOnline, cancel, 12);
        Console.WriteLine("通过  R4 静默网络恢复后重新上报网关并标记在线");
    }
}
