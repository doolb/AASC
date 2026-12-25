using System;
using System.Collections.Generic;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using SshSession.Server.Config;
using SshSession.Server.Runtime;
using SshSession.Server.Security;
using SshSession.Server.Transport;
using SshSession.Shared.Protocol;
using SshSession.SshAdapter;

namespace SshSession.Server.Handlers
{
    /// <summary>
    /// 控制消息处理器抽象（遵循 AASC 规范，以映射表替代大段 if/else-if 分支）。
    /// </summary>
    public interface IControlMessageHandler
    {
        string MessageType { get; }
        bool AllowBeforeHello { get; }
        bool AllowBeforeAuth { get; }
        bool RequiresIdempotency { get; }

        /// <summary>
        /// 处理客户端请求。返回非 null 信封时由连接循环同步发送并写入去重表；
        /// 返回 null 表示异步处理（由处理器自行完成后发送并更新去重表）。
        /// </summary>
        ControlEnvelope Handle(ControlConnection connection, ControlEnvelope request);
    }

    /// <summary>
    /// 服务端控制消息映射分发器。
    /// </summary>
    public sealed class MessageDispatcher
    {
        private readonly Dictionary<string, IControlMessageHandler> _handlers;

        public MessageDispatcher(
            ServerConfig config,
            AclAuthorizer acl,
            OutboundTargetPolicy targetPolicy,
            SessionManager sessionManager,
            AuditLogger auditLogger)
        {
            _handlers = new Dictionary<string, IControlMessageHandler>(StringComparer.Ordinal);
            Register(new HelloHandler(config));
            Register(new AuthHandler(acl, auditLogger));
            Register(new SessionListHandler(targetPolicy, acl, sessionManager));
            Register(new SessionOpenHandler(targetPolicy, acl, sessionManager, auditLogger));
            Register(new ShellWriteHandler(sessionManager, config));
            Register(new ShellResizeHandler(sessionManager));
            Register(new ExecRequestHandler(sessionManager, acl, auditLogger, config));
            Register(new SessionCloseHandler(sessionManager));
            Register(new HeartbeatHandler());
        }

        public void Register(IControlMessageHandler handler)
        {
            if (handler == null || string.IsNullOrWhiteSpace(handler.MessageType))
            {
                throw new ArgumentNullException("handler");
            }
            _handlers[handler.MessageType] = handler;
        }

        public IControlMessageHandler Resolve(string messageType)
        {
            if (string.IsNullOrEmpty(messageType))
            {
                return null;
            }
            IControlMessageHandler handler;
            return _handlers.TryGetValue(messageType, out handler) ? handler : null;
        }
    }

    internal sealed class HelloHandler : IControlMessageHandler
    {
        private readonly ServerConfig _config;

        public HelloHandler(ServerConfig config)
        {
            _config = config;
        }

        public string MessageType { get { return MessageTypes.Hello; } }
        public bool AllowBeforeHello { get { return true; } }
        public bool AllowBeforeAuth { get { return true; } }
        public bool RequiresIdempotency { get { return false; } }

        public ControlEnvelope Handle(ControlConnection connection, ControlEnvelope request)
        {
            if (!string.Equals(request.Version, ProtocolConstants.ProtocolVersion, StringComparison.Ordinal))
            {
                return ControlEnvelope.CreateErrorResponse(
                    request.RequestId,
                    ErrorCodes.UnsupportedVersion,
                    "服务端仅支持协议版本 " + ProtocolConstants.ProtocolVersion,
                    false,
                    null);
            }

            string clientInstanceId = PayloadHelper.GetOptionalString(request.Payload, "clientInstanceId", "sshl-unknown", 128);
            connection.MarkHelloCompleted(clientInstanceId);

            Dictionary<string, object> payload = new Dictionary<string, object>(StringComparer.Ordinal);
            payload["serverId"] = _config.ServerId;
            payload["protocolVersion"] = ProtocolConstants.ProtocolVersion;
            payload["capabilities"] = new string[] { SessionModes.Shell, SessionModes.Exec };
            payload["maxFrameBytes"] = _config.Limits.MaxFrameBytes;
            payload["maxChunkBytes"] = _config.Limits.MaxChunkBytes;
            payload["heartbeatIntervalSeconds"] = _config.Limits.HeartbeatIntervalSeconds;
            return ControlEnvelope.CreateResponse(MessageTypes.Hello, request.RequestId, payload);
        }
    }

    internal sealed class AuthHandler : IControlMessageHandler
    {
        private readonly AclAuthorizer _acl;
        private readonly AuditLogger _auditLogger;

        public AuthHandler(AclAuthorizer acl, AuditLogger auditLogger)
        {
            _acl = acl;
            _auditLogger = auditLogger;
        }

        public string MessageType { get { return MessageTypes.Auth; } }
        public bool AllowBeforeHello { get { return false; } }
        public bool AllowBeforeAuth { get { return true; } }
        public bool RequiresIdempotency { get { return false; } }

        public ControlEnvelope Handle(ControlConnection connection, ControlEnvelope request)
        {
            string clientId = PayloadHelper.GetRequiredString(request.Payload, "clientId", 128);
            string token = PayloadHelper.GetRequiredString(request.Payload, "token", 512);

            PrincipalConfig principal = _acl.Authenticate(clientId, token);
            if (principal == null)
            {
                Dictionary<string, object> failAudit = new Dictionary<string, object>(StringComparer.Ordinal);
                failAudit["connectionId"] = connection.ConnectionId;
                failAudit["clientId"] = clientId;
                failAudit["code"] = ErrorCodes.AuthFailed;
                _auditLogger.Log("auth.failed", failAudit);

                return ControlEnvelope.CreateErrorResponse(
                    request.RequestId,
                    ErrorCodes.AuthFailed,
                    "客户端鉴权失败",
                    false,
                    null);
            }

            connection.MarkAuthenticated(principal.PrincipalId);

            Dictionary<string, object> okAudit = new Dictionary<string, object>(StringComparer.Ordinal);
            okAudit["connectionId"] = connection.ConnectionId;
            okAudit["clientId"] = clientId;
            okAudit["principalId"] = principal.PrincipalId;
            _auditLogger.Log("auth.succeeded", okAudit);

            Dictionary<string, object> payload = new Dictionary<string, object>(StringComparer.Ordinal);
            payload["authenticated"] = true;
            payload["principalId"] = principal.PrincipalId;
            payload["allowedCapabilities"] = _acl.GetAllowedCapabilities(principal.PrincipalId);
            return ControlEnvelope.CreateResponse(MessageTypes.Auth, request.RequestId, payload);
        }
    }

    internal sealed class SessionListHandler : IControlMessageHandler
    {
        private readonly OutboundTargetPolicy _targetPolicy;
        private readonly AclAuthorizer _acl;
        private readonly SessionManager _sessionManager;

        public SessionListHandler(OutboundTargetPolicy targetPolicy, AclAuthorizer acl, SessionManager sessionManager)
        {
            _targetPolicy = targetPolicy;
            _acl = acl;
            _sessionManager = sessionManager;
        }

        public string MessageType { get { return MessageTypes.SessionList; } }
        public bool AllowBeforeHello { get { return false; } }
        public bool AllowBeforeAuth { get { return false; } }
        public bool RequiresIdempotency { get { return false; } }

        public ControlEnvelope Handle(ControlConnection connection, ControlEnvelope request)
        {
            List<Dictionary<string, object>> targets = _targetPolicy.ListAuthorizedTargets(connection.PrincipalId, _acl);
            List<Dictionary<string, object>> sessions = _sessionManager.ListSessionsForConnection(connection.ConnectionId, connection.PrincipalId);

            Dictionary<string, object> payload = new Dictionary<string, object>(StringComparer.Ordinal);
            payload["targets"] = targets.ToArray();
            payload["sessions"] = sessions.ToArray();
            return ControlEnvelope.CreateResponse(MessageTypes.SessionList, request.RequestId, payload);
        }
    }

    internal sealed class SessionOpenHandler : IControlMessageHandler
    {
        private static readonly HashSet<string> AllowedOpenKeys = new HashSet<string>(StringComparer.Ordinal)
        {
            "targetId",
            "mode",
            "columns",
            "rows"
        };

        private readonly OutboundTargetPolicy _targetPolicy;
        private readonly AclAuthorizer _acl;
        private readonly SessionManager _sessionManager;
        private readonly AuditLogger _auditLogger;

        public SessionOpenHandler(
            OutboundTargetPolicy targetPolicy,
            AclAuthorizer acl,
            SessionManager sessionManager,
            AuditLogger auditLogger)
        {
            _targetPolicy = targetPolicy;
            _acl = acl;
            _sessionManager = sessionManager;
            _auditLogger = auditLogger;
        }

        public string MessageType { get { return MessageTypes.SessionOpen; } }
        public bool AllowBeforeHello { get { return false; } }
        public bool AllowBeforeAuth { get { return false; } }
        public bool RequiresIdempotency { get { return true; } }

        public ControlEnvelope Handle(ControlConnection connection, ControlEnvelope request)
        {
            // 严格白名单字段校验：禁止客户端注入 host/ip/port/address 等任意远程地址参数
            PayloadHelper.EnsureOnlyAllowedKeys(request.Payload, AllowedOpenKeys);

            string targetId = PayloadHelper.GetRequiredString(request.Payload, "targetId", 128);
            string mode = PayloadHelper.GetOptionalString(request.Payload, "mode", SessionModes.Shell, 16);
            if (!SessionModes.IsKnown(mode))
            {
                return ControlEnvelope.CreateErrorResponse(
                    request.RequestId,
                    ErrorCodes.InvalidArgument,
                    "不支持的会话模式（仅支持 shell 或 exec）",
                    false,
                    null);
            }

            int columns = PayloadHelper.GetOptionalInt(
                request.Payload,
                "columns",
                80,
                ProtocolConstants.MinTerminalColumns,
                ProtocolConstants.MaxTerminalColumns);
            int rows = PayloadHelper.GetOptionalInt(
                request.Payload,
                "rows",
                24,
                ProtocolConstants.MinTerminalRows,
                ProtocolConstants.MaxTerminalRows);

            TargetConfig target = _targetPolicy.ResolveRegisteredTarget(targetId);
            if (target == null)
            {
                return ControlEnvelope.CreateErrorResponse(
                    request.RequestId,
                    ErrorCodes.TargetNotFound,
                    "目标未登记或未启用: " + targetId,
                    false,
                    null);
            }

            bool targetAllowsMode = target.AllowedModes != null && target.AllowedModes.Contains(mode);
            if (!targetAllowsMode || !_acl.CanAccessTarget(connection.PrincipalId, target.TargetId, mode))
            {
                Dictionary<string, object> audit = new Dictionary<string, object>(StringComparer.Ordinal);
                audit["connectionId"] = connection.ConnectionId;
                audit["principalId"] = connection.PrincipalId;
                audit["targetId"] = target.TargetId;
                audit["mode"] = mode;
                _auditLogger.Log("acl.denied", audit);

                return ControlEnvelope.CreateErrorResponse(
                    request.RequestId,
                    ErrorCodes.Forbidden,
                    "当前用户无权以 " + mode + " 模式访问目标 " + target.TargetId,
                    false,
                    null);
            }

            ManagedSshSession session = _sessionManager.OpenSession(connection, target, mode, columns, rows);

            Dictionary<string, object> payload = new Dictionary<string, object>(StringComparer.Ordinal);
            payload["sessionId"] = session.SessionId;
            payload["streamId"] = session.StreamId;
            payload["targetId"] = session.TargetId;
            payload["mode"] = session.Mode;
            payload["hostFingerprint"] = session.SshHandle.VerifiedHostFingerprint ?? string.Empty;
            payload["ptyResize"] = session.SshHandle.SupportsPtyResize;
            payload["capabilities"] = target.AllowedModes != null ? target.AllowedModes.ToArray() : new string[0];
            return ControlEnvelope.CreateResponse(MessageTypes.SessionOpen, request.RequestId, payload);
        }
    }

    internal sealed class ShellWriteHandler : IControlMessageHandler
    {
        private readonly SessionManager _sessionManager;
        private readonly ServerConfig _config;

        public ShellWriteHandler(SessionManager sessionManager, ServerConfig config)
        {
            _sessionManager = sessionManager;
            _config = config;
        }

        public string MessageType { get { return MessageTypes.ShellWrite; } }
        public bool AllowBeforeHello { get { return false; } }
        public bool AllowBeforeAuth { get { return false; } }
        public bool RequiresIdempotency { get { return true; } }

        public ControlEnvelope Handle(ControlConnection connection, ControlEnvelope request)
        {
            string sessionId = PayloadHelper.GetRequiredString(request.Payload, "sessionId", 64);
            string data = PayloadHelper.GetRequiredStringAllowEmpty(request.Payload, "data");

            ManagedSshSession session = _sessionManager.GetOwnedSession(connection, sessionId);
            if (!string.Equals(session.Mode, SessionModes.Shell, StringComparison.Ordinal))
            {
                return ControlEnvelope.CreateErrorResponse(
                    request.RequestId,
                    ErrorCodes.InvalidArgument,
                    "当前会话不是交互式 shell 模式",
                    false,
                    sessionId);
            }

            byte[] bytes = Encoding.UTF8.GetBytes(data);
            if (bytes.Length > _config.Limits.MaxShellWriteBytes)
            {
                return ControlEnvelope.CreateErrorResponse(
                    request.RequestId,
                    ErrorCodes.InvalidArgument,
                    "单次 shell.write 写入字节数超过上限",
                    false,
                    sessionId);
            }

            session.SshHandle.WriteShell(bytes, 0, bytes.Length);

            Dictionary<string, object> payload = new Dictionary<string, object>(StringComparer.Ordinal);
            payload["sessionId"] = sessionId;
            payload["acceptedBytes"] = bytes.Length;
            return ControlEnvelope.CreateResponse(MessageTypes.ShellWrite, request.RequestId, payload);
        }
    }

    internal sealed class ShellResizeHandler : IControlMessageHandler
    {
        private readonly SessionManager _sessionManager;

        public ShellResizeHandler(SessionManager sessionManager)
        {
            _sessionManager = sessionManager;
        }

        public string MessageType { get { return MessageTypes.ShellResize; } }
        public bool AllowBeforeHello { get { return false; } }
        public bool AllowBeforeAuth { get { return false; } }
        public bool RequiresIdempotency { get { return false; } }

        public ControlEnvelope Handle(ControlConnection connection, ControlEnvelope request)
        {
            string sessionId = PayloadHelper.GetRequiredString(request.Payload, "sessionId", 64);
            int columns = PayloadHelper.GetRequiredInt(
                request.Payload,
                "columns",
                ProtocolConstants.MinTerminalColumns,
                ProtocolConstants.MaxTerminalColumns);
            int rows = PayloadHelper.GetRequiredInt(
                request.Payload,
                "rows",
                ProtocolConstants.MinTerminalRows,
                ProtocolConstants.MaxTerminalRows);

            ManagedSshSession session = _sessionManager.GetOwnedSession(connection, sessionId);
            if (!string.Equals(session.Mode, SessionModes.Shell, StringComparison.Ordinal))
            {
                return ControlEnvelope.CreateErrorResponse(
                    request.RequestId,
                    ErrorCodes.InvalidArgument,
                    "仅交互式 shell 会话支持窗口尺寸调整",
                    false,
                    sessionId);
            }

            bool applied = session.SshHandle.ResizeShell(columns, rows);

            Dictionary<string, object> payload = new Dictionary<string, object>(StringComparer.Ordinal);
            payload["sessionId"] = sessionId;
            payload["columns"] = columns;
            payload["rows"] = rows;
            payload["applied"] = applied;
            return ControlEnvelope.CreateResponse(MessageTypes.ShellResize, request.RequestId, payload);
        }
    }

    internal sealed class ExecRequestHandler : IControlMessageHandler
    {
        private static readonly HashSet<string> AllowedExecKeys = new HashSet<string>(StringComparer.Ordinal)
        {
            "sessionId",
            "program",
            "arguments",
            "workingDirectory",
            "timeoutMs"
        };

        private readonly SessionManager _sessionManager;
        private readonly AclAuthorizer _acl;
        private readonly AuditLogger _auditLogger;
        private readonly ServerConfig _config;

        public ExecRequestHandler(
            SessionManager sessionManager,
            AclAuthorizer acl,
            AuditLogger auditLogger,
            ServerConfig config)
        {
            _sessionManager = sessionManager;
            _acl = acl;
            _auditLogger = auditLogger;
            _config = config;
        }

        public string MessageType { get { return MessageTypes.ExecRequest; } }
        public bool AllowBeforeHello { get { return false; } }
        public bool AllowBeforeAuth { get { return false; } }
        public bool RequiresIdempotency { get { return true; } }

        public ControlEnvelope Handle(ControlConnection connection, ControlEnvelope request)
        {
            PayloadHelper.EnsureOnlyAllowedKeys(request.Payload, AllowedExecKeys);

            string sessionId = PayloadHelper.GetRequiredString(request.Payload, "sessionId", 64);
            string program = PayloadHelper.GetRequiredString(request.Payload, "program", 512);
            string[] arguments = PayloadHelper.GetOptionalStringArray(
                request.Payload,
                "arguments",
                _config.Limits.MaxExecArgs,
                2048);
            string workingDirectory = PayloadHelper.GetOptionalString(request.Payload, "workingDirectory", null, 1024);
            int timeoutMs = PayloadHelper.GetOptionalInt(
                request.Payload,
                "timeoutMs",
                _config.Limits.DefaultExecTimeoutMs,
                100,
                _config.Limits.MaxExecTimeoutMs);

            ManagedSshSession session = _sessionManager.GetOwnedSession(connection, sessionId);
            if (!_acl.CanExecuteProgram(connection.PrincipalId, session.TargetId, program))
            {
                Dictionary<string, object> denyAudit = new Dictionary<string, object>(StringComparer.Ordinal);
                denyAudit["connectionId"] = connection.ConnectionId;
                denyAudit["principalId"] = connection.PrincipalId;
                denyAudit["targetId"] = session.TargetId;
                denyAudit["program"] = program;
                _auditLogger.Log("acl.exec_denied", denyAudit);

                return ControlEnvelope.CreateErrorResponse(
                    request.RequestId,
                    ErrorCodes.Forbidden,
                    "当前用户无权执行程序: " + program,
                    false,
                    sessionId);
            }

            // 结构化参数校验与 POSIX 单引号安全转义
            string formattedRemoteCommand = PosixCommandFormatter.FormatStructured(
                program,
                arguments,
                workingDirectory,
                _config.Limits.MaxExecArgs,
                _config.Limits.MaxExecCommandLength);

            string execStreamId = "exec-" + Guid.NewGuid().ToString("N").Substring(0, 12);
            string reqId = request.RequestId;

            // 异步执行，确保接收循环在命令运行期间仍可响应 heartbeat 与 session.close（取消命令）
            Thread execWorker = new Thread(new ThreadStart(delegate
            {
                ExecuteAndReplyAsync(
                    connection,
                    session,
                    reqId,
                    execStreamId,
                    program,
                    arguments.Length,
                    formattedRemoteCommand,
                    timeoutMs);
            }));
            execWorker.IsBackground = true;
            execWorker.Name = "sshld-exec-" + execStreamId;
            execWorker.Start();

            return null;
        }

        private void ExecuteAndReplyAsync(
            ControlConnection connection,
            ManagedSshSession session,
            string requestId,
            string execStreamId,
            string program,
            int argCount,
            string formattedRemoteCommand,
            int timeoutMs)
        {
            int timedOutFlag = 0;
            CancellationTokenSource timeoutCts = null;
            CancellationTokenSource linkedCts = null;
            Timer timeoutTimer = null;
            ControlEnvelope finalEnvelope = null;

            try
            {
                timeoutCts = new CancellationTokenSource();
                linkedCts = CancellationTokenSource.CreateLinkedTokenSource(session.CancelToken, timeoutCts.Token);
                CancellationTokenSource capturedTimeoutCts = timeoutCts;
                timeoutTimer = new Timer(delegate
                {
                    Interlocked.Exchange(ref timedOutFlag, 1);
                    try { capturedTimeoutCts.Cancel(); } catch { }
                }, null, timeoutMs, Timeout.Infinite);

                SshExecResult result = session.SshHandle.ExecuteStructured(
                    formattedRemoteCommand,
                    _config.Limits.MaxExecOutputBytes,
                    _config.Limits.MaxChunkBytes,
                    delegate(string channel, string text, long seq)
                    {
                        Dictionary<string, object> chunkPayload = new Dictionary<string, object>(StringComparer.Ordinal);
                        chunkPayload["sessionId"] = session.SessionId;
                        chunkPayload["streamId"] = execStreamId;
                        chunkPayload["sequence"] = seq;
                        chunkPayload["isFinal"] = false;
                        chunkPayload["channel"] = channel;
                        chunkPayload["data"] = text ?? string.Empty;

                        connection.TrySendEnvelope(ControlEnvelope.CreateEvent(MessageTypes.ExecResult, chunkPayload, requestId));
                    },
                    linkedCts.Token);

                bool timedOut = result.TimedOut || Interlocked.CompareExchange(ref timedOutFlag, 0, 0) != 0;
                bool cancelled = !timedOut && (result.Cancelled || session.CancelToken.IsCancellationRequested);

                Dictionary<string, object> audit = new Dictionary<string, object>(StringComparer.Ordinal);
                audit["connectionId"] = connection.ConnectionId;
                audit["principalId"] = connection.PrincipalId;
                audit["targetId"] = session.TargetId;
                audit["sessionId"] = session.SessionId;
                audit["program"] = program;
                audit["argCount"] = argCount;
                audit["exitCode"] = result.ExitCode;
                audit["timedOut"] = timedOut;
                audit["cancelled"] = cancelled;
                audit["durationMs"] = result.DurationMs;
                _auditLogger.Log("exec.completed", audit);

                Dictionary<string, object> finalPayload = new Dictionary<string, object>(StringComparer.Ordinal);
                finalPayload["sessionId"] = session.SessionId;
                finalPayload["streamId"] = execStreamId;
                finalPayload["sequence"] = result.LastSequence + 1;
                finalPayload["isFinal"] = true;
                finalPayload["channel"] = StreamChannels.Stdout;
                finalPayload["data"] = string.Empty;
                finalPayload["exitCode"] = result.ExitCode;
                finalPayload["timedOut"] = timedOut;
                finalPayload["cancelled"] = cancelled;
                finalPayload["truncated"] = result.Truncated;
                finalPayload["durationMs"] = result.DurationMs;

                finalEnvelope = ControlEnvelope.CreateResponse(MessageTypes.ExecResult, requestId, finalPayload);
            }
            catch (OperationCanceledException)
            {
                bool timedOut = Interlocked.CompareExchange(ref timedOutFlag, 0, 0) != 0;
                Dictionary<string, object> finalPayload = new Dictionary<string, object>(StringComparer.Ordinal);
                finalPayload["sessionId"] = session.SessionId;
                finalPayload["streamId"] = execStreamId;
                finalPayload["sequence"] = 1L;
                finalPayload["isFinal"] = true;
                finalPayload["channel"] = StreamChannels.Stderr;
                finalPayload["data"] = string.Empty;
                finalPayload["exitCode"] = -1;
                finalPayload["timedOut"] = timedOut;
                finalPayload["cancelled"] = !timedOut;
                finalPayload["truncated"] = false;
                finalPayload["durationMs"] = (long)timeoutMs;
                finalEnvelope = ControlEnvelope.CreateResponse(MessageTypes.ExecResult, requestId, finalPayload);
            }
            catch (Exception ex)
            {
                finalEnvelope = ControlEnvelope.CreateErrorResponse(
                    requestId,
                    ErrorCodes.SshError,
                    "远程命令执行失败: " + ex.Message,
                    false,
                    session.SessionId);
            }
            finally
            {
                if (timeoutTimer != null)
                {
                    try { timeoutTimer.Dispose(); } catch { }
                }
                if (linkedCts != null)
                {
                    try { linkedCts.Dispose(); } catch { }
                }
                if (timeoutCts != null)
                {
                    try { timeoutCts.Dispose(); } catch { }
                }

                try
                {
                    if (finalEnvelope != null)
                    {
                        connection.CompleteDeduplicatedRequest(requestId, finalEnvelope);
                        connection.TrySendEnvelope(finalEnvelope);
                    }
                    else
                    {
                        connection.AbandonDeduplicatedRequest(requestId);
                    }
                }
                catch
                {
                }
            }
        }
    }

    internal sealed class SessionCloseHandler : IControlMessageHandler
    {
        private readonly SessionManager _sessionManager;

        public SessionCloseHandler(SessionManager sessionManager)
        {
            _sessionManager = sessionManager;
        }

        public string MessageType { get { return MessageTypes.SessionClose; } }
        public bool AllowBeforeHello { get { return false; } }
        public bool AllowBeforeAuth { get { return false; } }
        public bool RequiresIdempotency { get { return true; } }

        public ControlEnvelope Handle(ControlConnection connection, ControlEnvelope request)
        {
            string sessionId = PayloadHelper.GetRequiredString(request.Payload, "sessionId", 64);
            ManagedSshSession session = _sessionManager.GetOwnedSession(connection, sessionId);
            bool closed = _sessionManager.CloseSession(session.SessionId, "client_requested", false);

            Dictionary<string, object> payload = new Dictionary<string, object>(StringComparer.Ordinal);
            payload["sessionId"] = sessionId;
            payload["closed"] = closed;
            return ControlEnvelope.CreateResponse(MessageTypes.SessionClose, request.RequestId, payload);
        }
    }

    internal sealed class HeartbeatHandler : IControlMessageHandler
    {
        public string MessageType { get { return MessageTypes.Heartbeat; } }
        public bool AllowBeforeHello { get { return true; } }
        public bool AllowBeforeAuth { get { return true; } }
        public bool RequiresIdempotency { get { return false; } }

        public ControlEnvelope Handle(ControlConnection connection, ControlEnvelope request)
        {
            long seq = PayloadHelper.GetOptionalLong(request.Payload, "seq", 0);
            Dictionary<string, object> payload = new Dictionary<string, object>(StringComparer.Ordinal);
            payload["seq"] = seq;
            payload["serverTime"] = ControlEnvelope.FormatUtcNow();
            return ControlEnvelope.CreateResponse(MessageTypes.Heartbeat, request.RequestId, payload);
        }
    }
}
