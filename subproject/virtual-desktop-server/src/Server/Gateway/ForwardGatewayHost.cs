using System.Net.Security;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using Aasc.Streamer.BrowserMedia;
using VirtualDesktop.Server.Config;
using VirtualDesktop.Server.Tunnel;
using static Aasc.Streamer.BrowserMedia.OriginalWebSocket;

namespace VirtualDesktop.Server.Gateway;

internal sealed record ServiceStatus(DateTimeOffset Updated, bool LanListening, bool ReverseOnline, int Sessions);

/// <summary>同一宿主共用会话预算。静态信任、目录授权和反向路由在 TLS 前已分流。</summary>
internal sealed class ForwardGatewayHost(PrivateDirectory dir, ServerConfig config, X509Certificate2 gateway,
    X509Certificate2? host, OriginalConnectionGrant? grants, SemaphoreSlim slots)
{
    private readonly ForwardPolicy policy = new(config);
    private volatile bool online;

    internal static async Task RunAsync(PrivateDirectory dir, CancellationToken cancel)
    {
        using var running = dir.Lock("run.lock");
        ServerConfig config = ServerConfig.Load(dir);
        if (!config.Lan.Enabled && !config.Relay.Enabled) throw new InvalidDataException("no_listener");
        Identities identities = new(dir);
        using X509Certificate2 gateway = identities.Gateway(config.GatewayName);
        using X509Certificate2? host = config.NeedsDirectory ? identities.Host(config.Relay.HostId) : null;
        using OriginalConnectionGrant? grants = config.NeedsDirectory ? identities.Grants(config.Relay.HostId) : null;
        using SemaphoreSlim slots = new(config.MaxSessions, config.MaxSessions);
        ForwardGatewayHost server = new(dir, config, gateway, host, grants, slots);
        using LanTlsListener? lan = config.Lan.Enabled ? new(config, false) : null;
        using LanTlsListener? reverse = config.Relay.Enabled ? new(config, true) : null;
        using CancellationTokenSource lifetime = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        List<Task> services = [server.ReportAsync(lifetime.Token)];
        if (lan != null) services.Add(lan.AcceptAsync(server.ServeAsync, lifetime.Token));
        if (reverse != null)
        {
            services.Add(reverse.AcceptAsync(server.ServeAsync, lifetime.Token));
            services.Add(RelayBridgeHost.RunAsync(config, host!, gateway, state => server.online = state, lifetime.Token));
        }
        // 任一监听器异常退出都要停止其余服务，防止状态误报或后台路由继续使用已释放的证书。
        await Task.WhenAny(services);
        lifetime.Cancel();
        try { await Task.WhenAll(services); }
        catch (OperationCanceledException) when (cancel.IsCancellationRequested) { }
    }

    private async Task ReportAsync(CancellationToken cancel)
    {
        ServiceStatus? last = null;
        while (!cancel.IsCancellationRequested)
        {
            ServiceStatus current = new(DateTimeOffset.UtcNow, config.Lan.Enabled, online, config.MaxSessions - slots.CurrentCount);
            if (last == null || current.ReverseOnline != last.ReverseOnline || current.Sessions != last.Sessions ||
                current.Updated - last.Updated >= TimeSpan.FromSeconds(10))
            {
                dir.Write("status.json", JsonSerializer.SerializeToUtf8Bytes(current, ServerConfig.Json));
                last = current;
            }
            await Task.Delay(1000, cancel);
        }
    }

    private bool TrustedNow(byte[] fingerprint)
    {
        ServerConfig live = ServerConfig.Load(dir);
        return live.Lan is { Enabled: true, Auth: "pins" } && live.Trusted(fingerprint);
    }

    private async Task ServeAsync(LanTlsListener listener, TcpClient tcp, CancellationToken cancel)
    {
        using (tcp)
        using (CancellationTokenSource session = CancellationTokenSource.CreateLinkedTokenSource(cancel))
        using (CancellationTokenSource handshake = CancellationTokenSource.CreateLinkedTokenSource(session.Token))
        {
            handshake.CancelAfter(TimeSpan.FromSeconds(10));
            try
            {
                tcp.NoDelay = true;
                byte[]? identity = null;
                DateTime expires = gateway.NotAfter.ToUniversalTime();
                bool Validate(object _, X509Certificate? remote, X509Chain? chain, SslPolicyErrors errors)
                {
                    if (remote is not X509Certificate2 leaf || !Identities.ValidNow(leaf) || !Identities.ValidNow(gateway))
                        return false;
                    byte[] hash = SHA256.HashData(leaf.RawData);
                    if (listener.Mode == Entry.Pins && !TrustedNow(hash)) return false;
                    if (leaf.NotAfter.ToUniversalTime() < expires) expires = leaf.NotAfter.ToUniversalTime();
                    identity = hash;
                    return true;
                }
                using SslStream tls = new(tcp.GetStream(), false, Validate);
                await tls.AuthenticateAsServerAsync(new SslServerAuthenticationOptions
                {
                    ServerCertificate = gateway,
                    ClientCertificateRequired = true,
                    AllowTlsResume = false,
                    AllowRenegotiation = false,
                    EnabledSslProtocols = SslProtocols.Tls12 | SslProtocols.Tls13,
                    CertificateChainPolicy = new X509ChainPolicy
                    {
                        DisableCertificateDownloads = true,
                        RevocationMode = X509RevocationMode.NoCheck
                    }
                }, handshake.Token);
                if (identity == null || !tls.IsMutuallyAuthenticated) return;
                await Upgrade(tls, listener.Endpoint.Address, listener.Endpoint.Port, gateway, "-", handshake.Token, listener.Authority);
                using WebSocket socket = WebSocket.CreateFromStream(tls, new WebSocketCreationOptions
                {
                    IsServer = true, KeepAliveInterval = TimeSpan.FromSeconds(20), KeepAliveTimeout = TimeSpan.FromSeconds(10)
                });
                if (!slots.Wait(0)) return;
                try { await SessionAsync(listener, socket, identity, expires, session, handshake); }
                finally { slots.Release(); }
            }
            catch (Exception error) when (!cancel.IsCancellationRequested)
            {
                // 异常文本可能包含 SDP、JSON 或远端地址。只输出受控的类型和阶段。
                if (error is not (OperationCanceledException or WebSocketException or EndOfStreamException))
                    Console.Error.WriteLine($"连接结束  {listener.Mode}  {error.GetType().Name}");
            }
            catch (Exception) when (cancel.IsCancellationRequested) { }
        }
    }

    private async Task SessionAsync(LanTlsListener listener, WebSocket socket, byte[] identity, DateTime expires,
        CancellationTokenSource session, CancellationTokenSource handshake)
    {
        string controller = Convert.ToHexStringLower(identity);
        bool pins = listener.Mode == Entry.Pins;
        using OriginalAuthorization? auth = pins ? null : new(grants!, controller, 0);
        if (auth != null)
        {
            if (!Identities.ValidNow(host!)) throw new InvalidDataException("host_expired");
            if (host!.NotAfter.ToUniversalTime() < expires) expires = host.NotAfter.ToUniversalTime();
            await auth.StartWatchAsync(config.Relay.Endpoint("/rendezvous/host"), config.Relay.Pin, host, handshake.Token);
        }

        Task monitor = SuperviseAsync(auth, identity, expires, session);
        try
        {
            bool allowed = pins || await AuthenticateAsync(socket, controller, handshake.Token);
            handshake.Token.ThrowIfCancellationRequested();
            await Send(socket, new { type = "gateway.ready", protocol = 2, portForward = allowed,
                forwardOnly = allowed, pluginChannel = false, rttProbe = true }, null, handshake.Token);
            if (!allowed) return;
            handshake.CancelAfter(Timeout.InfiniteTimeSpan);
            ForwardOnlySession tunnel = new(config, policy, listener, host, controller, socket);
            await tunnel.RunAsync(session.Token);
        }
        finally
        {
            session.Cancel();
            await monitor;
        }
    }

    private async Task<bool> AuthenticateAsync(WebSocket socket, string controller, CancellationToken cancel)
    {
        static string Challenge() => OriginalConnectionGrant.Encode(RandomNumberGenerator.GetBytes(32));
        string challenge = Challenge(), forwardChallenge = Challenge();
        await Send(socket, new { type = "gateway.challenge", protocol = 1, challenge, forwardChallenge }, null, cancel);
        using JsonDocument message = JsonDocument.Parse(await Receive(socket, cancel), new JsonDocumentOptions { AllowDuplicateProperties = false });
        JsonElement root = message.RootElement;
        if (root.GetProperty("type").GetString() != "gateway.authenticate" ||
            !grants!.Verify(root.GetProperty("token").GetString() ?? "", controller, challenge, out _))
            throw new InvalidDataException("invalid_grant");
        return root.TryGetProperty("forwardToken", out JsonElement token) && token.ValueKind == JsonValueKind.String &&
            grants.VerifyPluginScope(token.GetString()!, controller, forwardChallenge, "port.forward");
    }

    private async Task SuperviseAsync(OriginalAuthorization? auth, byte[] identity, DateTime expires, CancellationTokenSource session)
    {
        // watch 必须在质询之前已开始消费。静态模式单独复查本机名单，不能从动态授权降级。
        using CancellationTokenSource limit = CancellationTokenSource.CreateLinkedTokenSource(session.Token);
        try
        {
            if (auth != null)
            {
                Task watch = auth.WatchAsync(limit.Token);
                try
                {
                    while (!limit.IsCancellationRequested && !watch.IsCompleted && DateTime.UtcNow < expires)
                        await Task.WhenAny(watch, Task.Delay(1000, limit.Token));
                }
                finally { limit.Cancel(); await watch; }
                return;
            }
            while (!limit.IsCancellationRequested && DateTime.UtcNow < expires && TrustedNow(identity))
                await Task.Delay(1000, limit.Token);
        }
        catch (OperationCanceledException) when (limit.IsCancellationRequested) { }
        finally { session.Cancel(); }
    }
}
