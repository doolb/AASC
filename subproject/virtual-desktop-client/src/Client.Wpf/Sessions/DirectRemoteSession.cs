using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Linq.Expressions;
using System.Runtime.InteropServices;
using System.Runtime.Loader;
using System.Security.Cryptography;
using System.Text.Json;
using VirtualDesktopClient.Media;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Sessions;

// 直连复用已核对版本的发现、AES和输入结构。会话内接收原码流，无外部进程或插件连接。
internal sealed class DirectRemoteSession : RemoteSession
{
    private readonly CancellationTokenSource stop=new();
    // 原厂流在首次读写才创建变换。连接方法返回时视频、音频和输入可能都尚未读写，
    // 必须让当前四路会话持有算法实例，等输入桥和原厂通道关闭后再释放。
    private readonly Aes aes=Aes.Create();
    private readonly OriginalTunnelOptions? tunnelOptions;
    private OriginalTunnelClient? tunnel;
    internal DirectQuality? Quality { get; private set; }
    internal VideoRate VideoRate { get; }=new();

    internal string SetStreamQuality(StreamTarget value)
    {
        lock (gate)
        {
            if (disposed!=0 || stop.IsCancellationRequested || Quality==null)
                throw new InvalidOperationException("请先连接视频");
            return Quality.Apply(value);
        }
    }

    internal long? ReceivedVideoBytes=>tunnel?.VideoPayloadBytes;
    internal string PublicHost=>tunnelOptions?.HostName??"";
    internal string DiagnosticTag=>PublicHost.Length==0?"":tunnelOptions!.TargetTag;
    internal void TraceStage(string stage)
    {
        string line=PublicHost.Length==0?stage:$"{tunnelOptions!.TargetTag} {stage}";
        VideoDiagnosticLog.Note(line);
        if(PublicHost.Length>0 && (stage.StartsWith("OriginalTunnelOptions") || stage.StartsWith("route.open") || stage.StartsWith("ICE ")))
            RelayDirectoryClient.Diagnostic(line);
    }
    internal bool Switchable=>tunnelOptions is { ReverseRelay:true, CanSwitchTurn:true }&&tunnel!=null&&!stop.IsCancellationRequested;
    internal bool ViaTurn=>tunnel?.Relayed==true;
    internal string TunnelPath=>tunnel?.PathLabel??"";
    internal long? TunnelRttMs=>tunnel?.TunnelRttMs;
    /// <summary>公网聚合网关是否支持受控 Plugin DataChannel，且具备 Relay 目录上下文申请短期插件凭证。</summary>
    internal bool TunnelPluginAvailable=>tunnel?.PluginChannelSupported==true&&tunnelOptions?.Relay!=null&&!stop.IsCancellationRequested;
    internal int TunnelPluginPort=>tunnel?.PluginPort??0;
    /// <summary>公网聚合隧道是否支持受控端口转发（TCP/UDP）且转发管理器已就绪。</summary>
    internal bool PortForwardAvailable=>tunnel?.PortForwardSupported==true&&tunnel?.PortForward!=null&&!stop.IsCancellationRequested;
    internal PortForwardManager? PortForward=>tunnel?.PortForward;
    internal Task<string> RequestPluginGrantAsync(string challenge,CancellationToken cancel)
    {
        if(tunnelOptions?.Relay==null)throw new InvalidOperationException("当前连接未启用 Relay 公网授权");
        return RelayDirectoryClient.GrantPluginAsync(tunnelOptions.Relay,tunnelOptions.RelayFingerprint,tunnelOptions.Certificate,tunnelOptions.HostId,challenge,cancel);
    }
    private string activeTunnelAccount="";
    internal TunnelReconnect Reconnect()=>Switchable?new(tunnelOptions!,activeTunnelAccount,!ViaTurn):throw new InvalidOperationException("反向聚合已结束");
    private readonly List<IDisposable> channels=[];
    private readonly List<(object Target,EventInfo Event,Delegate Handler)> subscriptions=[];
    private readonly object gate=new();
    private InputBridge? input;
    private (int X,int Y,int W,int H)? inputBounds;
    private object? video,messaging,streamerSettings;
    private Assembly? net;
    public bool CanSwitchMonitor
    {
        get
        {
            object? s=Volatile.Read(ref streamerSettings);
            if(s==null||Volatile.Read(ref disposed)!=0)return false;
            try{return s.GetType().GetProperty("CanSwitchMonitor")?.GetValue(s) is true;}
            catch(Exception){return false;}
        }
    }
    /// <summary>向原协议控制通道发送 MessageType.SwitchMonitor（兼容 Windows 多屏与 Linux 多屏/多 DISPLAY 轮切）。</summary>
    public bool SwitchMonitor()
    {
        if(net==null||messaging==null||Volatile.Read(ref disposed)!=0)return false;
        try
        {
            var type=net.GetType("VirtualDesktop.Net.MessageType")!;
            var message=net.GetType("VirtualDesktop.Net.NetMessage")!;
            var packet=message.GetMethod("CreateOutgoing",new[]{type})!.Invoke(null,new[]{Enum.Parse(type,"SwitchMonitor")})!;
            message.GetMethod("SendTo")!.Invoke(packet,new[]{messaging});
            RequestKeyframe("switch-monitor");
            return true;
        }
        catch(Exception){return false;}
    }
    private Task? monitor,connection,measureTask;
    private int disposed,width,height;
    private long bytes,framePackets,slicePackets,idrPackets,audioPackets;
    private readonly Queue<(byte[] Data,string Field)> pendingVideo=[];
    internal Func<long>? PresentedCount;
    internal VideoDiagnostic SnapshotVideo(long decoded,long presented)
    {
        lock(gate)return new(tunnel?.VideoPayloadBytes,ViaTurn,tunnel?.TunnelRttMs,
            Volatile.Read(ref width),Volatile.Read(ref height),framePackets,slicePackets,idrPackets,decoded,presented);
    }
    private readonly VideoArrivalClock arrivalClock=new();
    public object VideoDiagnostics { get { lock(gate) return new{framePackets,slicePackets,elapsedSeconds=arrivalClock.ElapsedSeconds,clock="local-monotonic-arrival"}; } }
    private float pointerX,pointerY;
    private bool absolute=true,left,right,middle;
    private static readonly SemaphoreSlim discoveryGate=new(1,1);
    public DirectRemoteSession(OriginalTunnelOptions? tunnelOptions=null){this.tunnelOptions=tunnelOptions;}
    public override bool Direct=>true;
    public override long BytesReceived=>Interlocked.Read(ref bytes);
    public override JsonElement Capabilities=>JsonSerializer.SerializeToElement(new{type="session.ready",video=true,audio=true,input=true,telemetry=false,power=false});
    [DllImport("user32.dll")] private static extern uint MapVirtualKey(uint key,uint mode);

    private static Assembly LoadProtocol()
    {
        string folder=Path.Combine(AppContext.BaseDirectory,"assemblies");
        string manifestPath=Path.Combine(folder,"protocol-manifest.json");
        if(!File.Exists(manifestPath))throw new FileNotFoundException("缺少原协议程序集，请使用包含 assemblies 的完整发行包");
        using var manifest=JsonDocument.Parse(File.ReadAllText(manifestPath));
        // 原协议运行时需要完整的厂商程序集集合；清单缺少任一项时必须在连接前明确失败。
        foreach(string required in new[]{"VirtualDesktop.Net.dll","VirtualDesktop.Core.dll","VirtualDesktop.Interfaces.dll","VirtualDesktop.Mobile.Shared.dll","Xenko.VR.dll"})
            if(!manifest.RootElement.TryGetProperty(required,out _))throw new InvalidDataException("原协议发行包缺少依赖："+required+"，请更新完整客户端");
        foreach(var file in manifest.RootElement.EnumerateObject()) {
            if(Path.GetFileName(file.Name)!=file.Name)throw new InvalidDataException("协议文件清单路径无效");
            string path=Path.Combine(folder,file.Name);
            if(!File.Exists(path)||Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(path))).ToLowerInvariant()!=file.Value.GetString())throw new InvalidDataException("原协议依赖校验失败："+file.Name);
        }
        // 默认上下文优先复用 Windows/.NET 自带程序集；只从限定目录补充厂商依赖。
        foreach(string path in Directory.GetFiles(folder,"*.dll")) {
            var name=AssemblyName.GetAssemblyName(path);
            if(!AssemblyLoadContext.Default.Assemblies.Any(a=>a.GetName().Name==name.Name))AssemblyLoadContext.Default.LoadFromAssemblyPath(path);
        }
        // 原厂帧校验依赖此库，提前解析，避免计时器第一次发送才发现缺失。
        _=typeof(System.IO.Hashing.XxHash64).Assembly;
        return Assembly.Load("VirtualDesktop.Net");
    }

    private void Listen(object target,string name,Action<object> callback)
    {
        var info=target.GetType().GetEvent(name)!;
        var parameters=info.EventHandlerType!.GetMethod("Invoke")!.GetParameters().Select(p=>Expression.Parameter(p.ParameterType)).ToArray();
        Action<object> safe=value=>{try{if(!stop.IsCancellationRequested)callback(value);}catch(Exception e){if(!stop.IsCancellationRequested)Failed?.Invoke(e.GetBaseException());}};
        var handler=Expression.Lambda(info.EventHandlerType,Expression.Invoke(Expression.Constant(safe),Expression.Convert(parameters[1],typeof(object))),parameters).Compile();
        info.AddEventHandler(target,handler);subscriptions.Add((target,info,handler));
    }

    public override Task ConnectAsync(string address,int port,string credential,bool startVideo=false) => connection=ConnectCoreAsync(address,credential);

    // 只在设备卡片存在可用公网备选时缩短首次发现，独立手动连接和隧道保留原超时。
    internal bool PreferLocal { get; init; }

    private async Task ConnectCoreAsync(string address,string credential)
    {
        net=LoadProtocol();LocalPeer.Validate(net);
        var interfaces=Assembly.Load("VirtualDesktop.Interfaces");var shared=Assembly.Load("VirtualDesktop.Mobile.Shared");
        var platform=Enum.Parse(interfaces.GetType("VirtualDesktop.Interfaces.Platform")!,"OculusQuest");
        string effectiveAccount=(credential??"").Trim();
        IPAddress ip=IPAddress.Parse(address);object? computer;
        if(tunnelOptions!=null){
            Status?.Invoke("正在认证原协议 UDP 聚合网关…");
            tunnel=await OriginalTunnelClient.ConnectAsync(tunnelOptions with {
                Progress=value=>Status?.Invoke(value),
                Diagnostic=TraceStage
            },error=>{if(!stop.IsCancellationRequested){TraceStage($"隧道失败 · {error.GetType().Name}");Failed?.Invoke(error);}},stop.Token);
            if(effectiveAccount.Length==0 && !string.IsNullOrWhiteSpace(tunnel.ResolvedAccount))
                effectiveAccount=tunnel.ResolvedAccount.Trim();
            if(tunnelOptions.ReverseRelay && effectiveAccount.Length>0)activeTunnelAccount=effectiveAccount;
            ip=IPAddress.Loopback;
        }
        if(effectiveAccount.Length==0)
            throw new InvalidOperationException("未填写原厂账号，且宿主未配置自动下发；请在宿主 remote-gamepad.json 配置 account 或手动填写");
        var token=Activator.CreateInstance(interfaces.GetType("VirtualDesktop.Interfaces.PlatformAccessToken")!,platform,effectiveAccount)!;
        Status?.Invoke("正在通过原协议查找 Streamer…");
        // 原厂发现工具使用静态 RSA/token 字段，进程内串行创建发现请求。
        await discoveryGate.WaitAsync(stop.Token);
        try{computer=PreferLocal && tunnel == null ? await LocalDiscovery.FindPreferredAsync(net,ip,token,stop.Token)
                : await LocalDiscovery.FindAsync(net,ip,token,tunnel?.DiscoveryPort??38850,stop.Token);}
        catch(SocketException e){throw new IOException(tunnel==null?"原协议发现被目标拒绝，请确认 Streamer 已启动且允许 UDP 38850":"UDP 聚合中的原协议发现失败，请检查网关及宿主发现服务",e);}
        finally{discoveryGate.Release();}
        if(computer==null)throw new IOException(tunnel==null?"未发现 Streamer，请检查 IP、账户及 UDP 38850":"UDP 聚合已连接但未发现 Streamer，请检查宿主原协议服务及账户");
        object Get(string name)=>computer.GetType().GetProperty(name)!.GetValue(computer)!;
        if(PublicHost.Length>0)
        {
            // 展示名可由用户重命名，名称比较只作诊断，信任依据始终为设备 ID 和网关指纹。
            bool match=string.Equals(Get("Name") as string,PublicHost,StringComparison.OrdinalIgnoreCase);
            TraceStage($"原协议发现 · 名称匹配={match} · 休眠={Get("IsSleeping") is true}");
        }
        aes.Key=(byte[])Get("Key");aes.IV=(byte[])Get("IV");aes.Padding=PaddingMode.None;
        object New(string name) {var c=(IDisposable)Activator.CreateInstance(net.GetType("VirtualDesktop.Net."+name)!,new IPEndPoint(IPAddress.IPv6Any,0))!;channels.Add(c);return c;}
        messaging=New("NetMessagingClient");video=New("NetVideoClient");var audio=New("NetAudioClient");var data=New("NetDataClient");
        object Settings(string name)
        {
            // throwOnError 保留缺少程序集的真实原因，避免被空引用掩盖。
            var type=shared.GetType("VirtualDesktop.Mobile."+name,throwOnError:true)!;
            var property=type.GetProperty("Default",BindingFlags.Public|BindingFlags.Static|BindingFlags.FlattenHierarchy)
                ?? throw new MissingMemberException(type.FullName,"Default");
            return property.GetValue(null) ?? throw new InvalidDataException("原协议设置初始化为空："+name);
        }
        var user=Settings("SharedUserSettings");var mobile=Settings("SharedMobileSettings");var streamer=Settings("SharedStreamerSettings");
        streamerSettings=streamer;
        try
        {
            if(streamer.GetType().GetEvent("CanSwitchMonitorChanged")!=null)
                Listen(streamer,"CanSwitchMonitorChanged",_=>Message?.Invoke(JsonSerializer.SerializeToElement(new{type="direct.monitor.state",canSwitchMonitor=CanSwitchMonitor})));
        }
        catch(Exception){}
        foreach(var pair in new[]{(user,"InitializeAsServer"),(mobile,"InitializeAsServer"),(streamer,"InitializeAsClient")})pair.Item1.GetType().GetMethod(pair.Item2)!.Invoke(pair.Item1,new[]{messaging});
        var hmd=mobile.GetType().GetProperty("HmdType")!;hmd.SetValue(mobile,Enum.Parse(hmd.PropertyType,"OculusQuest2"));
        mobile.GetType().GetProperty("UseAnnexB")!.SetValue(mobile,true);
        string qualityFolder=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"AASC","VDClient");
        DirectQuality quality=new(qualityFolder,tunnel?.Relayed,user,mobile);
        mobile.GetType().GetProperty("DesktopFramerate")!.SetValue(mobile,quality.Target.Fps);
        Listen(video,"FormatChanged",OnFormat);
        Listen(video,"FrameReceived",e=>{var metadata=e.GetType().GetField("Metadata")!.GetValue(e)!;var feedback=FrameFeedback.Read(metadata);Feedback?.Invoke(feedback.Left,feedback.Right);OnVideo(e,"Metadata");});
        Listen(video,"SliceReceived",e=>OnVideo(e,"Header"));Listen(audio,"SampleReceived",OnAudio);
        bool encrypted=(bool)Get("EncryptLocalTraffic");
        // 公网聚合且本机回环未开启原厂局部加密时，自动启用 Audio Opus 压缩与 Input 1 MiB 测速限流。
        if(tunnel!=null){
            tunnel.AudioNetworkBytes=n=>Interlocked.Add(ref bytes,n);
            if(!encrypted && tunnel.AudioOpusSupported)tunnel.EnableAudioOpus(true);
            if(!encrypted && tunnel.InputBitrateCapSupported)tunnel.EnableInputBitrateCap(true);
        }
        using var opening=CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
        async Task Open(object channel,int port,bool secure){
            try{await LocalPeer.ConnectAsync(channel,aes,ip,port,secure,opening.Token);}
            catch{opening.Cancel();throw;}
        }
        int msgPort=tunnel?.Port("Messaging")??38810,vidPort=tunnel?.Port("Video")??38830,audPort=tunnel?.Port("Audio")??38840,inpPort=tunnel?.Port("Input")??38820;
        TraceStage($"原协议端口映射 · Msg={msgPort} Video={vidPort} Audio={audPort} Input={inpPort} Disc={tunnel?.DiscoveryPort??38850} enc={encrypted}");
        var connections=Task.WhenAll(Open(messaging,msgPort,true),
            Open(video,vidPort,encrypted),Open(audio,audPort,encrypted),
            Open(data,inpPort,encrypted));
        var helloEndPoint=(IPEndPoint)Get("UdpEndPoint");
        using var udp=IPAddress.IsLoopback(helloEndPoint.Address)
            ?new UdpClient(new IPEndPoint(IPAddress.Loopback,0))
            :new UdpClient(helloEndPoint.AddressFamily);
        var hello=new byte[17];Array.Copy((byte[])Get("ConnectionID"),hello,16);hello[16]=Convert.ToByte(platform);
        // hello 只发送一次。失败或用户取消时不能遗留继续连接的重试任务。
        try{await udp.SendAsync(hello,helloEndPoint,opening.Token);}
        catch{opening.Cancel();try{await connections;}catch(Exception){}throw;}
        await connections;if(tunnel!=null)await tunnel.WaitForTcpAsync(stop.Token);stop.Token.ThrowIfCancellationRequested();
        // 后台调用原厂 TryMeasureBitrate 完整消费 38820 测速流，完成后再创建 InputBridge 写流（避免并发读写）；
        // 同时立即在独立的 Messaging(38810) 下发公网目标码率并启动音视频接收，避免慢速 TURN 等待超时。
        TraceStage($"Input 带宽测速开始 · cap={(tunnel!=null&&!encrypted&&tunnel.InputBitrateCapSupported?"1MiB":"host")}");
        var measureMethod=data.GetType().GetMethod("TryMeasureBitrate")!;
        measureTask=Task.Run(()=>{
            using var reg=stop.Token.Register(()=>{try{data.GetType().GetMethod("Disconnect")?.Invoke(data,null);}catch(Exception){}});
            try
            {
                object?[] args=[0];
                bool ok=(bool)measureMethod.Invoke(data,args)!;
                int bps=args[0] is int value?value:0;
                if(stop.IsCancellationRequested)return;
                TraceStage($"Input 带宽测速完成 · ok={ok} · bps={bps}");
                lock(gate)
                {
                    if(stop.IsCancellationRequested||Volatile.Read(ref disposed)!=0)return;
                    input=new InputBridge(data,net,shared,interfaces,s=>Failed?.Invoke(new IOException(s)));
                    if(inputBounds is { } b)input.SetBounds(b.X,b.Y,b.W,b.H);
                }
            }
            catch(Exception ex)
            {
                if(stop.IsCancellationRequested)return;
                var root=ex.GetBaseException();
                TraceStage($"Input 带宽测速失败 · {root.GetType().Name}");
                Failed?.Invoke(root);
            }
        });
        startReceiving=()=>{
            TraceStage($"StartReceiving · {tunnel?.PathLabel??"LAN"}");
            video.GetType().GetMethod("StartReceiving")!.Invoke(video,null);audio.GetType().GetMethod("StartReceiving")!.Invoke(audio,null);
            quality.Start();
            Quality=quality;
            RequestKeyframe("start");
        };
        // 与 Android 原协议路径保持一致：四路本地 TCP READY 后立即启动底层收包，
        // 使用原子取出避免后续 video.start 重复执行 StartReceiving。
        Interlocked.Exchange(ref startReceiving,null)?.Invoke();
        monitor=MonitorAsync();Status?.Invoke("原协议四通道已连接");TraceStage("原协议四通道已连接");
    }
    private Action? startReceiving;
    private async Task MonitorAsync()
    {
        int ticks=0;
        try{
            while(!stop.IsCancellationRequested){
                await Task.Delay(1000,stop.Token);
                if(video?.GetType().GetProperty("Status")!.GetValue(video)?.ToString()!="ConnectedToPeer")throw new IOException("原协议连接已断开");
                bool started=Volatile.Read(ref startReceiving)==null;
                if(VideoDiagnostic.Retry(started,PresentedCount?.Invoke()??0,started?++ticks:0))RequestKeyframe("retry");
            }
        }
        catch(OperationCanceledException){}
        catch(Exception e){if(!stop.IsCancellationRequested)Failed?.Invoke(e);}
    }
    private void RequestKeyframe(string reason="init")
    {
        if(net==null||messaging==null)return;
        var type=net.GetType("VirtualDesktop.Net.MessageType")!;var message=net.GetType("VirtualDesktop.Net.NetMessage")!;
        var packet=message.GetMethod("CreateOutgoing",new[]{type})!.Invoke(null,new[]{Enum.Parse(type,"ForceKeyFrame")})!;
        message.GetMethod("SendTo")!.Invoke(packet,new[]{messaging});
        TraceStage($"ForceKeyFrame 已发送 · {reason}");
    }
    private static int Dimension(object value,string name)=>Convert.ToInt32(value.GetType().GetField(name)?.GetValue(value)??value.GetType().GetProperty(name)?.GetValue(value)??0);
    private void OnFormat(object e)
    {
        var format=e.GetType().GetProperty("Format")!.GetValue(e)!;var type=format.GetType();
        string codec=type.GetField("Codec")!.GetValue(format)!.ToString()!;
        if(!codec.Contains("264",StringComparison.OrdinalIgnoreCase))throw new NotSupportedException("原生直连当前支持 H.264，宿主返回 "+codec);
        var size=type.GetField("FrameSize")!.GetValue(format)!;width=Dimension(size,"Width");height=Dimension(size,"Height");
        if(width<=0||height<=0||width>16384||height>16384)throw new InvalidDataException("原协议视频尺寸无效");
        TraceStage($"FormatChanged · {codec} {width}x{height}");
        var bounds=type.GetField("Bounds")!.GetValue(format)!;
        int bx=Dimension(bounds,"X"),by=Dimension(bounds,"Y"),bw=Dimension(bounds,"Width"),bh=Dimension(bounds,"Height");
        lock(gate){inputBounds=(bx,by,bw,bh);input?.SetBounds(bx,by,bw,bh);}
        Message?.Invoke(JsonSerializer.SerializeToElement(new{type="video.ready"}));
        Status?.Invoke($"原协议 H.264 {width}×{height}"+(tunnel==null?"":" · "+tunnel.PathLabel));
        // 收到新视频格式后立即补发一次关键帧，避免格式到达前被忽略的首帧导致黑屏。
        RequestKeyframe("format");
        lock(gate)
        {
            while(pendingVideo.Count>0)
            {
                var pending=pendingVideo.Dequeue();
                PublishVideo(pending.Data,pending.Field);
            }
        }
    }
    private void OnVideo(object e,string field)
    {
        var header=e.GetType().GetField(field)!.GetValue(e)!;int length=(int)header.GetType().GetField("DataSize")!.GetValue(header)!;
        if(length<=0||length>32*1024*1024)throw new InvalidDataException("原协议视频包长度无效");
        var data=new byte[length];((Stream)e.GetType().GetField("Stream")!.GetValue(e)!).ReadExactly(data);
        VideoRate.Add(length);
        Interlocked.Add(ref bytes,length);
        if(width<=0||height<=0)
        {
            lock(gate){if(pendingVideo.Count>=8)pendingVideo.Dequeue();pendingVideo.Enqueue((data,field));}
            TraceStage($"Video 样本先于格式 · {field} · {length} B");
            return;
        }
        PublishVideo(data,field);
    }
    private void PublishVideo(byte[] data,string field)
    {
        if(Volatile.Read(ref framePackets)+Volatile.Read(ref slicePackets)==0)TraceStage($"Video 首包 · {field} · {data.Length} B");
        bool idr=AnnexB.HasIdr(data);
        (long Time,long Duration) timing;
        lock(gate)
        {
            if(field=="Metadata") framePackets++;else slicePackets++;
            if(idr)idrPackets++;
            timing=arrivalClock.Next(System.Diagnostics.Stopwatch.GetTimestamp());
        }
        Sample?.Invoke(new EncodedVideoSample(data,timing.Time,timing.Duration,idr,width,height));
    }
    private void OnAudio(object e)
    {
        int length=(int)e.GetType().GetField("DataSize")!.GetValue(e)!;
        if(length<=0||length>1024*1024||length%4!=0)throw new InvalidDataException("原协议音频包长度无效");
        var data=new byte[length];Marshal.Copy((IntPtr)e.GetType().GetField("Data")!.GetValue(e)!,data,0,length);
        if(Interlocked.Increment(ref audioPackets)==1)TraceStage($"Audio 首包 · {length} B");
        if(tunnel==null)Interlocked.Add(ref bytes,length);
        Audio?.Invoke(data);
    }
    public override Task SendAsync(object message)
    {
        var m=JsonSerializer.SerializeToElement(message);string? type=m.GetProperty("type").GetString();
        switch(type) {
            case "video.start":
                var pendingStart=Interlocked.Exchange(ref startReceiving,null);
                if(pendingStart!=null)pendingStart();
                else if((PresentedCount?.Invoke()??0)==0)RequestKeyframe("video.start");
                break;
            case "input.release":
                InputBridge? rel;lock(gate)rel=input;
                rel?.ReleaseAll();left=right=middle=false;break;
            case "input.send":lock(gate){Input(m);}break;
            case "audio.start":case "audio.stop":break;
            default:throw new NotSupportedException("原协议直连不提供此插件操作");
        }
        return Task.CompletedTask;
    }
    private void Input(JsonElement m)
    {
        if(input==null)return;
        int Int(string key)=>m.TryGetProperty(key,out var v)?v.GetInt32():0;
        float Float(string key)=>m.TryGetProperty(key,out var v)?v.GetSingle():0;
        switch(m.GetProperty("kind").GetString()) {
            case "KeyDown":case "KeyUp":input.Key(ToExtendedScanCode(Int("code")),(m.GetProperty("kind").GetString()=="KeyDown"));break;
            case "MouseMove":pointerX=Float("x");pointerY=Float("y");absolute=true;input.Pointer(pointerX,pointerY,true,left,right,middle);break;
            case "MouseRelative":absolute=false;input.Mouse(Float("x"),Float("y"),left,right,middle);break;
            case "MouseDown":case "MouseUp":
                bool down=m.GetProperty("kind").GetString()=="MouseDown";
                switch(Int("code")){case 1:left=down;break;case 2:right=down;break;case 3:middle=down;break;case 4:case 5:input.MouseButton(Int("code"),down,true);return;default:return;}
                if(absolute)input.Pointer(pointerX,pointerY,true,left,right,middle);else input.Mouse(0,0,left,right,middle);break;
            case "Scroll":input.Mouse(0,0,left,right,middle,(int)Float("y"));break;
            case "Gamepad":input.Gamepad(unchecked((short)Int("buttons")),(short)Int("leftX"),(short)Int("leftY"),(short)Int("rightX"),(short)Int("rightY"),(byte)Int("leftTrigger"),(byte)Int("rightTrigger"));break;
        }
    }
    private static ushort ToExtendedScanCode(int code)
    {
        ushort scan=(ushort)MapVirtualKey((uint)code,4);
        if(scan==0||(scan&0xFF00)!=0)return scan;
        // Win32 MapVirtualKey(vk, 4) 对方向键与导航键未带 0xE000 前缀，补齐以防 NumLock 下误判为小键盘。
        bool extended=code is (>=0x21 and <=0x28) or 0x2D or 0x2E or (>=0x5B and <=0x5D) or 0x6F or 0xA3 or 0xA5;
        return extended?(ushort)(scan|0xE000):scan;
    }
    public override Task StopMediaAsync()=>DisposeAsync().AsTask();
    public override async ValueTask DisposeAsync()
    {
        if(Interlocked.Exchange(ref disposed,1)!=0)return;
        stop.Cancel();
        if(connection!=null)try{await connection;}catch(Exception){}
        if(measureTask!=null)try{await measureTask;}catch(Exception){}
        InputBridge? ownedInput;
        lock(gate){Quality=null;ownedInput=input;input=null;pendingVideo.Clear();}
        try
        {
            ownedInput?.Dispose();
            foreach (var entry in subscriptions) entry.Event.RemoveEventHandler(entry.Target,entry.Handler);
            subscriptions.Clear();
            await Task.Run(() => { foreach (IDisposable channel in channels) channel.Dispose(); channels.Clear(); });
        }
        finally { aes.Dispose(); }
        if(tunnel!=null)await tunnel.DisposeAsync();
        activeTunnelAccount="";tunnelOptions?.Certificate.Dispose();
        if(monitor!=null)await monitor;
    }
}
