using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.Json;
using Aasc.Streamer.Plugin.RemoteGamepad;
using Aasc.Streamer.Plugin.Sdk;
using VirtualDesktopClient.Shared;

internal static partial class OriginalGatewayInterop
{
    private const string NatStun="stun:10.254.0.1:3478";
    private static readonly Dictionary<string,int> Channels=new() {
        ["Messaging"]=38810,["Input"]=38820,["Video"]=38830,["Audio"]=38840
    };

    // 测试两端由不同进程运行，各自只有私网接口，必须经反向信令与实际协商的 ICE 端点通信。
    public static async Task RunNat(string role,string worker,string dir)
    {
        int seconds=int.Parse(File.ReadAllText(Path.Combine(dir,"duration")));
        if(seconds is <0 or >7200)throw new InvalidDataException();
        // 六轮各自的 20 秒启动上限外，给隔离宿主启动、回收和通道验收预留时间。
        using var timeout=new CancellationTokenSource(TimeSpan.FromSeconds(RetryMode(dir)!=null?150:75+seconds));
        string Pin(string name) {
            using var cert=X509CertificateLoader.LoadCertificateFromFile(Path.Combine(dir,name+".crt"));
            return Convert.ToHexString(SHA256.HashData(cert.RawData)).ToLowerInvariant();
        }
        HostId=Pin("host");
        bool useTurn=File.Exists(Path.Combine(dir,"turn-mode"));
        if(role=="--nat-host"){
            await RunNatHost(worker,dir,Pin("allowed"),Pin("server"),timeout.Token);
            return;
        }
        using var client=X509CertificateLoader.LoadPkcs12FromFile(Path.Combine(dir,"allowed.pfx"),"temporary-password",X509KeyStorageFlags.EphemeralKeySet);
        var stages=new System.Collections.Concurrent.ConcurrentQueue<string>();
        var options=new OriginalTunnelOptions(new Uri("wss://gateway.invalid:38961/original"),Pin("server"),client,
            new Uri("wss://10.254.0.1:38970/devices"),Pin("server"),HostId,NatStun,true){Diagnostic=value=>{stages.Enqueue(value);Console.WriteLine(value);},AllowTurn=true};
        string? retryMode=RetryMode(dir);
        using var retryCancel=CancellationTokenSource.CreateLinkedTokenSource(timeout.Token);
        if(retryMode!=null){
            // 恢复用例保持前五轮受限，取消用例在首轮释放后的等待中停止。
            options=options with{AllowTurn=false,RetryDirect=true,WindowsPublic=true,Progress=message=>{
                if(!message.StartsWith("直达未连通",StringComparison.Ordinal))return;
                if(retryMode=="restore"&&!message.Contains("（6/6）"))return;
                File.WriteAllText(Path.Combine(dir,"retry-ready"),"ok");
                if(retryMode=="cancel")retryCancel.Cancel();
            }};
            if(retryMode!="restore"){
                await CheckUnavailableAsync(options,retryMode,retryCancel.Token,timeout.Token);
                VerifyRetry(stages,retryMode);
                File.WriteAllText(Path.Combine(dir,"complete"),"ok");
                return;
            }
        }
        byte[] expired=JsonSerializer.SerializeToUtf8Bytes(new{
            type="turn.ready",url="turn:10.254.0.1:3479?transport=udp",username="1:expired",credential=new string('x',28),expiresAt=1
        });
        try {RelayTurnClient.Parse(expired);throw new InvalidOperationException("接收了过期中转凭证");}
        catch(IOException){Console.WriteLine("过期中转凭证拒绝通过");}
        if(File.Exists(Path.Combine(dir,"quota"))){
            try {
                await using var refused=await OriginalTunnelClient.ConnectAsync(options,_=>{},timeout.Token);
                throw new InvalidOperationException("超过配额后仍然连接成功");
            } catch(Exception error) when((error is TimeoutException or IOException)&&stages.Any(s=>s.StartsWith("直达超时"))){
                Console.WriteLine("中转连接因资源限制失败，待检查 TURN 错误号");
            }
            return;
        }
        if(File.Exists(Path.Combine(dir,"manual"))){
            // 手动切换时始终保留直达路由。先确保原路径可用，再强制中转并切回直达，不能依赖超时触发回退。
            async Task Verify(OriginalTunnelOptions config,bool relay){
                await using var probe=await OriginalTunnelClient.ConnectAsync(config,_=>{},timeout.Token);
                if(probe.Relayed!=relay||probe.SelectedRemote==null||stages.Any(s=>s.Contains("超时")))throw new IOException("手动路径与要求不符");
                using var sender=new UdpClient(new IPEndPoint(IPAddress.Loopback,0));
                byte[] payload=System.Security.Cryptography.RandomNumberGenerator.GetBytes(80);
                await sender.SendAsync(payload,new IPEndPoint(IPAddress.Loopback,probe.DiscoveryPort),timeout.Token);
                var reply=await sender.ReceiveAsync(timeout.Token);
                if(!payload.SequenceEqual(reply.Buffer))throw new IOException("手动选路后发现回声错误");
                Console.WriteLine("手动选路和发现回声通过 "+probe.PathLabel);
            }
            try{
                await using var invalid=await OriginalTunnelClient.ConnectAsync(options with{RequireTurn=true,AllowTurn=false},_=>{},timeout.Token);
                throw new IOException("未授权强制中转未拒绝");
            }catch(ArgumentException){}
            await Verify(options,false);
            await Task.Delay(950,timeout.Token);
            using var transfer=new TunnelReconnect(options,"test",true);
            var forced=transfer.Take();
            using var copy=forced.Certificate;
            try{transfer.Take();throw new IOException("连接参数被重复使用");}catch(InvalidOperationException){}
            await Verify(forced,true);
            await Task.Delay(950,timeout.Token);
            using var restored=new TunnelReconnect(forced,"test",false);
            options=restored.Take();
            if(options.RequireTurn||options.AllowTurn)throw new IOException("直达未关闭回退");
            useTurn=false;stages.Clear();
        }
        using var restoredCertificate=ReferenceEquals(options.Certificate,client)?null:options.Certificate;
        if(File.Exists(Path.Combine(dir,"switch"))){
            var lost=new TaskCompletionSource<Exception>(TaskCreationOptions.RunContinuationsAsynchronously);
            await using(var old=await OriginalTunnelClient.ConnectAsync(options,e=>lost.TrySetResult(e),timeout.Token)){
                if(!old.PathLabel.Contains("TURN 中转"))throw new IOException("切网前没有按预期中转");
                File.WriteAllText(Path.Combine(dir,"switch-ready"),"ok");
                await lost.Task.WaitAsync(TimeSpan.FromSeconds(12),timeout.Token);
            }
            await Task.Delay(650,timeout.Token);
            stages.Clear();useTurn=false;
            Console.WriteLine("旧路由已终止，开始重新协商");
        }
        using var lifetime=CancellationTokenSource.CreateLinkedTokenSource(timeout.Token);
        await using var tunnel=await OriginalTunnelClient.ConnectAsync(options,error=>{
            Console.Error.WriteLine("聚合连接中断："+error.GetType().Name);lifetime.Cancel();
        },lifetime.Token);
        if(retryMode!=null)VerifyRetry(stages,retryMode);
        var cancel=lifetime.Token;
        var remote=tunnel.SelectedRemote;
        if(remote==null||!tunnel.PathLabel.Contains(useTurn?"TURN 中转":"UDP 直达"))
            throw new IOException("实际 ICE 候选类型与所测路径不符");
        bool tcp=useTurn&&File.ReadAllText(Path.Combine(dir,"turn-mode")).Trim()=="tcp";
        bool hostFailed=File.Exists(Path.Combine(dir,"host-failed"));
        if(hostFailed){
            // 宿主必须先于本地计时器报错。最终一轮保持真实传输，仍然核对候选、回声和路由。
            string[] failures=stages.Where(s=>s.StartsWith("ICE host-failed · ")).ToArray();
            if(failures.Length!=(tcp?2:5)||!tcp&&failures.Where((s,i)=>!s.Contains($"round={i+1} · route=Direct ·")).Any()||!failures[0].Contains("round=1 · route=Direct ·")||
                tcp&&!failures[1].Contains("round=2 · route=Turn ·")||
                stages.Any(s=>s.StartsWith("ICE timeout · ")||s.StartsWith("ICE deadline · ")))
                throw new IOException("未按期收到指定轮次的宿主 ICE 失败");
            Console.WriteLine($"宿主先报告 ICE 失败 {failures.Length} 次，下一轮连接通过");
        }
        string result=hostFailed?"失败":"超时";
        if(useTurn!=stages.Any(s=>s.StartsWith("直达"+result))||tcp!=stages.Any(s=>s.StartsWith("UDP 中转"+result))||
            useTurn&&!tunnel.PathLabel.Contains(tcp?"(TCP)":"(UDP)"))throw new IOException("回退阶段错误");
        if(!useTurn&&!remote.Address.MapToIPv4().Equals(IPAddress.Parse("10.254.0.2")))
            throw new IOException("未选中宿主 NAT 的外侧地址");
        Console.WriteLine($"实测路径 {tunnel.PathLabel}，选中测试对端 {remote}");
        using var discovery=new UdpClient(new IPEndPoint(IPAddress.Loopback,0));
        foreach(var message in new[]{"nat-discovery","nat-hello"}){
            byte[] payload=Encoding.UTF8.GetBytes(message);
            await discovery.SendAsync(payload,new IPEndPoint(IPAddress.Loopback,tunnel.DiscoveryPort),cancel);
            var reply=await discovery.ReceiveAsync(cancel);
            if(!payload.SequenceEqual(reply.Buffer))throw new IOException("跨 NAT 原协议发现或 hello 返回内容错误");
        }
        bool permanent=File.Exists(Path.Combine(dir,"lost"));
        if(permanent||File.Exists(Path.Combine(dir,"recover"))){
            int[] open=Channels.Keys.Select(tunnel.Port).ToArray();
            using var remaining=CancellationTokenSource.CreateLinkedTokenSource(timeout.Token);
            remaining.CancelAfter(TimeSpan.FromSeconds(26));
            var gap=Stopwatch.StartNew();
            File.WriteAllText(Path.Combine(dir,"interrupt"),"ok");
            bool Changed(string name,string state)=>stages.Any(value=>value==name+" "+state);
            if(permanent){
                while(!cancel.IsCancellationRequested)await Task.Delay(60,remaining.Token);
                if(timeout.IsCancellationRequested||gap.Elapsed.TotalSeconds<13||
                    !Changed("ICE","disconnected")||
                    !Changed("ICE","failed")&&!Changed("宿主 ICE","failed"))throw new IOException("永久失联未等到最终 ICE 失败");
                foreach(int port in open){
                    using var probe=new TcpClient();
                    try{await probe.ConnectAsync(IPAddress.Loopback,port,remaining.Token);throw new IOException("中断后仍然接受本机新通道");}
                    catch(SocketException e)when(e.SocketErrorCode==SocketError.ConnectionRefused){}
                }
                Console.WriteLine($"持续隔断仅媒体 {gap.ElapsedMilliseconds}ms，最终失败及四路端口回收通过");
                File.WriteAllText(Path.Combine(dir,"complete"),"ok");return;
            }
            while(!File.Exists(Path.Combine(dir,"resumed"))||!Changed("ICE","disconnected")||
                !Changed("宿主 ICE","disconnected")||stages.Count(s=>s=="ICE connected")<2||
                stages.Count(s=>s=="宿主 ICE connected")<2){
                cancel.ThrowIfCancellationRequested();await Task.Delay(60,remaining.Token);
            }
            if(!open.SequenceEqual(Channels.Keys.Select(tunnel.Port)))throw new IOException("恢复改变了本机端口");
            Console.WriteLine($"仅媒体隔断 10500ms，双端原连接在 {gap.ElapsedMilliseconds}ms 内恢复");
        }
        // 同一连接上并行保持四路双向传输。分档发送，限定每路在途一个消息，避免压测器自身无限排队。
        var watch=Stopwatch.StartNew();
        using var proc=Process.GetCurrentProcess();
        var baseline=proc.TotalProcessorTime;
        long initial=proc.WorkingSet64;
        await Task.WhenAll(Channels.Keys.Select(async name=>{
            using var connection=new TcpClient{NoDelay=true};
            await connection.ConnectAsync(IPAddress.Loopback,tunnel.Port(name),cancel);
            var stream=connection.GetStream();
            var (size,period)=seconds==0?(32769,0):name switch {
                "Video"=>(32769,80),"Audio"=>(1920,40),"Input"=>(64,100),_=>(256,500)
            };
            long total=0;int count=0;double latency=0,worst=0;
            double next=60;
            byte[] data=new byte[size],reply=new byte[size];
            do {
                long start=Stopwatch.GetTimestamp();
                RandomNumberGenerator.Fill(data);
                using var deadline=CancellationTokenSource.CreateLinkedTokenSource(cancel);
                deadline.CancelAfter(12000);
                bool final=seconds==0||watch.Elapsed.TotalSeconds>=seconds;
                try{
                    await stream.WriteAsync(data,deadline.Token);
                    if(final)connection.Client.Shutdown(SocketShutdown.Send);
                    await stream.ReadExactlyAsync(reply,deadline.Token);
                    if(!reply.AsSpan().SequenceEqual(data))throw new IOException("回传数据错误");
                    if(final&&await stream.ReadAsync(new byte[1],deadline.Token)!=0)throw new IOException("没有收到 FIN");
                }catch(Exception error){throw new IOException($"{name} 在 {watch.Elapsed.TotalSeconds:F1} 秒时中断，已完成 {total} 字节",error);}
                double elapsed=Stopwatch.GetElapsedTime(start).TotalMilliseconds;
                count++;latency+=elapsed;worst=Math.Max(worst,elapsed);total+=size;
                if(final)break;
                if(name=="Video"&&watch.Elapsed.TotalSeconds>=next){
                    proc.Refresh();
                    Console.WriteLine($"已持续 {watch.Elapsed.TotalSeconds:F1}s · 视频 {total}B · 客户端 RSS {proc.WorkingSet64/1048576}MiB · CPU {(proc.TotalProcessorTime-baseline).TotalSeconds:F2}s");
                    next+=60;
                }
                await Task.Delay(Math.Max(1,period-(int)elapsed),cancel);
            }while(true);
            Console.WriteLine($"{name} 往返 {count} 次，单向 {total} 字节，平均 {latency/count:F1}ms，最大 {worst:F1}ms");
        }));
        proc.Refresh();
        Console.WriteLine($"持续 {watch.Elapsed.TotalSeconds:F1}s · 客户端 RSS 起始 {initial/1048576}MiB，结束 {proc.WorkingSet64/1048576}MiB · CPU {(proc.TotalProcessorTime-baseline).TotalSeconds:F2}s");
        File.WriteAllText(Path.Combine(dir,"complete"),"ok");
        Console.WriteLine("跨 NAT 发现、hello、四路 TCP 随机数据及半关闭通过");
    }

    private static string? RetryMode(string dir)
    {
        string file=Path.Combine(dir,"retry-mode");
        return File.Exists(file)?File.ReadAllText(file):null;
    }

    private static async Task CheckUnavailableAsync(OriginalTunnelOptions options,string mode,CancellationToken test,CancellationToken deadline)
    {
        try{
            await using var unexpected=await OriginalTunnelClient.ConnectAsync(options,_=>{},test);
            throw new IOException("受限网络意外连通");
        }catch(OperationCanceledException)when(mode=="cancel"&&test.IsCancellationRequested&&!deadline.IsCancellationRequested){
            Console.WriteLine("重试等待已取消");
        }catch(TimeoutException error)when(mode=="blocked"&&error.Message.Contains("（6/6）")&&!error.Message.Contains("允许回退 Relay 中转")){
            Console.WriteLine("持续受限时第六轮直达明确结束");
        }
    }

    private static void VerifyRetry(IEnumerable<string> stages,string mode)
    {
        int expected=mode=="cancel"?1:6;
        string[] attempts=stages.Where(value=>value.StartsWith("ICE start · ")).ToArray();
        if(stages.Count(value=>value=="OriginalTunnelOptions.HostId · route.open")!=expected||
           stages.Count(value=>value=="ICE direct retry")!=(mode=="cancel"?1:5)||attempts.Length!=expected||
           attempts.Any(value=>!value.Contains("route=Direct")||value.Contains("10.254."))||
           !stages.Contains("本地候选 srflx")||!stages.Contains("远端候选 srflx")||
           stages.Any(value=>value.Contains("中转")||value.Contains("AllowTurnFallback=True")))
            throw new IOException("直达重试次数、映射候选、脱敏或中转授权不符合预期");
        Console.WriteLine($"直达检查 {mode} 通过，反向配对 {expected} 次，未启用中转");
    }

    private static async Task RunNatHost(string worker,string dir,string allowed,string pin,CancellationToken cancel)
    {
        string data=Path.Combine(dir,"plugin");
        Directory.CreateDirectory(data);
        void Config(string name,object value)=>File.WriteAllText(Path.Combine(data,name+".json"),JsonSerializer.Serialize(value));
        Config("remote-gamepad",new{port=38960,browserMediaPath=worker});
        Config("remote-options",new{mediaUdpPort=38960,stunServer=NatStun});
        Config("original-gateway",new{
            enabled=true,listenAddress="10.1.0.2",port=38961,certificatePath=Path.Combine(dir,"server.pfx"),
            certificatePasswordFile=Path.Combine(dir,"password"),controllerFingerprints=allowed,pluginTokenFile=Path.Combine(dir,"token"),
            allowedOrigin=Origin,relayGrantPublicKeyFile=Path.Combine(dir,"grant.pub"),hostDeviceId=HostId
        });
        Config("original-relay",new{
            enabled=true,allowTurn=File.Exists(Path.Combine(dir,"turn-mode")),relayUrl="wss://10.254.0.1:38970/rendezvous/host",relayFingerprint=pin,
            certificatePath=Path.Combine(dir,"host.pfx"),certificatePasswordFile=Path.Combine(dir,"password")
        });
        using var udp=new UdpClient(new IPEndPoint(IPAddress.Loopback,38850));
        var plugin=new RemoteGamepadPlugin();
        plugin.Start(new PluginContext{Id="remote-gamepad",DataDirectory=data,HostMedia=new FakeHost()});
        try {
            while(true){
                using var status=new ClientWebSocket();status.Options.Proxy=null;
                await status.ConnectAsync(new Uri("ws://127.0.0.1:38960/session"),cancel);
                await Send(status,new{type="session.authenticate",protocol=2,token=Token},cancel);
                using var hello=await Receive(status,cancel);
                status.Abort();
                if(hello.RootElement.TryGetProperty("originalRelayConnected",out var state)&&state.GetBoolean())break;
                await Task.Delay(250,cancel);
            }
            File.WriteAllText(Path.Combine(dir,"ready"),"ok");
            // 未连通的两种负例不会发送发现包，等待控制端完成断言后按正常路径停止插件。
            if(RetryMode(dir) is "blocked" or "cancel"){
                while(!File.Exists(Path.Combine(dir,"complete")))await Task.Delay(100,cancel);
                return;
            }
            // 客户端发出 hello 后才开启 TCP 监听，验证按需 OPEN 的时序。
            int packets=File.Exists(Path.Combine(dir,"manual"))?4:2;
            for(int i=0;i<packets;i++){
                var packet=await udp.ReceiveAsync(cancel);
                await udp.SendAsync(packet.Buffer,packet.RemoteEndPoint,cancel);
            }
            if(File.Exists(Path.Combine(dir,"lost"))){
                while(!File.Exists(Path.Combine(dir,"complete")))await Task.Delay(100,cancel);
                return;
            }
            await Task.WhenAll(Channels.Values.Select(async port=>{
                using var server=new TcpListener(IPAddress.Loopback,port);
                server.Start(1);
                using var tcp=await server.AcceptTcpClientAsync(cancel);
                var stream=tcp.GetStream();
                await stream.CopyToAsync(stream,8192,cancel);
                tcp.Client.Shutdown(SocketShutdown.Send);
            }));
            while(!File.Exists(Path.Combine(dir,"complete")))await Task.Delay(100,cancel);
        } finally {plugin.Stop();}
    }
}
