using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.IO.Pipes;
using System.Threading;
using SshSession.Shared.Protocol;

namespace SshSession.Client.Transport
{
    /// <summary>
    /// sshl 纯控制端本机命名管道客户端（零网络端口、零应用层认证）。
    /// 仅连接本机 sshld 命名管道，禁止包含任何远程 SSH 地址解析、SSH 端口连接或 SSH 凭据代码。
    /// </summary>
    public sealed class ControlClient : IDisposable
    {
        private sealed class PendingRequest : IDisposable
        {
            public readonly ManualResetEventSlim Completed = new ManualResetEventSlim(false);
            public ControlEnvelope Response;
            public Exception Error;

            public void Dispose()
            {
                try { Completed.Dispose(); } catch { }
            }
        }

        private readonly string _fullPipeName;
        private readonly ServerEventDispatcher _eventDispatcher;
        private readonly StreamSequenceTracker _sequenceTracker;
        private readonly ConcurrentDictionary<string, PendingRequest> _pendingRequests;
        private readonly object _writeLock = new object();
        private readonly CancellationTokenSource _cts = new CancellationTokenSource();
        private readonly CancellationToken _cancelToken;

        private NamedPipeClientStream _pipeStream;
        private Thread _receiveThread;
        private int _maxFrameBytes = ProtocolConstants.DefaultMaxFrameBytes;
        private int _disconnectedFlag;
        private bool _autoReplyHeartbeat = true;
        private bool _disposed;

        public event Action<ControlEnvelope> ShellDataReceived;
        public event Action<ControlEnvelope> ExecChunkReceived;
        public event Action<ControlEnvelope> SessionClosedReceived;
        public event Action<ControlEnvelope> ServerErrorReceived;
        public event Action<string> Disconnected;
        public event Action<string, long, long> SequenceGapDetected;

        public ControlClient(string pipeName)
        {
            _fullPipeName = ProtocolConstants.NormalizePipeName(pipeName);
            _eventDispatcher = new ServerEventDispatcher();
            _sequenceTracker = new StreamSequenceTracker();
            _pendingRequests = new ConcurrentDictionary<string, PendingRequest>(StringComparer.Ordinal);
            _cancelToken = _cts.Token;

            RegisterEventHandlers();
        }

        public string FullPipeName
        {
            get { return _fullPipeName; }
        }

        public bool IsConnected
        {
            get { return _pipeStream != null && _pipeStream.IsConnected && Interlocked.CompareExchange(ref _disconnectedFlag, 0, 0) == 0; }
        }

        public int NegotiatedMaxFrameBytes
        {
            get { return _maxFrameBytes; }
        }

        /// <summary>是否自动回应服务端心跳探测（默认 true；测试心跳超时场景可关闭）。</summary>
        public bool AutoReplyHeartbeat
        {
            get { return _autoReplyHeartbeat; }
            set { _autoReplyHeartbeat = value; }
        }

        /// <summary>连接本机 sshld Windows 命名管道（异步全双工，无网络端口、无需认证）。</summary>
        public void Connect(int connectTimeoutMs)
        {
            if (_disposed)
            {
                throw new ObjectDisposedException("ControlClient");
            }

            int timeout = connectTimeoutMs > 0 ? connectTimeoutMs : 10000;
            NamedPipeClientStream pipe = new NamedPipeClientStream(
                ".",
                _fullPipeName,
                PipeDirection.InOut,
                PipeOptions.Asynchronous);

            try
            {
                pipe.Connect(timeout);
            }
            catch
            {
                try { pipe.Dispose(); } catch { }
                throw;
            }

            _pipeStream = pipe;

            _receiveThread = new Thread(ReceiveLoop);
            _receiveThread.IsBackground = true;
            _receiveThread.Name = "sshl-pipe-recv";
            _receiveThread.Start();
        }

        /// <summary>发送 hello 完成协议版本与帧限额协商。</summary>
        public ControlEnvelope Hello(string clientInstanceId, int timeoutMs)
        {
            Dictionary<string, object> payload = new Dictionary<string, object>(StringComparer.Ordinal);
            payload["clientInstanceId"] = string.IsNullOrWhiteSpace(clientInstanceId)
                ? ("sshl-" + Environment.MachineName)
                : clientInstanceId;
            payload["capabilities"] = new string[] { SessionModes.Shell, SessionModes.Exec };

            ControlEnvelope resp = SendRequest(MessageTypes.Hello, payload, null, timeoutMs);
            if (string.Equals(resp.Type, MessageTypes.Hello, StringComparison.Ordinal))
            {
                int serverMax = PayloadHelper.GetOptionalInt(resp.Payload, "maxFrameBytes", _maxFrameBytes, 1024, 16 * 1024 * 1024);
                _maxFrameBytes = serverMax;
            }
            return resp;
        }

        /// <summary>发送 session.list 获取当前允许的目标列表与活动会话。</summary>
        public ControlEnvelope ListSessions(int timeoutMs)
        {
            return SendRequest(MessageTypes.SessionList, new Dictionary<string, object>(StringComparer.Ordinal), null, timeoutMs);
        }

        /// <summary>发送 session.open 请求服务端连接已登记的 targetId。</summary>
        public ControlEnvelope OpenSession(string targetId, string mode, int columns, int rows, string requestId, int timeoutMs)
        {
            Dictionary<string, object> payload = new Dictionary<string, object>(StringComparer.Ordinal);
            payload["targetId"] = targetId;
            payload["mode"] = string.IsNullOrWhiteSpace(mode) ? SessionModes.Shell : mode;
            payload["columns"] = columns;
            payload["rows"] = rows;
            return SendRequest(MessageTypes.SessionOpen, payload, requestId, timeoutMs);
        }

        /// <summary>发送 shell.write 向远程交互式 Shell 写入 UTF-8 文本。</summary>
        public ControlEnvelope WriteShell(string sessionId, string data, string requestId, int timeoutMs)
        {
            Dictionary<string, object> payload = new Dictionary<string, object>(StringComparer.Ordinal);
            payload["sessionId"] = sessionId;
            payload["data"] = data ?? string.Empty;
            return SendRequest(MessageTypes.ShellWrite, payload, requestId, timeoutMs);
        }

        /// <summary>发送 shell.resize 调整伪终端窗口大小。</summary>
        public ControlEnvelope ResizeShell(string sessionId, int columns, int rows, int timeoutMs)
        {
            Dictionary<string, object> payload = new Dictionary<string, object>(StringComparer.Ordinal);
            payload["sessionId"] = sessionId;
            payload["columns"] = columns;
            payload["rows"] = rows;
            return SendRequest(MessageTypes.ShellResize, payload, null, timeoutMs);
        }

        /// <summary>发送 exec.request 执行结构化命令并等待最终 exec.result 响应。</summary>
        public ControlEnvelope ExecuteStructured(
            string sessionId,
            string program,
            string[] arguments,
            string workingDirectory,
            int timeoutMs,
            string requestId,
            int waitTimeoutMs)
        {
            Dictionary<string, object> payload = new Dictionary<string, object>(StringComparer.Ordinal);
            payload["sessionId"] = sessionId;
            payload["program"] = program;
            payload["arguments"] = arguments ?? new string[0];
            if (!string.IsNullOrWhiteSpace(workingDirectory))
            {
                payload["workingDirectory"] = workingDirectory;
            }
            if (timeoutMs > 0)
            {
                payload["timeoutMs"] = timeoutMs;
            }

            int effectiveWait = waitTimeoutMs > 0 ? waitTimeoutMs : Math.Max(timeoutMs + 10000, 15000);
            return SendRequest(MessageTypes.ExecRequest, payload, requestId, effectiveWait);
        }

        /// <summary>发送 session.close 关闭指定会话。</summary>
        public ControlEnvelope CloseSession(string sessionId, string requestId, int timeoutMs)
        {
            Dictionary<string, object> payload = new Dictionary<string, object>(StringComparer.Ordinal);
            payload["sessionId"] = sessionId;
            return SendRequest(MessageTypes.SessionClose, payload, requestId, timeoutMs);
        }

        /// <summary>发送 heartbeat 检测链路保活。</summary>
        public ControlEnvelope SendHeartbeat(long seq, int timeoutMs)
        {
            Dictionary<string, object> payload = new Dictionary<string, object>(StringComparer.Ordinal);
            payload["seq"] = seq;
            return SendRequest(MessageTypes.Heartbeat, payload, null, timeoutMs);
        }

        /// <summary>发送通用请求并按 requestId 等待对应响应。</summary>
        public ControlEnvelope SendRequest(string type, Dictionary<string, object> payload, string requestId, int timeoutMs)
        {
            if (!IsConnected)
            {
                throw new IOException("命名管道控制连接尚未建立或已断开");
            }

            ControlEnvelope req = ControlEnvelope.CreateRequest(type, payload, requestId);
            PendingRequest pending = new PendingRequest();
            if (!_pendingRequests.TryAdd(req.RequestId, pending))
            {
                pending.Dispose();
                throw new InvalidOperationException("重复使用正在等待中的 requestId: " + req.RequestId);
            }

            try
            {
                SendRawEnvelope(req);

                int waitMs = timeoutMs > 0 ? timeoutMs : 15000;
                if (!pending.Completed.Wait(waitMs, _cancelToken))
                {
                    throw new TimeoutException("等待服务端响应超时: " + type);
                }

                if (pending.Error != null)
                {
                    throw pending.Error;
                }

                return pending.Response;
            }
            finally
            {
                PendingRequest removed;
                _pendingRequests.TryRemove(req.RequestId, out removed);
                pending.Dispose();
            }
        }

        /// <summary>发送已构造好的信封帧（线程安全）。</summary>
        public void SendRawEnvelope(ControlEnvelope envelope)
        {
            lock (_writeLock)
            {
                if (!IsConnected)
                {
                    throw new IOException("命名管道控制连接已断开");
                }
                FrameCodec.WriteFrame(_pipeStream, envelope, _maxFrameBytes);
            }
        }

        private void RegisterEventHandlers()
        {
            _eventDispatcher.Register(new DelegateServerEventHandler(MessageTypes.ShellData, delegate(ControlEnvelope env)
            {
                VerifySequenceAndWarn(env);
                Action<ControlEnvelope> cb = ShellDataReceived;
                if (cb != null) cb(env);
            }));

            _eventDispatcher.Register(new DelegateServerEventHandler(MessageTypes.ExecResult, delegate(ControlEnvelope env)
            {
                VerifySequenceAndWarn(env);
                Action<ControlEnvelope> cb = ExecChunkReceived;
                if (cb != null) cb(env);
            }));

            _eventDispatcher.Register(new DelegateServerEventHandler(MessageTypes.SessionClose, delegate(ControlEnvelope env)
            {
                Action<ControlEnvelope> cb = SessionClosedReceived;
                if (cb != null) cb(env);
            }));

            _eventDispatcher.Register(new DelegateServerEventHandler(MessageTypes.Error, delegate(ControlEnvelope env)
            {
                Action<ControlEnvelope> cb = ServerErrorReceived;
                if (cb != null) cb(env);
            }));
        }

        private void VerifySequenceAndWarn(ControlEnvelope env)
        {
            string streamId = PayloadHelper.GetOptionalString(env.Payload, "streamId", string.Empty, 128);
            long seq = PayloadHelper.GetOptionalLong(env.Payload, "sequence", 0);
            bool isFinal = PayloadHelper.GetOptionalBool(env.Payload, "isFinal", false);

            if (!string.IsNullOrEmpty(streamId) && seq > 0)
            {
                long expected;
                if (!_sequenceTracker.TryAccept(streamId, seq, isFinal, out expected))
                {
                    Action<string, long, long> cb = SequenceGapDetected;
                    if (cb != null)
                    {
                        cb(streamId, expected, seq);
                    }
                }
            }
        }

        private void ReceiveLoop()
        {
            string disconnectReason = "remote_closed";
            try
            {
                while (IsConnected && !_cancelToken.IsCancellationRequested)
                {
                    ControlEnvelope env = FrameCodec.ReadFrame(
                        _pipeStream,
                        _maxFrameBytes,
                        false,
                        ProtocolConstants.DefaultTimestampSkewSeconds,
                        _cancelToken);

                    if (env == null)
                    {
                        break;
                    }

                    // 服务端主动发起的心跳探测
                    if (string.Equals(env.Kind, MessageKinds.Request, StringComparison.Ordinal) &&
                        string.Equals(env.Type, MessageTypes.Heartbeat, StringComparison.Ordinal))
                    {
                        if (_autoReplyHeartbeat)
                        {
                            long seq = PayloadHelper.GetOptionalLong(env.Payload, "seq", 0);
                            Dictionary<string, object> pong = new Dictionary<string, object>(StringComparer.Ordinal);
                            pong["seq"] = seq;
                            try { SendRawEnvelope(ControlEnvelope.CreateResponse(MessageTypes.Heartbeat, env.RequestId, pong)); } catch { }
                        }
                        continue;
                    }

                    if (string.Equals(env.Kind, MessageKinds.Response, StringComparison.Ordinal))
                    {
                        if (string.Equals(env.Type, MessageTypes.ExecResult, StringComparison.Ordinal))
                        {
                            VerifySequenceAndWarn(env);
                        }

                        PendingRequest pending;
                        if (_pendingRequests.TryGetValue(env.RequestId, out pending))
                        {
                            pending.Response = env;
                            pending.Completed.Set();
                            continue;
                        }
                    }

                    _eventDispatcher.Dispatch(env);
                }
            }
            catch (OperationCanceledException)
            {
                disconnectReason = "client_closed";
            }
            catch (Exception ex)
            {
                disconnectReason = ex.Message;
            }
            finally
            {
                MarkDisconnectedAndFailPending(disconnectReason);
            }
        }

        private void MarkDisconnectedAndFailPending(string reason)
        {
            if (Interlocked.CompareExchange(ref _disconnectedFlag, 1, 0) != 0)
            {
                return;
            }

            foreach (KeyValuePair<string, PendingRequest> kv in _pendingRequests)
            {
                kv.Value.Error = new IOException("与 sshld 的命名管道连接已断开: " + reason);
                try { kv.Value.Completed.Set(); } catch { }
            }

            Action<string> cb = Disconnected;
            if (cb != null)
            {
                try { cb(reason); } catch { }
            }
        }

        public void Dispose()
        {
            if (_disposed)
            {
                return;
            }
            _disposed = true;
            try { _cts.Cancel(); } catch { }
            MarkDisconnectedAndFailPending("client_disposed");
            try { if (_pipeStream != null) _pipeStream.Dispose(); } catch { }
            if (_receiveThread != null && _receiveThread != Thread.CurrentThread && _receiveThread.IsAlive)
            {
                try { _receiveThread.Join(1000); } catch { }
            }
            try { _cts.Dispose(); } catch { }
        }
    }
}
