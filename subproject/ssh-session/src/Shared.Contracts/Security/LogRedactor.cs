using System;
using System.Collections.Generic;
using System.Text.RegularExpressions;

namespace SshSession.Shared.Security
{
    /// <summary>
    /// 审计与错误日志脱敏器。
    /// 严禁在任何日志中输出密码、私钥、私钥口令、认证令牌或超长敏感输出正文。
    /// </summary>
    public static class LogRedactor
    {
        public const string RedactedPlaceholder = "[REDACTED]";
        public const int MaxAuditTextLength = 256;

        private static readonly string[] SensitiveKeyMarkers = new string[]
        {
            "password",
            "passwd",
            "passphrase",
            "privatekey",
            "private_key",
            "token",
            "secret",
            "authorization",
            "credential",
            "keycontent",
            "key_content",
            "apikey",
            "api_key",
            "rawoutput",
            "raw_output"
        };

        private static readonly Regex PemPrivateKeyRegex = new Regex(
            @"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----",
            RegexOptions.Compiled | RegexOptions.CultureInvariant);

        private static readonly Regex InlineSecretAssignRegex = new Regex(
            @"(?i)\b(password|passwd|passphrase|token|secret|api_key|apikey|authorization)\s*([:=])\s*([^\s,;""']+)",
            RegexOptions.Compiled | RegexOptions.CultureInvariant);

        private static readonly Regex BearerTokenRegex = new Regex(
            @"(?i)\bBearer\s+[A-Za-z0-9\-._~+/]+=*",
            RegexOptions.Compiled | RegexOptions.CultureInvariant);

        /// <summary>判断字段名是否属于敏感字段。</summary>
        public static bool IsSensitiveKey(string key)
        {
            if (string.IsNullOrEmpty(key))
            {
                return false;
            }

            string lower = key.ToLowerInvariant();
            for (int i = 0; i < SensitiveKeyMarkers.Length; i++)
            {
                if (lower.IndexOf(SensitiveKeyMarkers[i], StringComparison.Ordinal) >= 0)
                {
                    return true;
                }
            }
            return false;
        }

        /// <summary>对自由文本执行私钥块、内联口令/令牌脱敏与长度截断。</summary>
        public static string RedactText(string input)
        {
            return RedactText(input, MaxAuditTextLength);
        }

        /// <summary>对自由文本执行脱敏并按指定上限截断。</summary>
        public static string RedactText(string input, int maxLength)
        {
            if (string.IsNullOrEmpty(input))
            {
                return string.Empty;
            }

            string text = PemPrivateKeyRegex.Replace(input, RedactedPlaceholder);
            text = BearerTokenRegex.Replace(text, "Bearer " + RedactedPlaceholder);
            text = InlineSecretAssignRegex.Replace(text, "$1$2" + RedactedPlaceholder);
            text = text.Replace("\r", " ").Replace("\n", " ");

            if (maxLength > 0 && text.Length > maxLength)
            {
                return text.Substring(0, maxLength) + "...[TRUNCATED]";
            }

            return text;
        }

        /// <summary>递归对结构化日志字段字典执行脱敏。</summary>
        public static Dictionary<string, object> RedactFields(IDictionary<string, object> fields)
        {
            Dictionary<string, object> result = new Dictionary<string, object>(StringComparer.Ordinal);
            if (fields == null)
            {
                return result;
            }

            foreach (KeyValuePair<string, object> kv in fields)
            {
                if (IsSensitiveKey(kv.Key))
                {
                    result[kv.Key] = RedactedPlaceholder;
                    continue;
                }

                result[kv.Key] = RedactValue(kv.Value);
            }

            return result;
        }

        private static object RedactValue(object value)
        {
            if (value == null)
            {
                return null;
            }

            string s = value as string;
            if (s != null)
            {
                return RedactText(s);
            }

            IDictionary<string, object> nested = value as IDictionary<string, object>;
            if (nested != null)
            {
                return RedactFields(nested);
            }

            object[] array = value as object[];
            if (array != null)
            {
                object[] redactedArray = new object[array.Length];
                for (int i = 0; i < array.Length; i++)
                {
                    redactedArray[i] = RedactValue(array[i]);
                }
                return redactedArray;
            }

            return value;
        }
    }
}
