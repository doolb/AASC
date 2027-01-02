using System.Net.Sockets;
using VirtualDesktopClient.Native;

if(args is ["adb-inspect",var endpoint,var channel])
{
    await AdbDeviceChecks.Inspect(endpoint,channel);
    return;
}
if(args is ["phone-cross"])
{
    var temporary=Directory.CreateTempSubdirectory("vd-cross-");
    try{await Phone.Cross(temporary.FullName);}
    finally{temporary.Delete(true);}
    return;
}
if(args is ["phone-lan"])
{
    var isolated=Directory.CreateTempSubdirectory("vd-lan-");
    try{await GatewayChecks.Test(isolated.FullName,true);}
    finally{isolated.Delete(true);}
    return;
}
if(args is ["pixels"]){PixelBenchmark.Run();return;}
if(args.Length>1 && args[0]=="gateway"){await Gateway.Run(args[1]);return;}
if(args.Length>0 && args[0]=="vnc")
{
    using var timeout=new CancellationTokenSource(TimeSpan.FromSeconds(args.Length==4 && args[3]=="benchmark"?600:40));
    using var client=new TcpClient{NoDelay=true};
    await using var gateway=Gateway.Enabled?await Gateway.Connect(timeout.Token):null;
    if(gateway==null)await client.ConnectAsync("127.0.0.1",int.Parse(args[1]),timeout.Token);
    else await gateway.OpenDesktopAsync(gateway.Targets.Single(x=>x.Protocol=="vnc"),timeout.Token);
    var surface=new PixelSurface();
    int frames=0;
    surface.Changed+=()=>{surface.Read((buf,w,h)=>{
        if(Interlocked.Increment(ref frames)<=6)Console.WriteLine($"frame {frames} {w}x{h} {buf[0]:X8}");
    });};
    using var rfb=new RfbClient(gateway?.Link.Desktop??client.GetStream(),surface,Console.WriteLine);
    var clipboard=rfb.Clipboard;
    if(args.Length<4 || args[3]!="benchmark")clipboard.Mode(true,true,true);
    clipboard.Received+=s=>Console.WriteLine("receive "+s.Length+" "+(s=="中文🌏𠮷\n第二行\t  "?"OK":"unexpected"));
    var loop=rfb.RunAsync(Environment.GetEnvironmentVariable("VD_TEST_RFB_NAME")??"localhost",
        Environment.GetEnvironmentVariable("VD_TEST_PASSWORD")??"",Enum.Parse<VncSecurity>(args[2]),timeout.Token,VncRouteScope.Loopback);
    if(args.Length==4 && args[3]=="reject")
    {
        try{await loop;throw new Exception("未拒绝证书");}
        catch(System.Security.Authentication.AuthenticationException)when(frames==0)
        {
            Console.WriteLine("PASS VNC certificate rejected");return;
        }
    }
    var input=Task.Run(async ()=>{
        while(await Console.In.ReadLineAsync(timeout.Token) is {} command)
        {
            if(command=="quit")return;
            if(command=="stats")Console.WriteLine($"stats {Volatile.Read(ref frames)} {rfb.Received}");
            if(command=="offer")clipboard.Offer("中文🌏𠮷\n第一行\t  ",true);
            if(command=="fetch")clipboard.Fetch();
            if(command=="ime")rfb.Text("中文𠮷");
            if(command=="key"){rfb.Key('a',30,true);rfb.Key('a',30,false);}
            if(command=="click"){rfb.Pointer(45,55,1,0);rfb.Pointer(45,55,0,0);}
        }
    });
    if(await Task.WhenAny(loop,input)==loop)await loop;
    await input;
    timeout.Cancel();
    try{await loop;}catch(Exception)when(timeout.IsCancellationRequested){}
    Console.WriteLine($"done {frames} frames continuous={rfb.Continuous}");
    return;
}
if(args.Length>0 && args[0]=="rdp")
{
    using var timeout=new CancellationTokenSource(TimeSpan.FromSeconds(75));
    bool tcp=int.TryParse(args[1],out int port);
    using var client=new Socket(tcp?AddressFamily.InterNetwork:AddressFamily.Unix,SocketType.Stream,ProtocolType.Unspecified);
    await using var gateway=Gateway.Enabled?await Gateway.Connect(timeout.Token):null;
    if(gateway==null)
    {
        if(tcp)await client.ConnectAsync(System.Net.IPAddress.Loopback,port,timeout.Token);
        else await client.ConnectAsync(new UnixDomainSocketEndPoint(args[1]),timeout.Token);
    }
    else await gateway.OpenDesktopAsync(gateway.Targets.Single(x=>x.Protocol=="rdp"),timeout.Token);
    var surface=new PixelSurface();
    var ready=new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
    int frames=0;
    surface.Changed+=()=>surface.Read((buf,w,h)=>{
        if(Interlocked.Increment(ref frames)<=6)Console.WriteLine($"frame {frames} {w}x{h} {buf[0]:X8}");
        if(w==800 && h==600)ready.TrySetResult();
    });
    using var rdp=new RdpClient(gateway?.Link.Desktop??new NetworkStream(client),surface,Console.WriteLine);
    var loop=rdp.RunAsync(new("localhost",3389,"vd-test","",Environment.GetEnvironmentVariable("VD_TEST_PASSWORD")??"",
        800,600,args[2],args[3]=="nla"),timeout.Token);
    try
    {
        if(await Task.WhenAny(loop,ready.Task)==loop)await loop;
        await ready.Task.WaitAsync(timeout.Token);
        rdp.Pointer(45,55,1,0);
        rdp.Pointer(45,55,0,0);
        rdp.Key('a',30,true);
        rdp.Key('a',30,false);
        await Task.Delay(600,timeout.Token);
        if(loop.IsCompleted)await loop;
        timeout.Cancel();
        try{await loop;}catch(OperationCanceledException){}
        Console.WriteLine($"done {frames} frames {rdp.Received} bytes");
    }
    catch(Exception ex)
    {
        Console.WriteLine($"failed {ex.Message} certificate={rdp.Fingerprint.Length}");
        Environment.ExitCode=1;
    }
    return;
}
await ProtocolChecks.Test();
await AdbRelayChecks.Test();
var scratch=Directory.CreateTempSubdirectory("vd-mobile-");
try
{
    await MobileChecks.Test(scratch.FullName,Console.WriteLine,CancellationToken.None);
    await GatewayChecks.Test(scratch.FullName);
}
finally{scratch.Delete(true);}
