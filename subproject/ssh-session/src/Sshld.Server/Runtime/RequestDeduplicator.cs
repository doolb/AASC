using System;
using System.Collections.Generic;
using SshSession.Shared.Protocol;

namespace SshSession.Server.Runtime
{
    /// <summary>requestId 去重状态。</summary>
    public enum DeduplicationState
    {
        New = 0,
        InProgress = 1,
        Completed = 2
    }

    /// <summary>requestId 去重检查结果。</summary>
    public sealed class DeduplicationResult
    {
        public DeduplicationState State { get; set; }
        public ControlEnvelope CachedResponse { get; set; }
    }

    /// <summary>
    /// 基于有界容量和 TTL 的 requestId 幂等去重表。
    /// 防止网络重试或重放导致重复打开 SSH 会话或重复执行命令。
    /// </summary>
    public sealed class RequestDeduplicator
    {
        private sealed class Entry
        {
            public string RequestId;
            public bool Completed;
            public DateTime CreatedUtc;
            public ControlEnvelope Response;
        }

        private readonly object _sync = new object();
        private readonly Dictionary<string, Entry> _entries;
        private readonly LinkedList<string> _order;
        private readonly int _maxEntries;
        private readonly TimeSpan _ttl;

        public RequestDeduplicator(int maxEntries, int ttlSeconds)
        {
            _maxEntries = maxEntries > 16 ? maxEntries : 16;
            _ttl = TimeSpan.FromSeconds(ttlSeconds > 10 ? ttlSeconds : 10);
            _entries = new Dictionary<string, Entry>(StringComparer.Ordinal);
            _order = new LinkedList<string>();
        }

        /// <summary>尝试开启一个新请求；若已存在则按进行中/已完成返回去重状态。</summary>
        public DeduplicationResult TryBeginOrReplay(string requestId)
        {
            DateTime now = DateTime.UtcNow;
            lock (_sync)
            {
                PurgeExpiredLocked(now);

                Entry existing;
                if (_entries.TryGetValue(requestId, out existing))
                {
                    DeduplicationResult replay = new DeduplicationResult();
                    if (existing.Completed)
                    {
                        replay.State = DeduplicationState.Completed;
                        replay.CachedResponse = existing.Response;
                    }
                    else
                    {
                        replay.State = DeduplicationState.InProgress;
                    }
                    return replay;
                }

                EvictIfFullLocked();

                Entry entry = new Entry();
                entry.RequestId = requestId;
                entry.Completed = false;
                entry.CreatedUtc = now;
                _entries[requestId] = entry;
                _order.AddLast(requestId);

                DeduplicationResult fresh = new DeduplicationResult();
                fresh.State = DeduplicationState.New;
                return fresh;
            }
        }

        /// <summary>标记指定 requestId 处理完成并缓存其权威响应。</summary>
        public void Complete(string requestId, ControlEnvelope response)
        {
            lock (_sync)
            {
                Entry existing;
                if (_entries.TryGetValue(requestId, out existing))
                {
                    existing.Completed = true;
                    existing.Response = response;
                    existing.CreatedUtc = DateTime.UtcNow;
                }
            }
        }

        /// <summary>若请求因非幂等内部异常中断，清除进行中占位以允许重新尝试。</summary>
        public void Abandon(string requestId)
        {
            lock (_sync)
            {
                Entry existing;
                if (_entries.TryGetValue(requestId, out existing) && !existing.Completed)
                {
                    _entries.Remove(requestId);
                }
            }
        }

        private void PurgeExpiredLocked(DateTime now)
        {
            while (_order.First != null)
            {
                string oldestId = _order.First.Value;
                Entry oldest;
                if (!_entries.TryGetValue(oldestId, out oldest))
                {
                    _order.RemoveFirst();
                    continue;
                }

                if (oldest.Completed && (now - oldest.CreatedUtc) > _ttl)
                {
                    _entries.Remove(oldestId);
                    _order.RemoveFirst();
                    continue;
                }

                break;
            }
        }

        private void EvictIfFullLocked()
        {
            while (_entries.Count >= _maxEntries && _order.First != null)
            {
                string oldestId = _order.First.Value;
                _order.RemoveFirst();
                _entries.Remove(oldestId);
            }
        }
    }
}
