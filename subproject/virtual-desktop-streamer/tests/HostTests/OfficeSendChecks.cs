using System.Net.WebSockets;
using Aasc.Streamer.Plugin.RemoteGamepad;

// 用可控的写入完成点覆盖先暂停媒体、后完成写入的竞态。网络连通性另由双 NAT 实验和实机验证。
internal static class OfficeSendChecks
{
    private sealed class Writer : WebSocket
    {
        internal readonly TaskCompletionSource<CancellationToken> Started = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal readonly TaskCompletionSource Complete = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public override WebSocketState State => WebSocketState.Open;
        public override string? SubProtocol => null;
        public override WebSocketCloseStatus? CloseStatus => null;
        public override string? CloseStatusDescription => null;
        public override async Task SendAsync(ArraySegment<byte> buffer, WebSocketMessageType type, bool end, CancellationToken cancel)
        {
            if (!end || type != WebSocketMessageType.Binary || buffer.Count != 2) throw new InvalidDataException("协议帧头错误");
            Started.SetResult(cancel);
            await Complete.Task.WaitAsync(cancel);
        }
        public override void Abort() => Complete.TrySetCanceled();
        public override void Dispose() => Abort();
        public override Task CloseAsync(WebSocketCloseStatus status, string? description, CancellationToken cancel) => throw new NotSupportedException();
        public override Task CloseOutputAsync(WebSocketCloseStatus status, string? description, CancellationToken cancel) => throw new NotSupportedException();
        public override Task<WebSocketReceiveResult> ReceiveAsync(ArraySegment<byte> data, CancellationToken cancel) => throw new NotSupportedException();
    }

    internal static async Task RunAsync(Action<bool,string> check)
    {
        foreach (byte kind in new byte[] {1,5})
        {
            using var gate = new SemaphoreSlim(1,1);
            using var stream = new CancellationTokenSource();
            using var session = new CancellationTokenSource();
            using var writer = new Writer();
            Task InFlight() => RemoteGamepadPlugin.BinaryAsync(writer,gate,[1],kind,2,stream.Token,session.Token);
            Task first = InFlight();
            var active = await writer.Started.Task.WaitAsync(TimeSpan.FromSeconds(2));
            Task pending = InFlight();
            stream.Cancel();
            try { await pending; } catch(OperationCanceledException) { }
            check(pending.IsCanceled && !active.IsCancellationRequested,"单路停止取消排队帧，保留已开始的写入 "+kind);
            writer.Complete.SetResult();
            await first;
            check(gate.CurrentCount==1,"停止后归还共享发送锁 "+kind);
            using var other = new Writer();
            Task interrupted = RemoteGamepadPlugin.BinaryAsync(other,gate,[1],kind,2,CancellationToken.None,session.Token);
            var sending = await other.Started.Task;
            session.Cancel();
            try { await interrupted; } catch(OperationCanceledException) { }
            check(sending.IsCancellationRequested && interrupted.IsCanceled && gate.CurrentCount==1,"撤权立即取消正在发送的媒体 "+kind);
        }
    }
}
