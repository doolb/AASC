using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using SshSession.Shared.Security;

namespace SshSession.SshAdapter
{
    /// <summary>
    /// 经校验后生成的隔离单目标 known_hosts 临时文件句柄，释放时自动擦除删除。
    /// </summary>
    public sealed class PinnedKnownHostsFile : IDisposable
    {
        private bool _disposed;
        private readonly string _filePath;
        private readonly string _verifiedFingerprint;

        public PinnedKnownHostsFile(string filePath, string verifiedFingerprint)
        {
            _filePath = filePath;
            _verifiedFingerprint = verifiedFingerprint;
        }

        public string FilePath
        {
            get { return _filePath; }
        }

        public string VerifiedFingerprint
        {
            get { return _verifiedFingerprint; }
        }

        public void Dispose()
        {
            if (_disposed)
            {
                return;
            }
            _disposed = true;
            NativeProcessSupport.SecureDeleteFile(_filePath);
        }
    }

    /// <summary>
    /// 强制 SSH 主机密钥与 SHA-256 指纹校验器。
    /// 安全原则：禁止无条件接受未知 HostKey；在拉起系统 ssh 命令前即校验 known_hosts 与固定指纹，
    /// 并生成仅包含当前目标已验公钥的隔离 known_hosts 文件供 ssh.exe -o StrictHostKeyChecking=yes 使用。
    /// </summary>
    public static class HostKeyVerifier
    {
        /// <summary>解析临时文件目录（优先使用显式参数或 SSHLD_TEMP_DIR 环境变量，避免污染全局临时目录）。</summary>
        public static string ResolveTempDirectory(string preferredDir)
        {
            string dir = !string.IsNullOrWhiteSpace(preferredDir)
                ? preferredDir
                : Environment.GetEnvironmentVariable("SSHLD_TEMP_DIR");

            if (string.IsNullOrWhiteSpace(dir))
            {
                dir = Path.GetTempPath();
            }

            if (!Directory.Exists(dir))
            {
                Directory.CreateDirectory(dir);
            }

            return dir;
        }

        /// <summary>校验主机密钥并生成仅包含匹配目标公钥条目的临时 known_hosts 文件。</summary>
        public static PinnedKnownHostsFile VerifyAndCreatePinnedKnownHosts(
            string host,
            int port,
            string knownHostsPath,
            string expectedHostKeySha256)
        {
            return VerifyAndCreatePinnedKnownHosts(host, port, knownHostsPath, expectedHostKeySha256, null);
        }

        /// <summary>校验主机密钥并在指定受控目录生成隔离临时 known_hosts 文件。</summary>
        public static PinnedKnownHostsFile VerifyAndCreatePinnedKnownHosts(
            string host,
            int port,
            string knownHostsPath,
            string expectedHostKeySha256,
            string tempDirectory)
        {
            ValidateHostAndPort(host, port);

            if (string.IsNullOrWhiteSpace(knownHostsPath) || !File.Exists(knownHostsPath))
            {
                throw new HostKeyMismatchException("未找到已审批的 known_hosts 文件，拒绝连接未知主机");
            }

            string normalizedExpected = NormalizeExpectedFingerprint(expectedHostKeySha256);
            string[] lines = File.ReadAllLines(knownHostsPath, Encoding.UTF8);

            List<string> matchedLines = new List<string>();
            string matchedFingerprint = null;

            for (int i = 0; i < lines.Length; i++)
            {
                string rawLine = lines[i];
                if (string.IsNullOrWhiteSpace(rawLine))
                {
                    continue;
                }

                string trimmed = rawLine.Trim();
                if (trimmed.StartsWith("#", StringComparison.Ordinal))
                {
                    continue;
                }

                // 跳过 @revoked 吊销记录，不接受已吊销公钥
                if (trimmed.StartsWith("@revoked", StringComparison.OrdinalIgnoreCase))
                {
                    continue;
                }

                string hostPatternField;
                string keyType;
                string keyBase64;
                if (!TryParseKnownHostsLine(trimmed, out hostPatternField, out keyType, out keyBase64))
                {
                    continue;
                }

                if (!MatchesHostEntry(hostPatternField, host, port))
                {
                    continue;
                }

                byte[] keyBlob;
                try
                {
                    keyBlob = Convert.FromBase64String(keyBase64);
                }
                catch (FormatException)
                {
                    continue;
                }

                if (keyBlob.Length == 0)
                {
                    continue;
                }

                string computedFingerprint = CryptoHelper.ComputeOpenSshSha256Fingerprint(keyBlob);
                if (!string.IsNullOrEmpty(normalizedExpected))
                {
                    if (!CryptoHelper.FixedTimeEquals(computedFingerprint, normalizedExpected))
                    {
                        continue;
                    }
                }

                // 统一以标准主机模式写入隔离文件，确保 ssh.exe StrictHostKeyChecking=yes 精确匹配
                string canonicalHostToken = FormatCanonicalHostToken(host, port);
                matchedLines.Add(canonicalHostToken + " " + keyType + " " + keyBase64);
                if (matchedFingerprint == null)
                {
                    matchedFingerprint = computedFingerprint;
                }
            }

            if (matchedLines.Count == 0)
            {
                if (!string.IsNullOrEmpty(normalizedExpected))
                {
                    throw new HostKeyMismatchException("目标主机密钥指纹与预期不匹配，已拒绝连接");
                }
                throw new HostKeyMismatchException("目标主机未在 known_hosts 中登记，禁止接受未知 HostKey");
            }

            string tempDir = ResolveTempDirectory(tempDirectory);
            string tempPath = Path.Combine(
                tempDir,
                "sshld-kh-" + Guid.NewGuid().ToString("N") + ".tmp");

            File.WriteAllLines(tempPath, matchedLines.ToArray(), new UTF8Encoding(false));
            NativeProcessSupport.SetCurrentUserOnlyFileAcl(tempPath);
            return new PinnedKnownHostsFile(tempPath, matchedFingerprint);
        }

        /// <summary>校验主机名与端口合法性，防止空白、控制字符与选项注入。</summary>
        public static void ValidateHostAndPort(string host, int port)
        {
            if (string.IsNullOrWhiteSpace(host))
            {
                throw new ArgumentException("远程主机地址不能为空", "host");
            }

            if (host.StartsWith("-", StringComparison.Ordinal))
            {
                throw new ArgumentException("远程主机地址不允许以 '-' 开头", "host");
            }

            for (int i = 0; i < host.Length; i++)
            {
                char ch = host[i];
                if (ch <= 0x20 || ch == 0x7F || ch == '@' || ch == '/' || ch == '\\' || ch == '"' || ch == '\'')
                {
                    throw new ArgumentException("远程主机地址包含非法字符", "host");
                }
            }

            if (port < 1 || port > 65535)
            {
                throw new ArgumentOutOfRangeException("port", "SSH 端口必须在 1-65535 范围内");
            }
        }

        /// <summary>校验 OpenSSH 预期 SHA-256 指纹格式。</summary>
        public static string NormalizeExpectedFingerprint(string expected)
        {
            if (string.IsNullOrWhiteSpace(expected))
            {
                return string.Empty;
            }

            string trimmed = expected.Trim();
            if (!trimmed.StartsWith("SHA256:", StringComparison.OrdinalIgnoreCase))
            {
                throw new HostKeyMismatchException("预期主机指纹必须使用 SHA256:<base64> 格式");
            }

            string body = trimmed.Substring("SHA256:".Length).Trim().TrimEnd('=');
            if (body.Length < 32)
            {
                throw new HostKeyMismatchException("预期主机 SHA-256 指纹长度非法");
            }

            return "SHA256:" + body;
        }

        private static bool TryParseKnownHostsLine(string line, out string hostPattern, out string keyType, out string keyBase64)
        {
            hostPattern = null;
            keyType = null;
            keyBase64 = null;

            string[] parts = line.Split(new char[] { ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries);
            int offset = 0;
            if (parts.Length >= 4 && parts[0].StartsWith("@", StringComparison.Ordinal))
            {
                offset = 1;
            }

            if (parts.Length < offset + 3)
            {
                return false;
            }

            hostPattern = parts[offset];
            keyType = parts[offset + 1];
            keyBase64 = parts[offset + 2];
            return !string.IsNullOrEmpty(hostPattern) &&
                   !string.IsNullOrEmpty(keyType) &&
                   !string.IsNullOrEmpty(keyBase64);
        }

        private static bool MatchesHostEntry(string hostPatternField, string host, int port)
        {
            string expectedToken = FormatCanonicalHostToken(host, port);
            string bracketedToken = "[" + host + "]:" + port.ToString(CultureInfo.InvariantCulture);

            string[] patterns = hostPatternField.Split(',');
            for (int i = 0; i < patterns.Length; i++)
            {
                string pat = patterns[i].Trim();
                if (string.IsNullOrEmpty(pat) || pat.StartsWith("!", StringComparison.Ordinal))
                {
                    continue;
                }

                // 支持 OpenSSH HashKnownHosts 格式 |1|<saltBase64>|<hashBase64>
                if (pat.StartsWith("|1|", StringComparison.Ordinal))
                {
                    if (MatchesHashedKnownHost(pat, expectedToken) ||
                        (port == 22 && MatchesHashedKnownHost(pat, bracketedToken)))
                    {
                        return true;
                    }
                    continue;
                }

                if (string.Equals(pat, expectedToken, StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(pat, bracketedToken, StringComparison.OrdinalIgnoreCase))
                {
                    return true;
                }
            }

            return false;
        }

        private static bool MatchesHashedKnownHost(string hashedPattern, string hostToken)
        {
            string[] segments = hashedPattern.Split('|');
            if (segments.Length != 4 || !string.Equals(segments[1], "1", StringComparison.Ordinal))
            {
                return false;
            }

            try
            {
                byte[] salt = Convert.FromBase64String(segments[2]);
                byte[] expectedHash = Convert.FromBase64String(segments[3]);
                byte[] hostBytes = Encoding.UTF8.GetBytes(hostToken.ToLowerInvariant());

                using (HMACSHA1 hmac = new HMACSHA1(salt))
                {
                    byte[] computed = hmac.ComputeHash(hostBytes);
                    return CryptoHelper.FixedTimeEquals(computed, expectedHash);
                }
            }
            catch (FormatException)
            {
                return false;
            }
        }

        private static string FormatCanonicalHostToken(string host, int port)
        {
            if (port == 22)
            {
                return host;
            }
            return "[" + host + "]:" + port.ToString(CultureInfo.InvariantCulture);
        }
    }
}
