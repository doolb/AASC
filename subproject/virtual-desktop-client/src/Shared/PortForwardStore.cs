using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text.Json;

namespace VirtualDesktopClient.Shared;

/// <summary>
/// 单条 TCP / UDP 端口转发规则（支持正向「远端→本地」与反向「本地→远端」），不含任何凭据。
/// 正向（Direction="forward"）：本机监听 LocalPort → 远端宿主访问 RemoteHost:RemotePort。
/// 反向（Direction="reverse"）：远端宿主监听 RemotePort → 本机控制端访问 RemoteHost(本地目标 IP):LocalPort。
/// </summary>
internal sealed record PortForwardRule(
    string Id,
    string Name,
    string Protocol,
    int LocalPort,
    bool BindAll,
    string RemoteHost,
    int RemotePort,
    bool Enabled = true,
    string Direction = "forward")
{
    internal bool IsReverse => string.Equals(Direction, "reverse", StringComparison.OrdinalIgnoreCase);

    internal string ListenDisplay => IsReverse
        ? "远端 " + (BindAll ? "0.0.0.0" : "127.0.0.1") + ":" + RemotePort
        : (BindAll ? "0.0.0.0" : "127.0.0.1") + ":" + LocalPort;

    internal string TargetDisplay
    {
        get
        {
            string formattedHost = RemoteHost.Contains(':') ? "[" + RemoteHost + "]" : RemoteHost;
            return IsReverse
                ? "本地 " + formattedHost + ":" + LocalPort
                : formattedHost + ":" + RemotePort;
        }
    }

    internal string Summary => (string.IsNullOrWhiteSpace(Name) ? "" : Name + " · ") +
        (IsReverse ? "反向 " : "") +
        $"{Protocol.ToUpperInvariant()} {ListenDisplay} → {TargetDisplay}";

    internal static PortForwardRule Normalize(PortForwardRule raw)
    {
        string proto = (raw.Protocol ?? "tcp").Trim().ToLowerInvariant();
        if (proto is not ("tcp" or "udp")) throw new ArgumentException("协议仅支持 tcp 或 udp");
        string dir = string.IsNullOrWhiteSpace(raw.Direction) ? "forward" : raw.Direction.Trim().ToLowerInvariant();
        if (dir is not ("forward" or "reverse")) throw new ArgumentException("转发方向仅支持 forward 或 reverse");
        bool reverse = dir == "reverse";
        if (reverse)
        {
            if (raw.RemotePort is < 1024 or > 65535) throw new ArgumentException("远端监听端口必须在 1024–65535 之间");
            if (raw.LocalPort is < 1 or > 65535) throw new ArgumentException("本地目标端口必须在 1–65535 之间");
        }
        else
        {
            if (raw.LocalPort is < 1024 or > 65535) throw new ArgumentException("本地监听端口必须在 1024–65535 之间");
            if (raw.RemotePort is < 1 or > 65535) throw new ArgumentException("远端目标端口必须在 1–65535 之间");
        }
        string host = (raw.RemoteHost ?? "").Trim();
        if (!IsAllowedTargetIp(host, proto == "udp", out var ip) || ip == null)
            throw new ArgumentException(reverse
                ? "本地目标仅允许本机回环（127.0.0.1/::1）或局域网私网 IP（10/8、172.16/12、192.168/16、fc00::/7、fe80::/10）"
                : "远端目标仅允许宿主机本机（127.0.0.1/::1）或宿主机局域网私网 IP（10/8、172.16/12、192.168/16、fc00::/7、fe80::/10）");
        string cleanName = new string((raw.Name ?? "").Trim().Where(c => !char.IsControl(c)).Take(48).ToArray());
        string id = string.IsNullOrWhiteSpace(raw.Id) ? Guid.NewGuid().ToString("N")[..12] : raw.Id.Trim();
        return new PortForwardRule(id, cleanName, proto, raw.LocalPort, raw.BindAll, ip.ToString(), raw.RemotePort, raw.Enabled, dir);
    }

    internal static bool IsAllowedTargetIp(string host, bool isUdp, out IPAddress? normalized)
    {
        normalized = null;
        if (string.IsNullOrWhiteSpace(host) || host.Length > 64 || !IPAddress.TryParse(host, out var ip)) return false;
        if (ip.IsIPv4MappedToIPv6) ip = ip.MapToIPv4();
        if (ip.AddressFamily == AddressFamily.InterNetwork)
        {
            byte[] b = ip.GetAddressBytes();
            bool ok = b[0] == 127 || b[0] == 10 || (b[0] == 172 && b[1] is >= 16 and <= 31) || (b[0] == 192 && b[1] == 168);
            if (!ok) return false;
            if (isUdp && b[0] != 127 && b[3] == 255) return false;
            normalized = ip;
            return true;
        }
        if (ip.AddressFamily == AddressFamily.InterNetworkV6)
        {
            if (ip.Equals(IPAddress.IPv6Any) || ip.Equals(IPAddress.IPv6None) || ip.IsIPv6Multicast) return false;
            if (IPAddress.IsLoopback(ip)) { normalized = ip; return true; }
            byte[] b = ip.GetAddressBytes();
            bool ula = (b[0] & 0xFE) == 0xFC;
            bool ll = b[0] == 0xFE && (b[1] & 0xC0) == 0x80;
            if (!ula && !ll) return false;
            normalized = ip;
            return true;
        }
        return false;
    }
}

/// <summary>本地持久化端口转发规则列表（按本机用户目录保存，不上传服务器）。</summary>
internal sealed class PortForwardStore
{
    private readonly string path;
    private static readonly JsonSerializerOptions Json = new() { WriteIndented = true, PropertyNameCaseInsensitive = true };

    internal PortForwardStore(string filePath) { path = filePath; }

    internal List<PortForwardRule> Load()
    {
        try
        {
            if (!File.Exists(path)) return [];
            var raw = JsonSerializer.Deserialize<List<PortForwardRule>>(File.ReadAllText(path), Json) ?? [];
            var list = new List<PortForwardRule>(raw.Count);
            foreach (var item in raw.Take(32))
            {
                try { list.Add(PortForwardRule.Normalize(item)); }
                catch (Exception) { }
            }
            return list;
        }
        catch (Exception) { return []; }
    }

    internal void Save(IEnumerable<PortForwardRule> rules)
    {
        var normalized = rules.Take(32).Select(PortForwardRule.Normalize).ToList();
        string? dir = Path.GetDirectoryName(path);
        if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
        string tmp = path + ".tmp";
        File.WriteAllText(tmp, JsonSerializer.Serialize(normalized, Json));
        File.Move(tmp, path, overwrite: true);
    }
}
