using Android.Content;
using Android.Runtime;
using System.Buffers.Binary;
using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using VirtualDesktopClient.Native;

namespace VirtualDesktopClient.Android;

// 启动器没有导出的 Activity、Service 或可写 Provider。一次性票据只在本地传递，绝不放入命令行或日志。
internal sealed class PhoneGatewayProblem(string message):IOException(message);

internal static class PhoneLocalGateway
{
    private const string Entry="com/aasc/vd/local/GatewayLaunch";
    internal static string AdbFingerprint(Context app)
    {
        IntPtr type=JNIEnv.FindClass(Entry);
        try
        {
            IntPtr method=JNIEnv.GetStaticMethodID(type,"fingerprint","(Landroid/content/Context;)Ljava/lang/String;");
            var text=JNIEnv.CallStaticObjectMethod(type,method,new JValue[]{new(app.Handle)});
            var value=JNIEnv.GetString(text,JniHandleOwnership.TransferLocalRef);
            if(value?.Length!=47)throw new PhoneGatewayProblem("无法准备本机 ADB 密钥，请检查应用存储");
            return value;
        }
        finally{JNIEnv.DeleteGlobalRef(type);GC.KeepAlive(app);}
    }
    private static int Begin(Context app,PhoneGrant grant,byte[] ticket)
    {
        IntPtr type=JNIEnv.FindClass(Entry);
        IntPtr bytes=JNIEnv.NewArray(ticket);
        try
        {
            IntPtr method=JNIEnv.GetStaticMethodID(type,"begin","(Landroid/content/Context;I[B)I");
            return JNIEnv.CallStaticIntMethod(type,method,new JValue[]{
                new(app.Handle),new(grant.AdbPort),new(bytes)});
        }
        finally
        {
            // .NET Android 的 FindClass 返回全局引用，NewArray 返回当前线程的局部引用。
            JNIEnv.DeleteLocalRef(bytes);
            JNIEnv.DeleteGlobalRef(type);
            GC.KeepAlive(app);
        }
    }
    private static int State(int id,bool close=false)
    {
        IntPtr type=JNIEnv.FindClass(Entry);
        try
        {
            var arg=new JValue[]{new(id)};
            if(!close)return JNIEnv.CallStaticIntMethod(type,JNIEnv.GetStaticMethodID(type,"state","(I)I"),arg);
            JNIEnv.CallStaticVoidMethod(type,JNIEnv.GetStaticMethodID(type,"end","(I)V"),arg);
            return 0;
        }
        finally{JNIEnv.DeleteGlobalRef(type);}
    }
    private static async Task Monitor(int id,CancellationToken token)
    {
        while(true)
        {
            await Task.Delay(700,token);
            int code=State(id);
            if(code>0)continue;
            throw new PhoneGatewayProblem(code switch{
                -2=>"无法连接本机 ADB。请核对传统 TCP 调试端口。若授权超时，请先关闭内屏和 DeX 上的旧调试弹窗，再从内屏重试",
                -3=>"ADB 已连接，但本机助手未能启动。请检查系统是否允许 Shell 启动本应用组件",
                -4=>"本机 ADB 会话已结束，已停止共享",
                _=>"本机授权服务已退出，已停止共享"});
        }
    }
    private static async Task<TcpClient> Verify(TcpListener server,X509Certificate2 own,byte[] ticket,
        Action<SslStream> accepted,CancellationToken token)
    {
        while(true)
        {
            var client=await server.AcceptTcpClientAsync(token);
            SslStream? tls=null;
            bool verified=false;
            try
            {
                using var attempt=CancellationTokenSource.CreateLinkedTokenSource(token);
                attempt.CancelAfter(12000);
                using var abort=attempt.Token.Register(static s=>((TcpClient)s!).Dispose(),client);
                client.NoDelay=true;
                tls=new SslStream(client.GetStream(),false);
                await tls.AuthenticateAsServerAsync(new SslServerAuthenticationOptions{
                    ServerCertificate=own,EnabledSslProtocols=SslProtocols.Tls12,
                    AllowRenegotiation=false,AllowTlsResume=false},attempt.Token);
                byte[] check=new byte[36];
                try
                {
                    await tls.ReadExactlyAsync(check,attempt.Token);
                    if(!tls.IsEncrypted || BinaryPrimitives.ReadInt32BigEndian(check)!=0x56444731 ||
                       !CryptographicOperations.FixedTimeEquals(check.AsSpan(4),ticket.AsSpan(34,32)))continue;
                }
                finally{CryptographicOperations.ZeroMemory(check);}
                accepted(tls);
                verified=true;
                return client;
            }
            catch(Exception e)when(e is IOException or AuthenticationException or SocketException
                or ObjectDisposedException or OperationCanceledException){token.ThrowIfCancellationRequested();}
            finally{if(!verified){client.Dispose();tls?.Dispose();}}
        }
    }

    internal static async Task Run(Context app,MobileLanService.Request request,X509Certificate2 own,
        Action<string> report,CancellationToken token)
    {
        var grant=request.Gateway??throw new ArgumentException();
        grant.Check();
        if(grant.Audio && !OperatingSystem.IsAndroidVersionAtLeast(30))throw new PhoneGatewayProblem("系统声音需要 Android 11 或更高版本");
        using var local=new TcpListener(IPAddress.Loopback,0);
        local.Start(2);
        byte[] ticket=new byte[67];
        BinaryPrimitives.WriteUInt16BigEndian(ticket,(ushort)((IPEndPoint)local.LocalEndpoint).Port);
        own.GetCertHash(HashAlgorithmName.SHA256).CopyTo(ticket,2);
        RandomNumberGenerator.Fill(ticket.AsSpan(34,32));
        ticket[66]=(byte)((grant.Phone?1:0)|(grant.Dex?2:0)|(grant.External?4:0)|
            (grant.Control?8:0)|(grant.Preview?16:0)|(grant.Audio?32:0));
        int id=0;
        using var live=CancellationTokenSource.CreateLinkedTokenSource(token);
        Task? watching=null;
        try
        {
            token.ThrowIfCancellationRequested();
            report("正在连接本机 ADB。如有弹窗，请在内屏或 DeX 核对本次调试指纹，仅在一致时允许。"+
                (request.DebugFingerprint==null?"":"\n"+request.DebugFingerprint));
            id=Begin(app,grant,ticket);
            if(id<=0)throw new PhoneGatewayProblem("上一轮手机网关正在退出，请稍后再试");
            watching=Monitor(id,live.Token);
            using var stopWatch=new CancellationTokenSource();
            async Task Observe()
            {
                try{await watching;}
                catch{if(!stopWatch.IsCancellationRequested)live.Cancel();}
            }
            _=Observe();
            using var starting=CancellationTokenSource.CreateLinkedTokenSource(live.Token);
            starting.CancelAfter(TimeSpan.FromSeconds(115));
            SslStream? stream=null;
            using var peer=await Verify(local,own,ticket,tls=>stream=tls,starting.Token);
            local.Stop();
            CryptographicOperations.ZeroMemory(ticket);
            await using var source=new PhoneAgentWire(grant,stream!);
            using var sharing=CancellationTokenSource.CreateLinkedTokenSource(live.Token,source.Lost);
            // 在本机授权和显示范围检查都成功以前，局域网没有任何监听端口。
            var first=await source.Inspect(sharing.Token);
            if(!first.Displays.Any(d=>d.Screen.Available))throw new PhoneGatewayProblem("已授权的屏幕当前不可用");
            using var listener=new TcpListener(request.Address,request.Port);
            sharing.Token.ThrowIfCancellationRequested();
            listener.Start(2);
            report("手机自带网关已就绪，等待 VD 使用连接令牌登录 · 不限时");
            var host=new PhoneGatewayHost(own,request.Login,grant,source,report);
            try{await host.Run(listener,sharing.Token);}
            finally{stopWatch.Cancel();}
        }
        catch(Exception)when(watching?.IsFaulted==true && !token.IsCancellationRequested)
        {
            await watching;
            throw;
        }
        catch(Aasc.Streamer.BrowserMedia.NativeFailure error)when(error.Code is "screen" or "topology")
        {
            throw new PhoneGatewayProblem("没有可用的已授权屏幕，请核对内屏、DeX 或外接屏状态");
        }
        finally
        {
            live.Cancel();
            CryptographicOperations.ZeroMemory(ticket);
            if(id>0)State(id,true);
            if(watching!=null)try{await watching;}catch(Exception){}
        }
    }
}
