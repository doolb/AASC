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
        // 旧字段仅用于读取和兼容 HTTPS；HTTP 写入统一转为地址、端口。
        [DataMember(Name = "prefix", EmitDefaultValue = false)] private string? legacyPrefix;
        [DataMember(Name = "listen-address", EmitDefaultValue = false)] public string? ListenAddress { get; set; }
        [DataMember(Name = "port", EmitDefaultValue = false)] public int? Port { get; set; }
        public string Prefix { get => Endpoint().AbsoluteUri; set => legacyPrefix = value; }
        public string EffectiveAddress => Endpoint().Host.Trim('[', ']');
        public int EffectivePort => Endpoint().Port;
        // 仅由内嵌宿主显式设置，不从旧配置反序列化。注册保留 URL 后仍逐请求限制回环。
        public bool UseReservedLoopbackPrefix { get; set; }
        public bool ListenOnAny => ListenAddress == "0.0.0.0";

        private Uri Endpoint()
        {
            if (ListenAddress != null || Port.HasValue)
            {
                if (ListenAddress == null || !Port.HasValue || Port < 1 || Port > 65535 ||
                    !IPAddress.TryParse(ListenAddress, out IPAddress? address) ||
                    address.Equals(IPAddress.IPv6Any) || address.IsIPv4MappedToIPv6 ||
                    address.ToString() != ListenAddress)
                    throw new ArgumentException("listen-address 必须为规范 IP，port 必须为 1..65535，两项须同时提供");
                return new UriBuilder("http", address.ToString(), Port.Value, "/").Uri;
            }
            string value = legacyPrefix ?? "http://127.0.0.1:38890/";
            if (!Uri.TryCreate(value, UriKind.Absolute, out Uri? uri) || uri.AbsolutePath != "/" ||
                uri.UserInfo.Length != 0 || uri.Query.Length != 0 || uri.Fragment.Length != 0 ||
                !value.EndsWith("/", StringComparison.Ordinal))
                throw new ArgumentException("旧 prefix 必须为显式主机、端口和根路径");
            return uri;
        }

        [OnSerializing]
        private void NormalizeForWrite(StreamingContext context)
        {
            Uri uri = Endpoint();
            if (uri.Scheme != "http") return;
            ListenAddress = uri.Host.Trim('[', ']'); Port = uri.Port; legacyPrefix = null;
        }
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
            Uri uri = Endpoint();
            bool explicitIp = IPAddress.TryParse(uri.Host.Trim('[', ']'), out IPAddress? address);
            bool loopback = explicitIp && IPAddress.IsLoopback(address!);
            bool lanHttp = AllowLanHttp && explicitIp && (IsPrivateIPv4(address!) || ListenOnAny);
            if (uri.Scheme != "https" && !(uri.Scheme == "http" && (loopback || lanHttp)))
                throw new ArgumentException("HTTP 仅允许回环 IP，或显式开启 allowLanHttp 的私有 IPv4 地址");
            if (uri.Host == "*" || uri.Host == "+" || (uri.Host == "0.0.0.0" && !ListenOnAny) || uri.Host.Trim('[', ']') == "::")
                throw new ArgumentException("不允许通配或所有网卡监听");
        }

        public string[] GetPrefixes()
        {
            Validate();
            Uri uri = Endpoint();
            if (UseReservedLoopbackPrefix && (uri.Host != "127.0.0.1" || uri.Scheme != "http"))
                throw new ArgumentException("保留 URL 仅允许本机回环");
            if (UseReservedLoopbackPrefix || ListenOnAny) return new[] { "http://+:" + uri.Port + "/" };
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
