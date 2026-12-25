using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using SshSession.Shared.Protocol;
using SshSession.SshAdapter;

namespace SshSession.Server.Config
{
    /// <summary>
    /// sshld 服务端运行配置根对象。
    /// </summary>
    public sealed class ServerConfig
    {
        public string ServerId { get; set; }
        public string ListenAddress { get; set; }
        public int ListenPort { get; set; }
        public string CertificatePath { get; set; }
        public string CertificatePassword { get; set; }
        public string CertificateThumbprint { get; set; }
        public X509Certificate2 InMemoryCertificate { get; set; }
        public string SshExecutablePath { get; set; }
        public string KnownHostsPath { get; set; }
        public string AuditLogPath { get; set; }
        public string DpapiStoreDirectory { get; set; }

        /// <summary>
        /// 仅限开发模式明文凭据开关。默认 false；设为 true 时启动必须输出明确开发模式警告，绝不伪装成生产安全方案。
        /// </summary>
        public bool AllowDevPlaintextCredentials { get; set; }

        public ServerLimits Limits { get; set; }
        public List<TargetConfig> Targets { get; set; }
        public List<PrincipalConfig> Principals { get; set; }
        public Dictionary<string, DevCredentialConfig> DevCredentials { get; set; }
        public Dictionary<string, SshCredentialMaterial> InMemoryCredentials { get; set; }
        public List<string> BlockedCidrs { get; set; }

        public ServerConfig()
        {
            ServerId = "sshld-" + Environment.MachineName;
            ListenAddress = "127.0.0.1";
            ListenPort = 22443;
            AllowDevPlaintextCredentials = false;
            Limits = new ServerLimits();
            Targets = new List<TargetConfig>();
            Principals = new List<PrincipalConfig>();
            DevCredentials = new Dictionary<string, DevCredentialConfig>(StringComparer.Ordinal);
            InMemoryCredentials = new Dictionary<string, SshCredentialMaterial>(StringComparer.Ordinal);
            BlockedCidrs = new List<string>
            {
                "169.254.0.0/16",
                "0.0.0.0/8",
                "fe80::/10"
            };
        }
    }

    /// <summary>
    /// 服务端连接、会话、分块、背压与超时限额配置。
    /// </summary>
    public sealed class ServerLimits
    {
        public int MaxFrameBytes { get; set; }
        public int MaxChunkBytes { get; set; }
        public int MaxSessionBufferBytes { get; set; }
        public int MaxSessionQueueChunks { get; set; }
        public int BackpressureTimeoutMs { get; set; }
        public int MaxShellWriteBytes { get; set; }
        public int MaxConnections { get; set; }
        public int MaxSessionsPerConnection { get; set; }
        public int MaxTotalSessions { get; set; }
        public int DefaultExecTimeoutMs { get; set; }
        public int MaxExecTimeoutMs { get; set; }
        public int MaxExecOutputBytes { get; set; }
        public int MaxExecArgs { get; set; }
        public int MaxExecCommandLength { get; set; }
        public int IdleTimeoutSeconds { get; set; }
        public int HeartbeatIntervalSeconds { get; set; }
        public int HeartbeatMissThreshold { get; set; }
        public int TimestampSkewSeconds { get; set; }
        public int SshConnectTimeoutMs { get; set; }
        public int DedupMaxEntries { get; set; }
        public int DedupTtlSeconds { get; set; }
        public bool ValidateTimestampWindow { get; set; }

        public ServerLimits()
        {
            MaxFrameBytes = ProtocolConstants.DefaultMaxFrameBytes;
            MaxChunkBytes = ProtocolConstants.DefaultMaxChunkBytes;
            MaxSessionBufferBytes = ProtocolConstants.DefaultMaxSessionBufferBytes;
            MaxSessionQueueChunks = ProtocolConstants.DefaultMaxSessionQueueChunks;
            BackpressureTimeoutMs = ProtocolConstants.DefaultBackpressureTimeoutMs;
            MaxShellWriteBytes = ProtocolConstants.DefaultMaxShellWriteBytes;
            MaxConnections = ProtocolConstants.DefaultMaxConnections;
            MaxSessionsPerConnection = ProtocolConstants.DefaultMaxSessionsPerConnection;
            MaxTotalSessions = ProtocolConstants.DefaultMaxTotalSessions;
            DefaultExecTimeoutMs = ProtocolConstants.DefaultExecTimeoutMs;
            MaxExecTimeoutMs = ProtocolConstants.MaxExecTimeoutMs;
            MaxExecOutputBytes = ProtocolConstants.DefaultMaxExecOutputBytes;
            MaxExecArgs = ProtocolConstants.DefaultMaxExecArgs;
            MaxExecCommandLength = ProtocolConstants.DefaultMaxExecCommandLength;
            IdleTimeoutSeconds = ProtocolConstants.DefaultIdleTimeoutSeconds;
            HeartbeatIntervalSeconds = ProtocolConstants.DefaultHeartbeatIntervalSeconds;
            HeartbeatMissThreshold = ProtocolConstants.DefaultHeartbeatMissThreshold;
            TimestampSkewSeconds = ProtocolConstants.DefaultTimestampSkewSeconds;
            SshConnectTimeoutMs = 15000;
            DedupMaxEntries = ProtocolConstants.DefaultDedupMaxEntries;
            DedupTtlSeconds = ProtocolConstants.DefaultDedupTtlSeconds;
            ValidateTimestampWindow = true;
        }
    }

    /// <summary>
    /// 服务端已登记的远程 SSH 目标白名单项。客户端只能引用 TargetId，不得指定 Host 或 Port。
    /// </summary>
    public sealed class TargetConfig
    {
        public string TargetId { get; set; }
        public string DisplayName { get; set; }
        public string Host { get; set; }
        public int Port { get; set; }
        public string Username { get; set; }
        public string CredentialRef { get; set; }
        public string ExpectedHostKeySha256 { get; set; }
        public string KnownHostsPath { get; set; }
        public List<string> AllowedModes { get; set; }
        public bool Enabled { get; set; }
        public bool AllowPrivateNetwork { get; set; }
        public bool AllowLoopback { get; set; }
        public bool UseConPtyIfAvailable { get; set; }

        public TargetConfig()
        {
            Port = 22;
            Enabled = true;
            AllowPrivateNetwork = true;
            AllowLoopback = false;
            UseConPtyIfAvailable = true;
            AllowedModes = new List<string> { SessionModes.Shell, SessionModes.Exec };
        }
    }

    /// <summary>
    /// 控制端鉴权主体与 ACL 授权配置。
    /// </summary>
    public sealed class PrincipalConfig
    {
        public string ClientId { get; set; }
        public string PrincipalId { get; set; }
        public string TokenSha256Hex { get; set; }
        public List<string> AllowedTargets { get; set; }
        public List<string> AllowedCapabilities { get; set; }
        public List<string> AllowedPrograms { get; set; }

        public PrincipalConfig()
        {
            AllowedTargets = new List<string>();
            AllowedCapabilities = new List<string> { SessionModes.Shell, SessionModes.Exec };
            AllowedPrograms = new List<string>();
        }
    }

    /// <summary>
    /// 仅限开发模式使用的配置文件凭据条目。
    /// </summary>
    public sealed class DevCredentialConfig
    {
        public string AuthType { get; set; }
        public string PrivateKeyPath { get; set; }
        public string Passphrase { get; set; }
        public string Password { get; set; }
    }

    /// <summary>
    /// 基于 StrictJsonCodec 的零第三方依赖 JSON 配置文件加载器。
    /// </summary>
    public static class ServerConfigLoader
    {
        public static ServerConfig LoadFromFile(string filePath)
        {
            if (string.IsNullOrWhiteSpace(filePath) || !File.Exists(filePath))
            {
                throw new FileNotFoundException("找不到 sshld 配置文件: " + filePath, filePath);
            }

            string json = File.ReadAllText(filePath, Encoding.UTF8);
            Dictionary<string, object> root = StrictJsonCodec.DeserializeDictionary(json, 1024 * 1024, 32);

            ServerConfig cfg = new ServerConfig();
            cfg.ServerId = ReadString(root, "serverId", cfg.ServerId);
            cfg.ListenAddress = ReadString(root, "listenAddress", cfg.ListenAddress);
            cfg.ListenPort = ReadInt(root, "listenPort", cfg.ListenPort);
            cfg.CertificatePath = ReadString(root, "certificatePath", cfg.CertificatePath);
            cfg.CertificatePassword = ReadString(root, "certificatePassword", cfg.CertificatePassword);
            cfg.CertificateThumbprint = ReadString(root, "certificateThumbprint", cfg.CertificateThumbprint);
            cfg.SshExecutablePath = ReadString(root, "sshExecutablePath", cfg.SshExecutablePath);
            cfg.KnownHostsPath = ReadString(root, "knownHostsPath", cfg.KnownHostsPath);
            cfg.AuditLogPath = ReadString(root, "auditLogPath", cfg.AuditLogPath);
            cfg.DpapiStoreDirectory = ReadString(root, "dpapiStoreDirectory", cfg.DpapiStoreDirectory);
            cfg.AllowDevPlaintextCredentials = ReadBool(root, "allowDevPlaintextCredentials", false);

            Dictionary<string, object> limitsDict = ReadDict(root, "limits");
            if (limitsDict != null)
            {
                cfg.Limits.MaxFrameBytes = ReadInt(limitsDict, "maxFrameBytes", cfg.Limits.MaxFrameBytes);
                cfg.Limits.MaxChunkBytes = ReadInt(limitsDict, "maxChunkBytes", cfg.Limits.MaxChunkBytes);
                cfg.Limits.MaxSessionBufferBytes = ReadInt(limitsDict, "maxSessionBufferBytes", cfg.Limits.MaxSessionBufferBytes);
                cfg.Limits.MaxSessionQueueChunks = ReadInt(limitsDict, "maxSessionQueueChunks", cfg.Limits.MaxSessionQueueChunks);
                cfg.Limits.BackpressureTimeoutMs = ReadInt(limitsDict, "backpressureTimeoutMs", cfg.Limits.BackpressureTimeoutMs);
                cfg.Limits.MaxShellWriteBytes = ReadInt(limitsDict, "maxShellWriteBytes", cfg.Limits.MaxShellWriteBytes);
                cfg.Limits.MaxConnections = ReadInt(limitsDict, "maxConnections", cfg.Limits.MaxConnections);
                cfg.Limits.MaxSessionsPerConnection = ReadInt(limitsDict, "maxSessionsPerConnection", cfg.Limits.MaxSessionsPerConnection);
                cfg.Limits.MaxTotalSessions = ReadInt(limitsDict, "maxTotalSessions", cfg.Limits.MaxTotalSessions);
                cfg.Limits.DefaultExecTimeoutMs = ReadInt(limitsDict, "defaultExecTimeoutMs", cfg.Limits.DefaultExecTimeoutMs);
                cfg.Limits.MaxExecTimeoutMs = ReadInt(limitsDict, "maxExecTimeoutMs", cfg.Limits.MaxExecTimeoutMs);
                cfg.Limits.MaxExecOutputBytes = ReadInt(limitsDict, "maxExecOutputBytes", cfg.Limits.MaxExecOutputBytes);
                cfg.Limits.IdleTimeoutSeconds = ReadInt(limitsDict, "idleTimeoutSeconds", cfg.Limits.IdleTimeoutSeconds);
                cfg.Limits.HeartbeatIntervalSeconds = ReadInt(limitsDict, "heartbeatIntervalSeconds", cfg.Limits.HeartbeatIntervalSeconds);
                cfg.Limits.HeartbeatMissThreshold = ReadInt(limitsDict, "heartbeatMissThreshold", cfg.Limits.HeartbeatMissThreshold);
                cfg.Limits.TimestampSkewSeconds = ReadInt(limitsDict, "timestampSkewSeconds", cfg.Limits.TimestampSkewSeconds);
            }

            List<string> blockedCidrs = ReadStringList(root, "blockedCidrs");
            if (blockedCidrs != null)
            {
                cfg.BlockedCidrs = blockedCidrs;
            }

            IEnumerable targetsRaw = ReadEnumerable(root, "targets");
            if (targetsRaw != null)
            {
                foreach (object item in targetsRaw)
                {
                    Dictionary<string, object> td = item as Dictionary<string, object>;
                    if (td == null) continue;
                    TargetConfig t = new TargetConfig();
                    t.TargetId = ReadString(td, "targetId", string.Empty);
                    t.DisplayName = ReadString(td, "displayName", t.TargetId);
                    t.Host = ReadString(td, "host", string.Empty);
                    t.Port = ReadInt(td, "port", 22);
                    t.Username = ReadString(td, "username", string.Empty);
                    t.CredentialRef = ReadString(td, "credentialRef", string.Empty);
                    t.ExpectedHostKeySha256 = ReadString(td, "expectedHostKeySha256", string.Empty);
                    t.KnownHostsPath = ReadString(td, "knownHostsPath", string.Empty);
                    t.Enabled = ReadBool(td, "enabled", true);
                    t.AllowPrivateNetwork = ReadBool(td, "allowPrivateNetwork", true);
                    t.AllowLoopback = ReadBool(td, "allowLoopback", false);
                    t.UseConPtyIfAvailable = ReadBool(td, "useConPtyIfAvailable", true);
                    List<string> modes = ReadStringList(td, "allowedModes");
                    if (modes != null && modes.Count > 0)
                    {
                        t.AllowedModes = modes;
                    }
                    cfg.Targets.Add(t);
                }
            }

            IEnumerable principalsRaw = ReadEnumerable(root, "principals");
            if (principalsRaw != null)
            {
                foreach (object item in principalsRaw)
                {
                    Dictionary<string, object> pd = item as Dictionary<string, object>;
                    if (pd == null) continue;
                    PrincipalConfig p = new PrincipalConfig();
                    p.ClientId = ReadString(pd, "clientId", string.Empty);
                    p.PrincipalId = ReadString(pd, "principalId", p.ClientId);
                    p.TokenSha256Hex = ReadString(pd, "tokenSha256Hex", string.Empty);
                    List<string> allowedTargets = ReadStringList(pd, "allowedTargets");
                    if (allowedTargets != null) p.AllowedTargets = allowedTargets;
                    List<string> allowedCaps = ReadStringList(pd, "allowedCapabilities");
                    if (allowedCaps != null && allowedCaps.Count > 0) p.AllowedCapabilities = allowedCaps;
                    List<string> allowedProgs = ReadStringList(pd, "allowedPrograms");
                    if (allowedProgs != null) p.AllowedPrograms = allowedProgs;
                    cfg.Principals.Add(p);
                }
            }

            Dictionary<string, object> devCreds = ReadDict(root, "devCredentials");
            if (devCreds != null)
            {
                foreach (KeyValuePair<string, object> kv in devCreds)
                {
                    Dictionary<string, object> cd = kv.Value as Dictionary<string, object>;
                    if (cd == null) continue;
                    DevCredentialConfig dc = new DevCredentialConfig();
                    dc.AuthType = ReadString(cd, "authType", "publickey_file");
                    dc.PrivateKeyPath = ReadString(cd, "privateKeyPath", string.Empty);
                    dc.Passphrase = ReadString(cd, "passphrase", string.Empty);
                    dc.Password = ReadString(cd, "password", string.Empty);
                    cfg.DevCredentials[kv.Key] = dc;
                }
            }

            return cfg;
        }

        private static string ReadString(Dictionary<string, object> d, string key, string fallback)
        {
            object v;
            if (d.TryGetValue(key, out v) && v is string)
            {
                return (string)v;
            }
            return fallback;
        }

        private static int ReadInt(Dictionary<string, object> d, string key, int fallback)
        {
            object v;
            if (d.TryGetValue(key, out v))
            {
                if (v is int) return (int)v;
                if (v is long) return (int)(long)v;
            }
            return fallback;
        }

        private static bool ReadBool(Dictionary<string, object> d, string key, bool fallback)
        {
            object v;
            if (d.TryGetValue(key, out v) && v is bool)
            {
                return (bool)v;
            }
            return fallback;
        }

        private static Dictionary<string, object> ReadDict(Dictionary<string, object> d, string key)
        {
            object v;
            return d.TryGetValue(key, out v) ? (v as Dictionary<string, object>) : null;
        }

        private static IEnumerable ReadEnumerable(Dictionary<string, object> d, string key)
        {
            object v;
            if (d.TryGetValue(key, out v) && v is IEnumerable && !(v is string) && !(v is IDictionary))
            {
                return (IEnumerable)v;
            }
            return null;
        }

        private static List<string> ReadStringList(Dictionary<string, object> d, string key)
        {
            IEnumerable items = ReadEnumerable(d, key);
            if (items == null) return null;
            List<string> list = new List<string>();
            foreach (object item in items)
            {
                string s = item as string;
                if (s != null) list.Add(s);
            }
            return list;
        }
    }
}
