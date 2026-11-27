using System;
using System.Net;
using System.Runtime.Serialization;
using System.Text;
using System.Text.RegularExpressions;

namespace Aasc.Streamer.Plugin.Host
{
    [DataContract]
    public sealed class HostConfig
    {
        [DataMember(Name = "enabled")] public bool Enabled { get; set; }
        [DataMember(Name = "prefix")] public string Prefix { get; set; } = "http://127.0.0.1:38890/";
        [DataMember(Name = "allowLanHttp")] public bool AllowLanHttp { get; set; }
        [DataMember(Name = "tokenSha256")] public string TokenSha256 { get; set; } = "";
        [DataMember(Name = "tokenRevision")] public long TokenRevision { get; set; }
        [DataMember(Name = "maxUploadBytes")] public int MaxUploadBytes { get; set; } = 16 * 1024 * 1024;

        public void Validate()
        {
            if (MaxUploadBytes < 1024 || MaxUploadBytes > 64 * 1024 * 1024)
                throw new ArgumentException("上传限制必须在 1 KiB 至 64 MiB 之间");
            if (!Enabled) return;
            if (!Regex.IsMatch(TokenSha256 ?? "", @"\A[0-9a-f]{64}\z"))
                throw new ArgumentException("启用管理服务前必须配置令牌 SHA-256");
            if (!Uri.TryCreate(Prefix, UriKind.Absolute, out Uri? uri) || uri.AbsolutePath != "/" ||
                uri.UserInfo.Length != 0 || uri.Query.Length != 0 || uri.Fragment.Length != 0 || !Prefix.EndsWith("/", StringComparison.Ordinal))
                throw new ArgumentException("监听地址必须为显式主机、端口和根路径");
            bool explicitIp = IPAddress.TryParse(uri.Host.Trim('[', ']'), out IPAddress? address);
            bool loopback = explicitIp && IPAddress.IsLoopback(address!);
            bool lanHttp = AllowLanHttp && explicitIp && IsPrivateIPv4(address!);
            if (uri.Scheme != "https" && !(uri.Scheme == "http" && (loopback || lanHttp)))
                throw new ArgumentException("HTTP 仅允许回环 IP，或显式开启 allowLanHttp 的私有 IPv4 地址");
            if (uri.Host == "*" || uri.Host == "+" || uri.Host == "0.0.0.0" || uri.Host.Trim('[', ']') == "::")
                throw new ArgumentException("不允许通配或所有网卡监听");
        }

        public string[] GetPrefixes()
        {
            Validate();
            Uri uri = new Uri(Prefix);
            // 局域网入口启用后仍保留旧的本机地址，已有浏览器和本地工具无需迁移。
            if (uri.Scheme == "http" && IPAddress.TryParse(uri.Host, out IPAddress? address) && IsPrivateIPv4(address))
                return new[] { Prefix, "http://127.0.0.1:" + uri.Port + "/" };
            return new[] { Prefix };
        }

        private static bool IsPrivateIPv4(IPAddress address)
        {
            byte[] bytes = address.GetAddressBytes();
            return bytes.Length == 4 && (bytes[0] == 10 ||
                (bytes[0] == 172 && bytes[1] >= 16 && bytes[1] <= 31) ||
                (bytes[0] == 192 && bytes[1] == 168));
        }

        public bool Authenticate(string? authorization)
        {
            const string prefix = "Bearer ";
            string expected = TokenSha256;
            if (authorization == null || !Regex.IsMatch(expected ?? "", @"\A[0-9a-f]{64}\z")) return false;
            byte[] bytes;
            if (authorization.StartsWith(prefix, StringComparison.Ordinal))
                bytes = Encoding.UTF8.GetBytes(authorization.Substring(prefix.Length));
            else if (authorization.StartsWith("AascToken ", StringComparison.Ordinal))
            {
                try { bytes = Convert.FromBase64String(authorization.Substring(10)); }
                catch (FormatException) { return false; }
            }
            else return false;
            if (bytes.Length == 0) return false;
            string actual = Storage.Hash(bytes);
            Array.Clear(bytes, 0, bytes.Length);
            int difference = 0;
            for (int i = 0; i < actual.Length; i++) difference |= actual[i] ^ expected![i];
            return difference == 0;
        }
    }
}
