using System.Buffers.Binary;
using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using VirtualDesktopClient.Native;

namespace VirtualDesktopClient.Android;

// 部分厂商不允许 Shell 和普通应用互连 abstract socket。由系统 Binder 核验 Shell，
// 仅向本轮机主启动的助手提供一次性口令。局部回环没有远程监听和命令执行能力。
internal sealed class MobileLanShell : IAsyncDisposable
{
    private const int Hello=0x56444d33;
    private sealed record Offer(string Code,int Port,string Pin,byte[] Key){internal volatile bool Reusable;}
    private static Offer? pending;
    private readonly TcpClient client;
    private readonly SslStream tls;
    private readonly Task<bool>? started;
    private readonly PhoneAgentWire? agent;
    private readonly CancellationTokenRegistration lost;
    private readonly Action? ended;
    private int opening,disposed;
    private MobileLanShell(TcpClient socket,SslStream stream,Action? stopped,bool reusable)
    {
        client=socket;tls=stream;ended=stopped;
        if(reusable)
        {
            // 外部启动器只授权内屏查看。不会赋予输入、预览、音频或其他屏幕权限。
            agent=new PhoneAgentWire(new PhoneGrant(5555,true,false,false,false,false,false),stream);
            lost=agent.Lost.Register(()=>{if(Volatile.Read(ref disposed)==0)ended?.Invoke();});
        }
        else started=WatchStart();
    }
    // 观看者还没打开视频时也要跟踪助手退出。首个回执之前一律不应出现媒体字节。
    private async Task<bool> WatchStart()
    {
        byte[] reply=new byte[1];
        try
        {
            if(await tls.ReadAsync(reply).ConfigureAwait(false)==1 && reply[0]==1 && Volatile.Read(ref opening)!=0)
                return true;
        }
        catch(Exception e)when(e is IOException or SocketException or AuthenticationException or ObjectDisposedException){}
        if(Volatile.Read(ref disposed)==0)ended?.Invoke();
        return false;
    }

    // 只能由受权限保护、已验证 Binder 调用者的 ContentProvider 调用。
    internal static string? Take(string code,bool reusable)
    {
        var current=Volatile.Read(ref pending);
        if(current==null || current.Code!=code)return null;
        if(!ReferenceEquals(Interlocked.CompareExchange(ref pending,null,current),current))return null;
        current.Reusable=reusable;
        string version=reusable?"VD4":"VD3";
        return $"{version} {current.Port} {current.Pin} {Convert.ToHexString(current.Key)}";
    }

    internal static async Task<MobileLanShell> Wait(string code,X509Certificate2 own,Func<Task> ready,CancellationToken token,Action? stopped=null)
    {
        using var wait=CancellationTokenSource.CreateLinkedTokenSource(token);
        using var listener=new TcpListener(IPAddress.Loopback,0);
        listener.Start(2);
        var offer=new Offer(code,((IPEndPoint)listener.LocalEndpoint).Port,
            own.GetCertHashString(HashAlgorithmName.SHA256),RandomNumberGenerator.GetBytes(32));
        if(Interlocked.CompareExchange(ref pending,offer,null)!=null)throw new InvalidOperationException("已有共享在等待");
        try
        {
            await ready().ConfigureAwait(false);
            while(true)
            {
                var socket=await listener.AcceptTcpClientAsync(wait.Token).ConfigureAwait(false);
                bool connected=false;
                SslStream? stream=null;
                try
                {
                    using var opening=CancellationTokenSource.CreateLinkedTokenSource(wait.Token);
                    opening.CancelAfter(25000);
                    using var cancel=opening.Token.Register(static s=>((TcpClient)s!).Dispose(),socket);
                    socket.NoDelay=true;
                    stream=new SslStream(socket.GetStream());
                    await stream.AuthenticateAsServerAsync(new SslServerAuthenticationOptions{
                        ServerCertificate=own,EnabledSslProtocols=SslProtocols.Tls12|SslProtocols.Tls13,
                        AllowTlsResume=false,AllowRenegotiation=false
                    },opening.Token).ConfigureAwait(false);
                    if(offer.Reusable)
                    {
                        byte[] header=new byte[4];
                        await stream.ReadExactlyAsync(header,opening.Token).ConfigureAwait(false);
                        if(BinaryPrimitives.ReadInt32BigEndian(header)!=0x56444731)continue;
                    }
                    byte[] response=new byte[offer.Key.Length];
                    await stream.ReadExactlyAsync(response,opening.Token).ConfigureAwait(false);
                    bool verified=CryptographicOperations.FixedTimeEquals(response,offer.Key);
                    CryptographicOperations.ZeroMemory(response);
                    if(!verified || Volatile.Read(ref pending)!=null || !stream.IsEncrypted)continue;
                    connected=true;
                    return new(socket,stream,stopped,offer.Reusable);
                }
                catch(Exception e)when(e is AuthenticationException or IOException or SocketException or
                    OperationCanceledException or ObjectDisposedException){wait.Token.ThrowIfCancellationRequested();}
                finally
                {
                    if(!connected){socket.Dispose();stream?.Dispose();}
                }
            }
        }
        finally
        {
            Interlocked.CompareExchange(ref pending,null,offer);
            CryptographicOperations.ZeroMemory(offer.Key);
        }
    }

    internal async Task Video(Stream output,NativeNotice request,CancellationToken token)
    {
        if(agent!=null)
        {
            var screen=new NativeScreen("screen","手机内屏","phone",0,0,0,true,["view"],"仅观看");
            var display=new Aasc.Streamer.BrowserMedia.CaptureDisplay(0,screen,false,false,"phone");
            await using var lane=await agent.StartServer(display,false,false,"view",request.MaxSize,request.Fps,request.Bitrate,token);
            await ScrcpyWire.Forward(lane.Video,output,false,null,token).ConfigureAwait(false);
            return;
        }
        // 兼容 VD3 启动器。旧进程和编码器共用一个生命周期，退出时明确通知机主更新启动器。
        byte[] start=new byte[5];
        BinaryPrimitives.WriteInt32BigEndian(start,Hello);
        start[4]=request.MaxSize switch{1024=>0,1600=>1,2560=>2,_=>throw new InvalidDataException()};
        using var cancel=token.Register(static s=>((TcpClient)s!).Dispose(),client);
        if(Interlocked.Exchange(ref opening,1)!=0)throw new InvalidOperationException("当前共享已使用");
        await tls.WriteAsync(start,token).ConfigureAwait(false);
        if(!await started!.WaitAsync(TimeSpan.FromSeconds(10),token).ConfigureAwait(false))
            throw new IOException("本机助手已退出");
        try{await ScrcpyWire.Forward(tls,output,false,null,token).ConfigureAwait(false);}
        finally{ended?.Invoke();}
    }

    public async ValueTask DisposeAsync()
    {
        if(Interlocked.Exchange(ref disposed,1)!=0)return;
        lost.Dispose();
        try{if(agent!=null)await agent.DisposeAsync();}
        finally{client.Dispose();tls.Dispose();}
    }
}
