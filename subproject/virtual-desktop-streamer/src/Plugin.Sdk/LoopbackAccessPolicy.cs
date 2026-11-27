using System;
using System.Net;

namespace Aasc.Streamer.Plugin.Sdk
{
    /// <summary>只信任真实回环连接和明确的本机网页来源；转发头不参与授权。</summary>
    public static class LoopbackAccessPolicy
    {
        public static bool IsAllowed(HttpListenerRequest request, params int[] additionalPorts)
        {
            return IsAllowed(request.RemoteEndPoint?.Address, request.LocalEndPoint?.Address,
                request.Url, request.Headers["Origin"], request.Headers["Sec-Fetch-Site"], additionalPorts);
        }

        public static bool IsAllowed(IPAddress? remote, IPAddress? local, Uri? target,
            string? origin, string? fetchSite, params int[] additionalPorts)
        {
            if (remote == null || local == null || !IPAddress.IsLoopback(remote) || !IPAddress.IsLoopback(local) ||
                target == null || target.Host != "127.0.0.1" ||
                (target.Scheme != "http" && target.Scheme != "https") ||
                string.Equals(fetchSite, "cross-site", StringComparison.OrdinalIgnoreCase)) return false;
            // 本机命令行工具没有 Origin；浏览器必须来自明确的回环网页，拒绝不透明来源。
            if (string.IsNullOrEmpty(origin)) return true;
            if (!Uri.TryCreate(origin, UriKind.Absolute, out Uri? source) || source.Host != "127.0.0.1" ||
                source.Scheme != target.Scheme || source.UserInfo.Length != 0 || source.AbsolutePath != "/" ||
                source.Query.Length != 0 || source.Fragment.Length != 0) return false;
            if (source.Port == target.Port) return true;
            return Array.IndexOf(additionalPorts, source.Port) >= 0;
        }
    }
}
