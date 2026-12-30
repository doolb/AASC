using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    /// <summary>仅向已获准访问桌面的目录控制端提供一个可确认的普通插件地址。地址不授予任何本地权限。</summary>
    internal static class LanDeviceHint
    {
        internal static bool Allowed(int protocol, RemoteAccess access) =>
            protocol == 2 && access.RelayControllerId != null && !access.Assisted && !access.Expired && access.Delegated("media");

        private static bool Private(IPAddress ip) => ip.AddressFamily == AddressFamily.InterNetwork &&
            OriginalNetwork.Local(ip) && !IPAddress.IsLoopback(ip) && ip.GetAddressBytes()[0] != 169;

        // 明确监听的私网 IP 必须仍分配在本机。通配监听优先取有默认网关的接口，
        // 多个候选无法消歧时留给控制端手填，绝不使用 Host 请求头、回环隧道或客户端的地址。
        internal static string? Choose(string listen, int port, IEnumerable<(IPAddress Address, bool Gateway)> addresses)
        {
            if (port < 1024 || port > 65535 || !IPAddress.TryParse(listen, out IPAddress? bound)) return null;
            bool any = IPAddress.Any.Equals(bound);
            if (!any && !Private(bound!)) return null;
            var choices = addresses.Where(a => Private(a.Address) && (any || a.Address.Equals(bound))).ToArray();
            bool preferGateway = choices.Any(a => a.Gateway);
            IPAddress[] unique = choices.Where(a => a.Gateway == preferGateway).Select(a => a.Address).Distinct().Take(2).ToArray();
            return unique.Length == 1 ? unique[0].ToString() : null;
        }

        private static IEnumerable<(IPAddress, bool)> Interfaces()
        {
            foreach (var adapter in NetworkInterface.GetAllNetworkInterfaces())
            {
                if (adapter.OperationalStatus != OperationalStatus.Up ||
                    adapter.NetworkInterfaceType != NetworkInterfaceType.Ethernet &&
                    adapter.NetworkInterfaceType != NetworkInterfaceType.Wireless80211 &&
                    adapter.NetworkInterfaceType != NetworkInterfaceType.GigabitEthernet) continue;
                var info = adapter.GetIPProperties();
                bool gateway = info.GatewayAddresses.Any(g => g.Address.AddressFamily == AddressFamily.InterNetwork &&
                    !g.Address.Equals(IPAddress.Any));
                foreach (var entry in info.UnicastAddresses) yield return (entry.Address, gateway);
            }
        }

        internal static string? Resolve(int protocol, RemoteAccess access, string listen, int port)
        {
            if (!Allowed(protocol, access)) return null;
            // 接口枚举可能恰遇网络重新配置，提示失败不能影响原会话或改变鉴权结论。
            try { return Choose(listen, port, Interfaces()); }
            catch (Exception) { return null; }
        }
    }
}
