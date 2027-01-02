using System.Buffers.Binary;
using System.IO;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Threading.Channels;
using SIPSorcery.Net;

namespace VirtualDesktopClient.Native;

// 只公开机主填写的别名和能力。TCP 的证书预期名称在客户端指定，ADB 序列号和物理 ID 都留在网关。
internal sealed record NativeTarget(string Id,string Name,string Protocol,bool Loopback=false,
    bool Control=false,bool Preview=false,bool Audio=false);
internal sealed record NativeScreen(string Id,string Name,string Role,int Width,int Height,int Rotation,
    bool Available,string[] Modes,string Detail);
internal sealed record NativeNotice(string Type,string? Target=null,string? Protocol=null,
    NativeTarget[]? Targets=null,NativeScreen[]? Screens=null,string? Revision=null,string? Screen=null,
    string? Preview=null,string? Mode=null,bool Audio=false,int MaxSize=0,int Fps=0,int Bitrate=0,
    string? Stream=null,string? Code=null,bool Keyboard=false,int Generation=0);

internal sealed class NativeLink : IDisposable
{
    internal const int Version=1;
    internal static readonly string[] Labels=["NativeControl","NativeTcp","ScrcpyVideo",
        "ScrcpyAudio","ScrcpyControl","ScrcpyPreview"];
    private static readonly JsonSerializerOptions Json=new(JsonSerializerDefaults.Web){
        UnmappedMemberHandling=JsonUnmappedMemberHandling.Disallow,MaxDepth=8,
        DefaultIgnoreCondition=JsonIgnoreCondition.WhenWritingDefault};
    private readonly CancellationTokenSource stop=new();
    private readonly NativeDataStream[] pipes;
    private readonly SemaphoreSlim sendGate=new(1,1);
    internal CancellationToken Token=>stop.Token;
    internal Stream Desktop=>pipes[1];
    internal Stream Video=>pipes[2];
    internal Stream Audio=>pipes[3];
    internal Stream Input=>pipes[4];
    internal Stream Preview=>pipes[5];

    internal NativeLink()
    {
        pipes=Labels.Select(label=>new NativeDataStream(label,stop)).ToArray();
    }
    // 手机主动共享使用单个双向认证的 TLS 连接，只复用通道的分片、限额和计数。
    internal void BindMobile(Func<int,ReadOnlyMemory<byte>,CancellationToken,ValueTask> send)
    {
        for(int i=0;i<pipes.Length;i++)
        {
            int channel=i;
            pipes[i].BindMobile((data,token)=>send(channel,data,token));
        }
    }
    internal void ReceiveMobile(int channel,byte[] data)=>pipes[channel].Receive(data);
    internal async Task AttachAsync(RTCPeerConnection peer,CancellationToken token)
    {
        foreach(string label in Labels)
            Register(await peer.createDataChannel(label,new RTCDataChannelInit{ordered=true}).WaitAsync(token));
    }
    internal bool Register(RTCDataChannel channel)
    {
        int index=Array.IndexOf(Labels,channel.label);
        if(index<0)return false;
        pipes[index].Attach(channel);
        return true;
    }
    internal async Task ReadyAsync(CancellationToken token)
    {
        using var linked=CancellationTokenSource.CreateLinkedTokenSource(token,stop.Token);
        await Task.WhenAll(pipes.Select(pipe=>pipe.Ready)).WaitAsync(TimeSpan.FromSeconds(12),linked.Token);
    }
    internal async Task SendAsync(NativeNotice message,CancellationToken token)
    {
        byte[] bytes=JsonSerializer.SerializeToUtf8Bytes(message,Json);
        if(bytes.Length>65535)throw new InvalidDataException("网关控制消息过大");
        byte[] packet=new byte[bytes.Length+2];
        BinaryPrimitives.WriteUInt16BigEndian(packet,(ushort)bytes.Length);
        bytes.CopyTo(packet,2);
        await sendGate.WaitAsync(token).ConfigureAwait(false);
        try { await pipes[0].WriteAsync(packet,token).ConfigureAwait(false); }
        finally {sendGate.Release();}
    }
    internal async Task<NativeNotice> ReadAsync(CancellationToken token)
    {
        byte[] header=new byte[2];
        await pipes[0].ReadExactlyAsync(header,token).ConfigureAwait(false);
        byte[] data=new byte[BinaryPrimitives.ReadUInt16BigEndian(header)];
        await pipes[0].ReadExactlyAsync(data,token).ConfigureAwait(false);
        return JsonSerializer.Deserialize<NativeNotice>(data,Json)??throw new InvalidDataException("网关控制消息无效");
    }
    public void Dispose()
    {
        stop.Cancel();
        foreach(var stream in pipes)stream.Dispose();
    }
}

// 每通道一个消费者。保持字节顺序，SCTP 线程不等待 UI。窗口耗尽时中止整轮，不跳过媒体分片。
internal sealed class NativeDataStream(string label,CancellationTokenSource stop):Stream
{
    private const int Chunk=16384;
    private readonly int budget=label switch{
        "NativeControl" or "ScrcpyControl"=>256*1024,
        "ScrcpyAudio"=>1024*1024,_=>16*1024*1024};
    private readonly Channel<byte[]> input=Channel.CreateBounded<byte[]>(2048);
    private readonly TaskCompletionSource ready=new(TaskCreationOptions.RunContinuationsAsynchronously);
    private RTCDataChannel? channel;
    private Func<ReadOnlyMemory<byte>,CancellationToken,ValueTask>? mobile;
    private byte[]? pending;
    private int offset,queued;
    private long received,sent;
    internal Task Ready=>ready.Task;
    internal long Received=>Interlocked.Read(ref received);
    internal long Sent=>Interlocked.Read(ref sent);

    internal void BindMobile(Func<ReadOnlyMemory<byte>,CancellationToken,ValueTask> send)
    {
        if(channel!=null || mobile!=null)throw new InvalidOperationException("通道已经绑定");
        mobile=send;
        ready.TrySetResult();
    }

    internal void Receive(byte[] data)
    {
        if(stop.IsCancellationRequested)return;
        if(data.Length is 0 or >Chunk || Interlocked.Add(ref queued,data.Length)>budget || !input.Writer.TryWrite(data))
        {
            stop.Cancel();
            return;
        }
        Interlocked.Add(ref received,data.Length);
    }
    internal void Attach(RTCDataChannel dc)
    {
        if(mobile!=null || !dc.ordered || dc.maxPacketLifeTime.HasValue || dc.maxRetransmits.HasValue ||
            Interlocked.CompareExchange(ref channel,dc,null)!=null)
        {
            stop.Cancel();
            throw new InvalidDataException("网关通道重复或缺少可靠有序传输");
        }
        dc.onmessage+=(_,protocol,data)=>{
            if(protocol!=DataChannelPayloadProtocols.WebRTC_Binary){stop.Cancel();return;}
            Receive(data);
        };
        dc.onclose+=stop.Cancel;
        dc.onopen+=()=>ready.TrySetResult();
        if(dc.readyState==RTCDataChannelState.open)ready.TrySetResult();
    }

    public override async ValueTask<int> ReadAsync(Memory<byte> dest,CancellationToken token=default)
    {
        if(dest.IsEmpty)return 0;
        stop.Token.ThrowIfCancellationRequested();
        token.ThrowIfCancellationRequested();
        if(pending==null && !input.Reader.TryRead(out pending))
        {
            using var linked=CancellationTokenSource.CreateLinkedTokenSource(stop.Token,token);
            pending=await input.Reader.ReadAsync(linked.Token).ConfigureAwait(false);
        }
        int size=Math.Min(dest.Length,pending.Length-offset);
        pending.AsMemory(offset,size).CopyTo(dest);
        offset+=size;
        if(offset==pending.Length){pending=null;offset=0;}
        Interlocked.Add(ref queued,-size);
        return size;
    }
    public override async ValueTask WriteAsync(ReadOnlyMemory<byte> data,CancellationToken token=default)
    {
        if(mobile!=null)
        {
            while(!data.IsEmpty)
            {
                stop.Token.ThrowIfCancellationRequested();
                int count=Math.Min(Chunk,data.Length);
                await mobile(data[..count],token).ConfigureAwait(false);
                Interlocked.Add(ref sent,count);
                data=data[count..];
            }
            return;
        }
        var dc=channel??throw new IOException("网关通道尚未就绪");
        ulong window=label is "NativeControl" or "ScrcpyControl"?65536UL:524288UL;
        while(!data.IsEmpty)
        {
            long start=Environment.TickCount64;
            while(dc.bufferedAmount>window)
            {
                stop.Token.ThrowIfCancellationRequested();
                if(Environment.TickCount64-start>2000)throw new IOException("网关网络阻塞，请降低画质后重连");
                await Task.Delay(2,token).ConfigureAwait(false);
            }
            token.ThrowIfCancellationRequested();
            stop.Token.ThrowIfCancellationRequested();
            if(dc.readyState!=RTCDataChannelState.open)throw new IOException("网关通道已关闭");
            int count=Math.Min(Chunk,data.Length);
            dc.send(data[..count].ToArray(),0,count);
            Interlocked.Add(ref sent,count);
            data=data[count..];
        }
    }
    protected override void Dispose(bool disposing)
    {
        if(disposing){stop.Cancel();input.Writer.TryComplete();}
        base.Dispose(disposing);
    }
    public override int Read(byte[] buffer,int start,int count)=>
        ReadAsync(buffer.AsMemory(start,count)).AsTask().GetAwaiter().GetResult();
    public override void Write(byte[] buffer,int start,int count)=>
        WriteAsync(buffer.AsMemory(start,count)).AsTask().GetAwaiter().GetResult();
    public override void Flush(){}
    public override bool CanRead=>true;
    public override bool CanWrite=>true;
    public override bool CanSeek=>false;
    public override long Length=>throw new NotSupportedException();
    public override long Position{get=>throw new NotSupportedException();set=>throw new NotSupportedException();}
    public override long Seek(long offset,SeekOrigin origin)=>throw new NotSupportedException();
    public override void SetLength(long value)=>throw new NotSupportedException();
}
