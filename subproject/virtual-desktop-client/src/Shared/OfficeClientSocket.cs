using System.Buffers.Binary;
using System.IO;
using System.Net.Http;
using System.Net.WebSockets;
using System.Runtime.InteropServices;
using System.Text.Json;
using Concentus;
using static VirtualDesktopClient.Shared.OfficeRecord;

namespace VirtualDesktopClient.Shared;

/// <summary>
/// 只在进程内适配 PluginSessionClient 的消息接口。实际数据全部走 QUIC，信令连接只负责授权存活。
/// 与 ClientWebSocket 一样，调用方保证一个读者和一个写者，关闭时解除两端管道等待。
/// </summary>
internal sealed class OfficeClientSocket : WebSocket
{
    private readonly OfficePeer peer;
    private readonly WebSocket signal;
    private readonly HttpMessageInvoker http;
    private readonly Stream route;
    private readonly OfficeAudioDecoder audio = new();
    private readonly CancellationTokenSource stop = new();
    private readonly Task watcher;
    private int closed, disposed;
    private byte[]? absolute;
    private ReadOnlyMemory<byte> pending;
    private WebSocketMessageType content;
    internal OfficePath PathInfo => peer.PathInfo;
    internal bool ExtendedGateway { get; }

    internal OfficeClientSocket(OfficePeer peer, WebSocket signal, HttpMessageInvoker http, Stream route, bool extendedGateway = false)
    {
        this.peer = peer;
        this.signal = signal;
        this.http = http;
        this.route = route;
        ExtendedGateway = extendedGateway;
        watcher = ObserveAsync();
    }

    private async Task ObserveAsync()
    {
        try { await OfficePeer.WatchAsync(signal, stop.Token).ConfigureAwait(false); }
        catch (Exception) { /* 授权断开时终止子进程，业务读者同时收到 EOF。 */ }
        finally { Abort(); }
    }

    public override WebSocketCloseStatus? CloseStatus => null;
    public override string? CloseStatusDescription => null;
    public override string? SubProtocol => null;
    public override WebSocketState State => Volatile.Read(ref closed) == 0 ? WebSocketState.Open : WebSocketState.Closed;

    public override Task SendAsync(ArraySegment<byte> buffer, WebSocketMessageType messageType, bool endOfMessage,
        CancellationToken cancellationToken) => SendMessageAsync(buffer.AsMemory(), messageType, endOfMessage, cancellationToken);

    public override ValueTask SendAsync(ReadOnlyMemory<byte> buffer, WebSocketMessageType messageType, bool endOfMessage,
        CancellationToken cancellationToken) => new(SendMessageAsync(buffer, messageType, endOfMessage, cancellationToken));

    private async Task SendMessageAsync(ReadOnlyMemory<byte> data, WebSocketMessageType type, bool end, CancellationToken cancel)
    {
        if (!end || data.IsEmpty || State != WebSocketState.Open) throw new IOException("办公会话已断开或消息不完整");
        if (type == WebSocketMessageType.Binary && data.Span[0] == 4)
        {
            await peer.WriteAsync(BulkBinary, data, cancel).ConfigureAwait(false);
            return;
        }
        if (type != WebSocketMessageType.Text) throw new InvalidDataException("办公二进制消息无效");
        byte channel = SelectLane(data);
        if (channel == Motion) absolute = data.ToArray();
        if (channel == PointerFence && absolute != null)
        {
            // 最近一次绝对坐标可能在路上丢失。点击或切换为相对模式前可靠地重发一次，
            // 同时推进接收方代次，保证迟到的移动不能把光标拉回按键之前。
            await peer.WriteAsync(PointerFence, absolute, cancel).ConfigureAwait(false);
            absolute = null;
        }
        await peer.WriteAsync(channel, data, cancel).ConfigureAwait(false);
    }

    internal static byte SelectLane(ReadOnlyMemory<byte> data)
    {
        using var doc = JsonDocument.Parse(data);
        JsonElement obj = doc.RootElement;
        string type = MessageType(obj);
        if (Bulk(type)) return BulkText;
        if (type == "input.release") return PointerFence;
        if (type != "input.send" || !obj.TryGetProperty("kind", out var kind)) return Control;
        return kind.GetString() switch
        {
            "MouseMove" => Motion,
            "MouseDown" or "MouseUp" or "MouseRelative" or "Scroll" => PointerFence,
            _ => Control
        };
    }

    public override async Task<WebSocketReceiveResult> ReceiveAsync(ArraySegment<byte> buffer, CancellationToken cancellationToken)
    {
        if (buffer.Count == 0) throw new ArgumentException("办公接收缓冲区不能为空");
        while (pending.IsEmpty)
        {
            OfficeRecord record = await peer.ReadAsync(cancellationToken).ConfigureAwait(false);
            content = WebSocketMessageType.Binary;
            switch (record.Kind)
            {
                case Control: case BulkText:
                    content = WebSocketMessageType.Text;
                    pending = record.Data;
                    break;
                case Display when record.Data[0] == 5:
                case BulkBinary when record.Data[0] is 3 or 4:
                    pending = record.Data;
                    break;
                case Opus:
                    pending = audio.Decode(record.Data);
                    break;
                default:
                    throw new InvalidDataException("未知的办公媒体通道");
            }
        }
        int count = Math.Min(buffer.Count, pending.Length);
        pending.Span[..count].CopyTo(buffer.AsSpan());
        pending = pending[count..];
        return new WebSocketReceiveResult(count, content, pending.IsEmpty);
    }

    public override Task CloseAsync(WebSocketCloseStatus closeStatus, string? statusDescription, CancellationToken cancellationToken)
    {
        Abort();
        return watcher;
    }

    public override Task CloseOutputAsync(WebSocketCloseStatus closeStatus, string? statusDescription, CancellationToken cancellationToken)
        => CloseAsync(closeStatus, statusDescription, cancellationToken);

    public override void Abort()
    {
        if (Interlocked.Exchange(ref closed, 1) != 0) return;
        peer.Abort();
        stop.Cancel();
        signal.Abort();
    }

    public override void Dispose()
    {
        if (Interlocked.Exchange(ref disposed, 1) != 0) return;
        Abort();
        signal.Dispose();
        http.Dispose();
        route.Dispose();
        audio.Dispose();
        // 清理不依赖 UI 线程。等待子进程退出并释放本次连接的管道句柄。
        _ = CleanupAsync();
    }

    private async Task CleanupAsync()
    {
        try { await watcher.ConfigureAwait(false); await peer.DisposeAsync().ConfigureAwait(false); }
        catch (Exception) { /* 已强制关闭的系统管道可能提前释放。 */ }
        finally { stop.Dispose(); }
    }
}

/// <summary>每个数据报恰好是 20 毫秒 Opus。忽略重复或迟到的序号，最多补 60 毫秒，长停顿不追播。</summary>
internal sealed class OfficeAudioDecoder : IDisposable
{
    private IOpusDecoder? decoder;
    private uint previous;
    internal byte[] Decode(ReadOnlySpan<byte> packet)
    {
        if (packet.Length < 5) throw new InvalidDataException("办公声音包过短");
        uint current = BinaryPrimitives.ReadUInt32BigEndian(packet);
        if (current <= previous) return [];
        uint gap = previous == 0 ? 0 : current - previous - 1;
        previous = current;
        if (decoder == null || gap > 3)
        {
            (decoder as IDisposable)?.Dispose();
            OpusCodecFactory.AttemptToUseNativeLibrary = false;
            decoder = OpusCodecFactory.CreateDecoder(48000, 2);
            gap = 0;
        }
        byte[] result = new byte[1 + 3840 * (gap + 1)];
        result[0] = 1;
        for (int i = 0; i <= gap; i++)
        {
            Span<short> samples = MemoryMarshal.Cast<byte, short>(result.AsSpan(1 + 3840 * i, 3840));
            if (decoder.Decode(i < gap ? ReadOnlySpan<byte>.Empty : packet[4..], samples, 960, false) != 960)
                throw new InvalidDataException("办公音频帧长度无效");
        }
        return result;
    }
    public void Dispose() => (decoder as IDisposable)?.Dispose();
}
