using System.Buffers;
using System.Buffers.Binary;
using System.IO;
using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;

namespace VirtualDesktopClient.Native;

// 只在手机主动共享时使用。既有网关仍使用 WebRTC，两种接入只共享有界的 NativeLink 收发队列。
internal sealed partial class MobileLanTransport : IAsyncDisposable
{
    // 区分原只读共享与机主明确开启的网关，握手不做自动降级。
    private static readonly byte[] ViewHello="VD-MOBILE/2\r\n"u8.ToArray();
    private static readonly byte[] GatewayHello="VD-GATEWY/2\r\n"u8.ToArray();
    internal bool Gateway {get;}
    private readonly TcpClient client;
    private readonly Stream tls;
    private readonly bool sender;
    private readonly SemaphoreSlim writing=new(1,1);
    private readonly Task receive;
    private readonly CancellationTokenRegistration close;
    private int disposed;
    internal NativeLink Link {get;}=new();
    internal static bool Private(IPAddress ip)
    {
        var b=ip.GetAddressBytes();
        return b.Length==4 && (b[0]==10 || (b[0]==192 && b[1]==168) || (b[0]==172 && b[1] is >=16 and <=31));
    }
    private MobileLanTransport(TcpClient socket,Stream ssl,bool sending,bool gateway)
    {
        client=socket;tls=ssl;sender=sending;Gateway=gateway;
        Link.BindMobile(Write);
        close=Link.Token.Register(static state=>((TcpClient)state!).Dispose(),socket);
        // 系统 TLS 支持并行异步读写。托管 TLS 的 Stream 基类会串行化异步读写，
        // 因此仅在这一条线路用独立的同步读任务，以免等待视频时挡住控制指令。
        receive=ssl is SslStream?Read(false):Task.Factory.StartNew(()=>Read(true),CancellationToken.None,
            TaskCreationOptions.LongRunning,TaskScheduler.Default).Unwrap();
    }

    // 不因静态画面或用户暂时离开结束会话。仅在对端 TCP 栈也不再应答时让监听器回到等候。
    internal static void EnableKeepAlive(Socket socket)
    {
        try
        {
            socket.SetSocketOption(SocketOptionLevel.Socket,SocketOptionName.KeepAlive,true);
            socket.SetSocketOption(SocketOptionLevel.Tcp,SocketOptionName.TcpKeepAliveTime,45);
            socket.SetSocketOption(SocketOptionLevel.Tcp,SocketOptionName.TcpKeepAliveInterval,10);
            socket.SetSocketOption(SocketOptionLevel.Tcp,SocketOptionName.TcpKeepAliveRetryCount,4);
        }
        catch(Exception e)when(e is SocketException or NotSupportedException)
        { /* 部分手机内核只支持系统保活间隔。 */ }
    }
    // 首次连接的自签名证书仅供后续口令验证。通过证明并完成登录前不创建 NativeLink。
    internal static async Task<MobileLanTransport> Authenticate(TcpClient socket,bool sending,
        X509Certificate2 own,MobileLogin login,CancellationToken token,bool gateway=false)
    {
        bool Verify(object _,X509Certificate? peer,X509Chain? chain,SslPolicyErrors errors)
        {
            if(peer==null || !login.Allows(peer.GetCertHashString(HashAlgorithmName.SHA256)))return false;
            using var cert=X509CertificateLoader.LoadCertificate(peer.GetRawCertData());
            DateTime now=DateTime.UtcNow;
            return now>=cert.NotBefore.ToUniversalTime() && now<=cert.NotAfter.ToUniversalTime();
        }
        socket.NoDelay=true;
        EnableKeepAlive(socket.Client);
        var stream=new SslStream(socket.GetStream(),false,Verify);
        using var deadline=CancellationTokenSource.CreateLinkedTokenSource(token);
        try
        {
            // Android 首次初始化证书库或软件编码器并发启动时可能较慢。握手仍受外层连接时限与机主停止约束。
            deadline.CancelAfter(TimeSpan.FromSeconds(25));
            using var cancel=deadline.Token.Register(static s=>((TcpClient)s!).Dispose(),socket);
            const SslProtocols versions=SslProtocols.Tls12|SslProtocols.Tls13;
            if(sending)
                await stream.AuthenticateAsServerAsync(new SslServerAuthenticationOptions{
                    ServerCertificate=own,ClientCertificateRequired=true,EnabledSslProtocols=versions,
                    AllowRenegotiation=false,AllowTlsResume=false,CertificateRevocationCheckMode=X509RevocationMode.NoCheck
                },deadline.Token).ConfigureAwait(false);
            else
                await stream.AuthenticateAsClientAsync(new SslClientAuthenticationOptions{
                    TargetHost="vd-mobile.local",ClientCertificates=new X509CertificateCollection{own},
                    LocalCertificateSelectionCallback=(_,_,_,_,_)=>own,EnabledSslProtocols=versions,
                    AllowRenegotiation=false,AllowTlsResume=false,CertificateRevocationCheckMode=X509RevocationMode.NoCheck
                },deadline.Token).ConfigureAwait(false);
            if(!stream.IsMutuallyAuthenticated || !stream.IsEncrypted ||
               !Verify(stream,stream.RemoteCertificate,null,SslPolicyErrors.None))
                throw new AuthenticationException("手机与查看者证书校验失败");
            return await Login(socket,stream,sending,gateway,login,own.GetCertHashString(HashAlgorithmName.SHA256),
                stream.RemoteCertificate!.GetCertHashString(HashAlgorithmName.SHA256),deadline.Token).ConfigureAwait(false);
        }
        catch(Exception error)
        {
            stream.Dispose();
            socket.Dispose();
            if(sending && !token.IsCancellationRequested)await login.DelayFailure(token).ConfigureAwait(false);
            if(deadline.IsCancellationRequested && !token.IsCancellationRequested)
                throw new IOException("等待手机认证超时，请核对版本和共享状态后重试",error);
            throw;
        }
    }
    // 两种 TLS 实现都必须先完成双向证书认证，再进入相同的版本、线路和令牌校验。
    private static async Task<MobileLanTransport> Login(TcpClient socket,Stream stream,bool sending,bool gateway,
        MobileLogin login,string own,string peer,CancellationToken token)
    {
        byte[] protocol=gateway?GatewayHello:ViewHello;
        byte[] hello=new byte[protocol.Length];
        if(!sending)await stream.WriteAsync(protocol,token).ConfigureAwait(false);
        await stream.ReadExactlyAsync(hello,token).ConfigureAwait(false);
        if(!hello.AsSpan().SequenceEqual(protocol))throw new InvalidDataException("请确认双方使用同一条手机共享线路");
        if(sending)await stream.WriteAsync(protocol,token).ConfigureAwait(false);
        await login.Authenticate(stream,sending,gateway,own,peer,token).ConfigureAwait(false);
        return new(socket,stream,sending,gateway);
    }
    private bool Allowed(bool fromSender,int channel)=>channel==0 || channel==(fromSender?2:4) ||
        (Gateway && fromSender && channel is 3 or 5);
    private async Task Read(bool blocking)
    {
        var token=Link.Token;
        try
        {
            byte[] header=new byte[3];
            while(true)
            {
                if(blocking)tls.ReadExactly(header);
                else await tls.ReadExactlyAsync(header,token).ConfigureAwait(false);
                int n=BinaryPrimitives.ReadUInt16BigEndian(header.AsSpan(1));
                if(!Allowed(!sender,header[0]) || n is <1 or >16384)
                    throw new InvalidDataException("手机直连通道或长度错误");
                byte[] data=new byte[n];
                if(blocking)tls.ReadExactly(data);
                else await tls.ReadExactlyAsync(data,token).ConfigureAwait(false);
                Link.ReceiveMobile(header[0],data);
            }
        }
        catch(Exception e)when(e is IOException or InvalidDataException or SocketException or ObjectDisposedException or OperationCanceledException or AuthenticationException){}
        finally{Link.Dispose();}
    }
    private async ValueTask Write(int channel,ReadOnlyMemory<byte> data,CancellationToken token)
    {
        if(!Allowed(sender,channel) || data.Length is <1 or >16384)throw new InvalidDataException("本次共享未开放该通道");
        // 用户停止或切屏可以取消排队。已经开始的分片要在同一限时内发完，否则紧随其后的
        // stop 会被截断的媒体或按键数据吞掉。超时和连接断开仍立即中止整条连接。
        using var timeout=CancellationTokenSource.CreateLinkedTokenSource(Link.Token);
        timeout.CancelAfter(TimeSpan.FromSeconds(5));
        using(var waiting=CancellationTokenSource.CreateLinkedTokenSource(token,timeout.Token))
            await writing.WaitAsync(waiting.Token).ConfigureAwait(false);
        byte[] bytes=ArrayPool<byte>.Shared.Rent(3+data.Length);
        try
        {
            bytes[0]=(byte)channel;
            BinaryPrimitives.WriteUInt16BigEndian(bytes.AsSpan(1),(ushort)data.Length);
            data.CopyTo(bytes.AsMemory(3));
            using var abort=timeout.Token.Register(static s=>((TcpClient)s!).Dispose(),client);
            await tls.WriteAsync(bytes.AsMemory(0,data.Length+3),timeout.Token).ConfigureAwait(false);
        }
        catch{Link.Dispose();throw;}
        finally{ArrayPool<byte>.Shared.Return(bytes,true);writing.Release();}
    }
    public async ValueTask DisposeAsync()
    {
        if(Interlocked.Exchange(ref disposed,1)!=0)return;
        Link.Dispose();
        close.Dispose();
        client.Dispose();
        try{await receive.ConfigureAwait(false);}
        finally
        {
            try{tls.Dispose();}
            catch(Exception e)when(e is IOException or ObjectDisposedException or SocketException){}
        }
    }
}
