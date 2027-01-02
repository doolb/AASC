using System.Buffers.Binary;
using System.IO;
using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.Json;
using System.Threading.Channels;
using SIPSorcery.Net;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Native;

// 校验 Relay 签发的短期授权凭证（aasc-original-grant-v1 与 aasc-plugin-grant-v1 port.forward），
// 仅在内存中使用 RSA 公钥验签，不落盘任何客户端令牌。
internal sealed class AdbRelayGrantVerifier : IDisposable
{
    private readonly string hostId;
    private readonly RSA[] keys;
    private int disposed;

    internal AdbRelayGrantVerifier(string grantPubPem, string hostId)
    {
        string normalizedHost = (hostId ?? "").Replace(":", "", StringComparison.Ordinal).Trim().ToLowerInvariant();
        if (normalizedHost.Length != 64 || !normalizedHost.All(Uri.IsHexDigit))
            throw new ArgumentException("宿主证书指纹无效");
        this.hostId = normalizedHost;
        ReadOnlySpan<char> pem = (grantPubPem ?? "").AsSpan().TrimStart('\uFEFF').Trim();
        var list = new List<RSA>();
        try
        {
            while (!pem.IsEmpty)
            {
                if (list.Count >= 2 || !PemEncoding.TryFind(pem, out var fields) || fields.Location.Start.Value != 0 ||
                    pem[fields.Label] is not ("PUBLIC KEY" or "RSA PUBLIC KEY"))
                    throw new InvalidDataException("无效的 Relay 授权公钥");
                var rsa = RSA.Create();
                list.Add(rsa);
                rsa.ImportFromPem(pem[fields.Location]);
                if (rsa.KeySize is < 2048 or > 4096) throw new InvalidDataException("Relay 授权公钥位数无效");
                pem = pem[fields.Location.End..].Trim();
            }
            if (list.Count == 0) throw new InvalidDataException("缺少 Relay 授权公钥");
            keys = list.ToArray();
            list.Clear();
        }
        finally { foreach (var k in list) k.Dispose(); }
    }

    internal static string Base64UrlEncode(byte[] bytes) =>
        Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    private static byte[] Base64UrlDecode(string value)
    {
        if (value.Length == 0 || value.Any(c => !(char.IsAsciiLetterOrDigit(c) || c is '-' or '_')))
            throw new FormatException();
        string padded = value.Replace('-', '+').Replace('_', '/');
        padded = padded.PadRight((padded.Length + 3) / 4 * 4, '=');
        byte[] bytes = Convert.FromBase64String(padded);
        if (Base64UrlEncode(bytes) != value) throw new FormatException();
        return bytes;
    }

    private bool VerifySignature(string payloadB64, byte[] sig)
    {
        if (Volatile.Read(ref disposed) != 0) return false;
        byte[] ascii = Encoding.ASCII.GetBytes(payloadB64);
        return keys.Any(k => k.VerifyData(ascii, sig, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1));
    }

    internal bool VerifyControlGrant(string? token, string controller, string challenge)
    {
        if (string.IsNullOrEmpty(token) || token.Length > 4096) return false;
        try
        {
            string[] parts = token.Split('.');
            if (parts.Length != 2) return false;
            byte[] body = Base64UrlDecode(parts[0]), sig = Base64UrlDecode(parts[1]);
            if (body.Length > 2048 || sig.Length > 512 || !VerifySignature(parts[0], sig)) return false;
            using var doc = JsonDocument.Parse(body);
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object) return false;
            var seen = new HashSet<string>(StringComparer.Ordinal);
            foreach (var prop in root.EnumerateObject()) if (!seen.Add(prop.Name)) return false;
            if (seen.Count != 7 ||
                root.GetProperty("typ").GetString() != "aasc-original-grant-v1" ||
                root.GetProperty("scope").GetString() != "original.control" ||
                root.GetProperty("sub").GetString() != controller ||
                root.GetProperty("aud").GetString() != hostId ||
                root.GetProperty("challenge").GetString() != challenge) return false;
            if (!root.GetProperty("iat").TryGetInt64(out long iat) || !root.GetProperty("exp").TryGetInt64(out long exp))
                return false;
            long now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
            return iat <= now + 5 && iat >= now - 35 && exp > now && exp > iat && exp - iat <= 30;
        }
        catch { return false; }
    }

    internal bool VerifyPortForwardGrant(string? token, string controller, string challenge)
    {
        if (string.IsNullOrEmpty(token) || token.Length > 4096) return false;
        try
        {
            string[] parts = token.Split('.');
            if (parts.Length != 2) return false;
            byte[] body = Base64UrlDecode(parts[0]), sig = Base64UrlDecode(parts[1]);
            if (body.Length > 2048 || sig.Length > 512 || !VerifySignature(parts[0], sig)) return false;
            using var doc = JsonDocument.Parse(body);
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object) return false;
            if (root.GetProperty("typ").GetString() != "aasc-plugin-grant-v1" ||
                root.GetProperty("scope").GetString() != "plugin.session" ||
                root.GetProperty("sub").GetString() != controller ||
                root.GetProperty("aud").GetString() != hostId ||
                root.GetProperty("challenge").GetString() != challenge) return false;
            if (!root.GetProperty("iat").TryGetInt64(out long iat) || !root.GetProperty("exp").TryGetInt64(out long exp))
                return false;
            long now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
            if (iat > now + 5 || iat < now - 35 || exp <= now || exp <= iat || exp - iat > 30) return false;
            if (!root.TryGetProperty("scopes", out var scopes) || scopes.ValueKind != JsonValueKind.Array) return false;
            foreach (var item in scopes.EnumerateArray())
                if (item.ValueKind == JsonValueKind.String && item.GetString() == "port.forward") return true;
            return false;
        }
        catch { return false; }
    }

    public void Dispose()
    {
        if (Interlocked.Exchange(ref disposed, 1) != 0) return;
        foreach (var k in keys) k.Dispose();
    }
}

// 极轻量 ForwardTcp 桥接器（兼容 PortForwardManager 5 字节头协议）：
// 严格只允许连接到本机回环 127.0.0.1:<allowedAdbPort>，拒绝任何局域网或其他端口访问。
internal sealed class AdbRelayTcpBridge : IAsyncDisposable
{
    private const int MaxStreams = 8, MaxPayload = 16379, QueueDepth = 128;
    private const byte TcpOpenReq = 1, TcpOpenOk = 2, TcpOpenErr = 3, TcpData = 4, TcpFin = 5, TcpRst = 6;

    private readonly int allowedPort;
    private readonly CancellationTokenSource stop;
    private readonly object gate = new();
    private readonly SemaphoreSlim sendGate = new(1, 1);
    private readonly Dictionary<uint, StreamFlow> flows = new();
    private readonly Channel<(uint Id, string Code)> rejections = Channel.CreateBounded<(uint, string)>(32);
    private ITunnelChannel? channel;
    private Task? rejectLoop;
    private int disposed;

    internal AdbRelayTcpBridge(int allowedAdbPort, CancellationToken parentToken)
    {
        if (allowedAdbPort is < 1 or > 65535) throw new ArgumentOutOfRangeException(nameof(allowedAdbPort));
        allowedPort = allowedAdbPort;
        stop = CancellationTokenSource.CreateLinkedTokenSource(parentToken);
    }

    // 严格白名单：只允许 IPv4 回环 "127.0.0.1" 且端口精确等于机主指定的本机 ADB 端口。
    internal static bool IsAllowedTarget(string? host, int port, int allowedAdbPort)
    {
        if (port != allowedAdbPort || port is < 1 or > 65535) return false;
        if (string.IsNullOrWhiteSpace(host)) return false;
        return string.Equals(host.Trim(), "127.0.0.1", StringComparison.Ordinal);
    }

    internal void Attach(RTCDataChannel dc) => Attach(new SipsorceryTunnelChannel(dc));

    internal void Attach(ITunnelChannel dc)
    {
        lock (gate)
        {
            if (Volatile.Read(ref disposed) != 0) return;
            channel = dc;
            rejectLoop = Task.Run(SendRejectionsAsync);
            dc.MessageReceived += Receive;
            dc.Closed += CloseAll;
        }
    }

    private void Receive(byte[] data)
    {
        if (stop.IsCancellationRequested || data.Length < 5) return;
        uint id = BinaryPrimitives.ReadUInt32LittleEndian(data.AsSpan(1, 4));
        if (data[0] == TcpOpenReq)
        {
            if (data.Length > 5 + MaxPayload) { rejections.Writer.TryWrite((id, "invalid_target")); return; }
            string? err;
            try
            {
                using var doc = JsonDocument.Parse(data.AsMemory(5));
                var root = doc.RootElement;
                string host = root.GetProperty("host").GetString() ?? "";
                int port = root.GetProperty("port").GetInt32();
                err = IsAllowedTarget(host, port, allowedPort) ? Reserve(id) : "target_rejected";
            }
            catch { err = "invalid_target"; }
            if (err != null) rejections.Writer.TryWrite((id, err));
            return;
        }

        lock (gate)
        {
            if (!flows.TryGetValue(id, out var flow)) return;
            switch (data[0])
            {
                case TcpData when data.Length is > 5 and <= 5 + MaxPayload:
                    if (!flow.Queue.Writer.TryWrite(data.AsSpan(5).ToArray())) flow.Abort(reset: true);
                    break;
                case TcpFin when data.Length == 5:
                    flow.Queue.Writer.TryComplete();
                    break;
                case TcpRst when data.Length == 5:
                    flow.Abort();
                    break;
                default:
                    flow.Abort(reset: true);
                    break;
            }
        }
    }

    private string? Reserve(uint id)
    {
        lock (gate)
        {
            if (stop.IsCancellationRequested) return null;
            if (flows.ContainsKey(id)) return "duplicate_stream";
            if (flows.Count >= MaxStreams) return "limit_reached";
            var flow = new StreamFlow(id, QueueDepth, stop.Token);
            flows.Add(id, flow);
            flow.Work = Task.Run(() => RunFlowAsync(flow));
            return null;
        }
    }

    private async Task RunFlowAsync(StreamFlow flow)
    {
        bool opened = false;
        try
        {
            using var tcp = new TcpClient(AddressFamily.InterNetwork) { NoDelay = true };
            using (var timeout = CancellationTokenSource.CreateLinkedTokenSource(flow.Token))
            {
                timeout.CancelAfter(TimeSpan.FromSeconds(8));
                await tcp.ConnectAsync(IPAddress.Loopback, allowedPort, timeout.Token).ConfigureAwait(false);
            }
            await SendAsync(TcpOpenOk, flow.Id, default, flow.Token).ConfigureAwait(false);
            opened = true;
            using var stream = tcp.GetStream();

            async Task ReadFromAdbAsync()
            {
                byte[] buf = new byte[MaxPayload];
                while (!flow.Token.IsCancellationRequested)
                {
                    int n = await stream.ReadAsync(buf, flow.Token).ConfigureAwait(false);
                    if (n == 0) { await SendAsync(TcpFin, flow.Id, default, flow.Token).ConfigureAwait(false); return; }
                    await SendAsync(TcpData, flow.Id, buf.AsMemory(0, n), flow.Token).ConfigureAwait(false);
                }
            }

            async Task WriteToAdbAsync()
            {
                await foreach (byte[] chunk in flow.Queue.Reader.ReadAllAsync(flow.Token).ConfigureAwait(false))
                    await stream.WriteAsync(chunk, flow.Token).ConfigureAwait(false);
                try { tcp.Client.Shutdown(SocketShutdown.Send); } catch { }
            }

            await Task.WhenAll(ReadFromAdbAsync(), WriteToAdbAsync()).ConfigureAwait(false);
        }
        catch (Exception)
        {
            if (!opened && !stop.IsCancellationRequested && !flow.ResetRequested)
                try { await SendAsync(TcpOpenErr, flow.Id, Encoding.UTF8.GetBytes("connect_failed"), stop.Token).ConfigureAwait(false); } catch { }
            else if (opened && !stop.IsCancellationRequested)
                try { await SendAsync(TcpRst, flow.Id, default, stop.Token).ConfigureAwait(false); } catch { }
        }
        finally
        {
            lock (gate) flows.Remove(flow.Id);
            flow.Dispose();
        }
    }

    private async Task SendRejectionsAsync()
    {
        try
        {
            await foreach (var (id, code) in rejections.Reader.ReadAllAsync(stop.Token).ConfigureAwait(false))
                try { await SendAsync(TcpOpenErr, id, Encoding.UTF8.GetBytes(code), stop.Token).ConfigureAwait(false); } catch { }
        }
        catch (OperationCanceledException) { }
    }

    private async Task SendAsync(byte op, uint id, ReadOnlyMemory<byte> payload, CancellationToken ct)
    {
        var dc = channel;
        if (dc == null || !dc.IsOpen) return;
        byte[] frame = new byte[5 + payload.Length];
        frame[0] = op;
        BinaryPrimitives.WriteUInt32LittleEndian(frame.AsSpan(1, 4), id);
        if (payload.Length > 0) payload.Span.CopyTo(frame.AsSpan(5));
        await sendGate.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            long deadline = Environment.TickCount64 + 15000;
            while (dc.BufferedAmount > 262144)
            {
                if (Environment.TickCount64 >= deadline) throw new TimeoutException("ForwardTcp 发送积压");
                await Task.Delay(2, ct).ConfigureAwait(false);
            }
            if (!dc.IsOpen) return;
            dc.Send(frame);
        }
        finally { sendGate.Release(); }
    }

    private void CloseAll()
    {
        StreamFlow[] active;
        lock (gate) active = flows.Values.ToArray();
        foreach (var f in active) f.Abort();
    }

    public async ValueTask DisposeAsync()
    {
        if (Interlocked.Exchange(ref disposed, 1) != 0) return;
        stop.Cancel();
        rejections.Writer.TryComplete();
        CloseAll();
        StreamFlow[] active;
        lock (gate) active = flows.Values.ToArray();
        foreach (var f in active) if (f.Work != null) try { await f.Work.ConfigureAwait(false); } catch { }
        if (rejectLoop != null) try { await rejectLoop.ConfigureAwait(false); } catch { }
        sendGate.Dispose();
        stop.Dispose();
    }

    private sealed class StreamFlow : IDisposable
    {
        internal uint Id { get; }
        internal Channel<byte[]> Queue { get; }
        private readonly CancellationTokenSource cts;
        internal CancellationToken Token => cts.Token;
        internal bool ResetRequested { get; private set; }
        internal Task? Work { get; set; }

        internal StreamFlow(uint id, int depth, CancellationToken parent)
        {
            Id = id;
            cts = CancellationTokenSource.CreateLinkedTokenSource(parent);
            Queue = Channel.CreateBounded<byte[]>(new BoundedChannelOptions(depth)
            {
                SingleReader = true,
                SingleWriter = true,
                FullMode = BoundedChannelFullMode.DropWrite
            });
        }

        internal void Abort(bool reset = false)
        {
            if (reset) ResetRequested = true;
            Queue.Writer.TryComplete();
            try { cts.Cancel(); } catch { }
        }

        public void Dispose() => cts.Dispose();
    }
}

// 手机端轻量公网 ADB UDP 转发宿主（方案 B）：
// 复用 Relay /rendezvous/host 与 WebRTC ICE/UDP/DTLS（自动 STUN + TURN 兜底），
// 仅转发 ForwardTcp 到本机 127.0.0.1:<adbPort>，零视频编码、零录屏弹窗、零无障碍服务。
internal static class AdbRelayHost
{
    private static readonly JsonSerializerOptions Json = new() { IncludeFields = true };

    internal static async Task RunAsync(Uri relayDevicesUrl, string relayPin, string stunUrl,
        X509Certificate2 hostCert, string grantPubPem, int adbPort,
        Action<string> report, CancellationToken ct)
    {
        string hostId = Convert.ToHexString(SHA256.HashData(hostCert.RawData)).ToLowerInvariant();
        Uri hostEndpoint = RelayDirectoryClient.DeriveEndpoint(relayDevicesUrl, "/devices", "/rendezvous/host");
        Uri dataEndpoint = RelayDirectoryClient.DeriveEndpoint(relayDevicesUrl, "/devices", "/rendezvous/data");
        using var verifier = new AdbRelayGrantVerifier(grantPubPem, hostId);
        int delayMs = 1000;

        while (!ct.IsCancellationRequested)
        {
            try
            {
                await RunControlLoopAsync(hostEndpoint, dataEndpoint, relayDevicesUrl, relayPin, stunUrl,
                    hostCert, hostId, verifier, adbPort, () =>
                    {
                        delayMs = 1000;
                        report($"公网 UDP 转发在线 · 仅限 127.0.0.1:{adbPort} · 等待控制端连接");
                    }, report, ct).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested) { break; }
            catch (Exception ex)
            {
                report($"公网信令重连中（{ex.GetBaseException().Message}）…");
            }
            if (ct.IsCancellationRequested) break;
            try { await Task.Delay(delayMs, ct).ConfigureAwait(false); } catch { break; }
            delayMs = Math.Min(delayMs * 2, 30000);
        }
    }

    private static async Task RunControlLoopAsync(Uri hostEndpoint, Uri dataEndpoint, Uri relayDevicesUrl,
        string relayPin, string stunUrl, X509Certificate2 hostCert, string hostId,
        AdbRelayGrantVerifier verifier, int adbPort, Action onOnline, Action<string> report, CancellationToken ct)
    {
        using var lifetime = CancellationTokenSource.CreateLinkedTokenSource(ct);
        using var socket = RelayDirectoryClient.CreateSocket(hostEndpoint, "/rendezvous/host", relayPin, hostCert);
        socket.Options.KeepAliveInterval = TimeSpan.FromSeconds(20);
        socket.Options.KeepAliveTimeout = TimeSpan.FromSeconds(10);

        using (var hs = CancellationTokenSource.CreateLinkedTokenSource(lifetime.Token))
        {
            hs.CancelAfter(TimeSpan.FromSeconds(12));
            await socket.ConnectAsync(hostEndpoint, hs.Token).ConfigureAwait(false);
            using var ready = await ReceiveJsonAsync(socket, hs.Token).ConfigureAwait(false);
            if (ready.RootElement.GetProperty("type").GetString() != "route.host.ready")
                throw new IOException("Relay 拒绝手机宿主信令注册");
            // 上报轻量网关元数据，客户端公网列表自动识别为手机 ADB 转发器。
            await SendJsonAsync(socket, new
            {
                type = "route.host.meta",
                gateway = new { name = "phone-adb", port = 38443, fingerprint = hostId }
            }, hs.Token).ConfigureAwait(false);
        }

        onOnline();
        Task? activeRoute = null;
        try
        {
            while (!lifetime.IsCancellationRequested)
            {
                using var msg = await ReceiveJsonAsync(socket, lifetime.Token).ConfigureAwait(false);
                var root = msg.RootElement;
                string type = root.TryGetProperty("type", out var tEl) ? tEl.GetString() ?? "" : "";
                if (type != "route.offer") continue;
                string routeId = root.TryGetProperty("route", out var rEl) ? rEl.GetString() ?? "" : "";
                if (routeId.Length != 64 || !routeId.All(Uri.IsHexDigit)) continue;

                if (activeRoute != null && !activeRoute.IsCompleted)
                {
                    try { await activeRoute.WaitAsync(TimeSpan.FromMilliseconds(500), lifetime.Token).ConfigureAwait(false); }
                    catch (TimeoutException) { continue; }
                    catch (OperationCanceledException) when (lifetime.IsCancellationRequested) { throw; }
                    catch { }
                    if (!activeRoute.IsCompleted) continue;
                }

                activeRoute = Task.Run(() => ServeRouteAsync(dataEndpoint, relayDevicesUrl, relayPin, stunUrl,
                    hostCert, verifier, adbPort, routeId, report, lifetime.Token));
            }
        }
        finally
        {
            lifetime.Cancel();
            socket.Abort();
            if (activeRoute != null) try { await activeRoute.ConfigureAwait(false); } catch { }
        }
    }

    private static async Task ServeRouteAsync(Uri dataEndpoint, Uri relayDevicesUrl, string relayPin, string stunUrl,
        X509Certificate2 hostCert, AdbRelayGrantVerifier verifier, int adbPort, string routeId,
        Action<string> report, CancellationToken ct)
    {
        using var lifetime = CancellationTokenSource.CreateLinkedTokenSource(ct);
        try
        {
            using var wsData = RelayDirectoryClient.CreateSocket(dataEndpoint, "/rendezvous/data", relayPin, hostCert);
            using (var hs = CancellationTokenSource.CreateLinkedTokenSource(lifetime.Token))
            {
                hs.CancelAfter(TimeSpan.FromSeconds(12));
                await wsData.ConnectAsync(dataEndpoint, hs.Token).ConfigureAwait(false);
                await SendJsonAsync(wsData, new { type = "route.attach", route = routeId }, hs.Token).ConfigureAwait(false);
                using var ready = await ReceiveJsonAsync(wsData, hs.Token).ConfigureAwait(false);
                if (ready.RootElement.GetProperty("type").GetString() != "route.ready")
                    throw new IOException("Relay 数据路由配对失败");
            }

            using var rawStream = new RelayDataStream(wsData);
            using var ssl = new SslStream(rawStream, leaveInnerStreamOpen: true,
                (_, clientCert, _, _) => clientCert != null);
            using (var tlsTimeout = CancellationTokenSource.CreateLinkedTokenSource(lifetime.Token))
            {
                tlsTimeout.CancelAfter(TimeSpan.FromSeconds(12));
                await ssl.AuthenticateAsServerAsync(new SslServerAuthenticationOptions
                {
                    ServerCertificate = hostCert,
                    ClientCertificateRequired = true,
                    EnabledSslProtocols = SslProtocols.Tls12 | SslProtocols.Tls13,
                    CertificateRevocationCheckMode = X509RevocationMode.NoCheck
                }, tlsTimeout.Token).ConfigureAwait(false);
                if (!await UpgradeServerWebSocketAsync(ssl, tlsTimeout.Token).ConfigureAwait(false))
                    return;
            }

            using var clientIdentity = X509CertificateLoader.LoadCertificate(ssl.RemoteCertificate!.GetRawCertData());
            string controllerId = Convert.ToHexString(SHA256.HashData(clientIdentity.RawData)).ToLowerInvariant();
            using var innerWs = WebSocket.CreateFromStream(ssl, isServer: true, subProtocol: null, keepAliveInterval: TimeSpan.FromSeconds(20));

            await ServeSessionAsync(innerWs, controllerId, verifier, relayDevicesUrl, relayPin, stunUrl,
                hostCert, adbPort, report, lifetime.Token).ConfigureAwait(false);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested) { }
        catch (Exception) { }
        finally
        {
            if (!ct.IsCancellationRequested)
                report($"公网 UDP 转发在线 · 仅限 127.0.0.1:{adbPort} · 等待控制端连接");
        }
    }

    // 与 OriginalTunnelClient(ForwardOnly=true) 对齐的 WebSocket 信令与 WebRTC DataChannel 会话；
    // 独立拆分便于回环自测直接验证完整 ICE/UDP/DTLS + ForwardTcp 白名单透传。
    internal static async Task ServeSessionAsync(WebSocket ws, string controllerId, AdbRelayGrantVerifier? verifier,
        Uri? relayDevicesUrl, string relayPin, string stunUrl, X509Certificate2? hostCert, int adbPort,
        Action<string> report, CancellationToken ct)
    {
        var sendGate = new SemaphoreSlim(1, 1);
        async Task SendAsync(object obj, CancellationToken token)
        {
            byte[] bytes = JsonSerializer.SerializeToUtf8Bytes(obj);
            await sendGate.WaitAsync(token).ConfigureAwait(false);
            try { await ws.SendAsync(bytes.AsMemory(), WebSocketMessageType.Text, true, token).ConfigureAwait(false); }
            finally { sendGate.Release(); }
        }

        using var sessionCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        var token = sessionCts.Token;

        // 1. 可选 Relay 短期授权挑战与验签
        if (verifier != null)
        {
            string challenge = AdbRelayGrantVerifier.Base64UrlEncode(RandomNumberGenerator.GetBytes(32));
            string forwardChallenge = AdbRelayGrantVerifier.Base64UrlEncode(RandomNumberGenerator.GetBytes(32));
            await SendAsync(new { type = "gateway.challenge", protocol = 1, challenge, forwardChallenge }, token).ConfigureAwait(false);
            using var authDoc = await ReceiveJsonAsync(ws, token).ConfigureAwait(false);
            var auth = authDoc.RootElement;
            if (auth.GetProperty("type").GetString() != "gateway.authenticate" ||
                !verifier.VerifyControlGrant(auth.TryGetProperty("token", out var tok) ? tok.GetString() : null, controllerId, challenge) ||
                !verifier.VerifyPortForwardGrant(auth.TryGetProperty("forwardToken", out var ft) ? ft.GetString() : null, controllerId, forwardChallenge))
            {
                await SendAsync(new { type = "operation.error", error = "forward_not_authorized" }, CancellationToken.None).ConfigureAwait(false);
                return;
            }
        }

        // 2. 通告仅端口转发能力（protocol=2，若本端具备 OfficeTransport 则优先支持双栈 IPv6+IPv4 QUIC）
        bool quicAvailable = OfficePeer.Installed;
        await SendAsync(new
        {
            type = "gateway.ready",
            protocol = 2,
            portForward = true,
            forwardOnly = true,
            rttProbe = false,
            quicTunnel = quicAvailable
        }, token).ConfigureAwait(false);

        RTCPeerConnection? peer = null;
        OfficePeer? quicPeer = null;
        QuicTunnelMux? quicMux = null;
        AdbRelayTcpBridge? tcpBridge = null;
        string? offerId = null;
        var pendingIce = new List<RTCIceCandidateInit>();
        bool answered = false;

        try
        {
            while (!token.IsCancellationRequested)
            {
                JsonDocument? doc;
                try { doc = await ReceiveJsonAsync(ws, token).ConfigureAwait(false); }
                catch (EndOfStreamException) { break; }
                if (doc == null) break;
                using (doc)
                {
                    var root = doc.RootElement;
                    string type = root.TryGetProperty("type", out var tEl) ? tEl.GetString() ?? "" : "";
                    if (type == "rtc.original.offer")
                    {
                        if (answered) throw new InvalidDataException("duplicate_offer");
                        offerId = root.GetProperty("id").GetString() ?? "";
                        string sdp = root.GetProperty("data").GetString() ?? "";
                        bool allowTurn = root.TryGetProperty("allowTurn", out var turnEl) && turnEl.ValueKind == JsonValueKind.True;
                        bool turnTcp = root.TryGetProperty("turnTcp", out var tcpEl) && tcpEl.ValueKind == JsonValueKind.True;
                        bool wantQuic = quicAvailable && root.TryGetProperty("transport", out var trEl) &&
                            string.Equals(trEl.GetString(), "quic", StringComparison.OrdinalIgnoreCase);

                        if (wantQuic)
                        {
                            answered = true;
                            RTCIceServer? turn = null;
                            if (allowTurn && relayDevicesUrl != null && hostCert != null)
                                turn = await RelayTurnClient.RequestAsync(relayDevicesUrl, relayPin, hostCert, controllerId, token, turnTcp)
                                    .ConfigureAwait(false);
                            quicPeer = new OfficePeer();
                            using var abortReg = token.Register(quicPeer.Abort);
                            string localCandidates = await quicPeer.StartTunnelGatherAsync(server: true, stunUrl, turn, token)
                                .ConfigureAwait(false);
                            await SendAsync(new { type = "rtc.answer", id = offerId, data = localCandidates }, token).ConfigureAwait(false);
                            var path = await quicPeer.CompleteTunnelAsync(sdp, turn, token).ConfigureAwait(false);
                            await SendAsync(new { type = "rtc.state", id = offerId, data = "connected" }, token).ConfigureAwait(false);
                            report($"控制端已接入（{path.Label}）· 转发 127.0.0.1:{adbPort}");

                            quicMux = new QuicTunnelMux(quicPeer, token, _ => sessionCts.Cancel());
                            var discCh = quicMux.OpenChannel("Discovery");
                            var tcpCh = quicMux.OpenChannel("ForwardTcp");
                            _ = quicMux.OpenChannel("ForwardUdp");
                            tcpBridge = new AdbRelayTcpBridge(adbPort, token);
                            tcpBridge.Attach(tcpCh);
                            discCh.Send([2]);
                            _ = Task.Run(() => quicMux.RunReadLoopAsync(), token);
                            continue;
                        }

                        if (!RTCSessionDescriptionInit.TryParse(sdp, out var offer) || offer.type != RTCSdpType.offer)
                            throw new InvalidDataException("invalid_offer");

                        var rtcConfig = new RTCConfiguration();
                        string? turnEndpoint = null;
                        if (!string.IsNullOrEmpty(stunUrl))
                            rtcConfig.iceServers = [new RTCIceServer { urls = stunUrl }];
                        if (allowTurn && relayDevicesUrl != null && hostCert != null)
                        {
                            var turn = await RelayTurnClient.RequestAsync(relayDevicesUrl, relayPin, hostCert, controllerId, token)
                                .ConfigureAwait(false);
                            rtcConfig.iceTransportPolicy = RTCIceTransportPolicy.relay;
                            rtcConfig.iceServers = [turn];
                            turnEndpoint = turn.urls;
                        }
                        if (relayDevicesUrl != null)
                        {
                            rtcConfig.X_BindAddress = await MediaSourceAddress.ChooseAsync(
                                relayDevicesUrl.DnsSafeHost, relayDevicesUrl.Port, token, turnEndpoint).ConfigureAwait(false);
                        }
                        else
                        {
                            rtcConfig.X_BindAddress = IPAddress.Loopback;
                        }

                        peer = new RTCPeerConnection(rtcConfig);
                        tcpBridge = new AdbRelayTcpBridge(adbPort, token);

                        peer.onicecandidate += cand =>
                        {
                            if (cand != null && !token.IsCancellationRequested)
                                _ = SendAsync(new { type = "rtc.ice", id = offerId, data = cand.toJSON() }, token);
                        };
                        peer.onconnectionstatechange += state =>
                        {
                            if (!token.IsCancellationRequested)
                                _ = SendAsync(new { type = "rtc.state", id = offerId, data = state.ToString() }, token);
                            if (state == RTCPeerConnectionState.connected)
                                report($"控制端已接入（公网 UDP）· 转发 127.0.0.1:{adbPort}");
                            else if (state is RTCPeerConnectionState.failed or RTCPeerConnectionState.closed)
                                sessionCts.Cancel();
                        };

                        var disc = await peer.createDataChannel("Discovery", new RTCDataChannelInit { ordered = true }).ConfigureAwait(false);
                        disc.onopen += () =>
                        {
                            try { disc.send(new byte[] { 2 }, 0, 1); } catch { }
                        };
                        var fwdTcp = await peer.createDataChannel("ForwardTcp", new RTCDataChannelInit { ordered = true }).ConfigureAwait(false);
                        tcpBridge.Attach(fwdTcp);
                        _ = await peer.createDataChannel("ForwardUdp", new RTCDataChannelInit { ordered = false, maxRetransmits = 0 }).ConfigureAwait(false);

                        if (peer.setRemoteDescription(offer) != SetDescriptionResultEnum.OK)
                            throw new InvalidDataException("offer_rejected");
                        answered = true;
                        foreach (var c in pendingIce) peer.addIceCandidate(c);
                        pendingIce.Clear();

                        var answer = peer.createAnswer();
                        await peer.setLocalDescription(answer).ConfigureAwait(false);
                        await SendAsync(new { type = "rtc.answer", id = offerId, data = answer.toJSON() }, token).ConfigureAwait(false);
                    }
                    else if (type == "rtc.original.ice")
                    {
                        var ice = JsonSerializer.Deserialize<RTCIceCandidateInit>(root.GetProperty("data").GetString()!, Json);
                        if (ice != null)
                        {
                            if (answered && peer != null) peer.addIceCandidate(ice);
                            else if (pendingIce.Count < 128) pendingIce.Add(ice);
                        }
                    }
                }
            }
        }
        finally
        {
            sessionCts.Cancel();
            if (tcpBridge != null) try { await tcpBridge.DisposeAsync().ConfigureAwait(false); } catch { }
            try { quicMux?.CloseAll(); } catch { }
            if (quicPeer != null) try { await quicPeer.DisposeAsync().ConfigureAwait(false); } catch { }
            try { peer?.Close("host_stopped"); } catch { }
            peer?.Dispose();
            sendGate.Dispose();
        }
    }

    internal static async Task<bool> UpgradeServerWebSocketAsync(Stream stream, CancellationToken ct)
    {
        byte[] buf = new byte[4096];
        int filled = 0;
        while (filled < buf.Length)
        {
            int n = await stream.ReadAsync(buf.AsMemory(filled, buf.Length - filled), ct).ConfigureAwait(false);
            if (n <= 0) return false;
            filled += n;
            string head = Encoding.ASCII.GetString(buf, 0, filled);
            int end = head.IndexOf("\r\n\r\n", StringComparison.Ordinal);
            if (end < 0) continue;
            string[] lines = head[..end].Split(["\r\n"], StringSplitOptions.RemoveEmptyEntries);
            if (lines.Length == 0 || !lines[0].StartsWith("GET /original", StringComparison.Ordinal))
            {
                await stream.WriteAsync("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n"u8.ToArray(), ct).ConfigureAwait(false);
                return false;
            }
            string? key = null;
            foreach (string line in lines.Skip(1))
            {
                int c = line.IndexOf(':');
                if (c > 0 && line[..c].Trim().Equals("Sec-WebSocket-Key", StringComparison.OrdinalIgnoreCase))
                    key = line[(c + 1)..].Trim();
            }
            if (string.IsNullOrEmpty(key)) return false;
            string accept = Convert.ToBase64String(SHA1.HashData(Encoding.ASCII.GetBytes(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")));
            string resp = $"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n";
            await stream.WriteAsync(Encoding.ASCII.GetBytes(resp), ct).ConfigureAwait(false);
            await stream.FlushAsync(ct).ConfigureAwait(false);
            return true;
        }
        return false;
    }

    private static async Task SendJsonAsync(WebSocket ws, object value, CancellationToken ct)
    {
        byte[] bytes = JsonSerializer.SerializeToUtf8Bytes(value);
        await ws.SendAsync(bytes.AsMemory(), WebSocketMessageType.Text, true, ct).ConfigureAwait(false);
    }

    private static async Task<JsonDocument> ReceiveJsonAsync(WebSocket ws, CancellationToken ct)
    {
        using var ms = new MemoryStream();
        byte[] buf = new byte[4096];
        ValueWebSocketReceiveResult part;
        do
        {
            part = await ws.ReceiveAsync(buf.AsMemory(), ct).ConfigureAwait(false);
            if (part.MessageType == WebSocketMessageType.Close) throw new EndOfStreamException();
            if (part.MessageType != WebSocketMessageType.Text || ms.Length + part.Count > 131072)
                throw new InvalidDataException("信令消息无效");
            ms.Write(buf, 0, part.Count);
        } while (!part.EndOfMessage);
        return JsonDocument.Parse(ms.ToArray());
    }

    private sealed class RelayDataStream(WebSocket ws) : Stream
    {
        private readonly SemaphoreSlim rGate = new(1, 1), wGate = new(1, 1);
        public override bool CanRead => true;
        public override bool CanWrite => true;
        public override bool CanSeek => false;
        public override long Length => throw new NotSupportedException();
        public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
        public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken ct = default)
        {
            if (buffer.Length == 0) return 0;
            await rGate.WaitAsync(ct).ConfigureAwait(false);
            try
            {
                while (true)
                {
                    var part = await ws.ReceiveAsync(buffer, ct).ConfigureAwait(false);
                    if (part.MessageType == WebSocketMessageType.Close) return 0;
                    if (part.MessageType != WebSocketMessageType.Binary) throw new IOException("Relay 数据流非二进制帧");
                    if (part.Count > 0) return part.Count;
                }
            }
            finally { rGate.Release(); }
        }
        public override async ValueTask WriteAsync(ReadOnlyMemory<byte> buffer, CancellationToken ct = default)
        {
            await wGate.WaitAsync(ct).ConfigureAwait(false);
            try
            {
                for (int off = 0; off < buffer.Length; off += 16384)
                    await ws.SendAsync(buffer.Slice(off, Math.Min(16384, buffer.Length - off)), WebSocketMessageType.Binary, true, ct).ConfigureAwait(false);
            }
            finally { wGate.Release(); }
        }
        public override int Read(byte[] buffer, int offset, int count) => ReadAsync(buffer.AsMemory(offset, count)).AsTask().GetAwaiter().GetResult();
        public override void Write(byte[] buffer, int offset, int count) => WriteAsync(buffer.AsMemory(offset, count)).AsTask().GetAwaiter().GetResult();
        public override Task FlushAsync(CancellationToken ct) => Task.CompletedTask;
        public override void Flush() { }
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
    }
}

// 客户端侧公网 UDP ADB 桥接器：通过 ForwardOnlyConnection 建立 WebRTC ICE/UDP/DTLS，
// 在本地回环分配临时端口映射到远端手机 127.0.0.1:<adbPort>，再无缝对接既有 AdbScreenStream。
internal sealed class AdbRelayClientBridge : IAsyncDisposable
{
    private readonly ForwardOnlyConnection connection;
    private int disposed;

    internal IPEndPoint LocalEndpoint { get; }
    internal string PathLabel => "公网 UDP 转发 · " + connection.Tunnel.PathLabel;
    internal string IcePathCode => connection.Tunnel.IcePathCode;
    internal long? Rtt => connection.Tunnel.TunnelRttMs;

    private AdbRelayClientBridge(ForwardOnlyConnection connection, int localPort)
    {
        this.connection = connection;
        LocalEndpoint = new IPEndPoint(IPAddress.Loopback, localPort);
    }

    internal static async Task<AdbRelayClientBridge> OpenAsync(NativeProfile profile, RelayAccountStore directory,
        Action<string> report, CancellationToken ct)
    {
        var bound = directory.LoadProfile() ?? throw new InvalidOperationException("请先在「连接公网」绑定本机后再使用公网 UDP 转发");
        string hostId = profile.HostId.Replace(":", "", StringComparison.Ordinal).Trim().ToLowerInvariant();
        if (hostId.Length != 64 || !hostId.All(Uri.IsHexDigit))
            throw new ArgumentException("请输入手机公网转发页显示的 64 位设备 ID");
        int phoneAdbPort = profile.GatewayPort is >= 1 and <= 65535 ? profile.GatewayPort : 5555;
        string gwName = string.IsNullOrWhiteSpace(profile.Gateway) ? "phone-adb" : profile.Gateway.Trim();
        string gwPin = string.IsNullOrWhiteSpace(profile.GatewayPin) ? hostId : profile.GatewayPin.Trim();
        if (bound.PinnedGateways != null && bound.PinnedGateways.TryGetValue(hostId, out var pinned) &&
            !string.Equals(pinned, gwPin, StringComparison.OrdinalIgnoreCase))
            throw new UnauthorizedAccessException("与公网账号中已确认的手机设备指纹不一致");

        var settings = TunnelSettings.Parse(IPAddress.Loopback, reverse: true, gwName, "38443",
            gwPin, bound.RelayUrl, bound.RelayPin, hostId, bound.StunUrl);
        var req = new ForwardOnlyRequest(settings, directory, bound.DeviceId, bound.AllowTurnFallback);
        report("正在经公网 UDP 隧道连接手机…");
        var conn = await ForwardOnlyConnection.ConnectAsync(req, report, _ => { }, ct).ConfigureAwait(false);
        try
        {
            var forward = conn.Tunnel.PortForward ?? throw new IOException("远端手机未就绪端口转发通道");
            int localPort = PickFreeLoopbackPort();
            forward.ApplyRules([new PortForwardRule("adb-relay", "手机 ADB", "tcp", localPort, false, "127.0.0.1", phoneAdbPort, true)]);
            await WaitRuleRunningAsync(forward, "adb-relay", ct).ConfigureAwait(false);
            return new AdbRelayClientBridge(conn, localPort);
        }
        catch
        {
            await conn.DisposeAsync().ConfigureAwait(false);
            throw;
        }
    }

    internal static async Task WaitRuleRunningAsync(PortForwardManager forward, string ruleId, CancellationToken ct)
    {
        long deadline = Environment.TickCount64 + 3000;
        while (true)
        {
            var status = forward.GetStatus(ruleId);
            if (!string.IsNullOrEmpty(status.Error))
                throw new IOException("本地转发监听失败：" + status.Error);
            if (status.Running) return;
            if (Environment.TickCount64 >= deadline)
                throw new TimeoutException("等待本地转发监听就绪超时");
            await Task.Delay(10, ct).ConfigureAwait(false);
        }
    }

    private static int PickFreeLoopbackPort()
    {
        for (int i = 0; i < 6; i++)
        {
            using var probe = new TcpListener(IPAddress.Loopback, 0);
            probe.Start();
            int port = ((IPEndPoint)probe.LocalEndpoint).Port;
            probe.Stop();
            if (port >= 1024) return port;
        }
        throw new IOException("无法分配本地临时回环端口");
    }

    public async ValueTask DisposeAsync()
    {
        if (Interlocked.Exchange(ref disposed, 1) != 0) return;
        await connection.DisposeAsync().ConfigureAwait(false);
    }
}
