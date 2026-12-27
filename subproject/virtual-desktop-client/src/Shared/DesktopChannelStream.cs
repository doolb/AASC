using System.IO;
using System.Threading.Channels;
using SIPSorcery.Net;

namespace VirtualDesktopClient.Shared;

/// <summary>
/// 单个已授权的、有序可靠的 SCTP 通道作为插件 WebSocket 帧的字节流。
/// 不监听回环端口，也不接受另一个进程用地址或令牌拼接到当前会话。
/// 消费者慢时不能跳过部分 fMP4、文件或控制帧，达到硬上限就中断整条连接。
/// </summary>
internal sealed class DesktopChannelStream : Stream
{
    private readonly RTCDataChannel channel;
    private readonly TaskCompletionSource opened = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly Channel<byte[]> input = Channel.CreateBounded<byte[]>(new BoundedChannelOptions(512)
        { SingleReader = true, FullMode = BoundedChannelFullMode.Wait });
    private readonly CancellationTokenRegistration registration;
    private ReadOnlyMemory<byte> pending;
    private int stopped;
    private const int Chunk = 16384;

    internal DesktopChannelStream(RTCDataChannel channel, CancellationToken cancel)
    {
        this.channel = channel;
        channel.onmessage += (_, protocol, data) =>
        {
            if (protocol != DataChannelPayloadProtocols.WebRTC_Binary || data.Length is < 1 or > Chunk ||
                !input.Writer.TryWrite(data)) Stop();
        };
        channel.onclose += Stop;
        channel.onopen += Open;
        registration = cancel.Register(Stop);
        if (channel.readyState == RTCDataChannelState.open) Open();
        if (channel.readyState is RTCDataChannelState.closed or RTCDataChannelState.closing) Stop();
    }

    private void Open() => opened.TrySetResult();
    private void Stop()
    {
        if (Interlocked.Exchange(ref stopped, 1) != 0) return;
        opened.TrySetCanceled();
        input.Writer.TryComplete();
    }

    internal Task WaitAsync(CancellationToken cancel) => opened.Task.WaitAsync(TimeSpan.FromSeconds(10), cancel);
    public override bool CanRead => true;
    public override bool CanWrite => true;
    public override bool CanSeek => false;
    public override long Length => throw new NotSupportedException();
    public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }

    public override async ValueTask<int> ReadAsync(Memory<byte> destination, CancellationToken cancellationToken = default)
    {
        if (destination.Length == 0 || Volatile.Read(ref stopped) != 0) return 0;
        if (pending.IsEmpty)
        {
            try { pending = await input.Reader.ReadAsync(cancellationToken).ConfigureAwait(false); }
            catch (ChannelClosedException) { return 0; }
        }
        int count = Math.Min(pending.Length, destination.Length);
        pending[..count].CopyTo(destination);
        pending = pending[count..];
        return count;
    }

    public override async ValueTask WriteAsync(ReadOnlyMemory<byte> source, CancellationToken cancellationToken = default)
    {
        while (source.Length > 0)
        {
            cancellationToken.ThrowIfCancellationRequested();
            long deadline = Environment.TickCount64 + 10000;
            while (Volatile.Read(ref stopped) == 0 && channel.bufferedAmount > 128 * 1024)
            {
                if (Environment.TickCount64 >= deadline) throw new IOException("desktop_backpressure");
                await Task.Delay(2, cancellationToken).ConfigureAwait(false);
            }
            if (Volatile.Read(ref stopped) != 0 || channel.readyState != RTCDataChannelState.open)
                throw new IOException("desktop_channel_closed");
            int count = Math.Min(source.Length, Chunk);
            channel.send(source[..count].ToArray(), 0, count);
            source = source[count..];
        }
    }

    public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken token) =>
        ReadAsync(buffer.AsMemory(offset, count), token).AsTask();
    public override Task WriteAsync(byte[] buffer, int offset, int count, CancellationToken token) =>
        WriteAsync(buffer.AsMemory(offset, count), token).AsTask();
    public override int Read(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    public override void Flush() { }
    public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
    public override void SetLength(long value) => throw new NotSupportedException();
    protected override void Dispose(bool disposing)
    {
        if (disposing) { Stop(); registration.Dispose(); }
        base.Dispose(disposing);
    }
}
