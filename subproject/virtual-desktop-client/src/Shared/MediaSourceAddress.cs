using System.Net;
using System.Net.Sockets;

namespace VirtualDesktopClient.Shared;

/// <summary>用内核路由表选出本机 ICE 地址。UDP Connect 只选择路由，不向候选发送探测内容。</summary>
internal static class MediaSourceAddress
{
    internal static async Task<IPAddress> ChooseAsync(string host,int port,CancellationToken cancel,string? turnUrl=null)
    {
        if(turnUrl!=null){
            // 已验证的 TURN URL 不一定与控制通道同一地址族，按实际中转服务选出口。
            if(!turnUrl.StartsWith("turn:",StringComparison.OrdinalIgnoreCase)||
                !Uri.TryCreate("udp://"+turnUrl.Substring(5),UriKind.Absolute,out var relay)||relay.Port<1||
                relay.UserInfo.Length!=0||relay.AbsolutePath!="/"||relay.Fragment.Length!=0)
                throw new ArgumentException("无法确认中转地址");
            host=relay.DnsSafeHost;port=relay.Port;
        }
        cancel.ThrowIfCancellationRequested();
        if(IPAddress.TryParse(host,out var ip))return Choose([ip],port);
        try{
            using var timeout=CancellationTokenSource.CreateLinkedTokenSource(cancel);
            timeout.CancelAfter(TimeSpan.FromSeconds(5));
            var addresses=await Dns.GetHostAddressesAsync(host,timeout.Token);
            return Choose(addresses,port);
        }catch(OperationCanceledException)when(!cancel.IsCancellationRequested){throw new TimeoutException("解析媒体地址超时");}
        catch(SocketException){throw new InvalidOperationException("无法解析媒体地址，请检查地址和当前网络");}
    }

    internal static IPAddress Choose(IEnumerable<IPAddress> addresses,int port)
    {
        foreach(var address in addresses){
            var target=address.IsIPv4MappedToIPv6?address.MapToIPv4():address;
            if(target.Equals(IPAddress.Any)||target.Equals(IPAddress.IPv6Any)||target.IsIPv6Multicast||
               target.AddressFamily==AddressFamily.InterNetwork&&target.GetAddressBytes()[0]>=224)continue;
            try{
                using var route=new UdpClient(target.AddressFamily);
                route.Connect(target,port);
                if(route.Client.LocalEndPoint is IPEndPoint endpoint&&!endpoint.Address.Equals(IPAddress.Any)&&
                    !endpoint.Address.Equals(IPAddress.IPv6Any))return endpoint.Address;
            }catch(SocketException){/* 例如仅有 IPv4 路由时，尝试同一目标的下一条 DNS 结果。 */}
            catch(PlatformNotSupportedException){}
        }
        throw new InvalidOperationException("没有到媒体端点的可用本地路由，请核对网卡或切换网络后重试");
    }
}
