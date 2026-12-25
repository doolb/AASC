using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using SshSession.Shared.Protocol;

namespace SshSession.Client.Transport
{
    /// <summary>服务端推送事件处理器抽象（映射分发，避免大段 if/else-if）。</summary>
    public interface IServerEventHandler
    {
        string MessageType { get; }
        void Handle(ControlEnvelope envelope);
    }

    /// <summary>
    /// 流式输出序号连续性追踪器，用于检测 shell.data / exec.result 的 sequence 缺口或乱序。
    /// </summary>
    public sealed class StreamSequenceTracker
    {
        private readonly ConcurrentDictionary<string, long> _lastSequence = new ConcurrentDictionary<string, long>(StringComparer.Ordinal);

        /// <summary>校验新分块的 sequence 是否严格等于上一序号 + 1。</summary>
        public bool TryAccept(string streamId, long sequence, bool isFinal, out long expectedSequence)
        {
            long prev;
            _lastSequence.TryGetValue(streamId, out prev);
            expectedSequence = prev + 1;

            if (sequence != expectedSequence)
            {
                return false;
            }

            if (isFinal)
            {
                long ignored;
                _lastSequence.TryRemove(streamId, out ignored);
            }
            else
            {
                _lastSequence[streamId] = sequence;
            }
            return true;
        }
    }

    /// <summary>
    /// 控制端服务端推送事件映射分发器。
    /// </summary>
    public sealed class ServerEventDispatcher
    {
        private readonly Dictionary<string, IServerEventHandler> _handlers;

        public ServerEventDispatcher()
        {
            _handlers = new Dictionary<string, IServerEventHandler>(StringComparer.Ordinal);
        }

        public void Register(IServerEventHandler handler)
        {
            if (handler == null || string.IsNullOrWhiteSpace(handler.MessageType))
            {
                throw new ArgumentNullException("handler");
            }
            _handlers[handler.MessageType] = handler;
        }

        public bool Dispatch(ControlEnvelope envelope)
        {
            if (envelope == null || string.IsNullOrEmpty(envelope.Type))
            {
                return false;
            }

            IServerEventHandler handler;
            if (!_handlers.TryGetValue(envelope.Type, out handler))
            {
                return false;
            }

            handler.Handle(envelope);
            return true;
        }
    }

    /// <summary>基于委托的轻量事件处理器包装。</summary>
    public sealed class DelegateServerEventHandler : IServerEventHandler
    {
        private readonly string _type;
        private readonly Action<ControlEnvelope> _action;

        public DelegateServerEventHandler(string type, Action<ControlEnvelope> action)
        {
            _type = type;
            _action = action;
        }

        public string MessageType { get { return _type; } }

        public void Handle(ControlEnvelope envelope)
        {
            if (_action != null)
            {
                _action(envelope);
            }
        }
    }
}
