using System.Text;
using System.Threading.Channels;
using SIPSorcery.Net;

namespace VirtualDesktopClient.Shared;

/// <summary>
/// 统一数据通道抽象：屏蔽底层 SIPSorcery WebRTC DataChannel 与 OfficeTransport QUIC 流差异，
/// 让原协议四通道、Plugin 辅助通道及双向端口转发共用同一套业务实现。
/// </summary>
internal interface ITunnelChannel
{
    string Label { get; }
    int ChannelId { get; }
    bool IsOpen { get; }
    ulong BufferedAmount { get; }
    void Send(byte[] data);
    event Action<byte[]>? MessageReceived;
    event Action? Closed;
}

/// <summary>OfficeTransport 通用隧道模式（mode="tunnel"）的 8 条独立单向 QUIC 流编号。</summary>
internal static class TunnelKind
{
    internal const byte Messaging = OfficeRecord.TunnelMessaging;
    internal const byte Input = OfficeRecord.TunnelInput;
    internal const byte Video = OfficeRecord.TunnelVideo;
    internal const byte Audio = OfficeRecord.TunnelAudio;
    internal const byte Discovery = OfficeRecord.TunnelDiscovery;
    internal const byte Plugin = OfficeRecord.TunnelPlugin;
    internal const byte ForwardTcp = OfficeRecord.TunnelForwardTcp;
    internal const byte ForwardUdp = OfficeRecord.TunnelForwardUdp;

    internal static byte ForLabel(string label) => label switch
    {
        "Messaging" => Messaging,
        "Input" => Input,
        "Video" => Video,
        "Audio" => Audio,
        "Discovery" => Discovery,
        "Plugin" => Plugin,
        "ForwardTcp" => ForwardTcp,
        "ForwardUdp" => ForwardUdp,
        _ => throw new ArgumentOutOfRangeException(nameof(label), label, "未知隧道通道标签")
    };

    internal static string LabelFor(byte kind) => kind switch
    {
        Messaging => "Messaging",
        Input => "Input",
        Video => "Video",
        Audio => "Audio",
        Discovery => "Discovery",
        Plugin => "Plugin",
        ForwardTcp => "ForwardTcp",
        ForwardUdp => "ForwardUdp",
        _ => ""
    };
}

/// <summary>将既有 SIPSorcery RTCDataChannel 包装为 ITunnelChannel，兼容旧宿主与无 OfficeTransport 环境。</summary>
internal sealed class SipsorceryTunnelChannel : ITunnelChannel
{
    private readonly RTCDataChannel inner;

    internal SipsorceryTunnelChannel(RTCDataChannel channel)
    {
        inner = channel;
        inner.onmessage += (_, protocol, data) =>
        {
            if (protocol == DataChannelPayloadProtocols.WebRTC_Binary)
                MessageReceived?.Invoke(data);
        };
        inner.onclose += () => Closed?.Invoke();
    }

    public string Label => inner.label;
    public int ChannelId => inner.id.HasValue ? (int)inner.id.Value : -1;
    public bool IsOpen => inner.readyState == RTCDataChannelState.open;
    public ulong BufferedAmount => inner.bufferedAmount;
    public void Send(byte[] data) => inner.send(data, 0, data.Length);
    public event Action<byte[]>? MessageReceived;
    public event Action? Closed;
}

/// <summary>
/// 基于 OfficePeer（pion/ice/v4 + QUIC）单条独立流的 ITunnelChannel 实现。
/// 每条流维护串行出站队列与字节水位统计，支持与 RTCDataChannel 一致的背压和事件回调。
/// </summary>
internal sealed class QuicTunnelChannel : ITunnelChannel
{
    private readonly byte kind;
    private readonly OfficePeer peer;
    private readonly bool dropOnOverflow;
    private readonly Action<Exception> onFault;
    private readonly Channel<byte[]> outbound;
    private readonly CancellationToken cancel;
    private long bufferedBytes;
    private int closed;

    internal QuicTunnelChannel(byte kind, string label, OfficePeer peer, CancellationToken cancel, Action<Exception> onFault)
    {
        this.kind = kind;
        Label = label;
        this.peer = peer;
        this.cancel = cancel;
        this.onFault = onFault;
        dropOnOverflow = kind == TunnelKind.ForwardUdp;
        outbound = Channel.CreateUnbounded<byte[]>(new UnboundedChannelOptions { SingleReader = true, SingleWriter = false });
        _ = Task.Run(WriteLoopAsync);
    }

    public string Label { get; }
    public int ChannelId => kind;
    public bool IsOpen => Volatile.Read(ref closed) == 0 && !cancel.IsCancellationRequested;
    public ulong BufferedAmount => (ulong)Math.Max(0, Interlocked.Read(ref bufferedBytes));

    public void Send(byte[] data)
    {
        if (!IsOpen) throw new IOException("隧道通道已关闭");
        if (dropOnOverflow && Interlocked.Read(ref bufferedBytes) > 524288) return;
        byte[] copy = new byte[data.Length];
        Buffer.BlockCopy(data, 0, copy, 0, data.Length);
        Interlocked.Add(ref bufferedBytes, copy.Length);
        if (!outbound.Writer.TryWrite(copy))
        {
            Interlocked.Add(ref bufferedBytes, -copy.Length);
            if (!dropOnOverflow) throw new IOException("隧道通道已关闭");
        }
    }

    internal void Deliver(byte[] data)
    {
        if (Volatile.Read(ref closed) == 0) MessageReceived?.Invoke(data);
    }

    internal void MarkClosed()
    {
        if (Interlocked.Exchange(ref closed, 1) != 0) return;
        outbound.Writer.TryComplete();
        Closed?.Invoke();
    }

    private async Task WriteLoopAsync()
    {
        try
        {
            await foreach (byte[] packet in outbound.Reader.ReadAllAsync(cancel).ConfigureAwait(false))
            {
                try
                {
                    await peer.WriteAsync(kind, packet, cancel).ConfigureAwait(false);
                }
                finally
                {
                    Interlocked.Add(ref bufferedBytes, -packet.Length);
                }
            }
        }
        catch (OperationCanceledException) when (cancel.IsCancellationRequested) { }
        catch (Exception ex)
        {
            MarkClosed();
            onFault(ex);
        }
    }

    public event Action<byte[]>? MessageReceived;
    public event Action? Closed;
}

/// <summary>在单一 OfficePeer QUIC 连接上复用多条 QuicTunnelChannel，并负责统一读取分发与断线回收。</summary>
internal sealed class QuicTunnelMux
{
    private readonly OfficePeer peer;
    private readonly Dictionary<byte, QuicTunnelChannel> channels = new();
    private readonly Action<Exception> onFault;
    private readonly CancellationToken cancel;
    private int closed;

    internal QuicTunnelMux(OfficePeer peer, CancellationToken cancel, Action<Exception> onFault)
    {
        this.peer = peer;
        this.cancel = cancel;
        this.onFault = onFault;
    }

    internal QuicTunnelChannel OpenChannel(string label)
    {
        byte kind = TunnelKind.ForLabel(label);
        if (channels.TryGetValue(kind, out var existing)) return existing;
        var ch = new QuicTunnelChannel(kind, label, peer, cancel, Fault);
        channels[kind] = ch;
        return ch;
    }

    internal async Task RunReadLoopAsync()
    {
        try
        {
            while (!cancel.IsCancellationRequested)
            {
                OfficeRecord rec = await peer.ReadAsync(cancel).ConfigureAwait(false);
                if (channels.TryGetValue(rec.Kind, out var ch))
                    ch.Deliver(rec.Data);
            }
        }
        catch (OperationCanceledException) when (cancel.IsCancellationRequested) { }
        catch (Exception ex)
        {
            Fault(ex);
        }
        finally
        {
            CloseAll();
        }
    }

    internal void CloseAll()
    {
        if (Interlocked.Exchange(ref closed, 1) != 0) return;
        foreach (var ch in channels.Values) ch.MarkClosed();
    }

    private void Fault(Exception ex)
    {
        CloseAll();
        if (!cancel.IsCancellationRequested) onFault(ex);
    }
}
