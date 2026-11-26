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
        [DataMember(Name = "tokenSha256")] public string TokenSha256 { get; set; } = "";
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
            bool loopback = IPAddress.TryParse(uri.Host.Trim('[', ']'), out IPAddress? address) && IPAddress.IsLoopback(address);
            if (uri.Scheme != "https" && !(uri.Scheme == "http" && loopback))
                throw new ArgumentException("远程管理必须使用 HTTPS；明文 HTTP 只允许回环 IP");
            if (uri.Host == "*" || uri.Host == "+" || uri.Host == "0.0.0.0" || uri.Host.Trim('[', ']') == "::")
                throw new ArgumentException("不允许通配或所有网卡监听");
        }

        public bool Authenticate(string? authorization)
        {
            const string prefix = "Bearer ";
            if (authorization == null || !authorization.StartsWith(prefix, StringComparison.Ordinal) ||
                authorization.Length < prefix.Length + 32 || authorization.Length > prefix.Length + 256 ||
                !Regex.IsMatch(TokenSha256 ?? "", @"\A[0-9a-f]{64}\z")) return false;
            string actual = Storage.Hash(Encoding.UTF8.GetBytes(authorization.Substring(prefix.Length)));
            int difference = 0;
            for (int i = 0; i < actual.Length; i++) difference |= actual[i] ^ TokenSha256![i];
            return difference == 0;
        }
    }
}
