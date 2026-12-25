using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using SshSession.Server.Config;
using SshSession.Shared.Protocol;
using SshSession.Shared.Security;
using SshSession.SshAdapter;

namespace SshSession.Server.Security
{
    /// <summary>
    /// 服务端凭据提供程序抽象，按前缀映射分发（避免大段 if/else-if）。
    /// </summary>
    public interface ICredentialProvider
    {
        string Scheme { get; }
        SshCredentialMaterial Resolve(string keyName);
    }

    /// <summary>
    /// 服务端凭据解析注册表。
    /// 支持 dpapi:（Windows DPAPI）、credman:（Windows Credential Manager）及显式开关控制的 dev:（仅开发模式）。
    /// </summary>
    public sealed class CredentialStoreRegistry
    {
        private readonly Dictionary<string, ICredentialProvider> _providers;
        private readonly bool _allowDevMode;

        public CredentialStoreRegistry(ServerConfig config)
        {
            _providers = new Dictionary<string, ICredentialProvider>(StringComparer.OrdinalIgnoreCase);
            _allowDevMode = config != null && config.AllowDevPlaintextCredentials;

            Register(new DpapiCredentialProvider(config != null ? config.DpapiStoreDirectory : null));
            Register(new WindowsCredentialManagerProvider());

            if (config != null && config.InMemoryCredentials != null && config.InMemoryCredentials.Count > 0)
            {
                Register(new InMemoryCredentialProvider(config.InMemoryCredentials));
            }

            if (_allowDevMode && config != null)
            {
                Register(new DevConfigCredentialProvider(config.DevCredentials));
            }
        }

        public void Register(ICredentialProvider provider)
        {
            if (provider == null || string.IsNullOrWhiteSpace(provider.Scheme))
            {
                throw new ArgumentNullException("provider");
            }
            _providers[provider.Scheme] = provider;
        }

        /// <summary>根据 target.CredentialRef（格式 scheme:keyName）解析临时 SSH 凭据。</summary>
        public SshCredentialMaterial Resolve(string credentialRef)
        {
            if (string.IsNullOrWhiteSpace(credentialRef))
            {
                throw new ProtocolException(ErrorCodes.InternalError, "目标缺少凭据引用配置", false);
            }

            int colon = credentialRef.IndexOf(':');
            if (colon <= 0 || colon == credentialRef.Length - 1)
            {
                throw new ProtocolException(ErrorCodes.InternalError, "凭据引用格式非法，期望 <scheme>:<key>", false);
            }

            string scheme = credentialRef.Substring(0, colon).Trim();
            string keyName = credentialRef.Substring(colon + 1).Trim();

            ICredentialProvider provider;
            if (!_providers.TryGetValue(scheme, out provider))
            {
                if (string.Equals(scheme, "dev", StringComparison.OrdinalIgnoreCase) && !_allowDevMode)
                {
                    throw new ProtocolException(
                        ErrorCodes.Forbidden,
                        "dev: 明文凭据仅限显式启用开发模式时使用，当前服务端已禁用",
                        false);
                }

                throw new ProtocolException(ErrorCodes.InternalError, "不支持的凭据存储方案: " + scheme, false);
            }

            return provider.Resolve(keyName);
        }
    }

    /// <summary>
    /// 基于 Windows DPAPI（System.Security.Cryptography.ProtectedData）的加密凭据存储。
    /// 凭据加密后以当前用户作用域保存，不以明文落盘。
    /// </summary>
    public sealed class DpapiCredentialProvider : ICredentialProvider
    {
        private static readonly byte[] Entropy = Encoding.UTF8.GetBytes("sshld-dpapi-credential-v1");
        private readonly string _storeDirectory;

        public DpapiCredentialProvider(string storeDirectory)
        {
            _storeDirectory = string.IsNullOrWhiteSpace(storeDirectory)
                ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "sshld-credentials")
                : storeDirectory;
        }

        public string Scheme
        {
            get { return "dpapi"; }
        }

        /// <summary>使用 Windows DPAPI 加密并保存凭据文件（设置当前用户专属 ACL）。</summary>
        public static string SaveEncryptedCredential(
            string storeDirectory,
            string keyName,
            string authType,
            string privateKeyPath,
            string privateKeyPem,
            string passphrase,
            string password)
        {
            ValidateKeyName(keyName);
            if (!Directory.Exists(storeDirectory))
            {
                Directory.CreateDirectory(storeDirectory);
            }

            Dictionary<string, object> payload = new Dictionary<string, object>(StringComparer.Ordinal);
            payload["authType"] = authType ?? SshAuthTypes.PublicKeyFile;
            if (!string.IsNullOrEmpty(privateKeyPath)) payload["privateKeyPath"] = privateKeyPath;
            if (!string.IsNullOrEmpty(privateKeyPem)) payload["privateKeyBase64"] = Convert.ToBase64String(Encoding.UTF8.GetBytes(privateKeyPem));
            if (!string.IsNullOrEmpty(passphrase)) payload["passphrase"] = passphrase;
            if (!string.IsNullOrEmpty(password)) payload["password"] = password;

            string json = StrictJsonCodec.SerializeObject(payload, 256 * 1024, 8);
            byte[] plainBytes = Encoding.UTF8.GetBytes(json);
            try
            {
                byte[] encrypted = ProtectedData.Protect(plainBytes, Entropy, DataProtectionScope.CurrentUser);
                string filePath = Path.Combine(storeDirectory, keyName + ".dpapi");
                File.WriteAllBytes(filePath, encrypted);
                NativeProcessSupport.SetCurrentUserOnlyFileAcl(filePath);
                return filePath;
            }
            finally
            {
                CryptoHelper.Zeroize(plainBytes);
            }
        }

        public SshCredentialMaterial Resolve(string keyName)
        {
            ValidateKeyName(keyName);
            string filePath = Path.Combine(_storeDirectory, keyName + ".dpapi");
            if (!File.Exists(filePath))
            {
                throw new ProtocolException(ErrorCodes.InternalError, "找不到指定的 DPAPI 凭据条目", false);
            }

            byte[] encrypted = File.ReadAllBytes(filePath);
            byte[] plainBytes = null;
            try
            {
                plainBytes = ProtectedData.Unprotect(encrypted, Entropy, DataProtectionScope.CurrentUser);
                string json = Encoding.UTF8.GetString(plainBytes);
                Dictionary<string, object> dict = StrictJsonCodec.DeserializeDictionary(json, 256 * 1024, 8);

                SshCredentialMaterial mat = new SshCredentialMaterial();
                mat.SourceScheme = Scheme;
                mat.AuthType = ReadStr(dict, "authType", SshAuthTypes.PublicKeyFile);
                mat.PrivateKeyPath = ReadStr(dict, "privateKeyPath", null);

                string keyB64 = ReadStr(dict, "privateKeyBase64", null);
                if (!string.IsNullOrEmpty(keyB64))
                {
                    mat.PrivateKeyBytes = Convert.FromBase64String(keyB64);
                }

                string passphrase = ReadStr(dict, "passphrase", null);
                if (!string.IsNullOrEmpty(passphrase))
                {
                    mat.PassphraseChars = passphrase.ToCharArray();
                }

                string password = ReadStr(dict, "password", null);
                if (!string.IsNullOrEmpty(password))
                {
                    mat.PasswordChars = password.ToCharArray();
                }

                return mat;
            }
            catch (CryptographicException ex)
            {
                throw new ProtocolException(ErrorCodes.InternalError, "DPAPI 凭据解密失败", false, ex);
            }
            finally
            {
                CryptoHelper.Zeroize(plainBytes);
            }
        }

        private static void ValidateKeyName(string keyName)
        {
            if (string.IsNullOrWhiteSpace(keyName) || keyName.Length > 128)
            {
                throw new ProtocolException(ErrorCodes.InvalidArgument, "凭据键名长度非法", false);
            }

            for (int i = 0; i < keyName.Length; i++)
            {
                char ch = keyName[i];
                bool ok = (ch >= 'a' && ch <= 'z') ||
                          (ch >= 'A' && ch <= 'Z') ||
                          (ch >= '0' && ch <= '9') ||
                          ch == '-' || ch == '_' || ch == '.';
                if (!ok)
                {
                    throw new ProtocolException(ErrorCodes.InvalidArgument, "凭据键名包含非法字符", false);
                }
            }
        }

        private static string ReadStr(Dictionary<string, object> d, string key, string fallback)
        {
            object v;
            return d.TryGetValue(key, out v) && v is string ? (string)v : fallback;
        }
    }

    /// <summary>
    /// 基于 Windows Credential Manager（advapi32.dll!CredReadW）的通用凭据提供程序。
    /// 若存储值以 "keyfile:" 开头则解析为私钥路径，否则解析为受控口令。
    /// </summary>
    public sealed class WindowsCredentialManagerProvider : ICredentialProvider
    {
        private const uint CredTypeGeneric = 1;

        public string Scheme
        {
            get { return "credman"; }
        }

        public SshCredentialMaterial Resolve(string targetName)
        {
            if (string.IsNullOrWhiteSpace(targetName))
            {
                throw new ProtocolException(ErrorCodes.InvalidArgument, "Credential Manager 目标名不能为空", false);
            }

            IntPtr credPtr = IntPtr.Zero;
            if (!CredReadW(targetName, CredTypeGeneric, 0, out credPtr))
            {
                throw new ProtocolException(ErrorCodes.InternalError, "无法从 Windows Credential Manager 读取指定凭据", false);
            }

            byte[] blob = null;
            try
            {
                NATIVE_CREDENTIAL cred = (NATIVE_CREDENTIAL)Marshal.PtrToStructure(credPtr, typeof(NATIVE_CREDENTIAL));
                if (cred.CredentialBlob == IntPtr.Zero || cred.CredentialBlobSize <= 0)
                {
                    throw new ProtocolException(ErrorCodes.InternalError, "Windows Credential Manager 凭据内容为空", false);
                }

                blob = new byte[cred.CredentialBlobSize];
                Marshal.Copy(cred.CredentialBlob, blob, 0, blob.Length);
                string secret = Encoding.Unicode.GetString(blob);

                SshCredentialMaterial mat = new SshCredentialMaterial();
                mat.SourceScheme = Scheme;
                if (secret.StartsWith("keyfile:", StringComparison.OrdinalIgnoreCase))
                {
                    mat.AuthType = SshAuthTypes.PublicKeyFile;
                    mat.PrivateKeyPath = secret.Substring("keyfile:".Length).Trim();
                }
                else
                {
                    mat.AuthType = SshAuthTypes.Password;
                    mat.PasswordChars = secret.ToCharArray();
                }
                return mat;
            }
            finally
            {
                CryptoHelper.Zeroize(blob);
                if (credPtr != IntPtr.Zero)
                {
                    CredFree(credPtr);
                }
            }
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct NATIVE_CREDENTIAL
        {
            public uint Flags;
            public uint Type;
            public string TargetName;
            public string Comment;
            public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
            public int CredentialBlobSize;
            public IntPtr CredentialBlob;
            public uint Persist;
            public uint AttributeCount;
            public IntPtr Attributes;
            public string TargetAlias;
            public string UserName;
        }

        [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool CredReadW(string target, uint type, int reservedFlag, out IntPtr credentialPtr);

        [DllImport("advapi32.dll", SetLastError = true)]
        private static extern void CredFree(IntPtr buffer);
    }

    /// <summary>
    /// 快速启动模式专用的纯内存凭据提供程序（仅由 sshld 前置登录验证通过后注册，不落盘、退出即清零）。
    /// </summary>
    public sealed class InMemoryCredentialProvider : ICredentialProvider
    {
        private readonly Dictionary<string, SshCredentialMaterial> _entries;

        public InMemoryCredentialProvider(Dictionary<string, SshCredentialMaterial> entries)
        {
            _entries = entries ?? new Dictionary<string, SshCredentialMaterial>(StringComparer.Ordinal);
        }

        public string Scheme
        {
            get { return "inmem"; }
        }

        public SshCredentialMaterial Resolve(string keyName)
        {
            SshCredentialMaterial entry;
            if (string.IsNullOrWhiteSpace(keyName) || !_entries.TryGetValue(keyName, out entry) || entry == null)
            {
                throw new ProtocolException(ErrorCodes.InternalError, "内存凭据中找不到指定条目", false);
            }

            // 返回副本，确保每次会话清理不影响已验驻留凭据，直到 sshld 退出时统一清零
            return entry.Clone();
        }
    }

    /// <summary>
    /// 仅限开发模式的配置凭据提供程序（明确标注为开发模式，禁止作为生产安全方案）。
    /// </summary>
    public sealed class DevConfigCredentialProvider : ICredentialProvider
    {
        private readonly Dictionary<string, DevCredentialConfig> _entries;

        public DevConfigCredentialProvider(Dictionary<string, DevCredentialConfig> entries)
        {
            _entries = entries ?? new Dictionary<string, DevCredentialConfig>(StringComparer.Ordinal);
        }

        public string Scheme
        {
            get { return "dev"; }
        }

        public SshCredentialMaterial Resolve(string keyName)
        {
            DevCredentialConfig entry;
            if (string.IsNullOrWhiteSpace(keyName) || !_entries.TryGetValue(keyName, out entry) || entry == null)
            {
                throw new ProtocolException(ErrorCodes.InternalError, "开发模式凭据配置中找不到指定条目", false);
            }

            SshCredentialMaterial mat = new SshCredentialMaterial();
            mat.SourceScheme = "dev";
            mat.AuthType = string.IsNullOrWhiteSpace(entry.AuthType) ? SshAuthTypes.PublicKeyFile : entry.AuthType;
            mat.PrivateKeyPath = entry.PrivateKeyPath;
            if (!string.IsNullOrEmpty(entry.Passphrase))
            {
                mat.PassphraseChars = entry.Passphrase.ToCharArray();
            }
            if (!string.IsNullOrEmpty(entry.Password))
            {
                mat.PasswordChars = entry.Password.ToCharArray();
            }
            return mat;
        }
    }
}
