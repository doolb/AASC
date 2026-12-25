using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using SshSession.Shared.Security;

namespace SshSession.Shared.Protocol
{
    /// <summary>
    /// 控制协议统一消息信封。
    /// 顶层字段至少包含 type、version、kind、requestId、timestamp、payload。
    /// </summary>
    public sealed class ControlEnvelope
    {
        public string Type { get; set; }
        public string Version { get; set; }
        public string Kind { get; set; }
        public string RequestId { get; set; }
        public string Timestamp { get; set; }
        public Dictionary<string, object> Payload { get; set; }

        public ControlEnvelope()
        {
            Version = ProtocolConstants.ProtocolVersion;
            Payload = new Dictionary<string, object>(StringComparer.Ordinal);
        }

        /// <summary>生成标准 UTC ISO-8601 时间戳字符串。</summary>
        public static string FormatUtcNow()
        {
            return DateTime.UtcNow.ToString("yyyy-MM-ddTHH:mm:ss.fffZ", CultureInfo.InvariantCulture);
        }

        /// <summary>解析标准 UTC ISO-8601 时间戳。</summary>
        public static bool TryParseUtcTimestamp(string value, out DateTime utcTime)
        {
            utcTime = DateTime.MinValue;
            if (string.IsNullOrWhiteSpace(value))
            {
                return false;
            }

            string[] formats = new string[]
            {
                "yyyy-MM-ddTHH:mm:ss.fffZ",
                "yyyy-MM-ddTHH:mm:ssZ",
                "yyyy-MM-ddTHH:mm:ss.fffffffZ",
                "yyyy-MM-ddTHH:mm:ss.fffK",
                "yyyy-MM-ddTHH:mm:ssK"
            };

            DateTime parsed;
            if (!DateTime.TryParseExact(
                value,
                formats,
                CultureInfo.InvariantCulture,
                DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal,
                out parsed))
            {
                return false;
            }

            utcTime = DateTime.SpecifyKind(parsed, DateTimeKind.Utc);
            return true;
        }

        /// <summary>构造请求信封。</summary>
        public static ControlEnvelope CreateRequest(string type, Dictionary<string, object> payload, string requestId)
        {
            ControlEnvelope env = new ControlEnvelope();
            env.Type = type;
            env.Version = ProtocolConstants.ProtocolVersion;
            env.Kind = MessageKinds.Request;
            env.RequestId = string.IsNullOrEmpty(requestId) ? Guid.NewGuid().ToString("N") : requestId;
            env.Timestamp = FormatUtcNow();
            env.Payload = payload ?? new Dictionary<string, object>(StringComparer.Ordinal);
            return env;
        }

        /// <summary>构造响应信封，回显原请求的 requestId。</summary>
        public static ControlEnvelope CreateResponse(string type, string requestId, Dictionary<string, object> payload)
        {
            ControlEnvelope env = new ControlEnvelope();
            env.Type = type;
            env.Version = ProtocolConstants.ProtocolVersion;
            env.Kind = MessageKinds.Response;
            env.RequestId = string.IsNullOrEmpty(requestId) ? Guid.NewGuid().ToString("N") : requestId;
            env.Timestamp = FormatUtcNow();
            env.Payload = payload ?? new Dictionary<string, object>(StringComparer.Ordinal);
            return env;
        }

        /// <summary>构造服务端推送事件信封。</summary>
        public static ControlEnvelope CreateEvent(string type, Dictionary<string, object> payload, string requestId)
        {
            ControlEnvelope env = new ControlEnvelope();
            env.Type = type;
            env.Version = ProtocolConstants.ProtocolVersion;
            env.Kind = MessageKinds.Event;
            env.RequestId = string.IsNullOrEmpty(requestId) ? ("evt-" + Guid.NewGuid().ToString("N")) : requestId;
            env.Timestamp = FormatUtcNow();
            env.Payload = payload ?? new Dictionary<string, object>(StringComparer.Ordinal);
            return env;
        }

        /// <summary>构造脱敏后的错误响应信封。</summary>
        public static ControlEnvelope CreateErrorResponse(string requestId, string code, string message, bool retryable, string sessionId)
        {
            Dictionary<string, object> payload = new Dictionary<string, object>(StringComparer.Ordinal);
            payload["code"] = string.IsNullOrEmpty(code) ? ErrorCodes.InternalError : code;
            payload["message"] = LogRedactor.RedactText(message ?? "请求处理失败");
            payload["retryable"] = retryable;
            if (!string.IsNullOrEmpty(sessionId))
            {
                payload["sessionId"] = sessionId;
            }
            return CreateResponse(MessageTypes.Error, requestId, payload);
        }

        /// <summary>构造脱敏后的服务端错误事件信封。</summary>
        public static ControlEnvelope CreateErrorEvent(string code, string message, bool retryable, string sessionId)
        {
            Dictionary<string, object> payload = new Dictionary<string, object>(StringComparer.Ordinal);
            payload["code"] = string.IsNullOrEmpty(code) ? ErrorCodes.InternalError : code;
            payload["message"] = LogRedactor.RedactText(message ?? "服务端会话异常");
            payload["retryable"] = retryable;
            if (!string.IsNullOrEmpty(sessionId))
            {
                payload["sessionId"] = sessionId;
            }
            return CreateEvent(MessageTypes.Error, payload, null);
        }
    }

    /// <summary>
    /// 强类型载荷读取与白名单字段校验辅助工具。
    /// 避免宽松隐式转换导致的参数混淆与未授权字段透传。
    /// </summary>
    public static class PayloadHelper
    {
        /// <summary>校验载荷仅包含允许的字段名，防止客户端注入未授权字段（例如远程主机地址）。</summary>
        public static void EnsureOnlyAllowedKeys(Dictionary<string, object> payload, HashSet<string> allowedKeys)
        {
            if (payload == null)
            {
                throw new ProtocolException(ErrorCodes.InvalidMessage, "payload 不能为空", false);
            }

            foreach (string key in payload.Keys)
            {
                if (!allowedKeys.Contains(key))
                {
                    throw new ProtocolException(
                        ErrorCodes.InvalidArgument,
                        "载荷包含未允许的字段: " + key,
                        false);
                }
            }
        }

        /// <summary>读取必填字符串字段，缺失或非字符串时抛出协议异常。</summary>
        public static string GetRequiredString(Dictionary<string, object> payload, string key, int maxLength)
        {
            object raw;
            if (payload == null || !payload.TryGetValue(key, out raw) || !(raw is string))
            {
                throw new ProtocolException(ErrorCodes.InvalidArgument, "缺少必填字符串字段: " + key, false);
            }

            string value = (string)raw;
            if (string.IsNullOrEmpty(value))
            {
                throw new ProtocolException(ErrorCodes.InvalidArgument, "字段不能为空: " + key, false);
            }

            if (maxLength > 0 && value.Length > maxLength)
            {
                throw new ProtocolException(ErrorCodes.InvalidArgument, "字段超过最大长度限制: " + key, false);
            }

            return value;
        }

        /// <summary>读取可选字符串字段；若字段存在但不是字符串或 null 则报错。</summary>
        public static string GetOptionalString(Dictionary<string, object> payload, string key, string defaultValue, int maxLength)
        {
            object raw;
            if (payload == null || !payload.TryGetValue(key, out raw) || raw == null)
            {
                return defaultValue;
            }

            string value = raw as string;
            if (value == null)
            {
                throw new ProtocolException(ErrorCodes.InvalidArgument, "字段类型必须为字符串: " + key, false);
            }

            if (maxLength > 0 && value.Length > maxLength)
            {
                throw new ProtocolException(ErrorCodes.InvalidArgument, "字段超过最大长度限制: " + key, false);
            }

            return value;
        }

        /// <summary>读取允许为空字符串的必填文本字段（如 shell.write 的 data）。</summary>
        public static string GetRequiredStringAllowEmpty(Dictionary<string, object> payload, string key)
        {
            object raw;
            if (payload == null || !payload.TryGetValue(key, out raw) || !(raw is string))
            {
                throw new ProtocolException(ErrorCodes.InvalidArgument, "缺少字符串字段: " + key, false);
            }

            return (string)raw;
        }

        /// <summary>读取必填整数字段并校验范围。</summary>
        public static int GetRequiredInt(Dictionary<string, object> payload, string key, int minValue, int maxValue)
        {
            object raw;
            if (payload == null || !payload.TryGetValue(key, out raw) || raw == null)
            {
                throw new ProtocolException(ErrorCodes.InvalidArgument, "缺少必填整数字段: " + key, false);
            }

            int value = ConvertStrictInt(raw, key);
            if (value < minValue || value > maxValue)
            {
                throw new ProtocolException(
                    ErrorCodes.InvalidArgument,
                    string.Format(CultureInfo.InvariantCulture, "字段 {0} 超出允许范围 [{1}, {2}]", key, minValue, maxValue),
                    false);
            }

            return value;
        }

        /// <summary>读取可选整数字段并校验范围。</summary>
        public static int GetOptionalInt(Dictionary<string, object> payload, string key, int defaultValue, int minValue, int maxValue)
        {
            object raw;
            if (payload == null || !payload.TryGetValue(key, out raw) || raw == null)
            {
                return defaultValue;
            }

            int value = ConvertStrictInt(raw, key);
            if (value < minValue || value > maxValue)
            {
                throw new ProtocolException(
                    ErrorCodes.InvalidArgument,
                    string.Format(CultureInfo.InvariantCulture, "字段 {0} 超出允许范围 [{1}, {2}]", key, minValue, maxValue),
                    false);
            }

            return value;
        }

        /// <summary>读取可选长整数字段。</summary>
        public static long GetOptionalLong(Dictionary<string, object> payload, string key, long defaultValue)
        {
            object raw;
            if (payload == null || !payload.TryGetValue(key, out raw) || raw == null)
            {
                return defaultValue;
            }

            if (raw is int)
            {
                return (int)raw;
            }
            if (raw is long)
            {
                return (long)raw;
            }

            throw new ProtocolException(ErrorCodes.InvalidArgument, "字段类型必须为整数: " + key, false);
        }

        /// <summary>读取可选布尔字段。</summary>
        public static bool GetOptionalBool(Dictionary<string, object> payload, string key, bool defaultValue)
        {
            object raw;
            if (payload == null || !payload.TryGetValue(key, out raw) || raw == null)
            {
                return defaultValue;
            }

            if (raw is bool)
            {
                return (bool)raw;
            }

            throw new ProtocolException(ErrorCodes.InvalidArgument, "字段类型必须为布尔值: " + key, false);
        }

        /// <summary>读取可选字符串数组字段（用于 exec.request 的结构化 arguments）。</summary>
        public static string[] GetOptionalStringArray(Dictionary<string, object> payload, string key, int maxItems, int maxItemLength)
        {
            object raw;
            if (payload == null || !payload.TryGetValue(key, out raw) || raw == null)
            {
                return new string[0];
            }

            IEnumerable enumerable = raw as IEnumerable;
            if (enumerable == null || raw is string || raw is IDictionary)
            {
                throw new ProtocolException(ErrorCodes.InvalidArgument, "字段类型必须为字符串数组: " + key, false);
            }

            List<string> list = new List<string>();
            foreach (object item in enumerable)
            {
                string s = item as string;
                if (s == null)
                {
                    throw new ProtocolException(ErrorCodes.InvalidArgument, "数组元素必须为字符串: " + key, false);
                }

                if (maxItemLength > 0 && s.Length > maxItemLength)
                {
                    throw new ProtocolException(ErrorCodes.InvalidArgument, "数组元素超过最大长度限制: " + key, false);
                }

                list.Add(s);
                if (maxItems > 0 && list.Count > maxItems)
                {
                    throw new ProtocolException(ErrorCodes.InvalidArgument, "数组元素数量超出限制: " + key, false);
                }
            }

            return list.ToArray();
        }

        private static int ConvertStrictInt(object raw, string key)
        {
            if (raw is int)
            {
                return (int)raw;
            }
            if (raw is long)
            {
                long l = (long)raw;
                if (l < int.MinValue || l > int.MaxValue)
                {
                    throw new ProtocolException(ErrorCodes.InvalidArgument, "整数字段溢出: " + key, false);
                }
                return (int)l;
            }

            throw new ProtocolException(ErrorCodes.InvalidArgument, "字段类型必须为整数: " + key, false);
        }
    }
}
