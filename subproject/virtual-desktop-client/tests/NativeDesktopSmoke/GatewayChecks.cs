using System.Net;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Text;
using VirtualDesktopClient.Shared;
using VirtualDesktopClient.Native;
using static System.Buffers.Binary.BinaryPrimitives;

// 只用合成拓扑与内存中的伪帧。覆盖 TLS 客户端、本机网关、控制路由、助手分帧及撤销。
internal sealed class GatewayChecks
{
    private const string Snapshot="""
        34
        yes
        no
        --VD-DISPLAY--
        mDisplayId=0
        mLayerStack=0
        mHasContent=true
        mBaseDisplayInfo=DisplayInfo{"test", uniqueId "test-0", real 320 x 240, rotation 0, state ON}
        mDisplayId=2
        mLayerStack=2
        mHasContent=true
        mBaseDisplayInfo=DisplayInfo{"test", uniqueId "test-2", real 320 x 240, rotation 0, state ON}
        mDisplayId=4
        mLayerStack=4
        mHasContent=true
        mBaseDisplayInfo=DisplayInfo{"outside", uniqueId "test-4", real 320 x 240, type EXTERNAL, rotation 0, state ON}
        --VD-DEX--
        mDesktopDisplayId=2
        --VD-INPUT--
        mTopFocusedDisplayId=0
        """;
    private static void Check(bool ok,[System.Runtime.CompilerServices.CallerLineNumber]int line=0)
    {
        if(!ok)throw new InvalidOperationException("手机网关断言失败 "+line);
    }
    private int opens,closes,input;
    private async Task Agent(Stream stream,CancellationToken token)
    {
        async Task Packet(byte channel,byte[] bytes)
        {
            byte[] header=[channel,0,0];
            WriteUInt16BigEndian(header.AsSpan(1),(ushort)bytes.Length);
            await stream.WriteAsync(header,token);
            if(bytes.Length>0)await stream.WriteAsync(bytes,token);
        }
        while(true)
        {
            byte[] header=new byte[3];
            await stream.ReadExactlyAsync(header,token);
            byte[] body=new byte[ReadUInt16BigEndian(header.AsSpan(1))];
            await stream.ReadExactlyAsync(body,token);
            if(header[0]==4)
            {
                Check(body.Length is 14 or 32);
                Interlocked.Increment(ref input);
                continue;
            }
            Check(header[0]==0);
            int Field(int offset)=>ReadInt32BigEndian(body.AsSpan(1+4*offset));
            switch(body[0])
            {
                case 1:
                    await Packet(0,[1,0,..Encoding.UTF8.GetBytes(Snapshot)]);
                    break;
                case 2:
                    Check(body.Length==33 && Field(2) is 0 or 2);
                    bool preview=Field(0)==1;
                    Check(!preview || (Field(3)==0 && Field(4)==0 && Field(6)==15 && Field(7)==2000000));
                    opens++;
                    await Packet(0,[2,0]);
                    using(var bytes=new MemoryStream())
                    {
                        var frame=new MobileAvcWriter(bytes);
                        await frame.Format(320,240,token);
                        await frame.Packet(new byte[]{0,0,0,1,103},0,true,false,token);
                        await frame.Packet(new byte[]{0,0,0,1,101,(byte)Field(2)},111,false,true,token);
                        await Packet(preview?(byte)5:(byte)2,bytes.ToArray());
                    }
                    if(Field(3)==1)await Packet(3,[0x6f,0x70,0x75,0x73,0,0,0,0,0,0,0,0,0,0,0,2,45,98]);
                    break;
                case 3:
                    closes++;
                    await Packet(0,[3,0]);
                    break;
                case 8:await Packet(0,[8,0]);return;
                default:throw new InvalidOperationException();
            }
        }
    }
    internal static async Task Test(string root,bool isolatedLan=false)
    {
        if(isolatedLan)
        {
            // 不允许在真实网卡上监听。仅由 test-native-phone-lan.sh 创建两个本地私网地址。
            var adapters=System.Net.NetworkInformation.NetworkInterface.GetAllNetworkInterfaces();
            Check(OperatingSystem.IsLinux() && adapters.Length==1 &&
                adapters[0].NetworkInterfaceType==System.Net.NetworkInformation.NetworkInterfaceType.Loopback);
            var ips=adapters[0].GetIPProperties().UnicastAddresses.Select(a=>a.Address.ToString()).ToHashSet();
            Check(ips.Contains("192.168.226.10") && ips.Contains("192.168.226.11"));
        }
        string? window=isolatedLan?Environment.GetEnvironmentVariable("VD_TEST_PRIVATE_WINDOW"):null;
        if(!string.IsNullOrEmpty(window))
        {
            await new GatewayChecks().Case(root,true,true,window);
            return;
        }
        foreach(bool control in new[]{false,true})
            await new GatewayChecks().Case(root,control,isolatedLan);
    }
    private async Task Case(string root,bool control,bool isolatedLan,string? window=null)
    {
        bool longSwitch=control && Environment.GetEnvironmentVariable("VD_PHONE_LONG_SWITCH")=="1";
        bool endurance=control && Environment.GetEnvironmentVariable("VD_PHONE_ENDURANCE")=="1";
        using var limit=new CancellationTokenSource(TimeSpan.FromSeconds(window!=null?390:endurance?2200:longSwitch?270:70));
        var token=limit.Token;
        var profiles=new NativeProfiles(root);
        var viewer=new RelayAccountStore(Path.Combine(root,"lan-forward-identity"));
        using var identity=new RelayAccountStore(Path.Combine(root,"host")).EnsureCertificate().Certificate;
        string credential=window??"  private-"+Guid.NewGuid().ToString("N")+" 中  ";
        using var access=MobileLogin.Host(MobileLogin.Setting(credential));
        using var pin=MobileLogin.Viewer(credential);
        using var bridge=new TcpListener(IPAddress.Loopback,0);
        bridge.Start(1);
        using var local=new TcpClient{NoDelay=true};
        await local.ConnectAsync((IPEndPoint)bridge.LocalEndpoint,token);
        using var agent=await bridge.AcceptTcpClientAsync(token);
        agent.NoDelay=true;
        var helper=Agent(agent.GetStream(),token);
        var grant=new PhoneGrant(5555,true,control,false,control,control,control);
        await using var source=new PhoneAgentWire(grant,local.GetStream());
        var host=new PhoneGatewayHost(identity,access,grant,source,_=>{});
        var bind=isolatedLan?IPAddress.Parse("192.168.226.10"):IPAddress.Loopback;
        using var listener=new TcpListener(bind,0);
        listener.Start(2);
        var address=(IPEndPoint)listener.LocalEndpoint;
        using var sharing=CancellationTokenSource.CreateLinkedTokenSource(token);
        var serve=host.Run(listener,sharing.Token);
        if(endurance)
        {
            Console.WriteLine($"waiting 212s before first login {DateTimeOffset.Now:O}");
            await Task.Delay(TimeSpan.FromSeconds(212),token);
            Check(!serve.IsCompleted && opens==0);
        }
        // 双地址场景与 WPF 使用完全相同的接收端 TLS 和内存身份。回环场景保留系统 TLS 回归。
        Task<NativeGatewaySession> Connect(bool gateway=true)=>isolatedLan
            ?profiles.Open(new NativeProfile{Protocol="scrcpy",Route=gateway?NativeRoute.MobileGateway:NativeRoute.Mobile,
                Gateway=bind.ToString(),GatewayPort=address.Port,PhoneLogin=pin},_=>{},_=>{},token)
            :NativeGatewaySession.ConnectMobile(address,pin,viewer.EnsureCertificate().Certificate,_=>{},token,gateway);
        async Task Wait(Func<bool> ready,Task play)
        {
            while(!ready())
            {
                await await Task.WhenAny(Task.Delay(15,token),play,serve,helper);
                Check(!play.IsCompleted && !serve.IsCompleted && !helper.IsCompleted);
            }
        }
        try
        {
            if(window!=null)
            {
                // 由隔离 Wine/WPF 表单实际输入令牌并读取屏幕。只查询不会打开手机视频。
                Console.WriteLine("phone "+address.Port);
                if(await Console.In.ReadLineAsync(token)!="done")throw new IOException("WPF 已退出");
                Check(access.Bound && !host.Started && opens==0 && input==0);
                Console.WriteLine("PASS phone window authentication, no capture on lookup");
                return;
            }
            try
            {
                await using var denied=await Connect(false);
                throw new InvalidOperationException("只读线路不能连接手机网关");
            }
            catch(Exception e)when(e is IOException or InvalidDataException or SocketException or OperationCanceledException or AuthenticationException){}
            foreach(var test in new[]{"mode","quality","preview","audio","stale"})
            {
                if(serve.IsCompleted)await serve;
                await using var inspect=await Connect();
                using var client=new ScrcpyClient(inspect,inspect.Targets.Single(),_=>{});
                var listing=await client.InspectAsync(token);
                Check(listing.Screens!.Length==(control?2:1) && !listing.Screens.Any(s=>s.Role=="external"));
                var screen=listing.Screens[0];
                await inspect.Link.SendAsync(new("open",PhoneGrant.Id,"scrcpy",
                    Revision:test=="stale"?"old":listing.Revision,Screen:screen.Id,
                    Preview:test=="preview"?screen.Id:null,Mode:test=="mode"?"dex":"view",Audio:test=="audio",
                    MaxSize:test=="quality" || (control && test=="audio")?1000:1024,Fps:30,Bitrate:3000000),token);
                Check((await inspect.Link.ReadAsync(token)).Type=="error");
                Check(opens==0 && !host.Started);
            }
            NativeProfile? saved=null;
            if(isolatedLan)
            {
                var p=new NativeProfile{Protocol="scrcpy",Route=NativeRoute.MobileGateway,
                    Gateway=bind.ToString(),GatewayPort=address.Port,PhoneLogin=pin,Favorite=true};
                Check(profiles.Identity(p.Route)=="" && pin.Bound);
                var denied=new NativeProfiles(Path.Combine(root,"not-allowed"));
                try
                {
                    await denied.Targets(p,_=>{},token);
                    throw new InvalidOperationException("错误身份不应读到手机网关");
                }
                catch(Exception e)when(e is IOException or AuthenticationException or SocketException){}
                var (target,snapshot)=await profiles.DiscoverPhone(p,_=>{},token);
                Check(snapshot.Screens!.Length==(control?2:1));
                Check(target.Id==PhoneGrant.Id && target.Control==control && target.Preview==control);
                profiles.Save(p with{TargetId=target.Id,TargetName=target.Name});
                saved=new NativeProfiles(root).Load().Single(entry=>entry.Id==p.Id);
                string json=File.ReadAllText(Path.Combine(root,"native-desktops.json"));
                Check(!json.Contains("private-") && !json.Contains("PhoneLogin") && saved.PhoneLogin==null &&
                    saved.GatewayPin=="" && !json.Contains(Convert.ToHexString(MobileLogin.Setting(credential)),StringComparison.OrdinalIgnoreCase));
                try{saved.Validate();throw new InvalidOperationException("未重新输入令牌");}catch(ArgumentException){}
                saved=saved with{PhoneLogin=pin};
                saved.Validate();
                var listing=await profiles.Screens(saved,_=>{},token);
                Check(listing.Screens!.Length==(control?2:1) && opens==0 && !host.Started);
            }
            for(int i=0;i<=(control?1:0);i++)
            {
                await using var session=saved==null?await Connect():await profiles.Open(saved,_=>{},_=>{},token);
                using var client=new ScrcpyClient(session,saved?.Select(session)??session.Targets.Single(),_=>{});
                var list=await client.InspectAsync(token);
                bool driving=control && i==0;
                int got=0;
                client.Video+=frame=>{
                    Check(frame.Data[^1]==((frame.Preview?1-i:i)==0?0:2));
                    if(!frame.Preview)client.Presented(frame.Generation);
                };
                client.Audio+=payload=>{Check(payload.SequenceEqual(new byte[]{45,98}));Interlocked.Increment(ref got);};
                var play=client.RunAsync(NativeChoices.Phone(list.Screens![i],
                    control?list.Screens[1-i]:null,driving?"sdk":"view",control,0),token);
                await Wait(()=>client.Frames==1 && (!control || (client.PreviewFrames==1 && got==1)) &&
                    (!driving || client.Keyboard),play);
                Check(client.Enabled==driving);
                if(driving && (longSwitch || endurance))
                {
                    // 跨过首次等待的 3 分钟，期间维持正常授权检查，随后才进行输入和切屏。
                    int seconds=endurance?1810:185;
                    Console.WriteLine($"testing active session for {seconds}s {DateTimeOffset.Now:O}");
                    await Task.Delay(TimeSpan.FromSeconds(seconds),token);
                    Check(client.Enabled && !play.IsCompleted && !serve.IsCompleted);
                }
                client.Pointer(14,17,1,0);client.Key(29,true);
                if(driving)
                {
                    await Wait(()=>input==2,play);
                    client.RequestSwitch();
                }
                client.Dispose();
                try{await play;}catch(OperationCanceledException){}
                Check(client.ClosedByGateway);
                Check(input==(control?4:0) && opens==closes);
            }
            Check(!serve.IsCompleted);
            using(var again=MobileLogin.Viewer(credential))
            {
                await using var next=isolatedLan
                    ?await profiles.Open(new NativeProfile{Protocol="scrcpy",Route=NativeRoute.MobileGateway,
                        Gateway=bind.ToString(),GatewayPort=address.Port,PhoneLogin=again},_=>{},_=>{},token)
                    :await NativeGatewaySession.ConnectMobile(address,again,viewer.EnsureCertificate().Certificate,_=>{},token,true);
                using var client=new ScrcpyClient(next,next.Targets.Single(),_=>{});
                Check((await client.InspectAsync(token)).Screens!.Length==(control?2:1) && opens==closes);
                await next.Link.SendAsync(new("stop"),token);
            }
            sharing.Cancel();
            try{await serve.WaitAsync(token);}catch(OperationCanceledException)when(sharing.IsCancellationRequested){}
            await source.DisposeAsync();
            await helper.WaitAsync(token);
            Check(host.Started && opens==(control?4:1));
            if(endurance)Console.WriteLine($"PASS waited 212s, active 1810s, switched, released, logged in again {DateTimeOffset.Now:O}");
            else if(longSwitch)Console.WriteLine("PASS switched after 185 seconds");
            Console.WriteLine(control?"PASS phone gateway AVC x2/Opus, SDK, forced releases and switch":
                "PASS phone gateway read-only, role/quality filters and protocol separation");
        }
        finally{limit.Cancel();}
    }
}
