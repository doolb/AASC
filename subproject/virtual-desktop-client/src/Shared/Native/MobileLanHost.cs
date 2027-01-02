using System.Buffers.Binary;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;

namespace VirtualDesktopClient.Native;

// 共享寿命由手机的前台服务控制。每次只接一台设备，先等本轮媒体、按键和 TLS 清理结束，再接受下一次登录。
internal static class MobileLanListener
{
    internal static async Task Run(TcpListener listener,X509Certificate2 certificate,MobileLogin login,
        bool gateway,Func<NativeLink,Action,CancellationToken,Task<bool>> serve,
        Action<string>? report,CancellationToken token)
    {
        var local=((IPEndPoint)listener.LocalEndpoint).Address;
        bool loopback=IPAddress.IsLoopback(local);
        if(!loopback && !MobileLanTransport.Private(local))throw new ArgumentException("请选择本机局域网地址");
        try
        {
            while(true)
            {
                token.ThrowIfCancellationRequested();
                using var socket=await listener.AcceptTcpClientAsync(token).ConfigureAwait(false);
                if(socket.Client.RemoteEndPoint is not IPEndPoint end ||
                   !(loopback?IPAddress.IsLoopback(end.Address):MobileLanTransport.Private(end.Address)))continue;
                bool opened=false,switching=false;
                try
                {
                    await using var wire=await MobileLanTransport.Authenticate(socket,true,certificate,
                        login,token,gateway).ConfigureAwait(false);
                    switching=await serve(wire.Link,()=>opened=true,token).ConfigureAwait(false);
                }
                catch(Exception e)when(!token.IsCancellationRequested &&
                    e is AuthenticationException or CryptographicException or IOException or SocketException or
                        InvalidDataException or OperationCanceledException or ObjectDisposedException or
                        UnauthorizedAccessException or System.Text.Json.JsonException)
                {
                    // 错误口令、放弃选屏、网络中断只关闭当前连接。本机助手退出和撤权由外层 token 终止。
                }
                if(!opened || token.IsCancellationRequested)continue;
                // 正常退出或意外掉线后，下一次必须完成新的全套令牌验证。切屏保留同一次登录。
                if(!switching)login.EndViewing();
                else login.Reserve();
                report?.Invoke(switching?"已释放旧屏，等待本次登录切换屏幕":"已断开，等待 VD 重新输入令牌连接 · 不限时");
            }
        }
        finally{listener.Stop();}
    }
}

internal sealed class MobileLanHost(X509Certificate2 certificate,MobileLogin login,string name,
    Func<(int Width,int Height)> size,Func<Stream,NativeNotice,CancellationToken,Task> video,
    Action<string>? report=null)
{
    private readonly string revision=Guid.NewGuid().ToString("N");
    internal bool Started {get;private set;}
    internal Task Run(TcpListener listener,CancellationToken token)=>
        MobileLanListener.Run(listener,certificate,login,false,Serve,report,token);

    private async Task<bool> Serve(NativeLink link,Action opened,CancellationToken lifetime)
    {
        var target=new NativeTarget("mobile",name,"scrcpy");
        using var setup=CancellationTokenSource.CreateLinkedTokenSource(lifetime,link.Token);
        setup.CancelAfter(TimeSpan.FromSeconds(30));
        await link.SendAsync(new("targets",Targets:[target]),setup.Token).ConfigureAwait(false);
        var inspect=await link.ReadAsync(setup.Token).ConfigureAwait(false);
        if(inspect!=new NativeNotice("displays",target.Id,target.Protocol))throw new UnauthorizedAccessException();
        var (w,h)=size();
        var screen=new NativeScreen("screen",name,"phone",w,h,0,true,["view"],"本次授权仅查看画面");
        await link.SendAsync(new("displays",target.Id,target.Protocol,Screens:[screen],Revision:revision),setup.Token).ConfigureAwait(false);
        var request=await link.ReadAsync(setup.Token).ConfigureAwait(false);
        if(request.Type=="stop")return false;
        var expected=new NativeNotice("open",target.Id,target.Protocol,Revision:revision,Screen:screen.Id,
            Mode:"view",MaxSize:request.MaxSize,Fps:request.Fps,Bitrate:request.Bitrate);
        if(request!=expected || (request.MaxSize,request.Fps,request.Bitrate) is not
            ((1024,30,3000000) or (1600,60,8000000) or (2560,60,16000000)))
        {
            await link.SendAsync(new("error",Code:"permission"),setup.Token).ConfigureAwait(false);
            await link.ReadAsync(setup.Token).ConfigureAwait(false);
            return false;
        }
        Guid stream=Guid.NewGuid();
        string id=stream.ToString("N");
        Started=true;
        opened();
        using var live=CancellationTokenSource.CreateLinkedTokenSource(lifetime,link.Token);
        await link.SendAsync(expected with{Type="opened",Stream=id},live.Token).ConfigureAwait(false);
        async Task ConfirmOnly()
        {
            while(true)
            {
                var ack=await PhoneInput.Read(link.Input,live.Token).ConfigureAwait(false);
                if(ack.StreamId!=stream || ack.Generation<=0 ||
                   ack.Action is not (PhoneAction.Frame or PhoneAction.Pause or PhoneAction.Resume or PhoneAction.Release))
                    throw new UnauthorizedAccessException("只读共享不接受输入");
            }
        }
        var source=Task.Run(()=>video(link.Video,request,live.Token));
        var confirm=ConfirmOnly();
        var finish=link.ReadAsync(live.Token);
        try
        {
            var first=await Task.WhenAny(finish,source,confirm).ConfigureAwait(false);
            await first.ConfigureAwait(false);
            if(first!=finish || await finish.ConfigureAwait(false)!=new NativeNotice("stop",Stream:id))
                throw new IOException("共享源已结束");
        }
        finally
        {
            live.Cancel();
            try{await Task.WhenAll(source,confirm,finish).ConfigureAwait(false);}catch(Exception){}
        }
        using var close=CancellationTokenSource.CreateLinkedTokenSource(lifetime,link.Token);
        close.CancelAfter(TimeSpan.FromSeconds(3));
        await link.SendAsync(new("closed",Stream:id),close.Token).ConfigureAwait(false);
        if(await link.ReadAsync(close.Token).ConfigureAwait(false)!=new NativeNotice("ack",Stream:id))
            throw new InvalidDataException("手机停止确认无效");
        return false;
    }
}

// 复用接收器的格式切换、配置和关键帧语义。编码器提供带起始码的 H.264。
internal sealed class MobileAvcWriter(Stream output)
{
    private bool started;
    internal async Task Format(int width,int height,CancellationToken token)
    {
        if(!started)
        {
            byte[] codec=new byte[4];
            BinaryPrimitives.WriteInt32BigEndian(codec,ScrcpyWire.VideoCodec);
            await output.WriteAsync(codec,token).ConfigureAwait(false);
            started=true;
        }
        byte[] header=new byte[12];
        header[0]=128;
        BinaryPrimitives.WriteInt32BigEndian(header.AsSpan(4),width);
        BinaryPrimitives.WriteInt32BigEndian(header.AsSpan(8),height);
        _=ScrcpyWire.Header(header,false);
        await output.WriteAsync(header,token).ConfigureAwait(false);
    }
    internal async Task Packet(ReadOnlyMemory<byte> data,long pts,bool config,bool key,CancellationToken token)
    {
        if(!started || data.Length is 0 or >8388608 || (config && data.Length>262144))
            throw new InvalidDataException("无效的手机编码包");
        byte[] header=new byte[12];
        ulong flags=config?1UL<<62:key?1UL<<61:0;
        BinaryPrimitives.WriteUInt64BigEndian(header,flags|((ulong)Math.Max(0,pts)&((1UL<<61)-1)));
        BinaryPrimitives.WriteInt32BigEndian(header.AsSpan(8),data.Length);
        await output.WriteAsync(header,token).ConfigureAwait(false);
        await output.WriteAsync(data,token).ConfigureAwait(false);
    }
}
