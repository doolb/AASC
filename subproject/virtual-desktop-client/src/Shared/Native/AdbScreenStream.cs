using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading.Channels;
using static System.Buffers.Binary.BinaryPrimitives;

namespace VirtualDesktopClient.Native;

// 只实现一个由用户指定的调试连接及一条固定的 scrcpy 标准流。没有设备枚举、通用命令或转发接口。
// 每次只容许一帧待确认数据，读取和按键共享连接，控制回执不在解码线程中等待。
internal sealed class AdbScreenStream : Stream
{
    private const uint Connect=0x4e584e43,Auth=0x48545541,Open=0x4e45504f,Okay=0x59414b4f,
        WriteData=0x45545257,Closed=0x45534c43,Upgrade=0x534c5453;
    private const uint Legacy=0x01000000,Current=0x01000001,Local=1;
    private const int Max=256*1024;
    private readonly TcpClient client;
    private readonly NetworkStream wire;
    private readonly CancellationTokenSource done=new();
    private readonly SemaphoreSlim transmit=new(1,1),serial=new(1,1);
    private readonly Channel<byte[]> incoming=Channel.CreateBounded<byte[]>(new BoundedChannelOptions(16){
        SingleReader=true,SingleWriter=true,AllowSynchronousContinuations=false});
    private readonly record struct Frame(uint Kind,uint First,uint Second,byte[] Data);
    private TaskCompletionSource? awaiting;
    private byte[]? pending;
    private int offset,maximum=4096,disposed;
    private uint remote;
    private bool legacy=true;
    private Task pump=Task.CompletedTask;

    private AdbScreenStream(TcpClient socket)
    {
        client=socket;
        wire=socket.GetStream();
    }
    internal static async Task<AdbScreenStream> Start(IPEndPoint address,AdbIdentity identity,
        Action<string> report,CancellationToken token,bool allowLoopback=false)
    {
        if((!MobileLanTransport.Private(address.Address) && !(allowLoopback && IPAddress.IsLoopback(address.Address))) || address.Port==0)
            throw new ArgumentException("请填写可信局域网内手机的 ADB 地址");
        var socket=new TcpClient(AddressFamily.InterNetwork){NoDelay=true};
        using var timeout=CancellationTokenSource.CreateLinkedTokenSource(token);
        AdbScreenStream? pipe=null;
        try
        {
            report("正在连接 "+address+" · 传统 ADB TCP");
            timeout.CancelAfter(TimeSpan.FromSeconds(12));
            await socket.ConnectAsync(address,timeout.Token).ConfigureAwait(false);
            MobileLanTransport.EnableKeepAlive(socket.Client);
            pipe=new AdbScreenStream(socket);
            await pipe.Handshake(identity,report,timeout).ConfigureAwait(false);
            timeout.CancelAfter(TimeSpan.FromSeconds(30));
            report("调试已授权，正在启动手机屏幕组件");
            await pipe.Begin(timeout.Token).ConfigureAwait(false);
            return pipe;
        }
        catch(Exception e)
        {
            pipe?.Dispose();
            socket.Dispose();
            token.ThrowIfCancellationRequested();
            if(timeout.IsCancellationRequested)throw new IOException("ADB 连接超时，请核对地址、端口和手机授权弹窗",e);
            if(e is SocketException or EndOfStreamException)
                throw new IOException("ADB 连接中断，请确认传统 TCP 调试端口已开启并已允许本机调试",e);
            throw;
        }
    }
    private async Task Handshake(AdbIdentity identity,Action<string> report,CancellationTokenSource timeout)
    {
        var token=timeout.Token;
        await Send(Connect,Current,Max,"host::\0"u8.ToArray(),token).ConfigureAwait(false);
        var frame=await Receive(token).ConfigureAwait(false);
        if(frame.Kind==Auth)
        {
            CheckChallenge(frame);
            await Send(Auth,2,0,identity.Sign(frame.Data),token).ConfigureAwait(false);
            frame=await Receive(token).ConfigureAwait(false);
            if(frame.Kind==Auth)
            {
                CheckChallenge(frame);
                report("请在被控手机核对调试指纹，仅在一致时允许\n"+identity.Fingerprint);
                timeout.CancelAfter(TimeSpan.FromSeconds(90));
                await Send(Auth,3,0,identity.Public,token).ConfigureAwait(false);
                frame=await Receive(token).ConfigureAwait(false);
            }
        }
        if(frame.Kind==Upgrade)throw new IOException("这是无线配对调试端口，请改用传统 ADB TCP 端口");
        if(frame.Kind!=Connect || frame.First is not (Legacy or Current) || frame.Second<4096 ||
           !frame.Data.AsSpan().StartsWith("device::"u8))throw new IOException("设备未授权或地址不是 Android 的传统 ADB 调试端口");
        legacy=frame.First==Legacy;
        maximum=(int)Math.Min(frame.Second,Max);
    }
    private static void CheckChallenge(Frame frame)
    {
        if(frame.First!=1 || frame.Second!=0 || frame.Data.Length!=20)throw new InvalidDataException("手机调试授权消息无效");
    }
    private async Task Begin(CancellationToken token)
    {
        var entry=Encoding.UTF8.GetBytes("exec:"+AdbScreenBundle.Command()+"\0");
        await Send(Open,Local,0,entry,token).ConfigureAwait(false);
        var reply=await Receive(token).ConfigureAwait(false);
        if(reply.Kind!=Okay || reply.First==0 || reply.Second!=Local || reply.Data.Length!=0)
            throw new IOException("设备没有允许启动本次屏幕组件");
        remote=reply.First;
        pump=Pump();
        await AdbScreenBundle.Start(this,token).ConfigureAwait(false);
    }

    private static uint Sum(ReadOnlySpan<byte> data)
    {
        uint total=0;
        foreach(byte value in data)total+=value;
        return total;
    }
    private async Task Send(uint kind,uint first,uint second,ReadOnlyMemory<byte> data,CancellationToken token)
    {
        if(data.Length>maximum)throw new InvalidDataException("ADB 数据帧过大");
        await transmit.WaitAsync(token).ConfigureAwait(false);
        try
        {
            byte[] header=new byte[24];
            WriteUInt32LittleEndian(header,kind);
            WriteUInt32LittleEndian(header.AsSpan(4),first);
            WriteUInt32LittleEndian(header.AsSpan(8),second);
            WriteInt32LittleEndian(header.AsSpan(12),data.Length);
            if(legacy)WriteUInt32LittleEndian(header.AsSpan(16),Sum(data.Span));
            WriteUInt32LittleEndian(header.AsSpan(20),~kind);
            await wire.WriteAsync(header,token).ConfigureAwait(false);
            if(data.Length>0)await wire.WriteAsync(data,token).ConfigureAwait(false);
        }
        finally{transmit.Release();}
    }
    private async Task<Frame> Receive(CancellationToken token)
    {
        byte[] header=new byte[24];
        await wire.ReadExactlyAsync(header,token).ConfigureAwait(false);
        uint kind=ReadUInt32LittleEndian(header);
        int size=ReadInt32LittleEndian(header.AsSpan(12));
        if(size is <0 or >Max || ReadUInt32LittleEndian(header.AsSpan(20))!=~kind)
            throw new InvalidDataException("ADB 数据帧无效，请检查地址和端口");
        byte[] data=new byte[size];
        if(size>0)await wire.ReadExactlyAsync(data,token).ConfigureAwait(false);
        uint checksum=ReadUInt32LittleEndian(header.AsSpan(16));
        if(legacy && (remote!=0 || checksum!=0) && checksum!=Sum(data))
            throw new InvalidDataException("ADB 数据帧校验失败");
        return new(kind,ReadUInt32LittleEndian(header.AsSpan(4)),ReadUInt32LittleEndian(header.AsSpan(8)),data);
    }
    private async Task Pump()
    {
        Exception? error=null;
        try
        {
            while(!done.IsCancellationRequested)
            {
                var frame=await Receive(done.Token).ConfigureAwait(false);
                if(frame.First!=remote || frame.Second!=Local)throw new InvalidDataException("ADB 数据流编号错误");
                switch(frame.Kind)
                {
                    case WriteData when frame.Data.Length>0:
                        if(!incoming.Writer.TryWrite(frame.Data))throw new IOException("ADB 接收拥塞，请降低画质");
                        await Send(Okay,Local,remote,default,done.Token).ConfigureAwait(false);
                        break;
                    case Okay when frame.Data.Length==0:
                        if(Interlocked.Exchange(ref awaiting,null)?.TrySetResult()!=true)
                            throw new InvalidDataException("ADB 重复确认");
                        break;
                    case Closed when frame.Data.Length==0:
                        await Send(Closed,Local,remote,default,done.Token).ConfigureAwait(false);
                        return;
                    default:throw new InvalidDataException("ADB 通道收到无效数据");
                }
            }
        }
        catch(Exception e){error=e;}
        finally
        {
            incoming.Writer.TryComplete(error);
            done.Cancel();
            Interlocked.Exchange(ref awaiting,null)?.TrySetCanceled();
            client.Dispose();
        }
    }
    public override async ValueTask WriteAsync(ReadOnlyMemory<byte> bytes,CancellationToken cancellationToken=default)
    {
        using var linked=CancellationTokenSource.CreateLinkedTokenSource(done.Token,cancellationToken);
        var token=linked.Token;
        await serial.WaitAsync(token).ConfigureAwait(false);
        try
        {
            while(bytes.Length>0)
            {
                int count=Math.Min(maximum,bytes.Length);
                var ack=new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
                Interlocked.Exchange(ref awaiting,ack);
                await Send(WriteData,Local,remote,bytes[..count],token).ConfigureAwait(false);
                await ack.Task.WaitAsync(token).ConfigureAwait(false);
                bytes=bytes[count..];
            }
        }
        catch{Dispose();throw;}
        finally{serial.Release();}
    }
    public override async ValueTask<int> ReadAsync(Memory<byte> data,CancellationToken token=default)
    {
        if(data.Length==0)return 0;
        if(pending==null)
        {
            try{pending=await incoming.Reader.ReadAsync(token).ConfigureAwait(false);}
            catch(ChannelClosedException e)when(e.InnerException==null){return 0;}
            catch(ChannelClosedException e){throw new IOException("ADB 调试连接已关闭",e);}
            offset=0;
        }
        int n=Math.Min(data.Length,pending.Length-offset);
        pending.AsMemory(offset,n).CopyTo(data);
        offset+=n;
        if(offset==pending.Length)pending=null;
        return n;
    }
    protected override void Dispose(bool disposing)
    {
        if(disposing && Interlocked.Exchange(ref disposed,1)==0)
        {
            done.Cancel();
            client.Dispose();
        }
        base.Dispose(disposing);
    }
    internal async Task WaitForExit()
    {
        try{await pump.WaitAsync(TimeSpan.FromSeconds(3)).ConfigureAwait(false);}
        catch(TimeoutException){Dispose();}
    }
    public override bool CanRead=>true;
    public override bool CanWrite=>true;
    public override bool CanSeek=>false;
    public override long Length=>throw new NotSupportedException();
    public override long Position{get=>throw new NotSupportedException();set=>throw new NotSupportedException();}
    public override void Flush(){}
    public override void SetLength(long value)=>throw new NotSupportedException();
    public override long Seek(long offset,SeekOrigin origin)=>throw new NotSupportedException();
    public override int Read(byte[] buffer,int start,int count)=>throw new NotSupportedException();
    public override void Write(byte[] buffer,int start,int count)=>throw new NotSupportedException();
}
