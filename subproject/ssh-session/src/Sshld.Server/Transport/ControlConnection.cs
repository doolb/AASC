using System;
using System.Collections.Generic;
using System.IO;
using System.Threading;
using SshSession.Server.Config;
using SshSession.Server.Handlers;
using SshSession.Server.Runtime;
using SshSession.Server.Security;
using SshSession.Shared.Protocol;

namespace SshSession.Server.Transport
{
    /// <summary>
    /// 单个 sshl ↔ sshld 本机命名管道控制连接生命周期管理。
    /// 负责帧收发、hello 协商、requestId 去重、心跳/空闲超时监控，以及断开后的全量 SSH 会话清理。
    /// </summary>
    public sealed class ControlConnection : IDisposable
    {
        private readonly string _connectionId;
        private readonly Stream _transportStream;
        private readonly ServerConfig _config;
        private readonly MessageDispatcher _dispatcher;
        private readonly SessionManager _sessionManager;
        private readonly AuditLogger _auditLogger;
        private readonly RequestDeduplicator _deduplicator;
        private readonly Action<ControlEnvelope> _beforeSendHook;
        private readonly object _writeLock = new object();
        private readonly CancellationTokenSource _cts = new CancellationTokenSource();
        private readonly CancellationToken _cancelToken;
        private readonly ManualResetEventSlim _closedSignal = new ManualResetEventSlim(false);
        private Thread _heartbeatThread;

        private long _lastActivityTicks;
        private long _heartbeatSeq;
        private int _pendingHeartbeats;
        private int _closedFlag;
        private bool _helloCompleted;
        private bool _authenticated;
        private string _clientInstanceId;
        private string _principalId;

        public ControlConnection(
            string connectionId,
            Stream transportStream,
            string defaultPrincipalId,
            ServerConfig config,
            MessageDispatcher dispatcher,
            SessionManager sessionManager,
            AuditLogger auditLogger,
            Action<ControlEnvelope> beforeSendHook)
        {
            _connectionId = connectionId;
            _transportStream = transportStream;
            _config = config;
            _dispatcher = dispatcher;
            _sessionManager = sessionManager;
            _auditLogger = auditLogger;
            _beforeSendHook = beforeSendHook;
            _deduplicator = new RequestDeduplicator(config.Limits.DedupMaxEntries, config.Limits.DedupTtlSeconds);
            _cancelToken = _cts.Token;
            _lastActivityTicks = DateTime.UtcNow.Ticks;

            // 本机命名管道已由 Windows 内核按当前用户 SID 完成隔离，无需应用层 token 鉴权
            _principalId = string.IsNullOrWhiteSpace(defaultPrincipalId)
                ? ProtocolConstants.DefaultLocalPrincipalId
                : defaultPrincipalId;
            _authenticated = true;
        }

        public string ConnectionId { get { return _connectionId; } }
        public string ClientInstanceId { get { return _clientInstanceId; } }
        public string PrincipalId { get { return _principalId; } }
        public bool HelloCompleted { get { return _helloCompleted; } }
        public bool Authenticated { get { return _authenticated; } }
        public bool IsOpen { get { return Interlocked.CompareExchange(ref _closedFlag, 0, 0) == 0; } }

        public void MarkHelloCompleted(string clientInstanceId)
        {
            _clientInstanceId = clientInstanceId;
            _helloCompleted = true;
        }

        public void MarkAuthenticated(string principalId)
        {
            _principalId = principalId;
            _authenticated = true;
        }

        public void CompleteDeduplicatedRequest(string requestId, ControlEnvelope response)
        {
            _deduplicator.Complete(requestId, response);
        }

        public void AbandonDeduplicatedRequest(string requestId)
        {
            _deduplicator.Abandon(requestId);
        }

        /// <summary>向控制端安全写入单帧控制消息（线程安全）。</summary>
        public bool TrySendEnvelope(ControlEnvelope envelope)
        {
            if (!IsOpen || envelope == null)
            {
                return false;
            }

            if (_beforeSendHook != null)
            {
                try { _beforeSendHook(envelope); } catch { }
            }

            lock (_writeLock)
            {
                if (!IsOpen)
                {
                    return false;
                }

                try
                {
                    FrameCodec.WriteFrame(_transportStream, envelope, _config.Limits.MaxFrameBytes);
                    return true;
                }
                catch
                {
                    return false;
                }
            }
        }

        /// <summary>运行主接收循环与独立心跳监控线程；退出时必然清理该连接的全部远程 SSH 会话。</summary>
        public void RunLoop(CancellationToken serverCancelToken)
        {
            CancellationTokenRegistration serverCancelReg = serverCancelToken.Register(delegate
            {
                CloseTransport("server_shutdown");
            });

            _heartbeatThread = new Thread(RunHeartbeatMonitor);
            _heartbeatThread.IsBackground = true;
            _heartbeatThread.Name = "sshld-hb-" + _connectionId;
            _heartbeatThread.Start();

            try
            {
                while (IsOpen && !serverCancelToken.IsCancellationRequested)
                {
                    ControlEnvelope frame;
                    try
                    {
                        frame = FrameCodec.ReadFrame(
                            _transportStream,
                            _config.Limits.MaxFrameBytes,
                            _config.Limits.ValidateTimestampWindow,
                            _config.Limits.TimestampSkewSeconds,
                            _cancelToken);
                    }
                    catch (ProtocolException pex)
                    {
                        Dictionary<string, object> errAudit = new Dictionary<string, object>(StringComparer.Ordinal);
                        errAudit["connectionId"] = _connectionId;
                        errAudit["code"] = pex.ErrorCode;
                        errAudit["reason"] = pex.Message;
                        _auditLogger.Log("protocol.error", errAudit);

                        TrySendEnvelope(ControlEnvelope.CreateErrorResponse(
                            "protocol-error",
                            pex.ErrorCode,
                            pex.Message,
                            pex.Retryable,
                            null));

                        // 帧长度超限或严重帧损坏必须断开连接防止流失步与 DoS
                        if (string.Equals(pex.ErrorCode, ErrorCodes.FrameTooLarge, StringComparison.Ordinal) ||
                            string.Equals(pex.ErrorCode, ErrorCodes.InvalidFrame, StringComparison.Ordinal))
                        {
                            break;
                        }
                        continue;
                    }

                    if (frame == null)
                    {
                        break;
                    }

                    TouchActivity();

                    // 客户端对服务端 heartbeat 探测的响应
                    if (string.Equals(frame.Kind, MessageKinds.Response, StringComparison.Ordinal) &&
                        string.Equals(frame.Type, MessageTypes.Heartbeat, StringComparison.Ordinal))
                    {
                        Interlocked.Exchange(ref _pendingHeartbeats, 0);
                        continue;
                    }

                    if (!string.Equals(frame.Kind, MessageKinds.Request, StringComparison.Ordinal))
                    {
                        continue;
                    }

                    ProcessRequest(frame);
                }
            }
            catch (OperationCanceledException)
            {
                // 正常关闭
            }
            catch (IOException)
            {
                // 客户端断开连接
            }
            catch (ObjectDisposedException)
            {
                // 流已关闭
            }
            catch (Exception ex)
            {
                Dictionary<string, object> audit = new Dictionary<string, object>(StringComparer.Ordinal);
                audit["connectionId"] = _connectionId;
                audit["reason"] = ex.Message;
                _auditLogger.Log("connection.error", audit);
            }
            finally
            {
                try { serverCancelReg.Dispose(); } catch { }
                CloseTransport("connection_ended");

                // 关键清理保证：无论正常断开、异常断连还是心跳超时，均清理该连接全部远程 SSH 会话
                int cleaned = _sessionManager.CloseAllByConnection(_connectionId, "control_disconnected");

                Dictionary<string, object> closeAudit = new Dictionary<string, object>(StringComparer.Ordinal);
                closeAudit["connectionId"] = _connectionId;
                closeAudit["principalId"] = _principalId ?? string.Empty;
                closeAudit["cleanedSessions"] = cleaned;
                _auditLogger.Log("connection.closed", closeAudit);

                Dispose();
            }
        }

        private void ProcessRequest(ControlEnvelope request)
        {
            IControlMessageHandler handler = _dispatcher.Resolve(request.Type);
            if (handler == null)
            {
                TrySendEnvelope(ControlEnvelope.CreateErrorResponse(
                    request.RequestId,
                    ErrorCodes.UnsupportedMessageType,
                    "服务端不支持请求类型: " + request.Type,
                    false,
                    null));
                return;
            }

            if (!_helloCompleted && !handler.AllowBeforeHello)
            {
                TrySendEnvelope(ControlEnvelope.CreateErrorResponse(
                    request.RequestId,
                    ErrorCodes.HandshakeRequired,
                    "必须先完成 hello 协议版本协商",
                    false,
                    null));
                return;
            }

            if (!_authenticated && !handler.AllowBeforeAuth)
            {
                TrySendEnvelope(ControlEnvelope.CreateErrorResponse(
                    request.RequestId,
                    ErrorCodes.Unauthorized,
                    "连接尚未通过鉴权",
                    false,
                    null));
                return;
            }

            bool useDedup = handler.RequiresIdempotency;
            if (useDedup)
            {
                DeduplicationResult dedup = _deduplicator.TryBeginOrReplay(request.RequestId);
                if (dedup.State == DeduplicationState.Completed)
                {
                    if (dedup.CachedResponse != null)
                    {
                        TrySendEnvelope(dedup.CachedResponse);
                    }
                    return;
                }

                if (dedup.State == DeduplicationState.InProgress)
                {
                    TrySendEnvelope(ControlEnvelope.CreateErrorResponse(
                        request.RequestId,
                        ErrorCodes.DuplicateRequestInProgress,
                        "相同 requestId 的请求仍在处理中",
                        true,
                        null));
                    return;
                }
            }

            try
            {
                ControlEnvelope response = handler.Handle(this, request);
                if (response != null)
                {
                    if (useDedup)
                    {
                        _deduplicator.Complete(request.RequestId, response);
                    }
                    TrySendEnvelope(response);
                }
            }
            catch (ProtocolException pex)
            {
                ControlEnvelope err = ControlEnvelope.CreateErrorResponse(
                    request.RequestId,
                    pex.ErrorCode,
                    pex.Message,
                    pex.Retryable,
                    null);
                if (useDedup)
                {
                    _deduplicator.Complete(request.RequestId, err);
                }
                TrySendEnvelope(err);
            }
            catch (Exception ex)
            {
                if (useDedup)
                {
                    _deduplicator.Abandon(request.RequestId);
                }
                TrySendEnvelope(ControlEnvelope.CreateErrorResponse(
                    request.RequestId,
                    ErrorCodes.InternalError,
                    "处理请求发生内部错误: " + ex.Message,
                    false,
                    null));
            }
        }

        private void RunHeartbeatMonitor()
        {
            int intervalSec = Math.Max(1, _config.Limits.HeartbeatIntervalSeconds);
            int missThreshold = Math.Max(1, _config.Limits.HeartbeatMissThreshold);
            int idleSec = Math.Max(intervalSec, _config.Limits.IdleTimeoutSeconds);

            try
            {
                while (IsOpen && !_cancelToken.IsCancellationRequested)
                {
                    if (_closedSignal.Wait(intervalSec * 1000))
                    {
                        return;
                    }

                    if (!IsOpen)
                    {
                        return;
                    }

                    DateTime lastUtc = new DateTime(Interlocked.Read(ref _lastActivityTicks), DateTimeKind.Utc);
                    if ((DateTime.UtcNow - lastUtc).TotalSeconds >= idleSec)
                    {
                        Dictionary<string, object> audit = new Dictionary<string, object>(StringComparer.Ordinal);
                        audit["connectionId"] = _connectionId;
                        audit["reason"] = "idle_timeout";
                        _auditLogger.Log("connection.timeout", audit);
                        CloseTransport("idle_timeout");
                        return;
                    }

                    int missed = Interlocked.Increment(ref _pendingHeartbeats);
                    if (missed > missThreshold)
                    {
                        Dictionary<string, object> audit = new Dictionary<string, object>(StringComparer.Ordinal);
                        audit["connectionId"] = _connectionId;
                        audit["missedHeartbeats"] = missed;
                        audit["reason"] = "heartbeat_timeout";
                        _auditLogger.Log("connection.timeout", audit);
                        CloseTransport("heartbeat_timeout");
                        return;
                    }

                    Dictionary<string, object> hbPayload = new Dictionary<string, object>(StringComparer.Ordinal);
                    hbPayload["seq"] = Interlocked.Increment(ref _heartbeatSeq);
                    hbPayload["serverTime"] = ControlEnvelope.FormatUtcNow();
                    ControlEnvelope hb = ControlEnvelope.CreateRequest(MessageTypes.Heartbeat, hbPayload, null);
                    if (!TrySendEnvelope(hb))
                    {
                        CloseTransport("heartbeat_send_failed");
                        return;
                    }
                }
            }
            catch (ObjectDisposedException)
            {
                // 连接已释放时安全退出
            }
            catch (OperationCanceledException)
            {
                // 正常取消退出
            }
        }

        private void TouchActivity()
        {
            Interlocked.Exchange(ref _lastActivityTicks, DateTime.UtcNow.Ticks);
            Interlocked.Exchange(ref _pendingHeartbeats, 0);
        }

        public void CloseTransport(string reason)
        {
            if (Interlocked.CompareExchange(ref _closedFlag, 1, 0) != 0)
            {
                return;
            }

            try { _closedSignal.Set(); } catch { }
            try { _cts.Cancel(); } catch { }
            try { _transportStream.Close(); } catch { }
        }

        public void Dispose()
        {
            CloseTransport("disposed");
            Thread hb = _heartbeatThread;
            if (hb != null && hb != Thread.CurrentThread && hb.IsAlive)
            {
                try { hb.Join(1000); } catch { }
            }
            try { _transportStream.Dispose(); } catch { }
            try { _closedSignal.Dispose(); } catch { }
            try { _cts.Dispose(); } catch { }
        }
    }
}
