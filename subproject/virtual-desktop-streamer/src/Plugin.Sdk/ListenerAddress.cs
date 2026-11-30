using System;
using System.Net;

namespace Aasc.Streamer.Plugin.Sdk
{
    /// <summary>区分监听地址和媒体实际地址；不信任客户端提交的 Host 头。</summary>
    public static class ListenerAddress
    {
        public static string[] HttpPrefixes(string value, int port)
        {
            if (port < 1 || port > 65535) throw new ArgumentOutOfRangeException(nameof(port));
            IPAddress address = IPAddress.Parse(value);
            if (address.Equals(IPAddress.Any)) return new[] { "http://+:" + port + "/" };
            string prefix = new UriBuilder("http", address.ToString(), port, "/").Uri.AbsoluteUri;
            return IPAddress.IsLoopback(address) ? new[] { prefix } : new[] { prefix, "http://127.0.0.1:" + port + "/" };
        }

        public static string MediaAddress(string configured, IPAddress? local)
        {
            IPAddress address = IPAddress.Parse(configured);
            if (address.Equals(IPAddress.Any)) address = local ?? throw new InvalidOperationException("无法确定媒体本地端点");
            if (address.IsIPv4MappedToIPv6) address = address.MapToIPv4();
            if (address.Equals(IPAddress.Any) || address.Equals(IPAddress.IPv6Any))
                throw new InvalidOperationException("媒体不能连接通配地址");
            return address.ToString();
        }
    }
}
