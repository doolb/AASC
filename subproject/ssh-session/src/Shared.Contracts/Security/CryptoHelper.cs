using System;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;

namespace SshSession.Shared.Security
{
    /// <summary>
    /// 证书指纹、哈希与常量时间比对辅助工具（兼容 .NET Framework 4.0）。
    /// </summary>
    public static class CryptoHelper
    {
        /// <summary>计算 X.509 证书 DER 原始字节的 SHA-256 大写十六进制指纹。</summary>
        public static string ComputeCertificateSha256Hex(X509Certificate certificate)
        {
            if (certificate == null)
            {
                throw new ArgumentNullException("certificate");
            }

            byte[] raw = certificate.GetRawCertData();
            return ComputeSha256Hex(raw);
        }

        /// <summary>计算 UTF-8 字符串的 SHA-256 大写十六进制摘要。</summary>
        public static string ComputeSha256Hex(string text)
        {
            byte[] bytes = Encoding.UTF8.GetBytes(text ?? string.Empty);
            return ComputeSha256Hex(bytes);
        }

        /// <summary>计算字节数组的 SHA-256 大写十六进制摘要。</summary>
        public static string ComputeSha256Hex(byte[] data)
        {
            if (data == null)
            {
                throw new ArgumentNullException("data");
            }

            using (SHA256 sha = SHA256.Create())
            {
                byte[] hash = sha.ComputeHash(data);
                StringBuilder sb = new StringBuilder(hash.Length * 2);
                for (int i = 0; i < hash.Length; i++)
                {
                    sb.Append(hash[i].ToString("X2"));
                }
                return sb.ToString();
            }
        }

        /// <summary>计算字节数组的 OpenSSH 标准 SHA-256 指纹格式（SHA256:&lt;无填充Base64&gt;）。</summary>
        public static string ComputeOpenSshSha256Fingerprint(byte[] keyBlob)
        {
            if (keyBlob == null || keyBlob.Length == 0)
            {
                throw new ArgumentException("公钥数据为空", "keyBlob");
            }

            using (SHA256 sha = SHA256.Create())
            {
                byte[] hash = sha.ComputeHash(keyBlob);
                string b64 = Convert.ToBase64String(hash).TrimEnd('=');
                return "SHA256:" + b64;
            }
        }

        /// <summary>规范化十六进制指纹（移除冒号和空白并转大写）。</summary>
        public static string NormalizeHexFingerprint(string fingerprint)
        {
            if (string.IsNullOrWhiteSpace(fingerprint))
            {
                return string.Empty;
            }

            string trimmed = fingerprint.Trim();
            if (trimmed.StartsWith("SHA256:", StringComparison.OrdinalIgnoreCase))
            {
                trimmed = trimmed.Substring("SHA256:".Length);
            }

            return trimmed.Replace(":", string.Empty).Replace(" ", string.Empty).ToUpperInvariant();
        }

        /// <summary>常量时间字符串比对，降低时序侧信道风险。</summary>
        public static bool FixedTimeEquals(string left, string right)
        {
            if (left == null || right == null)
            {
                return false;
            }

            byte[] a = Encoding.UTF8.GetBytes(left);
            byte[] b = Encoding.UTF8.GetBytes(right);
            return FixedTimeEquals(a, b);
        }

        /// <summary>常量时间字节数组比对。</summary>
        public static bool FixedTimeEquals(byte[] left, byte[] right)
        {
            if (left == null || right == null || left.Length != right.Length)
            {
                return false;
            }

            int diff = 0;
            for (int i = 0; i < left.Length; i++)
            {
                diff |= left[i] ^ right[i];
            }
            return diff == 0;
        }

        /// <summary>清空字符数组中的敏感凭据内容。</summary>
        public static void Zeroize(char[] buffer)
        {
            if (buffer == null)
            {
                return;
            }

            for (int i = 0; i < buffer.Length; i++)
            {
                buffer[i] = '\0';
            }
        }

        /// <summary>清空字节数组中的敏感凭据内容。</summary>
        public static void Zeroize(byte[] buffer)
        {
            if (buffer == null)
            {
                return;
            }

            for (int i = 0; i < buffer.Length; i++)
            {
                buffer[i] = 0;
            }
        }
    }
}
