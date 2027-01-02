using System.IO;
using System.Net.Http;
using System.Net.Security;
using System.Net.WebSockets;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using static VirtualDesktopClient.Shared.OfficePeer;

namespace VirtualDesktopClient.Shared;

/// <summary>来自已绑定设备的只读快照。连接所有者释放本次取出的证书，任何一轮重试都不得重新读取 UI 目标。</summary>
internal sealed record PublicOfficeOptions(Uri Gateway, string GatewayFingerprint, X509Certificate2 Certificate,
    Uri Relay, string RelayFingerprint, string HostId, string StunServer, bool AllowTurn, string HostName);

internal partial class PluginSessionClient
{
    internal OfficePath? OfficeRoute => (socket as OfficeClientSocket)?.PathInfo;
    internal bool OfficeExtendedGateway => (socket as OfficeClientSocket)?.ExtendedGateway ?? true;

    internal async Task ConnectPublicOfficeAsync(PublicOfficeOptions options, CancellationToken cancel)
    {
        using var connect = CancellationTokenSource.CreateLinkedTokenSource(stop.Token, cancel);
        OfficeClientSocket link = await PublicOfficeConnection.OpenAsync(options, Status, connect.Token);
        try
        {
            connect.Token.ThrowIfCancellationRequested();
            socket.Dispose();
            socket = link;
            pump = ReceiveAsync();
            await ready.Task.WaitAsync(TimeSpan.FromSeconds(8), connect.Token);
            if (!Capabilities.TryGetProperty("office", out var office) || office.ValueKind != JsonValueKind.True)
                throw new NotSupportedException("当前宿主不支持办公连接");
            Status?.Invoke("公网办公 · " + link.PathInfo.Label);
            StartHeartbeat();
        }
        catch { link.Dispose(); throw; }
    }
}

internal static class PublicOfficeConnection
{
    internal static async Task<OfficeClientSocket> OpenAsync(PublicOfficeOptions options, Action<string>? status,
        CancellationToken cancel)
    {
        if (!Installed) throw new FileNotFoundException("缺少 OfficeTransport，请重新检查更新或安装完整客户端");
        string[] routes = options.AllowTurn ? ["direct", "turn-udp", "turn-tcp"] : ["direct", "direct"];
        bool canRetryTcp = false;
        for (int i = 0; i < routes.Length; i++)
        {
            cancel.ThrowIfCancellationRequested();
            status?.Invoke(routes[i] switch
            {
                "direct" when i > 0 => "上次 UDP 不可达 · 正在更换端口重试直连（2/2）…",
                "direct" => "公网办公 · 验证宿主并尝试 UDP 直连…",
                "turn-udp" => "UDP 直连不可达 · 尝试已允许的 TURN 中转…",
                _ => "UDP 中转不可达 · 尝试 TURN TCP…"
            });
            try { return await AttemptAsync(options, routes[i], cancel, enabled => canRetryTcp = enabled); }
            catch (OfficeIceException) when (i + 1 < routes.Length && (i == 0 || canRetryTcp) && !cancel.IsCancellationRequested)
            {
                // 只有 ICE 无可用路径才重新申请授权。给目录留出回收上一轮配对的时间。
                await Task.Delay(250, cancel);
            }
            catch (OperationCanceledException) when (!cancel.IsCancellationRequested)
            {
                throw new TimeoutException("等待公网办公认证或连接超时");
            }
        }
        throw new IOException("没有可用的办公路径");
    }

    // Relay 仅转送端到端 TLS 信令。路由只可供这一次握手使用，不能复用或跟随重定向。
    internal static async Task<OfficeClientSocket> AttemptAsync(PublicOfficeOptions options, string mode, CancellationToken cancel, Action<bool>? fallback = null)
    {
        if (mode != "direct" && !(options.AllowTurn && mode is "turn-udp" or "turn-tcp"))
            throw new UnauthorizedAccessException("本次未允许中转");
        if (options.Gateway.Scheme != Uri.UriSchemeWss || options.Relay.Scheme != Uri.UriSchemeWss ||
            string.IsNullOrWhiteSpace(options.GatewayFingerprint) || string.IsNullOrWhiteSpace(options.RelayFingerprint))
            throw new InvalidDataException("公网办公要求已固定身份的安全网关");
        using var setup = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        setup.CancelAfter(TimeSpan.FromSeconds(65));
        CancellationToken deadline = setup.Token;
        var signal = new ClientWebSocket();
        signal.Options.KeepAliveInterval = TimeSpan.FromSeconds(8);
        signal.Options.KeepAliveTimeout = TimeSpan.FromSeconds(15);
        HttpMessageInvoker? http = null;
        RelayWebSocketStream? route = null;
        OfficePeer? peer = null;
        try
        {
            Uri relay = options.Relay;
            string pin = options.RelayFingerprint;
            X509Certificate2 cert = options.Certificate;
            string host = options.HostId;
            route = await RelayWebSocketStream.ConnectAsync(relay, pin, cert, host, deadline).ConfigureAwait(false);
            int taken = 0;
            http = new HttpMessageInvoker(new SocketsHttpHandler
            {
                UseProxy = false, AllowAutoRedirect = false,
                ConnectCallback = (_, _) =>
                {
                    if (Interlocked.Exchange(ref taken, 1) != 0) throw new IOException("办公信令不能重复使用");
                    return ValueTask.FromResult<Stream>(route);
                },
                SslOptions = new SslClientAuthenticationOptions
                {
                    ClientCertificates = new X509CertificateCollection { cert },
                    RemoteCertificateValidationCallback = RelayDirectoryClient.CertificateValidator(options.GatewayFingerprint)
                }
            }, true);
            await signal.ConnectAsync(options.Gateway, http, deadline).ConfigureAwait(false);
            JsonElement welcome = await ExpectAsync(signal, "gateway.challenge", deadline).ConfigureAwait(false);
            if (!welcome.TryGetProperty("officeVersion", out var version) || version.GetInt32() != 1)
                throw new NotSupportedException("该电脑需要更新 Windows 公网办公网关");
            bool extendedGateway = welcome.TryGetProperty("officeExtended", out var extEl) && extEl.ValueKind == JsonValueKind.True;
            string grant = await RelayDirectoryClient.GrantAsync(relay, pin, cert, host, Challenge(welcome), deadline).ConfigureAwait(false);
            await SignalAsync(signal, new { type = "gateway.authenticate", token = grant, office = mode }, deadline).ConfigureAwait(false);
            JsonElement request = await ExpectAsync(signal, "office.challenge", deadline).ConfigureAwait(false);
            string token = await RelayDirectoryClient.GrantPluginAsync(relay, pin, cert, host, Challenge(request), deadline).ConfigureAwait(false);
            await SignalAsync(signal, new { type = "office.authorize", token }, deadline).ConfigureAwait(false);
            await ExpectAsync(signal, "office.gather", deadline).ConfigureAwait(false);
            var turn = mode == "direct" ? null : await RelayTurnClient.RequestAsync(relay, pin, cert, host,
                deadline, mode == "turn-tcp", fallback).ConfigureAwait(false);
            if (turn != null)
                await SignalAsync(signal, new { type = "office.turn", tcp = turn.urls.EndsWith("?transport=tcp", StringComparison.Ordinal) },
                    deadline).ConfigureAwait(false);
            peer = new OfficePeer();
            using var abort = deadline.Register(peer.Abort);
            string stun = string.IsNullOrWhiteSpace(options.StunServer) ? $"stun:{relay.Host}:{relay.Port}" : options.StunServer;
            await peer.NegotiateAsync(signal, false, stun, turn, deadline).ConfigureAwait(false);
            deadline.ThrowIfCancellationRequested();
            return new OfficeClientSocket(peer, signal, http, route, extendedGateway);
        }
        catch
        {
            if (peer != null) await peer.DisposeAsync().ConfigureAwait(false);
            signal.Dispose();
            http?.Dispose();
            route?.Dispose();
            throw;
        }
    }

    private static string Challenge(JsonElement request) =>
        request.GetProperty("challenge").GetString() is { Length: 43 } value ? value :
            throw new InvalidDataException("办公授权挑战无效");
}
