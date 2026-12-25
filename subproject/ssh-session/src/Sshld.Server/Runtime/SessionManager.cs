using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Text;
using System.Threading;
using SshSession.Server.Config;
using SshSession.Server.Security;
using SshSession.Server.Transport;
using SshSession.Shared.Protocol;
using SshSession.SshAdapter;

namespace SshSession.Server.Runtime
{
    /// <summary>
    /// 服务端受管 SSH 会话实例，绑定创建连接与主体身份。
    /// </summary>
    public sealed class ManagedSshSession
    {
        private readonly string _sessionId;
        private readonly string _streamId;
        private readonly string _connectionId;
        private readonly string _principalId;
        private readonly string _targetId;
        private readonly string _mode;
        private readonly ISshSessionHandle _sshHandle;
        private readonly ControlConnection _connection;
        private readonly BoundedOutputQueue _outputQueue;
        private readonly CancellationTokenSource _cts;
        private readonly CancellationToken _cancelToken;
        private readonly DateTime _createdUtc;
        private Thread _readerThread;
        private Thread _senderThread;
        private long _sequence;
        private int _closedFlag;

        public ManagedSshSession(
            string sessionId,
            string streamId,
            string connectionId,
            string principalId,
            string targetId,
            string mode,
            ISshSessionHandle sshHandle,
            ControlConnection connection,
            BoundedOutputQueue outputQueue)
        {
            _sessionId = sessionId;
            _streamId = streamId;
            _connectionId = connectionId;
            _principalId = principalId;
            _targetId = targetId;
            _mode = mode;
            _sshHandle = sshHandle;
            _connection = connection;
            _outputQueue = outputQueue;
            _cts = new CancellationTokenSource();
            _cancelToken = _cts.Token;
            _createdUtc = DateTime.UtcNow;
        }

        public string SessionId { get { return _sessionId; } }
        public string StreamId { get { return _streamId; } }
        public string ConnectionId { get { return _connectionId; } }
        public string PrincipalId { get { return _principalId; } }
        public string TargetId { get { return _targetId; } }
        public string Mode { get { return _mode; } }
        public ISshSessionHandle SshHandle { get { return _sshHandle; } }
        public ControlConnection Connection { get { return _connection; } }
        public BoundedOutputQueue OutputQueue { get { return _outputQueue; } }
        public CancellationToken CancelToken { get { return _cancelToken; } }
        public DateTime CreatedUtc { get { return _createdUtc; } }
        public bool IsClosed { get { return Interlocked.CompareExchange(ref _closedFlag, 0, 0) != 0; } }

        internal void AttachPumpThreads(Thread readerThread, Thread senderThread)
        {
            _readerThread = readerThread;
            _senderThread = senderThread;
        }

        public long NextSequence()
        {
            return Interlocked.Increment(ref _sequence);
        }

        public bool TryMarkClosing()
        {
            return Interlocked.CompareExchange(ref _closedFlag, 1, 0) == 0;
        }

        public void CancelAndDisposeResources()
        {
            try { _cts.Cancel(); } catch { }
            if (_outputQueue != null)
            {
                _outputQueue.Abort();
            }
            try { _sshHandle.Dispose(); } catch { }

            Thread current = Thread.CurrentThread;
            Thread reader = _readerThread;
            if (reader != null && reader != current && reader.IsAlive)
            {
                try { reader.Join(1000); } catch { }
            }
            Thread sender = _senderThread;
            if (sender != null && sender != current && sender.IsAlive)
            {
                try { sender.Join(1000); } catch { }
            }
        }
    }

    /// <summary>
    /// 服务端 SSH 会话生命周期管理器。
    /// 负责并发数限制、归属权校验、交互式输出分块泵与背压控制、以及控制端断线后的全量清理。
    /// </summary>
    public sealed class SessionManager : IDisposable
    {
        private readonly ISshAdapter _sshAdapter;
        private readonly CredentialStoreRegistry _credentialStore;
        private readonly OutboundTargetPolicy _targetPolicy;
        private readonly AuditLogger _auditLogger;
        private readonly ServerConfig _config;
        private readonly ConcurrentDictionary<string, ManagedSshSession> _sessions;
        private readonly object _quotaLock = new object();
        private bool _disposed;

        public SessionManager(
            ISshAdapter sshAdapter,
            CredentialStoreRegistry credentialStore,
            OutboundTargetPolicy targetPolicy,
            AuditLogger auditLogger,
            ServerConfig config)
        {
            _sshAdapter = sshAdapter;
            _credentialStore = credentialStore;
            _targetPolicy = targetPolicy;
            _auditLogger = auditLogger;
            _config = config;
            _sessions = new ConcurrentDictionary<string, ManagedSshSession>(StringComparer.Ordinal);
        }

        public int ActiveSessionCount
        {
            get { return _sessions.Count; }
        }

        /// <summary>按已校验的 targetId 打开新的远程 SSH 会话。</summary>
        public ManagedSshSession OpenSession(
            ControlConnection connection,
            TargetConfig target,
            string mode,
            int columns,
            int rows)
        {
            if (_disposed)
            {
                throw new ProtocolException(ErrorCodes.InternalError, "服务端正在关闭", false);
            }

            EnsureSessionQuota(connection.ConnectionId);
            _targetPolicy.ValidateOutboundDestination(target);

            SshCredentialMaterial credential = _credentialStore.Resolve(target.CredentialRef);
            ISshSessionHandle sshHandle = null;
            try
            {
                SshConnectRequest req = new SshConnectRequest();
                req.TargetId = target.TargetId;
                req.Host = target.Host;
                req.Port = target.Port;
                req.Username = target.Username;
                req.Credential = credential;
                req.ExpectedHostKeySha256 = target.ExpectedHostKeySha256;
                req.KnownHostsPath = !string.IsNullOrWhiteSpace(target.KnownHostsPath)
                    ? target.KnownHostsPath
                    : _config.KnownHostsPath;
                req.ConnectTimeoutMs = _config.Limits.SshConnectTimeoutMs;
                req.UseConPtyIfAvailable = target.UseConPtyIfAvailable;

                sshHandle = _sshAdapter.Connect(req);
                if (string.Equals(mode, SessionModes.Shell, StringComparison.Ordinal))
                {
                    sshHandle.StartShell(columns, rows);
                }

                string sessionId = "sess-" + Guid.NewGuid().ToString("N").Substring(0, 12);
                string streamId = "strm-" + Guid.NewGuid().ToString("N").Substring(0, 12);

                BoundedOutputQueue queue = new BoundedOutputQueue(
                    _config.Limits.MaxSessionQueueChunks,
                    _config.Limits.MaxSessionBufferBytes);

                ManagedSshSession session = new ManagedSshSession(
                    sessionId,
                    streamId,
                    connection.ConnectionId,
                    connection.PrincipalId,
                    target.TargetId,
                    mode,
                    sshHandle,
                    connection,
                    queue);

                lock (_quotaLock)
                {
                    EnsureSessionQuotaLocked(connection.ConnectionId);
                    _sessions[sessionId] = session;
                }

                // 转移所有权给 session，防止 catch 分支误释放
                sshHandle = null;

                if (string.Equals(mode, SessionModes.Shell, StringComparison.Ordinal))
                {
                    StartShellPumps(session);
                }

                Dictionary<string, object> audit = new Dictionary<string, object>(StringComparer.Ordinal);
                audit["connectionId"] = connection.ConnectionId;
                audit["principalId"] = connection.PrincipalId;
                audit["targetId"] = target.TargetId;
                audit["sessionId"] = sessionId;
                audit["mode"] = mode;
                audit["hostFingerprint"] = session.SshHandle.VerifiedHostFingerprint;
                _auditLogger.Log("session.opened", audit);

                return session;
            }
            catch (HostKeyMismatchException ex)
            {
                Dictionary<string, object> audit = new Dictionary<string, object>(StringComparer.Ordinal);
                audit["connectionId"] = connection.ConnectionId;
                audit["principalId"] = connection.PrincipalId;
                audit["targetId"] = target.TargetId;
                audit["reason"] = ex.Message;
                _auditLogger.Log("hostkey.rejected", audit);
                throw new ProtocolException(ErrorCodes.HostKeyMismatch, ex.Message, false, ex);
            }
            catch (ProtocolException)
            {
                throw;
            }
            catch (Exception ex)
            {
                throw new ProtocolException(ErrorCodes.SshError, "建立远程 SSH 会话失败: " + ex.Message, true, ex);
            }
            finally
            {
                if (sshHandle != null)
                {
                    try { sshHandle.Dispose(); } catch { }
                }
                if (credential != null)
                {
                    credential.ZeroizeAndDispose();
                }
            }
        }

        /// <summary>获取归属于指定连接和主体的活动会话，防止越权访问他人会话。</summary>
        public ManagedSshSession GetOwnedSession(ControlConnection connection, string sessionId)
        {
            ManagedSshSession session;
            if (string.IsNullOrWhiteSpace(sessionId) || !_sessions.TryGetValue(sessionId, out session) || session.IsClosed)
            {
                throw new ProtocolException(ErrorCodes.SessionNotFound, "找不到指定会话或会话已关闭", false);
            }

            if (!string.Equals(session.ConnectionId, connection.ConnectionId, StringComparison.Ordinal) ||
                !string.Equals(session.PrincipalId, connection.PrincipalId, StringComparison.Ordinal))
            {
                throw new ProtocolException(ErrorCodes.Forbidden, "无权访问其他控制连接或主体的会话", false);
            }

            return session;
        }

        /// <summary>列出指定连接/主体的当前活动会话摘要。</summary>
        public List<Dictionary<string, object>> ListSessionsForConnection(string connectionId, string principalId)
        {
            List<Dictionary<string, object>> result = new List<Dictionary<string, object>>();
            foreach (ManagedSshSession s in _sessions.Values)
            {
                if (s.IsClosed) continue;
                if (!string.Equals(s.ConnectionId, connectionId, StringComparison.Ordinal) ||
                    !string.Equals(s.PrincipalId, principalId, StringComparison.Ordinal))
                {
                    continue;
                }

                Dictionary<string, object> dto = new Dictionary<string, object>(StringComparer.Ordinal);
                dto["sessionId"] = s.SessionId;
                dto["streamId"] = s.StreamId;
                dto["targetId"] = s.TargetId;
                dto["mode"] = s.Mode;
                dto["createdAt"] = s.CreatedUtc.ToString("yyyy-MM-ddTHH:mm:ss.fffZ");
                result.Add(dto);
            }
            return result;
        }

        /// <summary>幂等关闭并释放单个 SSH 会话。</summary>
        public bool CloseSession(string sessionId, string reason, bool notifyClient)
        {
            ManagedSshSession session;
            if (string.IsNullOrWhiteSpace(sessionId) || !_sessions.TryRemove(sessionId, out session))
            {
                return false;
            }

            if (!session.TryMarkClosing())
            {
                return false;
            }

            try
            {
                session.CancelAndDisposeResources();
            }
            finally
            {
                Dictionary<string, object> audit = new Dictionary<string, object>(StringComparer.Ordinal);
                audit["connectionId"] = session.ConnectionId;
                audit["principalId"] = session.PrincipalId;
                audit["targetId"] = session.TargetId;
                audit["sessionId"] = session.SessionId;
                audit["reason"] = reason ?? "closed";
                _auditLogger.Log("session.closed", audit);
            }

            if (notifyClient && session.Connection != null && session.Connection.IsOpen)
            {
                Dictionary<string, object> payload = new Dictionary<string, object>(StringComparer.Ordinal);
                payload["sessionId"] = session.SessionId;
                payload["reason"] = reason ?? "closed";
                session.Connection.TrySendEnvelope(ControlEnvelope.CreateEvent(MessageTypes.SessionClose, payload, null));
            }

            return true;
        }

        /// <summary>控制连接断开或心跳超时时，立即清理该连接创建的全部远程 SSH 会话。</summary>
        public int CloseAllByConnection(string connectionId, string reason)
        {
            List<string> ids = new List<string>();
            foreach (ManagedSshSession s in _sessions.Values)
            {
                if (string.Equals(s.ConnectionId, connectionId, StringComparison.Ordinal))
                {
                    ids.Add(s.SessionId);
                }
            }

            int closed = 0;
            for (int i = 0; i < ids.Count; i++)
            {
                if (CloseSession(ids[i], reason, false))
                {
                    closed++;
                }
            }
            return closed;
        }

        private void EnsureSessionQuota(string connectionId)
        {
            lock (_quotaLock)
            {
                EnsureSessionQuotaLocked(connectionId);
            }
        }

        private void EnsureSessionQuotaLocked(string connectionId)
        {
            if (_sessions.Count >= _config.Limits.MaxTotalSessions)
            {
                throw new ProtocolException(ErrorCodes.LimitExceeded, "服务端总并发会话数已达上限", true);
            }

            int connCount = 0;
            foreach (ManagedSshSession s in _sessions.Values)
            {
                if (!s.IsClosed && string.Equals(s.ConnectionId, connectionId, StringComparison.Ordinal))
                {
                    connCount++;
                }
            }

            if (connCount >= _config.Limits.MaxSessionsPerConnection)
            {
                throw new ProtocolException(ErrorCodes.LimitExceeded, "当前控制连接会话数已达上限", true);
            }
        }

        private void StartShellPumps(ManagedSshSession session)
        {
            Thread readerThread = new Thread(new ThreadStart(delegate
            {
                RunShellReadPump(session);
            }));
            readerThread.IsBackground = true;
            readerThread.Name = "sshld-shell-read-" + session.SessionId;

            Thread senderThread = new Thread(new ThreadStart(delegate
            {
                RunShellSendWorker(session);
            }));
            senderThread.IsBackground = true;
            senderThread.Name = "sshld-shell-send-" + session.SessionId;

            session.AttachPumpThreads(readerThread, senderThread);
            senderThread.Start();
            readerThread.Start();
        }

        private void RunShellReadPump(ManagedSshSession session)
        {
            int chunkLimit = Math.Max(16, _config.Limits.MaxChunkBytes);
            byte[] readBuf = new byte[Math.Min(4096, chunkLimit)];
            Decoder utf8Decoder = Encoding.UTF8.GetDecoder();
            char[] charBuf = new char[Encoding.UTF8.GetMaxCharCount(readBuf.Length)];

            try
            {
                while (!session.CancelToken.IsCancellationRequested)
                {
                    int read = session.SshHandle.ReadShell(readBuf, 0, readBuf.Length, session.CancelToken);
                    if (read <= 0)
                    {
                        // 刷出解码器内可能残余的字符并发送 isFinal=true 结束块
                        int tailChars = utf8Decoder.GetChars(new byte[0], 0, 0, charBuf, 0, true);
                        string tailText = tailChars > 0 ? new string(charBuf, 0, tailChars) : string.Empty;

                        OutputChunkItem finalChunk = new OutputChunkItem();
                        finalChunk.StreamId = session.StreamId;
                        finalChunk.Sequence = session.NextSequence();
                        finalChunk.IsFinal = true;
                        finalChunk.Channel = StreamChannels.Shell;
                        finalChunk.Data = tailText;

                        session.OutputQueue.TryEnqueue(finalChunk, _config.Limits.BackpressureTimeoutMs, session.CancelToken);
                        session.OutputQueue.Complete();
                        break;
                    }

                    int charCount = utf8Decoder.GetChars(readBuf, 0, read, charBuf, 0, false);
                    if (charCount <= 0)
                    {
                        continue;
                    }

                    string decoded = new string(charBuf, 0, charCount);
                    List<string> safePieces = FrameCodec.SplitUtf8SafeChunks(decoded, chunkLimit);
                    for (int i = 0; i < safePieces.Count; i++)
                    {
                        OutputChunkItem chunk = new OutputChunkItem();
                        chunk.StreamId = session.StreamId;
                        chunk.Sequence = session.NextSequence();
                        chunk.IsFinal = false;
                        chunk.Channel = StreamChannels.Shell;
                        chunk.Data = safePieces[i];

                        bool enqueued = session.OutputQueue.TryEnqueue(
                            chunk,
                            _config.Limits.BackpressureTimeoutMs,
                            session.CancelToken);

                        if (!enqueued)
                        {
                            if (session.CancelToken.IsCancellationRequested || session.IsClosed)
                            {
                                return;
                            }

                            // 队列持续满载超过背压等待上限：先通知错误并立即关闭会话，防止输出 DoS
                            Dictionary<string, object> audit = new Dictionary<string, object>(StringComparer.Ordinal);
                            audit["connectionId"] = session.ConnectionId;
                            audit["principalId"] = session.PrincipalId;
                            audit["sessionId"] = session.SessionId;
                            audit["queuedBytes"] = session.OutputQueue.CurrentBytes;
                            _auditLogger.Log("session.backpressure_closed", audit);

                            session.Connection.TrySendEnvelope(ControlEnvelope.CreateErrorEvent(
                                ErrorCodes.BackpressureExceeded,
                                "会话输出缓冲区持续满载，触发背压保护并关闭会话",
                                false,
                                session.SessionId));

                            CloseSession(session.SessionId, "backpressure_exceeded", true);
                            return;
                        }
                    }
                }
            }
            catch (OperationCanceledException)
            {
                // 正常取消退出
            }
            catch (ObjectDisposedException)
            {
                // 会话资源已释放
            }
            catch (Exception ex)
            {
                if (!session.IsClosed && !session.CancelToken.IsCancellationRequested)
                {
                    session.Connection.TrySendEnvelope(ControlEnvelope.CreateErrorEvent(
                        ErrorCodes.SshError,
                        "远程 Shell 读取异常: " + ex.Message,
                        false,
                        session.SessionId));
                    CloseSession(session.SessionId, "shell_read_error", true);
                }
            }
            finally
            {
                session.OutputQueue.Complete();
            }
        }

        private void RunShellSendWorker(ManagedSshSession session)
        {
            try
            {
                OutputChunkItem chunk;
                while (session.OutputQueue.TryDequeue(out chunk, session.CancelToken))
                {
                    Dictionary<string, object> payload = new Dictionary<string, object>(StringComparer.Ordinal);
                    payload["sessionId"] = session.SessionId;
                    payload["streamId"] = chunk.StreamId;
                    payload["sequence"] = chunk.Sequence;
                    payload["isFinal"] = chunk.IsFinal;
                    payload["channel"] = chunk.Channel;
                    payload["data"] = chunk.Data ?? string.Empty;

                    ControlEnvelope evt = ControlEnvelope.CreateEvent(MessageTypes.ShellData, payload, null);
                    if (!session.Connection.TrySendEnvelope(evt))
                    {
                        CloseSession(session.SessionId, "control_send_failed", false);
                        return;
                    }

                    if (chunk.IsFinal)
                    {
                        CloseSession(session.SessionId, "remote_eof", false);
                        return;
                    }
                }
            }
            catch (OperationCanceledException)
            {
                // 会话关闭时退出
            }
            catch (ObjectDisposedException)
            {
                // 会话资源已释放
            }
        }

        public void Dispose()
        {
            if (_disposed)
            {
                return;
            }
            _disposed = true;

            List<string> allIds = new List<string>(_sessions.Keys);
            for (int i = 0; i < allIds.Count; i++)
            {
                CloseSession(allIds[i], "server_shutdown", false);
            }
        }
    }
}
