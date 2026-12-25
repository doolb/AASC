using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Web.Script.Serialization;

namespace SshSession.Shared.Protocol
{
    /// <summary>
    /// 基于 .NET Framework 4.0 内置 JavaScriptSerializer 的严格 JSON 编解码与信封校验器。
    /// 零第三方运行时依赖，强制检查嵌套深度、报文大小、必填字段、版本与防重放时间窗口。
    /// </summary>
    public static class StrictJsonCodec
    {
        /// <summary>将控制信封序列化为 UTF-8 JSON 字符串。</summary>
        public static string SerializeEnvelope(ControlEnvelope envelope)
        {
            if (envelope == null)
            {
                throw new ProtocolException(ErrorCodes.InvalidMessage, "消息信封不能为空", false);
            }

            ValidateEnvelopeFields(envelope, false, DateTime.UtcNow, ProtocolConstants.DefaultTimestampSkewSeconds, false);

            Dictionary<string, object> root = new Dictionary<string, object>(StringComparer.Ordinal);
            root["type"] = envelope.Type;
            root["version"] = envelope.Version;
            root["kind"] = envelope.Kind;
            root["requestId"] = envelope.RequestId;
            root["timestamp"] = envelope.Timestamp;
            root["payload"] = envelope.Payload ?? new Dictionary<string, object>(StringComparer.Ordinal);

            return SerializeObject(root, ProtocolConstants.DefaultMaxFrameBytes * 4, ProtocolConstants.DefaultMaxJsonDepth);
        }

        /// <summary>通用对象 JSON 序列化（用于配置与审计日志）。</summary>
        public static string SerializeObject(object value, int maxJsonLength, int maxDepth)
        {
            JavaScriptSerializer serializer = CreateSerializer(maxJsonLength, maxDepth);
            try
            {
                return serializer.Serialize(value);
            }
            catch (Exception ex)
            {
                throw new ProtocolException(ErrorCodes.InvalidJson, "JSON 序列化失败", false, ex);
            }
        }

        /// <summary>通用 JSON 对象反序列化为字典（用于读取配置与测试校验）。</summary>
        public static Dictionary<string, object> DeserializeDictionary(string json, int maxJsonLength, int maxDepth)
        {
            if (string.IsNullOrWhiteSpace(json))
            {
                throw new ProtocolException(ErrorCodes.InvalidJson, "JSON 内容为空", false);
            }

            JavaScriptSerializer serializer = CreateSerializer(maxJsonLength, maxDepth);
            object parsed;
            try
            {
                parsed = serializer.DeserializeObject(json);
            }
            catch (ArgumentException ex)
            {
                throw new ProtocolException(ErrorCodes.InvalidJson, "JSON 语法错误或嵌套超深", false, ex);
            }
            catch (InvalidOperationException ex)
            {
                throw new ProtocolException(ErrorCodes.InvalidJson, "JSON 长度或结构超过限制", false, ex);
            }

            Dictionary<string, object> dict = parsed as Dictionary<string, object>;
            if (dict == null)
            {
                throw new ProtocolException(ErrorCodes.InvalidJson, "JSON 根节点必须为对象", false);
            }

            return NormalizeDictionary(dict);
        }

        /// <summary>反序列化并严格校验控制协议信封。</summary>
        public static ControlEnvelope DeserializeAndValidateEnvelope(
            string json,
            int maxJsonLength,
            int maxDepth,
            bool validateTimestampWindow,
            DateTime utcNow,
            int maxSkewSeconds)
        {
            Dictionary<string, object> root = DeserializeDictionary(json, maxJsonLength, maxDepth);

            string type = RequireTopLevelString(root, "type");
            string version = RequireTopLevelString(root, "version");
            string kind = RequireTopLevelString(root, "kind");
            string requestId = RequireTopLevelString(root, "requestId");
            string timestamp = RequireTopLevelString(root, "timestamp");

            object rawPayload;
            if (!root.TryGetValue("payload", out rawPayload) || rawPayload == null)
            {
                throw new ProtocolException(ErrorCodes.InvalidMessage, "缺少必填字段: payload", false);
            }

            Dictionary<string, object> payload = rawPayload as Dictionary<string, object>;
            if (payload == null)
            {
                throw new ProtocolException(ErrorCodes.InvalidMessage, "payload 必须为 JSON 对象", false);
            }

            ControlEnvelope envelope = new ControlEnvelope();
            envelope.Type = type;
            envelope.Version = version;
            envelope.Kind = kind;
            envelope.RequestId = requestId;
            envelope.Timestamp = timestamp;
            envelope.Payload = payload;

            // hello 请求允许服务端在业务层明确返回 UNSUPPORTED_VERSION，其他消息在解码层直接校验版本
            bool enforceVersion = !(string.Equals(type, MessageTypes.Hello, StringComparison.Ordinal) &&
                                    string.Equals(kind, MessageKinds.Request, StringComparison.Ordinal));
            ValidateEnvelopeFields(envelope, validateTimestampWindow, utcNow, maxSkewSeconds, enforceVersion);
            return envelope;
        }

        /// <summary>校验信封所有顶层约束。</summary>
        public static void ValidateEnvelopeFields(
            ControlEnvelope envelope,
            bool validateTimestampWindow,
            DateTime utcNow,
            int maxSkewSeconds,
            bool enforceVersion)
        {
            if (envelope == null)
            {
                throw new ProtocolException(ErrorCodes.InvalidMessage, "消息信封为空", false);
            }

            if (!MessageTypes.IsKnown(envelope.Type))
            {
                throw new ProtocolException(ErrorCodes.UnsupportedMessageType, "不支持的消息类型: " + (envelope.Type ?? "<null>"), false);
            }

            if (!MessageKinds.IsKnown(envelope.Kind))
            {
                throw new ProtocolException(ErrorCodes.InvalidMessage, "非法消息角色 kind: " + (envelope.Kind ?? "<null>"), false);
            }

            if (string.IsNullOrWhiteSpace(envelope.Version))
            {
                throw new ProtocolException(ErrorCodes.InvalidMessage, "缺少协议版本号 version", false);
            }

            if (enforceVersion && !string.Equals(envelope.Version, ProtocolConstants.ProtocolVersion, StringComparison.Ordinal))
            {
                throw new ProtocolException(
                    ErrorCodes.UnsupportedVersion,
                    "不支持的协议版本: " + envelope.Version,
                    false);
            }

            if (string.IsNullOrWhiteSpace(envelope.RequestId) || envelope.RequestId.Length > ProtocolConstants.MaxRequestIdLength)
            {
                throw new ProtocolException(ErrorCodes.InvalidMessage, "requestId 缺失或超过最大长度限制", false);
            }

            for (int i = 0; i < envelope.RequestId.Length; i++)
            {
                char ch = envelope.RequestId[i];
                if (ch < 0x21 || ch > 0x7E)
                {
                    throw new ProtocolException(ErrorCodes.InvalidMessage, "requestId 包含非法控制或空白字符", false);
                }
            }

            DateTime parsedUtc;
            if (!ControlEnvelope.TryParseUtcTimestamp(envelope.Timestamp, out parsedUtc))
            {
                throw new ProtocolException(ErrorCodes.InvalidMessage, "timestamp 不是合法的 UTC ISO-8601 时间", false);
            }

            if (validateTimestampWindow && maxSkewSeconds > 0)
            {
                double diffSeconds = Math.Abs((utcNow - parsedUtc).TotalSeconds);
                if (diffSeconds > maxSkewSeconds)
                {
                    throw new ProtocolException(
                        ErrorCodes.InvalidMessage,
                        string.Format(CultureInfo.InvariantCulture, "timestamp 超出允许防重放窗口（±{0}s）", maxSkewSeconds),
                        false);
                }
            }

            if (envelope.Payload == null)
            {
                throw new ProtocolException(ErrorCodes.InvalidMessage, "payload 不能为空", false);
            }
        }

        private static string RequireTopLevelString(Dictionary<string, object> root, string key)
        {
            object raw;
            if (!root.TryGetValue(key, out raw) || !(raw is string))
            {
                throw new ProtocolException(ErrorCodes.InvalidMessage, "缺少必填字符串顶层字段: " + key, false);
            }

            return (string)raw;
        }

        private static JavaScriptSerializer CreateSerializer(int maxJsonLength, int maxDepth)
        {
            JavaScriptSerializer serializer = new JavaScriptSerializer();
            serializer.MaxJsonLength = maxJsonLength > 0 ? maxJsonLength : ProtocolConstants.DefaultMaxFrameBytes;
            serializer.RecursionLimit = maxDepth > 0 ? maxDepth : ProtocolConstants.DefaultMaxJsonDepth;
            return serializer;
        }

        /// <summary>
        /// 递归将字典转为区分大小写（StringComparer.Ordinal）的字典，确保字段名精确匹配。
        /// </summary>
        private static Dictionary<string, object> NormalizeDictionary(IDictionary<string, object> source)
        {
            Dictionary<string, object> target = new Dictionary<string, object>(StringComparer.Ordinal);
            foreach (KeyValuePair<string, object> kv in source)
            {
                target[kv.Key] = NormalizeValue(kv.Value);
            }
            return target;
        }

        private static object NormalizeValue(object value)
        {
            if (value == null)
            {
                return null;
            }

            IDictionary<string, object> dict = value as IDictionary<string, object>;
            if (dict != null)
            {
                return NormalizeDictionary(dict);
            }

            object[] array = value as object[];
            if (array != null)
            {
                object[] normalized = new object[array.Length];
                for (int i = 0; i < array.Length; i++)
                {
                    normalized[i] = NormalizeValue(array[i]);
                }
                return normalized;
            }

            return value;
        }
    }
}
