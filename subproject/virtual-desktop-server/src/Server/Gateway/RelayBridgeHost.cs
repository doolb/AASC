using System.Net;
using System.Security.Cryptography.X509Certificates;
using Aasc.Streamer.BrowserMedia;
using VirtualDesktop.Server.Config;

namespace VirtualDesktop.Server.Gateway;

/// <summary>外层宿主身份只用于目录操作，内层网关证书只用于控制端端到端认证。</summary>
internal static class RelayBridgeHost
{
    internal static Task RunAsync(ServerConfig config, X509Certificate2 host, X509Certificate2 gateway,
        Action<bool> online, CancellationToken cancel) =>
        OriginalReverseAgent.RunAsync(config.Relay.Endpoint("/rendezvous/host"), config.Relay.Pin, host,
            IPAddress.Loopback, config.GatewayPort, config.GatewayName, Identities.Fingerprint(gateway), online, cancel,
            monitorControl: true);
}
