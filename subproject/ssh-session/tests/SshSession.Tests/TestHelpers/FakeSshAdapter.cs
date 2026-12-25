using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Text;
using System.Threading;
using SshSession.Shared.Protocol;
using SshSession.Shared.Security;
using SshSession.SshAdapter;

namespace SshSession.Tests.TestHelpers
{
    /// <summary>
    /// 仅供自动化测试使用的假 SSH 适配器（不发起任何真实远程网络连接）。
    /// 支持模拟主机指纹拒绝、交互式输出分块、背压洪泛、结构化 exec 超时/取消及断开清理统计。
    /// </summary>
    internal sealed class FakeSshAdapter : ISshAdapter
    {
        public delegate SshExecResult FakeExecDelegate(
            string remoteCommand,
            int maxOutputBytes,
            int maxChunkBytes,
            SshOutputChunkCallback onChunk,
            CancellationToken cancellationToken);

        private readonly object _sync = new object();
        private readonly List<FakeSshSessionHandle> _handles = new List<FakeSshSessionHandle>();
        private int _connectCount;
        private int _execCount;

        public string SimulatedRemoteHostKeySha256 { get; set; }
        public bool VerifyWithKnownHostsFile { get; set; }
        public bool EchoShellInput { get; set; }
        public FakeExecDelegate ExecBehavior { get; set; }
        public Action<FakeSshSessionHandle> OnHandleCreated { get; set; }

        public int ConnectCount { get { return Interlocked.CompareExchange(ref _connectCount, 0, 0); } }
        public int ExecCount { get { return Interlocked.CompareExchange(ref _execCount, 0, 0); } }

        public List<FakeSshSessionHandle> CreatedHandles
        {
            get
            {
                lock (_sync)
                {
                    return new List<FakeSshSessionHandle>(_handles);
                }
            }
        }

        public FakeSshAdapter()
        {
            SimulatedRemoteHostKeySha256 = "SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
            EchoShellInput = true;
        }

        public ISshSessionHandle Connect(SshConnectRequest request)
        {
            Interlocked.Increment(ref _connectCount);

            if (VerifyWithKnownHostsFile)
            {
                using (PinnedKnownHostsFile pinned = HostKeyVerifier.VerifyAndCreatePinnedKnownHosts(
                    request.Host,
                    request.Port,
                    request.KnownHostsPath,
                    request.ExpectedHostKeySha256))
                {
                    // 校验通过后由临时文件自动清理
                }
            }
            else
            {
                string expected = HostKeyVerifier.NormalizeExpectedFingerprint(request.ExpectedHostKeySha256);
                if (string.IsNullOrEmpty(expected) ||
                    !CryptoHelper.FixedTimeEquals(expected, SimulatedRemoteHostKeySha256))
                {
                    throw new HostKeyMismatchException("未知或不一致的远程主机指纹，已拒绝连接");
                }
            }

            FakeSshSessionHandle handle = new FakeSshSessionHandle(this, SimulatedRemoteHostKeySha256);
            lock (_sync)
            {
                _handles.Add(handle);
            }

            Action<FakeSshSessionHandle> cb = OnHandleCreated;
            if (cb != null)
            {
                cb(handle);
            }

            return handle;
        }

        internal void IncrementExecCount()
        {
            Interlocked.Increment(ref _execCount);
        }

        public void Dispose()
        {
            List<FakeSshSessionHandle> copy = CreatedHandles;
            for (int i = 0; i < copy.Count; i++)
            {
                copy[i].Dispose();
            }
        }
    }

    internal sealed class FakeSshSessionHandle : ISshSessionHandle
    {
        private readonly FakeSshAdapter _owner;
        private readonly string _fingerprint;
        private readonly object _queueLock = new object();
        private readonly Queue<byte[]> _shellOutputQueue = new Queue<byte[]>();
        private readonly List<string> _writtenInputs = new List<string>();
        private bool _eof;
        private bool _shellStarted;
        private bool _disposed;

        public int LastResizeCols { get; private set; }
        public int LastResizeRows { get; private set; }
        public string LastExecCommand { get; private set; }
        public bool IsDisposed { get { return _disposed; } }

        public FakeSshSessionHandle(FakeSshAdapter owner, string fingerprint)
        {
            _owner = owner;
            _fingerprint = fingerprint;
        }

        public string VerifiedHostFingerprint { get { return _fingerprint; } }
        public bool IsShellRunning { get { return _shellStarted && !_disposed && !_eof; } }
        public bool SupportsPtyResize { get { return true; } }

        public List<string> WrittenInputs
        {
            get
            {
                lock (_queueLock)
                {
                    return new List<string>(_writtenInputs);
                }
            }
        }

        public void StartShell(int columns, int rows)
        {
            _shellStarted = true;
            LastResizeCols = columns;
            LastResizeRows = rows;
        }

        public void PushShellOutput(string text)
        {
            PushShellOutputBytes(Encoding.UTF8.GetBytes(text ?? string.Empty));
        }

        public void PushShellOutputBytes(byte[] bytes)
        {
            lock (_queueLock)
            {
                if (_disposed || _eof) return;
                _shellOutputQueue.Enqueue(bytes);
                Monitor.PulseAll(_queueLock);
            }
        }

        public void SignalShellEof()
        {
            lock (_queueLock)
            {
                _eof = true;
                Monitor.PulseAll(_queueLock);
            }
        }

        public void WriteShell(byte[] buffer, int offset, int count)
        {
            if (_disposed)
            {
                throw new ObjectDisposedException("FakeSshSessionHandle");
            }

            string text = Encoding.UTF8.GetString(buffer, offset, count);
            lock (_queueLock)
            {
                _writtenInputs.Add(text);
                if (_owner.EchoShellInput)
                {
                    _shellOutputQueue.Enqueue(Encoding.UTF8.GetBytes("ECHO:" + text));
                    Monitor.PulseAll(_queueLock);
                }
            }
        }

        public int ReadShell(byte[] buffer, int offset, int count, CancellationToken cancellationToken)
        {
            lock (_queueLock)
            {
                while (!_disposed && !cancellationToken.IsCancellationRequested)
                {
                    if (_shellOutputQueue.Count > 0)
                    {
                        byte[] next = _shellOutputQueue.Dequeue();
                        if (next.Length <= count)
                        {
                            Buffer.BlockCopy(next, 0, buffer, offset, next.Length);
                            return next.Length;
                        }

                        // 若超过请求缓冲长度，先返回前半段并把剩余字节放回队头
                        Buffer.BlockCopy(next, 0, buffer, offset, count);
                        byte[] rest = new byte[next.Length - count];
                        Buffer.BlockCopy(next, count, rest, 0, rest.Length);
                        Queue<byte[]> rebuilt = new Queue<byte[]>();
                        rebuilt.Enqueue(rest);
                        while (_shellOutputQueue.Count > 0)
                        {
                            rebuilt.Enqueue(_shellOutputQueue.Dequeue());
                        }
                        while (rebuilt.Count > 0)
                        {
                            _shellOutputQueue.Enqueue(rebuilt.Dequeue());
                        }
                        return count;
                    }

                    if (_eof)
                    {
                        return 0;
                    }

                    Monitor.Wait(_queueLock, 50);
                }
                return 0;
            }
        }

        public bool ResizeShell(int columns, int rows)
        {
            LastResizeCols = columns;
            LastResizeRows = rows;
            return true;
        }

        public SshExecResult ExecuteStructured(
            string remoteCommand,
            int maxOutputBytes,
            int maxChunkBytes,
            SshOutputChunkCallback onChunk,
            CancellationToken cancellationToken)
        {
            _owner.IncrementExecCount();
            LastExecCommand = remoteCommand;

            if (_owner.ExecBehavior != null)
            {
                return _owner.ExecBehavior(remoteCommand, maxOutputBytes, maxChunkBytes, onChunk, cancellationToken);
            }

            Stopwatch sw = Stopwatch.StartNew();
            if (onChunk != null)
            {
                onChunk(StreamChannels.Stdout, "OUT:" + remoteCommand, 1);
            }
            sw.Stop();

            SshExecResult res = new SshExecResult();
            res.ExitCode = 0;
            res.LastSequence = 1;
            res.DurationMs = sw.ElapsedMilliseconds;
            return res;
        }

        public void Dispose()
        {
            lock (_queueLock)
            {
                _disposed = true;
                _eof = true;
                _shellOutputQueue.Clear();
                Monitor.PulseAll(_queueLock);
            }
        }
    }
}
