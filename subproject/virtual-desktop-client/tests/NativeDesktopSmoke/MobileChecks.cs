using System.Net;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using VirtualDesktopClient.Shared;
using VirtualDesktopClient.Native;

internal static class MobileChecks
{
    // 只推进选屏保留期的计时源，TLS、切屏与实际网络收发仍使用真实时间。
    private sealed class LookupClock:TimeProvider
    {
        private long now;
        public override long GetTimestamp()=>Interlocked.Read(ref now);
        internal void Advance()=>Interlocked.Add(ref now,TimestampFrequency*130);
    }
    private static void Check(bool ok,[System.Runtime.CompilerServices.CallerLineNumber]int line=0)
    {
        if(!ok)throw new InvalidOperationException("手机直连断言失败 "+line);
    }
    // 两个独立身份只连接回环，发送随机负载，复用协议中的分片和换代机制。
    internal static async Task Test(string temp,Action<string> log,CancellationToken token)
    {
        using var timeout=CancellationTokenSource.CreateLinkedTokenSource(token);
        timeout.CancelAfter(TimeSpan.FromSeconds(60));
        token=timeout.Token;
        Check(!MobileLanTransport.Private(IPAddress.Any) && !MobileLanTransport.Private(IPAddress.Loopback));
        Check(MobileLanTransport.Private(IPAddress.Parse("172.31.10.1")) &&
            !MobileLanTransport.Private(IPAddress.Parse("172.32.0.1")) && !MobileLanTransport.Private(IPAddress.Parse("203.0.113.1")));
        var serverStore=new RelayAccountStore(Path.Combine(temp,"host"));
        var viewer=new RelayAccountStore(Path.Combine(temp,"viewer"));
        var wrong=new RelayAccountStore(Path.Combine(temp,"blocked"));
        using var server=serverStore.EnsureCertificate().Certificate;
        // 和插件宿主相同的 UTF-8 摘要语义。覆盖短值、全空格、中文、长值及更换令牌。
        const string original="  验收🌏𠮷 vD-token  ";
        foreach(var value in new[]{"x"," ",original,new string('好',9000)})
            Check(MobileLogin.Setting(value).SequenceEqual(SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(value))));
        foreach(var value in new[]{"",new string('x',1024*1024)})
        {
            try{using var invalid=MobileLogin.Viewer(value);throw new InvalidOperationException("接受了空值或过大令牌");}
            catch(ArgumentException){}
        }
        log("PASS plugin token exact UTF-8, short/long values, spaces and size limits");
        var clock=new LookupClock();
        using var good=MobileLogin.Host(MobileLogin.Setting(original),clock);
        using var pin=MobileLogin.Viewer(original);
        using var stale=MobileLogin.Viewer("old");
        using var trimmed=MobileLogin.Viewer(original.Trim());
        byte[] payload=RandomNumberGenerator.GetBytes(131073);
        int captures=0;
        async Task Video(Stream output,NativeNotice request,CancellationToken cancel)
        {
            Interlocked.Increment(ref captures);
            var avc=new MobileAvcWriter(output);
            for(int i=0;i<2;i++)
            {
                await avc.Format(i==0?320:240,i==0?240:320,cancel);
                await avc.Packet(new byte[]{0,0,0,1,103},0,true,false,cancel);
                await avc.Packet(payload,1234567+i,false,true,cancel);
            }
            await Task.Delay(Timeout.Infinite,cancel);
        }
        using var listen=new TcpListener(IPAddress.Loopback,0);
        listen.Start(2);
        var addr=(IPEndPoint)listen.LocalEndpoint;
        var host=new MobileLanHost(server,good,"测试屏幕",()=>(320,240),Video);
        using var sharing=CancellationTokenSource.CreateLinkedTokenSource(token);
        var task=host.Run(listen,sharing.Token);
        Task<NativeGatewaySession> Connect(RelayAccountStore store,MobileLogin sha)=>
            NativeGatewaySession.ConnectMobile(addr,sha,store.EnsureCertificate().Certificate,_=>{},token);
        try
        {
            foreach(var (identity,hash) in new[]{(wrong,stale),(viewer,trimmed)})
            {
                try
                {
                    await using var denied=await Connect(identity,hash);
                    throw new InvalidOperationException("未拒绝错误身份");
                }
                catch(Exception e)when(e is IOException or AuthenticationException or SocketException or OperationCanceledException){}
                if(task.IsCompleted)await task;
            }
            try
            {
                await using var denied=await NativeGatewaySession.ConnectMobile(addr,pin,viewer.EnsureCertificate().Certificate,_=>{},token,true);
                throw new InvalidOperationException("网关线路不能连接只读共享");
            }
            catch(Exception e)when(e is IOException or InvalidDataException or AuthenticationException or SocketException or OperationCanceledException){}
            Check(!good.Bound && !pin.Bound && !trimmed.Bound && !stale.Bound);
            log("PASS mobile rejected wrong token and wrong gateway handshake before listing");
            await using(var lookup=await Connect(viewer,pin))
            {
                Check(lookup.Targets is [{Control:false,Audio:false,Preview:false}]);
                try
                {
                    await lookup.Link.Desktop.WriteAsync(new byte[]{1},token);
                    throw new InvalidOperationException("意外开放桌面字节流");
                }
                catch(InvalidDataException){}
            }
            Check(good.Bound && pin.Bound);
            try
            {
                using var other=MobileLogin.Viewer(original);
                await using var duplicate=await Connect(wrong,other);
                throw new InvalidOperationException("共享过程中接收端身份改变");
            }
            catch(Exception e)when(e is IOException or AuthenticationException or SocketException or OperationCanceledException){}
            log("PASS mobile mutual TLS rejected another controller with the same token");
            await using(var inspect=await Connect(viewer,pin))
            {
                using var phone=new ScrcpyClient(inspect,inspect.Targets.Single(),_=>{});
                var screen=await phone.InspectAsync(token);
                Check(screen.Screens is [{Modes:["view"]}]);
                await inspect.Link.SendAsync(new("open","mobile","scrcpy",Revision:screen.Revision,
                    Screen:"screen",Mode:"sdk",MaxSize:1024,Fps:30,Bitrate:3000000),token);
                Check((await inspect.Link.ReadAsync(token)).Code=="permission");
            }
            Check(captures==0 && !host.Started);
            log("PASS mobile no capture on listing, rejects desktop and control escalation");
            for(int round=0;round<3;round++)
            {
                // 第一次按协议退出，第二次直接断开连接，最后一次换回原接收端并要求完整登录。
                using var fresh=MobileLogin.Viewer(original);
                await using var session=await Connect(round==1?wrong:viewer,round==0?pin:fresh);
                using var phone=new ScrcpyClient(session,session.Targets.Single(),_=>{});
                var list=await phone.InspectAsync(token);
                var ready=new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
                int count=0;
                phone.Video+=sample=>{
                    int i=count++;
                    Check(sample.Width==(i==0?320:240) && sample.Height==(i==0?240:320));
                    Check(sample.Generation==count && sample.TimeUs==1234567+i && sample.KeyFrame);
                    Check(sample.Data.AsSpan(5).SequenceEqual(payload));
                    phone.Presented(sample.Generation);
                    if(count==2)ready.TrySetResult();
                };
                var play=phone.RunAsync(NativeChoices.Phone(list.Screens![0],null,"view",false,0),token);
                await await Task.WhenAny(ready.Task,play,task).WaitAsync(token);
                Check(ready.Task.IsCompletedSuccessfully && !phone.Enabled);
                if(round==1)session.Link.Dispose();
                else phone.Dispose();
                try{await play;}
                catch(OperationCanceledException){}
                catch(IOException)when(round==1){}
                Check(!task.IsCompleted && host.Started && (round==1 || phone.ClosedByGateway) && captures==round+1 && count==2);
                if(round==0)
                {
                    try
                    {
                        await using var denied=await Connect(viewer,stale);
                        throw new InvalidOperationException("重连未校验令牌");
                    }
                    catch(Exception e)when(e is IOException or AuthenticationException or SocketException or OperationCanceledException){}
                    Check(captures==1);
                }
            }
            using(var abandoned=MobileLogin.Viewer(original))
            {
                await using(var lookup=await Connect(viewer,abandoned))Check(lookup.Targets.Length==1);
                clock.Advance();
                using var replacement=MobileLogin.Viewer(original);
                await using var resumed=await Connect(wrong,replacement);
                Check(resumed.Targets.Length==1 && replacement.Bound);
                log("PASS abandoned screen lookup no longer blocks a new token login");
            }
            sharing.Cancel();
            try{await task;}catch(OperationCanceledException){}
            using var check=new TcpListener(addr);
            check.Start(1);
            log("PASS mobile 2 formats, framed AVC, wrong token rejected after disconnect, normal and abrupt reconnect, port released");
        }
        finally
        {
            timeout.Cancel();
            try{await task;}catch(OperationCanceledException){}
        }
    }
}
