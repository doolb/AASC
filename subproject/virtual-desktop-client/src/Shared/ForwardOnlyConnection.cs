using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography.X509Certificates;

namespace VirtualDesktopClient.Shared;

/// <summary>两个界面共用同一套直连参数。只有明确选择目录模式才加载公网绑定。</summary>
internal sealed record ForwardOnlyRequest(TunnelSettings Settings, RelayAccountStore Identity, string ControllerId,
    bool AllowTurn = false)
{
    internal bool WindowsPublic { get; init; }
    internal static string OfflineFingerprint(RelayAccountStore offline)
    {
        var (certificate, fingerprint) = offline.EnsureCertificate("aasc-vd-lan");
        certificate.Dispose();
        return fingerprint;
    }

    internal static ForwardOnlyRequest Lan(string? address, string? port, string? gatewayPin,
        RelayAccountStore offline, RelayAccountStore directory, bool useDirectory, string? hostId)
    {
        string value = address?.Trim() ?? "";
        if (!TunnelSettings.TryAddress(value, false, out IPAddress ip, gateway: true) || value.Contains('%'))
            throw new ArgumentException("请填写本机回环、IPv4 私网或 IPv6 ULA 地址");
        if (ip.AddressFamily == AddressFamily.InterNetwork)
        {
            byte[] bytes = ip.GetAddressBytes();
            bool local = bytes[0] is 127 or 10 || (bytes[0] == 172 && bytes[1] is >= 16 and <= 31) ||
                (bytes[0] == 192 && bytes[1] == 168);
            if (!local || value != ip.ToString()) throw new ArgumentException("请填写完整的 IPv4 私网或回环地址");
        }
        RelayAccountProfile? profile = useDirectory
            ? directory.LoadProfile() ?? throw new InvalidOperationException("目录授权需要先在「连接公网」绑定本机")
            : null;
        TunnelSettings settings = TunnelSettings.Parse(ip, false, null, port, gatewayPin,
            profile?.RelayUrl, profile?.RelayPin, useDirectory ? hostId : null, "");
        return new(settings, useDirectory ? directory : offline, profile?.DeviceId ?? OfflineFingerprint(offline));
    }
}

/// <summary>仅转发连接持有证书直至信令任务停止。成功交付给界面之前，失败和取消由本方法回收。</summary>
internal sealed class ForwardOnlyConnection(OriginalTunnelClient tunnel, X509Certificate2 certificate) : IAsyncDisposable
{
    internal OriginalTunnelClient Tunnel => tunnel;

    internal static async Task<ForwardOnlyConnection> ConnectAsync(ForwardOnlyRequest request,
        Action<string> progress, Action<Exception> failed, CancellationToken cancel)
    {
        cancel.ThrowIfCancellationRequested();
        TunnelSettings settings = request.Settings;
        var (cert, id) = request.Identity.EnsureCertificate();
        try
        {
            if (request.ControllerId.Length > 0 && !string.Equals(request.ControllerId, id, StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("本机证书已变更，请重新核对设备指纹");
            OriginalTunnelOptions options = new(settings.Gateway, settings.GatewayPin, cert,
                settings.Directory, settings.DirectoryPin, settings.HostId, settings.Stun, settings.Reverse)
            {
                WindowsPublic = request.WindowsPublic, RetryDirect = request.WindowsPublic,
                AllowTurn = settings.Reverse && request.AllowTurn,
                EnableForward = true,
                ForwardOnly = true,
                Progress = progress
            };
            OriginalTunnelClient created = await OriginalTunnelClient.ConnectAsync(options, failed, cancel).ConfigureAwait(false);
            return new(created, cert);
        }
        catch { cert.Dispose(); throw; }
    }

    public async ValueTask DisposeAsync()
    {
        try { await tunnel.DisposeAsync().ConfigureAwait(false); }
        finally { certificate.Dispose(); }
    }
}
