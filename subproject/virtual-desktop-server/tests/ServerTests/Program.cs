using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using Aasc.Streamer.BrowserMedia;
using Aasc.Streamer.Plugin.RemoteGamepad;
using VirtualDesktop.Server.Config;
using VirtualDesktop.Server.Gateway;
using VirtualDesktop.Server.Tunnel;
using VirtualDesktopClient.Shared;

namespace ServerTests;

internal static partial class Suite
{
    private static readonly IPAddress Loopback = IPAddress.Loopback;
    private static readonly IPAddress Lan = IPAddress.Parse(Environment.GetEnvironmentVariable("VD_TEST_LAN") ?? "127.0.0.1");

    public static async Task Main(string[] args)
    {
        if (args is ["--media"])
        {
            await ConversionTestsAsync();
            return;
        }
        if (args is ["--windows" or "--windows-files"])
        {
            if (!OperatingSystem.IsWindows() || !IPAddress.IsLoopback(Lan)) throw new PlatformNotSupportedException("需要 Windows 和回环地址");
            await WindowsTestsAsync(args[0] == "--windows-files");
            return;
        }
        if (!OperatingSystem.IsLinux() || !ServerConfig.Local(Lan) || !OriginalNetwork.Assigned(Lan))
            throw new InvalidOperationException("测试需在 Linux 及已启用的私网或回环地址上运行");
        using CancellationTokenSource deadline = new(TimeSpan.FromMinutes(args.Contains("--load") ? 60 : args.Contains("--warmup") ? 12 : 6));
        string root = Directory.CreateTempSubdirectory("vd-server-test-").FullName;
        try
        {
            PolicyTests(root);
            if (args is ["--panel"])
            {
                await PanelTestsAsync(root, deadline.Token);
                return;
            }
            if (args is ["--mobile"])
            {
                await MobileTestsAsync(root, deadline.Token);
                return;
            }
            if (args is ["--desktop"] or ["--desktop", "--binary", _] or ["--desktop", "--binary", _, "--warmup"])
            {
                await DesktopScreenChecks.RunAsync();
                await DesktopTestsAsync(root, deadline.Token, args.Length > 1 ? Path.GetFullPath(args[2]) : null, args.Length == 4);
                return;
            }
            if (args is ["--binary", string path, ..] && (args.Length == 2 || args is [_, _, "--warmup"]))
            {
                await PublishedAsync(root, Path.GetFullPath(path), args.Length == 3, deadline.Token);
                return;
            }
            if (args.Any(arg => arg is not ("--lan" or "--relay" or "--load" or "--limits")) ||
                args.Contains("--lan") && args.Contains("--relay")) throw new ArgumentException("无效的自测参数");
            if (args.Contains("--load")) { await LoadAsync(root, deadline.Token); return; }
            if (!args.Contains("--relay")) await LanTestsAsync(root, args.Contains("--limits"), deadline.Token);
            if (!args.Contains("--lan")) await RelayTestsAsync(root, deadline.Token);
            Console.WriteLine("通过  Linux 仅转发宿主");
        }
        finally { Directory.Delete(root, true); }
    }

    private static void Check(bool ok, string name)
    {
        if (!ok) throw new InvalidOperationException("自测失败  " + name);
    }

    private static void Reject(Action action, string name)
    {
        try { action(); }
        catch (Exception ex) when (ex is IOException or ArgumentException or InvalidDataException or JsonException) { return; }
        throw new InvalidOperationException("未拒绝  " + name);
    }

    private static int FreeTcpPort()
    {
        using TcpListener listener = new(Loopback, 0);
        listener.Start();
        return ((IPEndPoint)listener.LocalEndpoint).Port;
    }

    private static int FreeUdpPort()
    {
        using UdpClient udp = new(new IPEndPoint(Loopback, 0));
        return ((IPEndPoint)udp.Client.LocalEndPoint!).Port;
    }

    private static async Task UntilAsync(Func<bool> condition, CancellationToken cancel, int seconds = 6)
    {
        long end = Environment.TickCount64 + seconds * 1000;
        while (!condition())
        {
            if (Environment.TickCount64 > end) throw new TimeoutException("等待自测条件超时");
            await Task.Delay(25, cancel);
        }
    }

    private static void PolicyTests(string root)
    {
        ServerConfig basic = new() { Lan = new() { Enabled = true, Address = "127.0.0.1" } };
        ForwardPolicy policy = new(basic);
        bool Allowed(string value, int port = 445, bool udp = false) =>
            ForwardTargetPolicy.IsAllowed(value, port, udp, out IPAddress? ip) && policy.Restrict(ip!, port, udp) != null;
        foreach (string s in new[] { "127.1.2.3", "::1", "::ffff:10.0.0.8", "172.31.0.1", "192.168.1.10", "fd12::1" })
            Check(Allowed(s), "本地目标 " + s);
        foreach (string s in new[] { "example.org", "0.0.0.0", "::", "169.254.169.254", "fd00:ec2::254", "172.32.0.1",
            "100.64.0.1", "::ffff:8.8.8.8", "255.255.255.255", "127.255.255.255", "224.0.0.1", "ff02::1", "fe80::1" })
            Check(!Allowed(s) && !Allowed(s, udp: true), "拒绝目标 " + s);
        Check(!Allowed("192.168.4.255", udp: true) && !Allowed("127.0.0.1", 38961) && !Allowed("::1", 0), "广播和网关");
        policy = new(basic with { ForwardPolicy = new() { AllowedCidrs = ["127.1.0.0/16", "10.0.0.0/8"], AllowedPorts = [22], LoopbackOnly = true } });
        Check(Allowed("127.1.2.3", 22) && !Allowed("127.0.0.1", 22) && !Allowed("10.0.0.1", 22) && !Allowed("127.1.2.3"), "策略交集");
        policy = new(basic with { ForwardPolicy = new() { AllowedPorts = [] } });
        Check(!Allowed("127.1.2.3"), "显式空名单");
        foreach (string ip in new[] { "0.0.0.0", "::", "8.8.8.8", "169.254.2.3", "localhost", "ff02::1", "fe80::1%1" })
            Reject(() => (basic with { Lan = basic.Lan with { Address = ip } }).Validate(), "非法监听地址");
        Reject(() => (basic with { MaxSessions = 5 }).Validate(), "会话上限");
        Reject(() => (basic with { MaxSessions = 0 }).Validate(), "会话下限");
        Reject(() => ServerConfig.Parse("""{"lan":{},"lan":{}}"""u8.ToArray()), "重复字段");
        Reject(() => ServerConfig.Parse("""{"forwardPolice":{}}"""u8.ToArray()), "错误字段");
        Reject(() => ForwardOnlySession.ValidateCandidate("candidate:1 1 udp 1 203.0.113.1 9999 typ host"), "外部 ICE");
        Reject(() => ForwardOnlySession.ValidateCandidate("candidate:1 1 udp 1 device.local 9999 typ host"), "域名 ICE");
        Reject(() => ForwardOnlySession.ValidateCandidate("candidate:1 1 udp 1 10.0.0.1 9999 typ relay"), "中转 ICE");
        ForwardOnlySession.ValidateCandidate("candidate:1 1 udp 1 10.0.0.1 9999 typ host");
        // 初始 SDP 的会话层与媒体层都可能承载候选。测试只走解析逻辑，不对外发起连接。
        const string header = "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n";
        const string data = "m=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=sctp-port:5000\r\n";
        const string external = "a=candidate:1 1 UDP 1 203.0.113.1 9999 typ host\r\n";
        static void Offer(string sdp) => ForwardOnlySession.ValidateOffer(JsonSerializer.Serialize(new { type = "offer", sdp }), true);
        Offer(header + data + external.Replace("203.0.113.1", "10.0.0.1"));
        Reject(() => Offer(header + external + data), "会话层外部 ICE");
        Reject(() => Offer(header + data + external), "媒体层外部 ICE");
        Reject(() => Offer(header + data + "m=audio 9 RTP/AVP 0\r\n"), "非数据通道媒体");
        const string audio = "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=rtpmap:111 opus/48000/2\r\na=recvonly\r\n";
        const string video = "m=video 9 UDP/TLS/RTP/SAVPF 96\r\na=rtpmap:96 H264/90000\r\na=recvonly\r\n";
        static void Rtp(string sdp) => ForwardOnlySession.ValidateOffer(JsonSerializer.Serialize(new { type = "offer", sdp }), true, true);
        Rtp(header + video + audio + data);
        Reject(() => Offer(header + video + audio + data), "仅转发不得申请媒体轨");
        Reject(() => Rtp(header + data + video + external + audio), "实时轨中的外部候选");
        Reject(() => Rtp(header + data + video.Replace("recvonly", "sendonly") + audio), "独立宿主拒绝客户端推流");
        Reject(() => Rtp(header + data + video + video), "重复视频轨");
        Reject(() => Rtp(header + data.Replace("UDP/DTLS/SCTP", "SCTP") + video + audio), "数据轨传输约束");
        Reject(() => Rtp(header + data + video.Replace("recvonly", "sendrecv") + audio), "拒绝双向视频轨");
        Reject(() => Rtp(header + data + video.Replace("UDP/TLS/RTP/SAVPF", "RTP/AVP") + audio), "拒绝明文 RTP");
        Reject(() => Rtp(header + data + video.Replace("H264", "VP8") + audio), "不支持的实时视频编码");
        Reject(() => Rtp(header + data + video + audio.Replace("48000/2", "8000/1")), "错误音频时钟与声道");
        Reject(() => Rtp(header + data + video + audio.Replace("opus/48000/2", "telephone-event/8000")), "电话事件不能代替声音");
        Rtp(header + data + video + audio.Replace("SAVPF 111", "SAVP 111 101") + "a=rtpmap:101 telephone-event/8000\r\n");
        Reject(() => (basic with { Relay = new() { Enabled = true } }).Validate(enrolling: true), "回环入口冲突");
        Reject(() => (basic with { Relay = new() { Stun = "invalid" } }).Validate(enrolling: true), "非法 STUN");

        using PrivateDirectory files = new(Path.Combine(root, "files"), true);
        files.Write("sample", [1, 2, 3]);
        string sample = Path.Combine(files.FullPath, "sample");
        if (OperatingSystem.IsLinux())
        {
            Check((int)File.GetUnixFileMode(files.FullPath) == 448 && (int)File.GetUnixFileMode(sample) == 384, "0700/0600");
            File.SetUnixFileMode(sample, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.GroupRead);
            Reject(() => files.Read("sample"), "宽松权限");
        }
        Directory.CreateSymbolicLink(Path.Combine(root, "parent"), files.FullPath);
        Reject(() => new PrivateDirectory(Path.Combine(root, "parent", "child"), true).Dispose(), "父目录链接");
        File.CreateSymbolicLink(Path.Combine(files.FullPath, "link"), sample);
        Reject(() => files.Read("link"), "符号链接读取");
        Reject(() => files.Write("link", [0]), "符号链接写入");
        CheckPrivateFiles(files);
        Console.WriteLine("通过  D1/P4 文件权限、目标交集、地址和 ICE 边界");
    }

    private static async Task LanTestsAsync(string root, bool limits, CancellationToken cancel)
    {
        using PrivateDirectory dir = new(Path.Combine(root, "lan"), true);
        int port = FreeTcpPort();
        await Setup.ConfigureAsync(dir, new(["setup", "--lan-address", Lan.ToString(), "--lan-port", port.ToString(), "--loopback-only", "true"]), cancel);
        using X509Certificate2 gateway = new Identities(dir).Gateway("gateway.local");
        await ReconfigureAsync(dir, gateway, cancel);
        RelayAccountStore offline = new(Path.Combine(root, "controller")), empty = new(Path.Combine(root, "unbound"));
        using X509Certificate2 controller = offline.EnsureCertificate().Certificate;
        string pin = Identities.Fingerprint(controller);
        OriginalTunnelOptions options = new(new UriBuilder("wss", Lan.ToString(), port, "/original").Uri,
            Identities.Fingerprint(gateway), controller, null, "", "", "") { EnableForward = true, ForwardOnly = true };
        ForwardOnlyRequest Request(string address, bool directory = false) => ForwardOnlyRequest.Lan(address,
            port.ToString(), options.GatewayFingerprint, offline, empty, directory, new string('a', 64));
        ForwardOnlyRequest request = Request(Lan.ToString());
        Check(request.ControllerId == pin && request.Settings is { Reverse: false, Directory: null, Stun: "", HostId: "" } &&
            !request.AllowTurn && request.Settings.Gateway == options.Gateway, "两端共用的静态参数无外部依赖");
        foreach (string bad in new[] { "0.0.0.0", "169.254.1.2", "1.2.3.4", "192.168.1", "lan.example", "fe80::12", "fd23::1%4" })
            Reject(() => Request(bad), "禁止在直连页面填写外部地址 " + bad);
        Check(Request("fd31::2").Settings.Gateway.HostNameType == UriHostNameType.IPv6, "可填写 ULA");
        try { _ = Request(Lan.ToString(), true); throw new IOException("未绑定不应进入目录授权"); }
        catch (InvalidOperationException) { }
        ServerConfig config = ServerConfig.Load(dir);
        void Trust(params string[] pins) => (config with { Lan = config.Lan with { AllowedControllerPins = pins } }).Save(dir);
        using CancellationTokenSource running = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        Task service = ForwardGatewayHost.RunAsync(dir, running.Token);
        try
        {
            if (service.IsCompleted) await service;
            await DenyAsync(options, cancel);
            await RejectExpiredAsync(options, config, dir, cancel);
            Trust(pin);
            await DenyAsync(options with { GatewayFingerprint = new string('0', 64) }, cancel);
            await SignalTestsAsync(options, cancel);
            await Task.Delay(150, cancel);
            TaskCompletionSource<Exception> failed = new(TaskCreationOptions.RunContinuationsAsynchronously);
            await using ForwardOnlyConnection connection = await ForwardOnlyConnection.ConnectAsync(request, _ => { }, e => failed.TrySetResult(e), cancel);
            OriginalTunnelClient tunnel = connection.Tunnel;
            Check(!tunnel.Relayed && tunnel.PortForwardSupported && tunnel.ForwardOnlySupported && !tunnel.PluginChannelSupported &&
                tunnel.PluginPort == 0 && tunnel.DiscoveryPort == 0 && tunnel.ResolvedAccount == null, "无原厂监听或账号");
            using (ClientWebSocket second = await OpenAsync(options, cancel))
            {
                await ReadyAsync(second, cancel);
                await DenyAsync(options, cancel);
            }
            await EchoAsync(tunnel, cancel);
            if (limits) { await Task.Delay(300, cancel); await LimitsAsync(tunnel, cancel); }
            await UntilAsync(() => tunnel.TunnelRttMs != null, cancel);
            Stopwatch watch = Stopwatch.StartNew();
            Trust();
            await failed.Task.WaitAsync(TimeSpan.FromSeconds(4), cancel);
            Console.WriteLine($"通过  L1/L3/P1/Q1 静态鉴权、RTT、共享会话上限和删除指纹断流 {watch.ElapsedMilliseconds} ms");
        }
        finally
        {
            running.Cancel();
            await service.WaitAsync(TimeSpan.FromSeconds(10));
        }
    }

    private static async Task<ClientWebSocket> OpenAsync(OriginalTunnelOptions options, CancellationToken cancel)
    {
        ClientWebSocket socket = RelayDirectoryClient.CreateSocket(options.Gateway, "/original", options.GatewayFingerprint, options.Certificate);
        socket.Options.Proxy = null;
        try { await socket.ConnectAsync(options.Gateway, cancel); return socket; }
        catch { socket.Dispose(); throw; }
    }

    private static async Task DenyAsync(OriginalTunnelOptions options, CancellationToken cancel)
    {
        try
        {
            using ClientWebSocket socket = await OpenAsync(options, cancel);
            _ = await OriginalWebSocket.Receive(socket, cancel);
        }
        catch (Exception error) when (error is WebSocketException or IOException or InvalidDataException) { return; }
        throw new InvalidOperationException("错误地接受了未授权连接");
    }

    private static async Task ReadyAsync(WebSocket socket, CancellationToken cancel)
    {
        using JsonDocument doc = JsonDocument.Parse(await OriginalWebSocket.Receive(socket, cancel));
        JsonElement ready = doc.RootElement;
        Check(ready.GetProperty("type").GetString() == "gateway.ready" && !ready.TryGetProperty("account", out _) &&
            ready.GetProperty("forwardOnly").GetBoolean() && !ready.GetProperty("pluginChannel").GetBoolean(), "离线首帧");
    }

    private static async Task SignalTestsAsync(OriginalTunnelOptions options, CancellationToken cancel)
    {
        using ClientWebSocket socket = await OpenAsync(options, cancel);
        await ReadyAsync(socket, cancel);
        await OriginalWebSocket.Send(socket, new { type = "rtc.original.offer", id = "desktop", forwardOnly = false }, null, cancel);
        using JsonDocument result = JsonDocument.Parse(await OriginalWebSocket.Receive(socket, cancel).WaitAsync(TimeSpan.FromSeconds(3), cancel));
        JsonElement error = result.RootElement;
        Check(error.GetProperty("type").GetString() == "operation.error" && error.GetProperty("id").GetString() == "desktop" &&
              error.GetProperty("error").GetString() == "forward_only_host", "立即拒绝桌面");
    }
}
