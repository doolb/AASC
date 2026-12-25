using System;
using System.Collections.Generic;

namespace SshSession.Shared.Protocol
{
    /// <summary>
    /// 控制协议常量定义：版本号、本机命名管道规范、消息类型、错误码及默认安全限额。
    /// 本程序集不包含任何远程 SSH 网络连接或外部 ssh 进程代码。
    /// </summary>
    public static class ProtocolConstants
    {
        /// <summary>首版控制协议版本号。</summary>
        public const string ProtocolVersion = "1.0";

        /// <summary>本机 Windows 命名管道统一前缀（实际管道路径为 \\.\pipe\sshld-&lt;名称&gt;）。</summary>
        public const string PipeNamePrefix = "sshld-";

        /// <summary>默认本机命名管道短名。</summary>
        public const string DefaultPipeName = "default";

        /// <summary>默认本机内核同用户主体标识。</summary>
        public const string DefaultLocalPrincipalId = "local-user";

        /// <summary>
        /// 校验并规范化命名管道名称（如 "dev" 或 "2233" -&gt; "sshld-dev" / "sshld-2233"）。
        /// 仅允许 ASCII 字母、数字、'-'、'_'、'.'，禁止路径分隔符与控制字符。
        /// </summary>
        public static string NormalizePipeName(string name)
        {
            if (string.IsNullOrWhiteSpace(name))
            {
                throw new ArgumentException("管道名称不能为空", "name");
            }

            string trimmed = name.Trim();
            if (trimmed.Length > 64)
            {
                throw new ArgumentException("管道名称长度不能超过 64 个字符: " + trimmed, "name");
            }

            for (int i = 0; i < trimmed.Length; i++)
            {
                char ch = trimmed[i];
                bool valid = (ch >= 'a' && ch <= 'z') ||
                             (ch >= 'A' && ch <= 'Z') ||
                             (ch >= '0' && ch <= '9') ||
                             ch == '-' || ch == '_' || ch == '.';
                if (!valid)
                {
                    throw new ArgumentException("管道名称仅允许字母、数字、'-'、'_'、'.': " + trimmed, "name");
                }
            }

            if (trimmed.StartsWith(PipeNamePrefix, StringComparison.OrdinalIgnoreCase))
            {
                return trimmed;
            }
            return PipeNamePrefix + trimmed;
        }

        /// <summary>帧长度前缀固定字节数（4 字节无符号网络字节序 / 大端序）。</summary>
        public const int FrameHeaderBytes = 4;

        /// <summary>默认最大单帧大小（64 KiB）。</summary>
        public const int DefaultMaxFrameBytes = 64 * 1024;

        /// <summary>默认单块流式输出最大字节数（8 KiB）。</summary>
        public const int DefaultMaxChunkBytes = 8 * 1024;

        /// <summary>默认单会话输出缓冲上限（256 KiB）。</summary>
        public const int DefaultMaxSessionBufferBytes = 256 * 1024;

        /// <summary>默认单会话最大待发输出块数。</summary>
        public const int DefaultMaxSessionQueueChunks = 64;

        /// <summary>默认背压等待超时（毫秒），超过后关闭会话防止输出 DoS。</summary>
        public const int DefaultBackpressureTimeoutMs = 3000;

        /// <summary>默认单次 shell.write 最大写入字节数（16 KiB）。</summary>
        public const int DefaultMaxShellWriteBytes = 16 * 1024;

        /// <summary>默认服务端最大并发控制连接数。</summary>
        public const int DefaultMaxConnections = 64;

        /// <summary>默认单控制连接最大活动会话数。</summary>
        public const int DefaultMaxSessionsPerConnection = 8;

        /// <summary>默认服务端总最大活动会话数。</summary>
        public const int DefaultMaxTotalSessions = 64;

        /// <summary>默认 exec 超时时间（毫秒）。</summary>
        public const int DefaultExecTimeoutMs = 30000;

        /// <summary>允许配置的 exec 最大超时时间（毫秒）。</summary>
        public const int MaxExecTimeoutMs = 300000;

        /// <summary>单次 exec 最大累计输出字节数（1 MiB）。</summary>
        public const int DefaultMaxExecOutputBytes = 1024 * 1024;

        /// <summary>exec 允许的最大参数个数。</summary>
        public const int DefaultMaxExecArgs = 64;

        /// <summary>exec 格式化后命令最大字符长度。</summary>
        public const int DefaultMaxExecCommandLength = 8192;

        /// <summary>默认控制连接空闲超时（秒）。</summary>
        public const int DefaultIdleTimeoutSeconds = 600;

        /// <summary>默认心跳探测间隔（秒）。</summary>
        public const int DefaultHeartbeatIntervalSeconds = 30;

        /// <summary>默认心跳连续超时阈值（次）。</summary>
        public const int DefaultHeartbeatMissThreshold = 3;

        /// <summary>默认时间戳防重放允许偏移窗口（秒）。</summary>
        public const int DefaultTimestampSkewSeconds = 300;

        /// <summary>JSON 最大嵌套深度，防止深度畸形报文攻击。</summary>
        public const int DefaultMaxJsonDepth = 16;

        /// <summary>requestId 最大允许长度。</summary>
        public const int MaxRequestIdLength = 128;

        /// <summary>终端窗口列数范围下限。</summary>
        public const int MinTerminalColumns = 20;

        /// <summary>终端窗口列数范围上限。</summary>
        public const int MaxTerminalColumns = 500;

        /// <summary>终端窗口行数范围下限。</summary>
        public const int MinTerminalRows = 5;

        /// <summary>终端窗口行数范围上限。</summary>
        public const int MaxTerminalRows = 200;

        /// <summary>requestId 去重缓存最大保留条数。</summary>
        public const int DefaultDedupMaxEntries = 1024;

        /// <summary>requestId 去重缓存保留时长（秒）。</summary>
        public const int DefaultDedupTtlSeconds = 300;
    }

    /// <summary>
    /// 首版控制协议 12 种规范消息类型。
    /// </summary>
    public static class MessageTypes
    {
        public const string Hello = "hello";
        public const string Auth = "auth";
        public const string SessionList = "session.list";
        public const string SessionOpen = "session.open";
        public const string ShellWrite = "shell.write";
        public const string ShellData = "shell.data";
        public const string ShellResize = "shell.resize";
        public const string ExecRequest = "exec.request";
        public const string ExecResult = "exec.result";
        public const string SessionClose = "session.close";
        public const string Heartbeat = "heartbeat";
        public const string Error = "error";

        private static readonly HashSet<string> KnownTypes = new HashSet<string>(StringComparer.Ordinal)
        {
            Hello,
            Auth,
            SessionList,
            SessionOpen,
            ShellWrite,
            ShellData,
            ShellResize,
            ExecRequest,
            ExecResult,
            SessionClose,
            Heartbeat,
            Error
        };

        /// <summary>校验消息类型是否属于首版协议白名单。</summary>
        public static bool IsKnown(string type)
        {
            return !string.IsNullOrEmpty(type) && KnownTypes.Contains(type);
        }
    }

    /// <summary>
    /// 消息角色类型：请求、响应、服务端事件。
    /// </summary>
    public static class MessageKinds
    {
        public const string Request = "request";
        public const string Response = "response";
        public const string Event = "event";

        private static readonly HashSet<string> KnownKinds = new HashSet<string>(StringComparer.Ordinal)
        {
            Request,
            Response,
            Event
        };

        /// <summary>校验消息角色是否合法。</summary>
        public static bool IsKnown(string kind)
        {
            return !string.IsNullOrEmpty(kind) && KnownKinds.Contains(kind);
        }
    }

    /// <summary>
    /// 会话模式与流输出通道常量。
    /// </summary>
    public static class SessionModes
    {
        public const string Shell = "shell";
        public const string Exec = "exec";

        public static bool IsKnown(string mode)
        {
            return string.Equals(mode, Shell, StringComparison.Ordinal) ||
                   string.Equals(mode, Exec, StringComparison.Ordinal);
        }
    }

    /// <summary>
    /// 输出流通道标识。
    /// </summary>
    public static class StreamChannels
    {
        public const string Shell = "shell";
        public const string Stdout = "stdout";
        public const string Stderr = "stderr";
    }

    /// <summary>
    /// 协议统一错误码定义。
    /// </summary>
    public static class ErrorCodes
    {
        public const string InvalidFrame = "INVALID_FRAME";
        public const string FrameTooLarge = "FRAME_TOO_LARGE";
        public const string InvalidJson = "INVALID_JSON";
        public const string InvalidMessage = "INVALID_MESSAGE";
        public const string UnsupportedVersion = "UNSUPPORTED_VERSION";
        public const string UnsupportedMessageType = "UNSUPPORTED_MESSAGE_TYPE";
        public const string HandshakeRequired = "HANDSHAKE_REQUIRED";
        public const string Unauthorized = "UNAUTHORIZED";
        public const string AuthFailed = "AUTH_FAILED";
        public const string Forbidden = "FORBIDDEN";
        public const string TargetNotFound = "TARGET_NOT_FOUND";
        public const string SessionNotFound = "SESSION_NOT_FOUND";
        public const string HostKeyMismatch = "HOST_KEY_MISMATCH";
        public const string InvalidArgument = "INVALID_ARGUMENT";
        public const string DuplicateRequestInProgress = "DUPLICATE_REQUEST_IN_PROGRESS";
        public const string BackpressureExceeded = "BACKPRESSURE_EXCEEDED";
        public const string LimitExceeded = "LIMIT_EXCEEDED";
        public const string ExecTimeout = "EXEC_TIMEOUT";
        public const string ExecCancelled = "EXEC_CANCELLED";
        public const string SshError = "SSH_ERROR";
        public const string InternalError = "INTERNAL_ERROR";
    }

    /// <summary>
    /// 控制协议校验与编解码异常，包含标准化错误码和可重试标志。
    /// </summary>
    public sealed class ProtocolException : Exception
    {
        private readonly string _errorCode;
        private readonly bool _retryable;

        public ProtocolException(string errorCode, string message, bool retryable)
            : base(message)
        {
            _errorCode = string.IsNullOrEmpty(errorCode) ? ErrorCodes.InvalidMessage : errorCode;
            _retryable = retryable;
        }

        public ProtocolException(string errorCode, string message, bool retryable, Exception innerException)
            : base(message, innerException)
        {
            _errorCode = string.IsNullOrEmpty(errorCode) ? ErrorCodes.InvalidMessage : errorCode;
            _retryable = retryable;
        }

        public string ErrorCode
        {
            get { return _errorCode; }
        }

        public bool Retryable
        {
            get { return _retryable; }
        }
    }
}
