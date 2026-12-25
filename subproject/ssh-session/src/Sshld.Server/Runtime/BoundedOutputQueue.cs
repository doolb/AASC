using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Text;
using System.Threading;

namespace SshSession.Server.Runtime
{
    /// <summary>单会话待发送输出分块条目。</summary>
    public sealed class OutputChunkItem
    {
        public string StreamId { get; set; }
        public long Sequence { get; set; }
        public bool IsFinal { get; set; }
        public string Channel { get; set; }
        public string Data { get; set; }
        public int ByteCount { get; set; }
    }

    /// <summary>
    /// 线程安全的单会话有界输出队列，同时限制总块数与总字节数。
    /// 队列满时在指定超时内等待消费者排空；超时未排空返回 false 触发背压保护，防止输出 DoS。
    /// </summary>
    public sealed class BoundedOutputQueue
    {
        private readonly object _sync = new object();
        private readonly Queue<OutputChunkItem> _queue = new Queue<OutputChunkItem>();
        private readonly int _maxChunks;
        private readonly int _maxBytes;
        private int _currentBytes;
        private bool _completed;
        private bool _aborted;

        public BoundedOutputQueue(int maxChunks, int maxBytes)
        {
            _maxChunks = maxChunks > 0 ? maxChunks : 64;
            _maxBytes = maxBytes > 1024 ? maxBytes : 1024;
        }

        public int CurrentBytes
        {
            get
            {
                lock (_sync)
                {
                    return _currentBytes;
                }
            }
        }

        public int CurrentChunks
        {
            get
            {
                lock (_sync)
                {
                    return _queue.Count;
                }
            }
        }

        /// <summary>尝试在背压超时时间内将输出块入队；队列满且超时返回 false。</summary>
        public bool TryEnqueue(OutputChunkItem item, int waitTimeoutMs, CancellationToken cancellationToken)
        {
            if (item == null)
            {
                return false;
            }

            int itemBytes = item.ByteCount > 0
                ? item.ByteCount
                : Encoding.UTF8.GetByteCount(item.Data ?? string.Empty);
            item.ByteCount = itemBytes;

            Stopwatch sw = Stopwatch.StartNew();
            int timeout = waitTimeoutMs > 0 ? waitTimeoutMs : 100;

            lock (_sync)
            {
                while (!_completed && !_aborted && !cancellationToken.IsCancellationRequested)
                {
                    // 允许空队列接收单个合法块（即使极端配置下略大于上限也不死锁）
                    bool hasCapacity = _queue.Count < _maxChunks &&
                                       (_queue.Count == 0 || (_currentBytes + itemBytes) <= _maxBytes);
                    if (hasCapacity)
                    {
                        _queue.Enqueue(item);
                        _currentBytes += itemBytes;
                        Monitor.PulseAll(_sync);
                        return true;
                    }

                    int remaining = timeout - (int)sw.ElapsedMilliseconds;
                    if (remaining <= 0)
                    {
                        return false;
                    }

                    Monitor.Wait(_sync, Math.Min(remaining, 50));
                }

                return false;
            }
        }

        /// <summary>阻塞等待并取出下一个待发输出块；队列结束或中止后返回 false。</summary>
        public bool TryDequeue(out OutputChunkItem item, CancellationToken cancellationToken)
        {
            item = null;
            lock (_sync)
            {
                while (true)
                {
                    if (_aborted || cancellationToken.IsCancellationRequested)
                    {
                        return false;
                    }

                    if (_queue.Count > 0)
                    {
                        item = _queue.Dequeue();
                        _currentBytes = Math.Max(0, _currentBytes - item.ByteCount);
                        Monitor.PulseAll(_sync);
                        return true;
                    }

                    if (_completed)
                    {
                        return false;
                    }

                    Monitor.Wait(_sync, 50);
                }
            }
        }

        /// <summary>标记不再有新输出块进入，允许发送线程排空剩余块。</summary>
        public void Complete()
        {
            lock (_sync)
            {
                _completed = true;
                Monitor.PulseAll(_sync);
            }
        }

        /// <summary>立即中止队列并丢弃未发缓冲，解除全部读写等待。</summary>
        public void Abort()
        {
            lock (_sync)
            {
                _aborted = true;
                _completed = true;
                _queue.Clear();
                _currentBytes = 0;
                Monitor.PulseAll(_sync);
            }
        }
    }
}
