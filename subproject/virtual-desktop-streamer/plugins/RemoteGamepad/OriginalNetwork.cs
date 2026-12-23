using System.Linq;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    /// <summary>网关、插件和工作进程使用同一地址策略，不从远程 Host 头或 ICE 消息扩大监听范围。</summary>
    internal static class OriginalNetwork
    {
        internal static bool Local(IPAddress address)
        {
            byte[] bytes=address.GetAddressBytes();
            if(address.AddressFamily==AddressFamily.InterNetworkV6)
                return address.ScopeId==0&&(address.Equals(IPAddress.IPv6Loopback)||(bytes[0]&0xfe)==0xfc);
            return address.AddressFamily==AddressFamily.InterNetwork&&
                (bytes[0]==127||bytes[0]==10||bytes[0]==172&&bytes[1]>=16&&bytes[1]<=31||
                 bytes[0]==192&&bytes[1]==168||bytes[0]==169&&bytes[1]==254);
        }

        internal static bool Assigned(IPAddress address)=>Local(address)&&(IPAddress.IsLoopback(address)||
            NetworkInterface.GetAllNetworkInterfaces().SelectMany(n=>n.GetIPProperties().UnicastAddresses).Any(item=>item.Address.Equals(address)));
    }
}
