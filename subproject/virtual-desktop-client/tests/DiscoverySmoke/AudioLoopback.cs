using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;

// 仅供本机测试。两个原厂音频端分别连接本进程的临时回环监听，字节透传器不处理协议和密钥。
internal static class AudioLoopback
{
    internal const int Size=1920; // 48 kHz、16 位双声道，每包 10 ms。
    // Linux tcp_info 的 tcpi_bytes_received 是本条 TCP 连接累计收到的字节，包含协议开销。
    // 只查询经 LocalPeer 校验、属于本进程的音频通道。绝不读取包内容，也不遍历系统连接。
    internal static long? ReceivedBytes(object? channel)
    {
        if(!OperatingSystem.IsLinux()&&!OperatingSystem.IsAndroid()||channel==null)return null;
        if(channel.GetType().FullName!="VirtualDesktop.Net.NetAudioClient")return null;
        try{
            const int tcp=6,info=11,offset=128;
            var type=channel.GetType().Assembly.GetType("VirtualDesktop.Net.NetClient");
            var field=type?.GetField("_client",BindingFlags.Instance|BindingFlags.NonPublic);
            if(field?.GetValue(channel) is not TcpClient client||client.Client is not {Connected:true} socket)return null;
            Span<byte> data=stackalloc byte[offset+sizeof(long)];
            int length=socket.GetRawSocketOption(tcp,info,data);
            // 第一个字节为连接状态，仅在 ESTABLISHED 下采用数据，避免将关闭记为收到业务字节。
            if(length<data.Length||data[0]!=1)return null;
            long bytes=BitConverter.ToInt64(data[offset..]);
            return bytes>=0?bytes:null;
        }
        catch(Exception error) when(error is SocketException or ObjectDisposedException or NotSupportedException or ArgumentException){
            return null;
        }
    }

    internal readonly record struct Result(int Payload,long? Transport,long? Silence);
    internal static async Task<Result> RunAsync(Assembly net,bool encrypted,int count,Action? check=null,
        Action<object,string,Action<object>>? listen=null,Action<object>? play=null)
    {
        using var limit=new CancellationTokenSource(TimeSpan.FromSeconds(15));
        var cancel=limit.Token;
        var type=net.GetType("VirtualDesktop.Net.NetAudioClient",true)!;
        IDisposable NewPeer()=>(IDisposable)Activator.CreateInstance(type,new IPEndPoint(IPAddress.IPv6Any,0))!;
        using var sender=NewPeer();using var receiver=NewPeer();
        using var aes=Aes.Create();aes.Padding=PaddingMode.None;aes.GenerateKey();aes.GenerateIV();
        using var listener=new TcpListener(IPAddress.Loopback,0);
        listener.Start(2);
        int port=((IPEndPoint)listener.LocalEndpoint).Port;
        async Task<TcpClient> Pair(IDisposable peer)
        {
            await LocalPeer.ConnectAsync(peer,aes,IPAddress.Loopback,port,encrypted,cancel);
            var socket=await listener.AcceptTcpClientAsync(cancel);
            var endpoint=(IPEndPoint)type.GetProperty("LocalEndPoint")!.GetValue(peer)!;
            if(socket.Client.RemoteEndPoint is IPEndPoint remote&&IPAddress.IsLoopback(remote.Address)&&remote.Port==endpoint.Port){
                socket.NoDelay=true;return socket;
            }
            socket.Dispose();throw new IOException("非本轮音频端点");
        }
        using var source=await Pair(sender);
        using var target=await Pair(receiver);
        listener.Stop();
        long? empty=ReceivedBytes(receiver);
        if(empty is not (null or 0))throw new InvalidDataException("新音频连接意外存在数据");
        long? silence=null;
        var expected=new byte[Size];var received=new byte[Size];
        var ack=new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        int total=0;
        void Receive(object sample)
        {
            var pending=Volatile.Read(ref ack);
            try{
                var args=sample.GetType();
                int length=(int)args.GetField("DataSize")!.GetValue(sample)!;
                var data=(IntPtr)args.GetField("Data")!.GetValue(sample)!;
                if(length!=Size||data==IntPtr.Zero)throw new InvalidDataException("音频回调长度或指针异常 "+length);
                Marshal.Copy(data,received,0,length);
                if(!expected.SequenceEqual(received))throw new InvalidDataException("音频样本内容不一致");
                play?.Invoke(sample);total+=length;
                pending.TrySetResult();
            }catch(Exception error){pending.TrySetException(error);}
        }
        if(listen==null){
            var signal=type.GetEvent("SampleReceived")!;
            EventHandler handler=(_,e)=>Receive(e);
            signal.AddEventHandler(receiver,Delegate.CreateDelegate(signal.EventHandlerType!,handler.Target,handler.Method));
        }else listen(receiver,"SampleReceived",Receive);
        var transfer=source.GetStream().CopyToAsync(target.GetStream(),8192,cancel);
        try{
            type.GetMethod("StartReceiving")!.Invoke(receiver,null);
            var begin=type.GetMethod("BeginWriteSample")!;
            var end=type.GetMethod("EndWriteSample")!;
            var writeSilence=type.GetMethod("WriteSilenceSample",[typeof(int)])!;
            for(int index=0;index<count;index++){
                check?.Invoke();cancel.ThrowIfCancellationRequested();
                // 首包静音，其余只改最低有效位以区分包序。每次收到回调之后才复用本地数组。
                if(index>0)for(int i=0;i<Size;i+=2)expected[i]=(byte)((index>>((i/2)%8))&1);
                var pending=new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
                Volatile.Write(ref ack,pending);
                if(index==0)writeSilence.Invoke(sender,[Size]);
                else{
                    object?[] args=[Size,null];
                    begin.Invoke(sender,args);
                    if(args[1] is not IntPtr pointer||pointer==IntPtr.Zero)throw new IOException("音频发送缓冲区不可用");
                    Marshal.Copy(expected,0,pointer,Size);
                    end.Invoke(sender,[Size]);
                }
                await pending.Task.WaitAsync(cancel);
                if(index==0)silence=ReceivedBytes(receiver);
                if(play!=null)await Task.Delay(10,cancel);
            }
            if(total!=count*Size)throw new InvalidDataException("收到的音频总字节数不符");
            long? receivedBytes=ReceivedBytes(receiver);
            // 本版本静音与普通样本长度相同。明文有 4 字节包头，AES 计入整块填充后每包 1936 字节。
            int frameSize=encrypted?(Size+4+15)/16*16:Size+4;
            if(empty.HasValue&&(silence!=frameSize||receivedBytes!=count*frameSize))
                throw new InvalidDataException("音频通道接收统计与实际发送长度不符");
            return new(total,receivedBytes,silence);
        }
        finally{
            limit.Cancel();
            try{await transfer;}catch(OperationCanceledException)when(cancel.IsCancellationRequested){}
        }
    }
}
