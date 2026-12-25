using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using SshSession.Shared.Protocol;

namespace SshSession.Shared.Security
{
    /// <summary>
    /// 本机 sshld ↔ sshl 免手工登录连接描述信息（仅保存在当前用户 DPAPI 加密文件中）。
    /// </summary>
    public sealed class LocalSessionDescriptor
    {
        public string Host { get; set; }
        public int Port { get; set; }
        public string CertSha256 { get; set; }
        public string ClientId { get; set; }
        public string Token { get; set; }
        public string DefaultTargetId { get; set; }
        public int ServerPid { get; set; }
        public string CreatedUtc { get; set; }
    }

    /// <summary>
    /// 本机同用户 DPAPI 加密 + 专属 ACL 的连接描述文件读写器。
    /// 安全逻辑：
    /// 1. 使用 Windows DPAPI (DataProtectionScope.CurrentUser) 加密落盘，同机其他用户无法解密；
    /// 2. 限制文件 ACL 仅当前用户 SID 可访问；
    /// 3. sshld 退出时自动覆写清零并删除，绝不保留过期明文或凭据。
    /// </summary>
    public static class LocalSessionFile
    {
        public const string StateDirEnvVar = "SSHLD_STATE_DIR";
        private static readonly byte[] Entropy = Encoding.UTF8.GetBytes("sshld-local-session-v1");

        /// <summary>解析本机状态目录（优先 SSHLD_STATE_DIR，默认 %LOCALAPPDATA%\sshld）。</summary>
        public static string ResolveStateDirectory(string overrideDir)
        {
            string dir = !string.IsNullOrWhiteSpace(overrideDir)
                ? overrideDir
                : Environment.GetEnvironmentVariable(StateDirEnvVar);

            if (string.IsNullOrWhiteSpace(dir))
            {
                dir = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "sshld");
            }

            return dir;
        }

        /// <summary>获取指定本机端口对应的连接描述文件路径。</summary>
        public static string GetSessionFilePath(int port, string overrideDir)
        {
            string dir = ResolveStateDirectory(overrideDir);
            return Path.Combine(dir, "port-" + port.ToString(CultureInfo.InvariantCulture) + ".session");
        }

        /// <summary>将本机 TLS 指纹与内部随机令牌以 DPAPI 加密写入当前用户专属文件。</summary>
        public static string Save(LocalSessionDescriptor descriptor, string overrideDir)
        {
            if (descriptor == null)
            {
                throw new ArgumentNullException("descriptor");
            }
            if (descriptor.Port < 1 || descriptor.Port > 65535)
            {
                throw new ArgumentOutOfRangeException("descriptor", "端口号非法");
            }

            string dir = ResolveStateDirectory(overrideDir);
            if (!Directory.Exists(dir))
            {
                Directory.CreateDirectory(dir);
            }

            Dictionary<string, object> dict = new Dictionary<string, object>(StringComparer.Ordinal);
            dict["host"] = string.IsNullOrWhiteSpace(descriptor.Host) ? "127.0.0.1" : descriptor.Host;
            dict["port"] = descriptor.Port;
            dict["certSha256"] = descriptor.CertSha256 ?? string.Empty;
            dict["clientId"] = string.IsNullOrWhiteSpace(descriptor.ClientId) ? "default" : descriptor.ClientId;
            dict["token"] = descriptor.Token ?? string.Empty;
            dict["defaultTargetId"] = string.IsNullOrWhiteSpace(descriptor.DefaultTargetId) ? "default" : descriptor.DefaultTargetId;
            dict["serverPid"] = descriptor.ServerPid;
            dict["createdUtc"] = string.IsNullOrWhiteSpace(descriptor.CreatedUtc)
                ? ControlEnvelope.FormatUtcNow()
                : descriptor.CreatedUtc;

            string json = StrictJsonCodec.SerializeObject(dict, 65536, 8);
            byte[] plain = Encoding.UTF8.GetBytes(json);
            try
            {
                byte[] encrypted = ProtectedData.Protect(plain, Entropy, DataProtectionScope.CurrentUser);
                string filePath = GetSessionFilePath(descriptor.Port, overrideDir);
                File.WriteAllBytes(filePath, encrypted);
                SetCurrentUserOnlyAcl(filePath);
                return filePath;
            }
            finally
            {
                CryptoHelper.Zeroize(plain);
            }
        }

        /// <summary>尝试使用当前用户 DPAPI 解密读取本机指定端口的连接描述文件。</summary>
        public static LocalSessionDescriptor TryLoad(int port, string overrideDir)
        {
            if (port < 1 || port > 65535)
            {
                return null;
            }

            string filePath = GetSessionFilePath(port, overrideDir);
            if (!File.Exists(filePath))
            {
                return null;
            }

            byte[] plain = null;
            try
            {
                byte[] encrypted = File.ReadAllBytes(filePath);
                plain = ProtectedData.Unprotect(encrypted, Entropy, DataProtectionScope.CurrentUser);
                string json = Encoding.UTF8.GetString(plain);
                Dictionary<string, object> dict = StrictJsonCodec.DeserializeDictionary(json, 65536, 8);

                LocalSessionDescriptor desc = new LocalSessionDescriptor();
                desc.Host = PayloadHelper.GetOptionalString(dict, "host", "127.0.0.1", 128);
                desc.Port = PayloadHelper.GetOptionalInt(dict, "port", port, 1, 65535);
                desc.CertSha256 = PayloadHelper.GetOptionalString(dict, "certSha256", string.Empty, 128);
                desc.ClientId = PayloadHelper.GetOptionalString(dict, "clientId", "default", 128);
                desc.Token = PayloadHelper.GetOptionalString(dict, "token", string.Empty, 512);
                desc.DefaultTargetId = PayloadHelper.GetOptionalString(dict, "defaultTargetId", "default", 128);
                desc.ServerPid = PayloadHelper.GetOptionalInt(dict, "serverPid", 0, 0, int.MaxValue);
                desc.CreatedUtc = PayloadHelper.GetOptionalString(dict, "createdUtc", string.Empty, 64);

                if (string.IsNullOrEmpty(desc.Token) || string.IsNullOrEmpty(desc.CertSha256))
                {
                    return null;
                }
                return desc;
            }
            catch
            {
                return null;
            }
            finally
            {
                CryptoHelper.Zeroize(plain);
            }
        }

        /// <summary>覆写零字节并安全删除指定端口的本机连接描述文件。</summary>
        public static void DeleteSecurely(int port, string overrideDir)
        {
            string filePath = GetSessionFilePath(port, overrideDir);
            if (!File.Exists(filePath))
            {
                return;
            }

            try
            {
                FileInfo info = new FileInfo(filePath);
                if (info.Length > 0 && info.Length <= 65536)
                {
                    byte[] zeros = new byte[(int)info.Length];
                    using (FileStream fs = new FileStream(filePath, FileMode.Open, FileAccess.Write, FileShare.None))
                    {
                        fs.Write(zeros, 0, zeros.Length);
                        fs.Flush();
                    }
                }
            }
            catch
            {
            }

            try
            {
                File.Delete(filePath);
            }
            catch
            {
            }
        }

        private static void SetCurrentUserOnlyAcl(string filePath)
        {
            try
            {
                WindowsIdentity current = WindowsIdentity.GetCurrent();
                if (current == null || current.User == null)
                {
                    return;
                }

                FileSecurity security = new FileSecurity();
                security.SetAccessRuleProtection(true, false);
                security.AddAccessRule(new FileSystemAccessRule(
                    current.User,
                    FileSystemRights.FullControl,
                    AccessControlType.Allow));
                File.SetAccessControl(filePath, security);
            }
            catch
            {
            }
        }
    }
}
