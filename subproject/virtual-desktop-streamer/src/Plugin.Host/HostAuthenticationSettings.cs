using System;
using System.IO;
using System.Text;
using Aasc.Streamer.Plugin.Sdk;

namespace Aasc.Streamer.Plugin.Host
{
    /// <summary>统一维护私有令牌文件和摘要；持久化完整成功后才切换运行中的认证快照。</summary>
    public sealed class HostAuthenticationSettings
    {
        private readonly object gate = new object();
        private readonly HostConfig config;
        private readonly string configPath, tokenPath;
        public HostAuthenticationSettings(HostConfig config, string configPath, string tokenPath)
        {
            this.config = config;
            this.configPath = Path.GetFullPath(configPath);
            this.tokenPath = Path.GetFullPath(tokenPath);
        }

        public HostAuthenticationState Read()
        {
            lock (gate) return State();
        }

        private HostAuthenticationState State() => new HostAuthenticationState
        { Supported = true, Configured = !string.IsNullOrEmpty(config.TokenSha256), Revision = config.TokenRevision };

        public HostAuthenticationState Set(string token)
        {
            // 空值是否用于 LAN 免认证尚未获得确认，保留原有“未设置”语义；不设其他长度阈值。
            if (string.IsNullOrEmpty(token)) throw new ArgumentException("令牌尚未设置");
            lock (gate)
            {
                Storage.RejectLinks(configPath); Storage.RejectLinks(tokenPath);
                byte[]? oldToken = File.Exists(tokenPath) ? File.ReadAllBytes(tokenPath) : null;
                byte[]? oldConfig = File.Exists(configPath) ? File.ReadAllBytes(configPath) : null;
                string oldHash = config.TokenSha256;
                long oldRevision = config.TokenRevision;
                // 生成独立快照，保存期间正在使用的配置对象仍认证旧值。
                HostConfig next = new HostConfig {
                    Enabled = config.Enabled, Prefix = config.Prefix, ListenAddress = config.ListenAddress, Port = config.Port, AllowLanHttp = config.AllowLanHttp,
                    MaxUploadBytes = config.MaxUploadBytes, TokenRevision = checked(oldRevision + 1),
                    TokenSha256 = Storage.Hash(Encoding.UTF8.GetBytes(token))
                };
                next.Validate();
                try
                {
                    Storage.Save(tokenPath, Encoding.UTF8.GetBytes(token));
                    Storage.Save(configPath, Storage.Json(next));
                    config.TokenRevision = next.TokenRevision;
                    config.TokenSha256 = next.TokenSha256;
                    return State();
                }
                catch
                {
                    // 两个文件不允许留下“新明文配旧摘要”；恢复失败也不能声称设置成功。
                    config.TokenSha256 = oldHash; config.TokenRevision = oldRevision;
                    try { Restore(tokenPath, oldToken); }
                    finally { Restore(configPath, oldConfig); }
                    throw;
                }
                finally { if (oldToken != null) Array.Clear(oldToken, 0, oldToken.Length); }
            }
        }

        private static void Restore(string path, byte[]? bytes)
        {
            if (bytes != null) Storage.Save(path, bytes);
            else if (File.Exists(path)) File.Delete(path);
        }
    }
}
