using System;
using System.Net;
using System.Net.Sockets;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    /// <summary>
    /// Phase 4B 宿主机端口转发目标网段安全守卫：
    /// 放行宿主机本机回环（127.0.0.0/8, ::1）与宿主机局域网私网地址（RFC1918 / IPv6 ULA / IPv6 Link-Local），
    /// 严格拒绝域名解析、公网 IP、云元数据（169.254.0.0/16）、通配地址（0.0.0.0/::）、广播与多播地址。
    /// </summary>
    internal static class ForwardTargetPolicy
    {
        internal static bool IsAllowed(string? host, int port, bool isUdp, out IPAddress? normalized)
        {
            normalized = null;
            if (port < 1 || port > 65535 || string.IsNullOrWhiteSpace(host)) return false;
            string trimmed = host!.Trim();
            if (trimmed.Length > 64 || !IPAddress.TryParse(trimmed, out IPAddress? ip)) return false;
            if (ip.IsIPv4MappedToIPv6) ip = ip.MapToIPv4();

            if (ip.AddressFamily == AddressFamily.InterNetwork)
            {
                byte[] b = ip.GetAddressBytes();
                // 拒绝 0.0.0.0/8、广播 255.255.255.255、组播 224.0.0.0/4、APIPA/云元数据 169.254.0.0/16 与全部公网 IP。
                bool allowed = b[0] == 127 ||
                               b[0] == 10 ||
                               (b[0] == 172 && b[1] >= 16 && b[1] <= 31) ||
                               (b[0] == 192 && b[1] == 168);
                if (!allowed) return false;
                // UDP 单播模式额外拒绝 .255 常见子网广播尾址（回环 127.x 除外）。
                if (isUdp && b[0] != 127 && b[3] == 255) return false;
                normalized = ip;
                return true;
            }

            if (ip.AddressFamily == AddressFamily.InterNetworkV6)
            {
                if (ip.Equals(IPAddress.IPv6None) || ip.Equals(IPAddress.IPv6Any) || ip.IsIPv6Multicast) return false;
                if (IPAddress.IsLoopback(ip))
                {
                    normalized = ip;
                    return true;
                }
                byte[] b = ip.GetAddressBytes();
                bool ula = (b[0] & 0xFE) == 0xFC;
                bool linkLocal = b[0] == 0xFE && (b[1] & 0xC0) == 0x80;
                if (!ula && !linkLocal) return false;
                normalized = ip;
                return true;
            }

            return false;
        }
    }
}
