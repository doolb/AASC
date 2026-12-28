using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Aasc.Streamer.Plugin.Sdk;
using VirtualDesktopClient.Shared;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    /// <summary>插件内置端口服务；无外部服务端进程，所有采集与注入均通过宿主能力代理。</summary>
    public sealed partial class RemoteGamepadPlugin : IStreamerPlugin, IPluginWebProvider
    {
        private readonly object gate = new object();
        private readonly object fileClipboardGate = new object();
        private readonly HashSet<WebSocket> connections = new HashSet<WebSocket>();
        private readonly HashSet<Task> workers = new HashSet<Task>();
        private HttpListener? listener;
        private bool reservedLoopback;
        private int managementPort;
        private HttpListener? tunnelPluginListener;
        private Task? tunnelPluginAccept;
        private int tunnelPluginPort;
        internal int TunnelPluginPort => tunnelPluginPort;
        private OriginalGatewayService? originalGateway;
        private string? originalGatewayError;
        private OriginalReverseService? originalRelay;
        private string? originalRelayError;
        private CancellationTokenSource? stop;
        private Task? accept;
        private IHostMediaServices? host;
        private string? dataDirectory;
        private RemoteConfig config = new RemoteConfig();
        private OptionStore? options;
        private SleepCoordinator? power;
        private readonly Dictionary<WebSocket,RemoteAccess> accessBySocket=new Dictionary<WebSocket,RemoteAccess>();
        private readonly HashSet<WebSocket> modernPeers=new HashSet<WebSocket>();
        private readonly HashSet<WebSocket> telemetryPeers=new HashSet<WebSocket>();
        private readonly Dictionary<WebSocket, SemaphoreSlim> authenticated = new Dictionary<WebSocket, SemaphoreSlim>();
        private readonly SemaphoreSlim configGate = new SemaphoreSlim(1,1);
        private readonly SemaphoreSlim telemetryGate = new SemaphoreSlim(1,1);
        private readonly SemaphoreSlim snapshotGate = new SemaphoreSlim(1, 1);
        private WorkerProcess? telemetry;
        private Task? telemetryOutput;
        private DirectScreenCapture? screenCapture;
        private VirtualMonitorControl? monitors;
        private readonly HashSet<WebSocket> monitorPeers = new HashSet<WebSocket>();
        private readonly Dictionary<WebSocket, IHostClipboardSession> clipboardPeers = new Dictionary<WebSocket, IHostClipboardSession>();
        private readonly Dictionary<WebSocket, ClipboardFileSession> clipboardFileSessions = new Dictionary<WebSocket, ClipboardFileSession>();
        private Task? clipboardWatcher;
        private long lastClipboardSequence = -1;
        private long lastFileClipboardSequence = -1;

        public void Start(PluginContext context)
        {
            if (listener != null) throw new InvalidOperationException("插件已启动");
            host = context.HostMedia ?? throw new InvalidOperationException("宿主未提供媒体接口");
            dataDirectory = context.DataDirectory;
            HostMediaCapabilities capabilities = host.GetCapabilities();
            if (!capabilities.Audio && !capabilities.Input && capabilities.UnavailableReason != "native_session_active") throw new InvalidOperationException("需要安装媒体桥接补丁");
            config = new RemoteConfig();
            options = new OptionStore(context.DataDirectory);
            mediaTurn=new MediaTurnAuthority(context.DataDirectory);
            shortcuts=new ShortcutCatalog(context.DataDirectory,TestShortcut);
            power = new SleepCoordinator(async () => { if(host!.GetCapabilities().UnavailableReason=="native_session_active")return; try { await PowerControl.SleepAsync().ConfigureAwait(false); } catch(Exception ex) { File.WriteAllText(Path.Combine(dataDirectory!, "last-power-error.log"),ex.GetType().Name); } });
            power.Configure(options.Read().AutoSleep);
            (host as IHostNativeEncoderSettings)?.SetNativeComputeEnabled(options.Read().NativeComputeEnabled);
            try { (host as IHostPointerModeSettings)?.SetTouchInputEnabled(options.Read().AbsolutePointerMode == "touch"); } catch (Exception) { }
            string path = Path.Combine(context.DataDirectory, "remote-gamepad.json");
            if (File.Exists(path)) using (var reader=new StreamReader(path,Encoding.UTF8,true)) using (var stream=new MemoryStream(Encoding.UTF8.GetBytes(reader.ReadToEnd()))) config=(RemoteConfig)new DataContractJsonSerializer(typeof(RemoteConfig)).ReadObject(stream)!;
            // 完整插件包以 Host 传入的版本目录为准；用户数据仍保留端口、账号和业务配置。
            if(!string.IsNullOrEmpty(context.PackageDirectory))
            {
                config.CorePath=Path.Combine(context.PackageDirectory,"core","Client.Core.exe");
                config.BrowserMediaPath=Path.Combine(context.PackageDirectory,"browser","BrowserMedia.exe");
                config.FeaturesPath=Path.Combine(context.PackageDirectory,"features","PluginFeatures.exe");
                config.AssembliesDirectory=Path.Combine(context.PackageDirectory,"assemblies");
                // 能力按实际组件逐项声明；直接源不要求安装原厂协议或FFmpeg组件。
            }
            if (config.Port < 1024 || config.Port > 65535) throw new InvalidDataException("插件端口必须在 1024 至 65535");
            if (!IPAddress.TryParse(capabilities.ListenAddress, out IPAddress? address)) throw new InvalidDataException("插件要求宿主显式 IP 地址");
            if(!string.IsNullOrEmpty(context.PackageDirectory))PackageFirewall.Ensure(context.PackageVersion,config.BrowserMediaPath,address!.ToString());
            listener = new HttpListener();
            reservedLoopback = capabilities.UseReservedLoopbackPrefix;
            managementPort = capabilities.ManagementPort;
            if (reservedLoopback && capabilities.ListenAddress != "127.0.0.1")
                throw new InvalidDataException("保留 URL 只能用于回环");
            foreach (string prefix in ListenerAddress.HttpPrefixes(reservedLoopback ? "0.0.0.0" : capabilities.ListenAddress, config.Port))
                listener.Prefixes.Add(prefix);
            stop = new CancellationTokenSource();
            try {
                listener.Start(); screenCapture = new DirectScreenCapture();
                monitors = new VirtualMonitorControl(host as IHostVirtualMonitorServices,
                    () => options!.Read().VirtualMonitor ?? new VirtualMonitorOptions(),
                    state => BroadcastAsync(new RemoteReply { Type="monitor.current", Data=Json(state), Error=state.Error }, stop.Token));
                monitors.Start(); accept = Task.Run(AcceptAsync);
                StartTunnelPluginListener();
                originalGatewayError=null;
                try {originalGateway=OriginalGatewayService.Start(context.DataDirectory,config.BrowserMediaPath,config.Port);}
                catch(Exception){originalGatewayError="gateway_start_failed";}
                originalRelayError=null;
                try {originalRelay=OriginalReverseService.Start(context.DataDirectory,config.BrowserMediaPath,originalGateway);}
                catch(Exception){originalRelayError="reverse_start_failed";}
                StartRelayTray();
            }
            catch { StopRelayTray(); StopTunnelPluginListener(); monitors?.Dispose(); monitors = null; screenCapture?.Dispose(); screenCapture = null; listener.Close(); listener = null; stop.Dispose(); stop = null; throw; }
        }

        // 启动仅供原协议公网隧道 Plugin DataChannel 访问的专用本机回环监听，强制 Relay 短期签发鉴权，严禁回环免认证。
        private void StartTunnelPluginListener()
        {
            for (int attempt = 0; attempt < 8; attempt++)
            {
                int candidatePort;
                try
                {
                    var probe = new TcpListener(IPAddress.Loopback, 0);
                    probe.Start();
                    candidatePort = ((IPEndPoint)probe.LocalEndpoint).Port;
                    probe.Stop();
                }
                catch (Exception) { return; }
                if (candidatePort < 1024 || candidatePort > 65535 || candidatePort == config.Port) continue;
                var dedicated = new HttpListener();
                dedicated.Prefixes.Add("http://127.0.0.1:" + candidatePort + "/");
                try
                {
                    dedicated.Start();
                    tunnelPluginListener = dedicated;
                    tunnelPluginPort = candidatePort;
                    tunnelPluginAccept = Task.Run(AcceptTunnelPluginAsync);
                    return;
                }
                catch (Exception)
                {
                    try { dedicated.Close(); } catch (Exception) { }
                }
            }
        }

        private void StopTunnelPluginListener()
        {
            HttpListener? dedicated = tunnelPluginListener;
            tunnelPluginListener = null;
            tunnelPluginPort = 0;
            if (dedicated != null)
            {
                try { dedicated.Close(); } catch (Exception) { }
            }
            try { tunnelPluginAccept?.GetAwaiter().GetResult(); } catch (Exception) { }
            tunnelPluginAccept = null;
        }

        private async Task AcceptTunnelPluginAsync()
        {
            while (stop != null && !stop.IsCancellationRequested)
            {
                HttpListenerContext context;
                try { context = await tunnelPluginListener!.GetContextAsync().ConfigureAwait(false); }
                catch (Exception) { break; }
                lock (gate)
                {
                    workers.RemoveWhere(task => task.IsCompleted);
                    if (workers.Count >= 12) { context.Response.StatusCode = 503; context.Response.Close(); continue; }
                    workers.Add(Task.Run(() => HandleAsync(context, tunnelOnly: true)));
                }
            }
        }

        private async Task AcceptAsync()
        {
            while (!stop!.IsCancellationRequested)
            {
                HttpListenerContext context;
                try { context = await listener!.GetContextAsync().ConfigureAwait(false); }
                catch (Exception) when (stop.IsCancellationRequested) { break; }
                // 强通配是 HTTP.sys 保留项的注册形式。即使带有效令牌也不可经 LAN 在此入口升级。
                if (reservedLoopback && !LoopbackAccessPolicy.IsAllowed(context.Request, managementPort))
                {
                    context.Response.StatusCode = 403;
                    context.Response.Close();
                    continue;
                }
                lock (gate)
                {
                    workers.RemoveWhere(task => task.IsCompleted);
                    if (workers.Count >= 12) { context.Response.StatusCode = 503; context.Response.Close(); continue; }
                    // 独立处理认证和媒体，慢客户端不能阻塞整个监听器。
                    workers.Add(Task.Run(() => HandleAsync(context)));
                }
            }
        }

        private async Task HandleAsync(HttpListenerContext context, bool tunnelOnly = false)
        {
            string mediaAddress = string.Empty;
            WebSocket? socket = null;
            IHostMediaSession? session = null;
            Task? audio = null;
            CancellationTokenSource? audioCancel = null;
            Task? feedback = null;
            Task? accessWatch = null,assistanceWatch=null;
            AssistedPeer? participant=null;
            AnnotationRooms.Peer? annotator=null;
            SessionDisplay? display=null;
            SecurityPeer? security=null;
            FileTransferSession? files=null;
            ClipboardFileSession? clipboardFiles=null;
            bool counted = false;
            int protocol = 1;
            IMediaSource? video = null;
            string? tabletStream = null;
            WebRtcBridge? rtc = null;
            OriginalTunnelSession? original = null;
            Task? originalWatch = null;
            string? originalId = null;
            string? rtcRequestId=null;
            Task? mediaOperation=null;
            CancellationTokenSource? mediaCancel=null;
            InputTiming inputTiming = new InputTiming();
            using (SemaphoreSlim send = new SemaphoreSlim(1, 1))
            using (CancellationTokenSource cancel = CancellationTokenSource.CreateLinkedTokenSource(stop!.Token))
            {
                async Task StopOriginalAsync() {
                    var current=original;var watch=originalWatch;original=null;originalWatch=null;originalId=null;
                    current?.Dispose();
                    if(watch!=null)try{await watch.ConfigureAwait(false);}catch(Exception){}
                }
                async Task StopVideoAsync() {
                    mediaCancel?.Cancel();
                    rtc?.Dispose();
                    if(mediaOperation!=null)try{await mediaOperation.ConfigureAwait(false);}catch(Exception){}
                    tabletStream=null;video?.Dispose();video=null;rtc=null;rtcRequestId=null;mediaOperation=null;mediaCancel?.Dispose();mediaCancel=null;
                    inputTiming.Reset();
                }
                try
                {
                    if (!tunnelOnly && context.Request.HttpMethod == "GET" && context.Request.Url!.AbsolutePath == "/" && !context.Request.IsWebSocketRequest)
                    {
                        byte[] html = Encoding.UTF8.GetBytes(GetPage("/")!.Content);
                        context.Response.ContentType = "text/html; charset=utf-8";
                        context.Response.Headers["Cache-Control"] = "no-store";
                        context.Response.Headers["X-Frame-Options"] = "DENY";
                        context.Response.Headers["Content-Security-Policy"] = "frame-ancestors 'none'; base-uri 'none'";
                        context.Response.Headers["X-Content-Type-Options"] = "nosniff";
                        context.Response.ContentLength64 = html.Length;
                        await context.Response.OutputStream.WriteAsync(html, 0, html.Length, cancel.Token).ConfigureAwait(false);
                        return;
                    }
                    if (!context.Request.IsWebSocketRequest || context.Request.Url!.AbsolutePath != "/session" || !string.IsNullOrEmpty(context.Request.Url.Query))
                    { context.Response.StatusCode = 404; return; }
                    socket = (await context.AcceptWebSocketAsync(null).ConfigureAwait(false)).WebSocket;
                    lock (gate) connections.Add(socket);
                    RemoteRequest first;
                    using (CancellationTokenSource auth = CancellationTokenSource.CreateLinkedTokenSource(cancel.Token))
                    {
                        auth.CancelAfter(5000);
                        first = await ReceiveAsync(socket, auth.Token).ConfigureAwait(false);
                    }
                    // 专用隧道端口只接受 protocol=2 的 session.challenge -> relay.grant 认证，禁止手机邀请或任何免认证回退。
                    if (tunnelOnly)
                    {
                        if (first.Type != "session.challenge" || first.Protocol != 2)
                        {
                            await ReplyAsync(socket, send, new RemoteReply { Type = "session.error", Error = "unauthorized" }, cancel.Token).ConfigureAwait(false);
                            return;
                        }
                    }
                    // 手机方向使用专用一次性邀请，绝不复用常规输入、账号或回环免认证分支。
                    else if(first.Type=="mobile.join"){
                        await MobileJoinAsync(first,socket,send,cancel.Token).ConfigureAwait(false);
                        return;
                    }
                    string? relayChallenge=null;
                    if(first.Type=="session.challenge"&&first.Protocol==2){
                        relayChallenge=RelayPluginGrant.NewChallenge();
                        await ReplyAsync(socket,send,new RemoteReply{Type="session.challenge.ready",Protocol=2,Data=relayChallenge},cancel.Token).ConfigureAwait(false);
                        using(CancellationTokenSource auth=CancellationTokenSource.CreateLinkedTokenSource(cancel.Token))
                        {
                            auth.CancelAfter(5000);
                            first=await ReceiveAsync(socket,auth.Token).ConfigureAwait(false);
                        }
                    }
                    bool bearerAuthenticated=!tunnelOnly&&relayChallenge==null&&first.Kind!="relay.grant"&&first.Type=="session.authenticate"&&first.Token!=null&&host!.Authenticate("Bearer "+first.Token);
                    bool localAllowed=!tunnelOnly&&LoopbackAccessPolicy.IsAllowed(context.Request, host!.GetCapabilities().ManagementPort);
                    RemoteAccess? access=RemoteAccessPolicy.Authenticate(dataDirectory!,first,localAllowed,bearerAuthenticated,
                        token=>!tunnelOnly&&(host as IHostAccountAuthentication)?.AuthenticateAccount(token)==true,relayChallenge,requireRelayGrant:tunnelOnly);
                    first.Token=null;
                    if(access==null){await ReplyAsync(socket,send,new RemoteReply{Type="session.error",Error="unauthorized"},cancel.Token).ConfigureAwait(false);return;}
                    accessWatch=access.WatchAsync(dataDirectory!,socket,cancel);
                    participant=new AssistedPeer(access,first.Protocol==2&&localAllowed&&bearerAuthenticated,()=>{
                        try{cancel.Cancel();}finally{socket.Abort();}
                    });
                    string? denied=await JoinAsync(participant,access,socket,send,cancel.Token).ConfigureAwait(false);
                    if(denied!=null){
                        await ReplyAsync(socket,send,new RemoteReply{Type="session.error",Error=denied},cancel.Token).ConfigureAwait(false);
                        return;
                    }
                    if(participant.Host||participant.Assisted)assistanceWatch=assistance.WatchAsync(cancel.Token);
                    protocol = first.Protocol == 2 ? 2 : 1;
                    if(protocol==2)security=workstation.Open(access,()=>stop?.IsCancellationRequested==false&&
                        assistance.Authorizes(participant)&&access.Current(dataDirectory!));
                    if(protocol==2&&access.Delegated("display"))display=new SessionDisplay();
                    if(protocol==2&&access.HasAnnotations)annotator=AnnotationPeer(socket,send,access,participant,cancel.Token);
                    var turnLease=protocol==2?mediaTurn?.Open(access):null;
                    if(access.Delegated("files.read")||access.Delegated("files.write"))files=new FileTransferSession(dataDirectory!,access);
                    if(access.Has("clipboard")&&(access.Has("files.read")||access.Has("files.write")))clipboardFiles=new ClipboardFileSession(dataDirectory!,access);
                    bool canInput=access.Has("input"),canMedia=access.Has("media");
                    bool canConfigure=canMedia||access.Has("settings")||access.Has("display")||access.Has("power");
                    mediaAddress = ListenerAddress.MediaAddress(host!.GetCapabilities().ListenAddress, context.Request.LocalEndPoint?.Address);
                    bool originalAllowed=protocol==2 && localAllowed && bearerAuthenticated;
                    session = host!.OpenSession();
                    lock(gate) { this.authenticated.Add(socket, send);accessBySocket.Add(socket,access); if(clipboardFiles!=null)clipboardFileSessions.Add(socket,clipboardFiles); if(protocol==2&&canConfigure)modernPeers.Add(socket); }
                    power!.Connect(); counted=true;
                    HostMediaCapabilities capabilities = host.GetCapabilities();
                    await ReplyAsync(socket, send, new RemoteReply { Type = "session.ready", Protocol=protocol,
                        WorkstationLock=security?.MayLock==true,EndpointMute=security?.MayMute==true,
                        SessionDisplay=display!=null,Annotations=annotator!=null,MediaTurn=turnLease!=null,MediaTurnTcp=turnLease?.Tcp==true,
                        Shortcuts=access.HasShortcuts,AssistanceHost=participant.Host,Assisted=participant.Assisted,ControllerCount=protocol==2?assistance.Count:null,
                        FileRead=access.Delegated("files.read"),FileWrite=access.Delegated("files.write"),FileLimit=files==null?0:FileTransferSession.Limit,
                        Access=access.Profile?.Allow,AccessExpiresAt=access.Profile?.ExpiresAt??0,
                        Authentication=access.Profile!=null?null:(host as IHostAuthenticationSettings)?.GetAuthenticationState(),
                        WebRtc=canMedia&&File.Exists(config.BrowserMediaPath)&&VideoAvailable,
                        OriginalTunnel=originalAllowed && File.Exists(config.BrowserMediaPath),
                        OriginalTunnelPlugin=originalAllowed && File.Exists(config.BrowserMediaPath) && tunnelPluginPort>0,
                        OriginalTunnelForward=originalAllowed && File.Exists(config.BrowserMediaPath),
                        OriginalAccount=originalAllowed && !string.IsNullOrWhiteSpace(config.Account) ? config.Account.Trim() : null,
                        OriginalGatewayRunning=originalGateway?.Running==true,OriginalGatewayError=originalGatewayError??(originalGateway!=null && !originalGateway.Running?"gateway_stopped":null),
                        OriginalRelayRunning=originalRelay?.Running==true,OriginalRelayConnected=originalRelay?.Connected==true,OriginalRelayError=originalRelayError??(originalRelay!=null && !originalRelay.Running?"reverse_stopped":null),
                        Video=canMedia&&VideoAvailable,
                        Snapshot=canMedia&&DirectScreenCapture.IsSupported,
                        Captures=DirectScreenCapture.SupportedCaptures,
                        Telemetry=access.Has("telemetry")&&File.Exists(config.FeaturesPath),Power=access.Has("power")&&Environment.OSVersion.Platform==PlatformID.Win32NT,
                        Audio=canMedia&&capabilities.Audio,Input=canInput&&capabilities.Input,Gamepad=canInput&&capabilities.Gamepad,Rumble=canInput&&capabilities.Rumble,
                        Clipboard=access.Has("clipboard")&&capabilities.Clipboard, ClipboardImage=access.Has("clipboard")&&capabilities.ClipboardImage,
                        ClipboardFiles=ClipboardFileBridge.Supported&&clipboardFiles!=null,ClipboardFileLimit=ClipboardFileBridge.Supported&&clipboardFiles!=null?ClipboardFileBridge.MaxFileBytes:0,
                        TextInput=canInput&&capabilities.TextInput }, cancel.Token).ConfigureAwait(false);
                    if(protocol==2&&canConfigure) await ReplyAsync(socket,send,new RemoteReply { Type="config.current",Data=Json(options!.Read()) },cancel.Token).ConfigureAwait(false);
                    if(protocol==2 && canConfigure && host is IHostNativeEncoderSettings nativeSettings)
                        await ReplyAsync(socket,send,new RemoteReply {Type="config.current",Scope="video.nativeEncoder",Data=Json(nativeSettings.GetNativeEncoderState())},cancel.Token).ConfigureAwait(false);
                    if(access.HasShortcuts)await ShortcutsAsync(socket,send,access,participant,null,false,cancel.Token).ConfigureAwait(false);
                    if(protocol==2&&canInput) feedback = Task.Run(async () => {
                        while(!cancel.IsCancellationRequested) {
                            var motors = (session as IHostInputFeedbackSession)?.ReadInputFeedback();
                            if(motors != null) await ReplyAsync(socket,send,new RemoteReply { Type="input.feedback",Data=motors.LeftMotor.ToString(System.Globalization.CultureInfo.InvariantCulture)+","+motors.RightMotor.ToString(System.Globalization.CultureInfo.InvariantCulture) },cancel.Token).ConfigureAwait(false);
                            await Task.Delay(20,cancel.Token).ConfigureAwait(false);
                        }
                    });
                    while (!cancel.IsCancellationRequested && socket.State == WebSocketState.Open)
                    {
                        RemoteRequest request;
                        using (CancellationTokenSource idle = CancellationTokenSource.CreateLinkedTokenSource(cancel.Token))
                        { idle.CancelAfter(15000); request = await ReceiveAsync(socket, idle.Token).ConfigureAwait(false); }
                        if(participant.Closing||cancel.IsCancellationRequested)break;
                        if(!access.Allows(request)){
                            await ReplyAsync(socket,send,new RemoteReply{Type="operation.error",Id=request.Id,Error="access_denied"},cancel.Token).ConfigureAwait(false);
                            continue;
                        }
                        if(request.Type=="input.touch"){
                            string? error=HandleTablet(session,video,tabletStream,access,participant,request);
                            if(error!=null||request.Kind!="frame"){
                                await ReplyAsync(socket,send,new RemoteReply{Type=error==null?"input.accepted":"operation.error",
                                    Id=request.Id,Error=error},cancel.Token).ConfigureAwait(false);
                            }
                            continue;
                        }
                        if(request.Type?.StartsWith("shortcut.",StringComparison.Ordinal)==true||request.Type=="config.set"&&request.Scope=="access.shortcuts"){
                            bool busy=video?.Active==true||mediaOperation is {IsCompleted:false}||original!=null||rtc!=null;
                            await ShortcutsAsync(socket,send,access,participant,request,busy,cancel.Token).ConfigureAwait(false);
                            continue;
                        }
                        if(request.Type?.StartsWith("annotation.",StringComparison.Ordinal)==true){
                            var reply=annotator==null?new RemoteReply{Type="operation.error",Id=request.Id,Error="access_denied"}:
                                await annotations.ExecuteAsync(annotator,request).ConfigureAwait(false);
                            if(reply!=null)await ReplyAsync(socket,send,reply,cancel.Token).ConfigureAwait(false);
                            continue;
                        }
                        if(request.Type?.StartsWith("mobile.",StringComparison.Ordinal)==true){
                            await MobileCommandAsync(participant,socket,send,request,cancel.Token).ConfigureAwait(false);
                            continue;
                        }
                        if(request.Type?.StartsWith("assist.",StringComparison.Ordinal)==true){
                            await ReplyAsync(socket,send,AssistanceCommand(participant,request),cancel.Token).ConfigureAwait(false);
                            continue;
                        }
                        if(request.Type?.StartsWith("security.",StringComparison.Ordinal)==true){
                            var answer=await GuardAsync(security,request,files?.Running==true||display?.Active==true,cancel.Token).ConfigureAwait(false);
                            await ReplyAsync(socket,send,answer,cancel.Token).ConfigureAwait(false);
                            if(security?.Finish==true)return;
                            continue;
                        }
                        if(request.Type?.StartsWith("file.",StringComparison.Ordinal)==true){
                            bool busy=video?.Active==true||mediaOperation is {IsCompleted:false}||original!=null||rtc!=null;
                            var reply=files?.Execute(request,busy||display?.Active==true)??new RemoteReply{Type="operation.error",Id=request.Id,Error="access_denied"};
                            await ReplyAsync(socket,send,reply,cancel.Token).ConfigureAwait(false);
                            continue;
                        }
                        if(files?.Running==true&&FileTransferSession.Conflicts(request)){
                            await ReplyAsync(socket,send,new RemoteReply{Type="operation.error",Id=request.Id,Error="transfer_busy"},cancel.Token).ConfigureAwait(false);
                            continue;
                        }
                        switch (request.Type)
                        {
                            case "monitor.session.status":case "monitor.session.add":case "monitor.session.mode":case "monitor.session.end":
                                var displayReply=await SessionMonitorAsync(display,request,video?.Active==true||mediaOperation is {IsCompleted:false}||
                                    original!=null||rtc!=null,participant,cancel.Token).ConfigureAwait(false);
                                await ReplyAsync(socket,send,displayReply,cancel.Token).ConfigureAwait(false);break;
                            case "monitor.status": case "monitor.ensure": case "monitor.add": case "monitor.remove": case "monitor.mode":
                                lock(gate) monitorPeers.Add(socket);
                                var monitorState = await monitors!.ExecuteAsync(request.Type,request.Target,request.Width,request.Height,cancel.Token).ConfigureAwait(false);
                                await ReplyAsync(socket,send,new RemoteReply { Type=monitorState.Error == null ? "monitor.current" : "operation.error",Id=request.Id,Error=monitorState.Error,Data=Json(monitorState) },cancel.Token).ConfigureAwait(false);
                                break;
                            case "audio.start":
                                if (audio != null) throw new InvalidOperationException("音频已经启动");
                                if(video!=null) throw new InvalidOperationException("视频会话已经管理音频");
                                audioCancel=CancellationTokenSource.CreateLinkedTokenSource(cancel.Token);
                                HostAudioFormat format = session.StartAudio();
                                await ReplyAsync(socket, send, new RemoteReply { Type = "audio.ready", SampleRate = format.SampleRate, Channels = format.Channels, BitsPerSample = format.BitsPerSample }, cancel.Token).ConfigureAwait(false);
                                audio = Task.Run(() => PumpAudioAsync(socket, send, session, audioCancel, protocol));
                                break;
                            case "native.encoder.status":
                                if(host is IHostNativeEncoderSettings encoderSettings)
                                    await ReplyAsync(socket,send,new RemoteReply {Type="config.current",Scope="video.nativeEncoder",Id=request.Id,Data=Json(encoderSettings.GetNativeEncoderState())},cancel.Token).ConfigureAwait(false);
                                break;
                            case "config.set":
                                await configGate.WaitAsync(cancel.Token).ConfigureAwait(false);
                                try {
                                    if(request.Scope == "video.nativeEncoder") {
                                        if(!(host is IHostNativeEncoderSettings settings) || !request.NativeComputeEnabled.HasValue) {
                                            await ReplyAsync(socket,send,new RemoteReply {Type="operation.error",Id=request.Id,Error="invalid_or_unsupported_native_encoder_setting"},cancel.Token).ConfigureAwait(false);break;
                                        }
                                        options!.SetNativeCompute(request.NativeComputeEnabled.Value);
                                        NativeEncoderState state=settings.SetNativeComputeEnabled(request.NativeComputeEnabled.Value);
                                        await BroadcastAsync(new RemoteReply {Type="config.current",Scope="video.nativeEncoder",Id=request.Id,Data=Json(state)},cancel.Token).ConfigureAwait(false);break;
                                    }
                                    if(request.Scope == "video.resolution") {
                                        RemoteOptions normalized;
                                        try { normalized=options!.SetResolution(request.EncodingResolution??"",request.MaxWidth,request.MaxHeight); }
                                        catch(ArgumentException) { await ReplyAsync(socket,send,new RemoteReply {Type="operation.error",Id=request.Id,Error="invalid_encoding_resolution"},cancel.Token).ConfigureAwait(false);break; }
                                        await BroadcastAsync(new RemoteReply {Type="config.current",Scope="video.resolution",Id=request.Id,Data=Json(normalized)},cancel.Token).ConfigureAwait(false);break;
                                    }
                                    if(request.Scope == "video.source") {
                                        RemoteOptions normalized;
                                        try { normalized=options!.SetMediaSource(request.MediaSource??"auto"); }
                                        catch(ArgumentException) { await ReplyAsync(socket,send,new RemoteReply {Type="operation.error",Id=request.Id,Error="invalid_media_source"},cancel.Token).ConfigureAwait(false);break; }
                                        await BroadcastAsync(new RemoteReply {Type="config.current",Scope="video.source",Id=request.Id,Data=Json(normalized)},cancel.Token).ConfigureAwait(false);break;
                                    }
                                    if(request.Scope == "display.virtual") {
                                        lock(gate) monitorPeers.Add(socket);
                                        VirtualMonitorOptions normalized;
                                        try { normalized=options!.SetVirtualMonitor(request.MonitorMode ?? "",request.Width,request.Height); }
                                        catch(ArgumentException ex) { await ReplyAsync(socket,send,new RemoteReply { Type="operation.error",Id=request.Id,Error=ex.Message },cancel.Token).ConfigureAwait(false);break; }
                                        await BroadcastAsync(new RemoteReply { Type="config.current",Scope="display.virtual",Id=request.Id,Data=Json(normalized) },cancel.Token).ConfigureAwait(false);
                                        var applied = await monitors!.ExecuteAsync(normalized.Mode == "auto" ? "monitor.auto" : "monitor.status",null,0,0,cancel.Token).ConfigureAwait(false);
                                        await ReplyAsync(socket,send,new RemoteReply { Type=applied.Error == null ? "monitor.current" : "operation.error",Id=request.Id,Error=applied.Error,Data=Json(applied) },cancel.Token).ConfigureAwait(false);
                                        break;
                                    }
                                    if(request.Scope == "host.auth") {
                                        var settings=host as IHostAuthenticationSettings ?? throw new NotSupportedException("宿主未提供令牌设置");
                                        var authState=settings.SetAuthenticationToken(request.Token ?? throw new InvalidDataException("缺少令牌字段"));
                                        request.Token=null;
                                        await BroadcastAsync(new RemoteReply { Type="config.current",Scope="host.auth",Id=request.Id,
                                            Data=Json(new HostAuthenticationReply{Supported=authState.Supported,Configured=authState.Configured,Revision=authState.Revision,AutoSleep=options!.Read().AutoSleep}) },cancel.Token).ConfigureAwait(false);
                                        break;
                                    }
                                    if(request.Scope=="network.ice") {
                                        RemoteOptions iceOptions;
                                        try { iceOptions=options!.SetIce(request.StunServer??throw new ArgumentException("invalid_stun_server"),request.MediaUdpPort); }
                                        catch(ArgumentException ex) { await ReplyAsync(socket,send,new RemoteReply{Type="operation.error",Id=request.Id,Error=ex.Message},cancel.Token).ConfigureAwait(false);break; }
                                        await BroadcastAsync(new RemoteReply{Type="config.current",Scope="network.ice",Id=request.Id,Data=Json(iceOptions)},cancel.Token).ConfigureAwait(false);break;
                                    }
                                    if(request.Scope=="browser.media") {
                                        RemoteOptions browserOptions;
                                        try { browserOptions=options!.SetBrowserBandwidth(request.BrowserBandwidth??""); }
                                        catch(ArgumentException) { await ReplyAsync(socket,send,new RemoteReply{Type="operation.error",Id=request.Id,Error="invalid_bandwidth_profile"},cancel.Token).ConfigureAwait(false);break; }
                                        await BroadcastAsync(new RemoteReply{Type="config.current",Scope="browser.media",Id=request.Id,Data=Json(browserOptions)},cancel.Token).ConfigureAwait(false);break;
                                    }
                                    if(request.Scope=="input.pointerMode") {
                                        RemoteOptions pointerOptions;
                                        try { pointerOptions=options!.SetAbsolutePointerMode(request.AbsolutePointerMode??""); }
                                        catch(ArgumentException) { await ReplyAsync(socket,send,new RemoteReply{Type="operation.error",Id=request.Id,Error="invalid_pointer_mode"},cancel.Token).ConfigureAwait(false);break; }
                                        try { (host as IHostPointerModeSettings)?.SetTouchInputEnabled(pointerOptions.AbsolutePointerMode=="touch"); } catch (Exception) { }
                                        await BroadcastAsync(new RemoteReply{Type="config.current",Scope="input.pointerMode",Id=request.Id,Data=Json(pointerOptions)},cancel.Token).ConfigureAwait(false);break;
                                    }
                                    if(!string.IsNullOrEmpty(request.Scope)) throw new InvalidDataException("不支持的配置范围");
                                    var authoritative=options!.Set(request.AutoSleep);power!.Configure(authoritative.AutoSleep);
                                    await BroadcastAsync(new RemoteReply { Type="config.current",Id=request.Id,Data=Json(authoritative) },cancel.Token).ConfigureAwait(false);
                                } finally { configGate.Release(); } break;
                            case "telemetry.start":
                                await StartTelemetryAsync(socket,cancel.Token).ConfigureAwait(false);
                                await ReplyAsync(socket,send,new RemoteReply { Type="telemetry.ready",Id=request.Id },cancel.Token).ConfigureAwait(false); break;
                            case "power.sleep":
                                await ReplyAsync(socket,send,new RemoteReply { Type="power.accepted",Id=request.Id },cancel.Token).ConfigureAwait(false);
                                await Task.Delay(400,cancel.Token).ConfigureAwait(false);
                                await PowerControl.SleepAsync().ConfigureAwait(false); break;
                            case "rtc.ice": case "rtc.feedback":
                                if(rtc==null) { await ReplyAsync(socket,send,new RemoteReply{Type="operation.error",Error="rtc_not_started",Id=request.Id},cancel.Token).ConfigureAwait(false);break; }
                                if(request.Id!=rtcRequestId) { await ReplyAsync(socket,send,new RemoteReply{Type="operation.error",Error="rtc_stale_session",Id=request.Id},cancel.Token).ConfigureAwait(false);break; }
                                await rtc.SignalAsync(request).ConfigureAwait(false);break;
                            case "rtc.original.offer":
                            {
                                if(!originalAllowed) {await ReplyAsync(socket,send,new RemoteReply{Type="operation.error",Id=request.Id,Error="original_not_authorized"},cancel.Token).ConfigureAwait(false);break;}
                                if(string.IsNullOrWhiteSpace(request.Id) || request.Id!.Length>128 || string.IsNullOrEmpty(request.Data) || request.Data!.Length>65536) {await ReplyAsync(socket,send,new RemoteReply{Type="operation.error",Id=request.Id,Error="invalid_original_offer"},cancel.Token).ConfigureAwait(false);break;}
                                if(!File.Exists(config.BrowserMediaPath)) {await ReplyAsync(socket,send,new RemoteReply{Type="operation.error",Id=request.Id,Error="webrtc_unavailable"},cancel.Token).ConfigureAwait(false);break;}
                                bool forwardOnly=request.ForwardOnly;
                                if(!forwardOnly){
                                    // 切网重连或回退 TURN 时前序原厂会话可能尚在收尾，短暂等待最多 2 秒避免立刻拒连。
                                    for(int retry=0;retry<20 && host!.GetCapabilities().UnavailableReason=="native_session_active";retry++)
                                        await Task.Delay(100,cancel.Token).ConfigureAwait(false);
                                    if(host!.GetCapabilities().UnavailableReason=="native_session_active") {await ReplyAsync(socket,send,new RemoteReply{Type="operation.error",Id=request.Id,Error="native_session_active"},cancel.Token).ConfigureAwait(false);break;}
                                }
                                string originalBind=request.OriginalBind??"127.0.0.1";
                                if(!IsLocalOriginalBind(originalBind)) {await ReplyAsync(socket,send,new RemoteReply{Type="operation.error",Id=request.Id,Error="invalid_original_bind"},cancel.Token).ConfigureAwait(false);break;}
                                if(originalWatch?.IsCompleted==true)await StopOriginalAsync().ConfigureAwait(false);
                                if(original!=null) {await ReplyAsync(socket,send,new RemoteReply{Type="operation.error",Id=request.Id,Error="original_already_started"},cancel.Token).ConfigureAwait(false);break;}
                                string originalRequestId=request.Id!;
                                OriginalTunnelSession current;
                                try {
                                    var ice=options!.Read();
                                    // TURN 目标及宿主凭据仅来自管理员配置，不使用远端传入的地址或文件路径。
                                    string? turnConfig=originalRelay?.Connected==true && !string.IsNullOrEmpty(request.TurnController)?originalRelay.TurnConfigPath:null;
                                    // 直达协商阶段若已连上反向 Relay 且未单独配置内网 STUN，自动使用由管理员 original-relay.json 派生的公网 STUN 收集 srflx 候选，支持跨网 NAT 打洞。
                                    bool useRelayStun=turnConfig==null && string.IsNullOrEmpty(ice.StunServer) && originalRelay?.Connected==true && !string.IsNullOrEmpty(originalRelay.StunServer);
                                    string effectiveStun=useRelayStun?originalRelay!.StunServer:ice.StunServer;
                                    int effectivePluginPort=request.EnablePlugin?tunnelPluginPort:0;
                                    current=forwardOnly
                                        ? OriginalTunnelSession.StartForwardOnly(config.BrowserMediaPath,originalBind,message=>{message.Id=originalRequestId;return ReplyAsync(socket,send,message,cancel.Token);},cancel.Token,effectiveStun,0,turnConfig,request.TurnController,useRelayStun)
                                        : OriginalTunnelSession.Start(config.BrowserMediaPath,originalBind,message=>{message.Id=originalRequestId;return ReplyAsync(socket,send,message,cancel.Token);},cancel.Token,effectiveStun,ice.MediaUdpPort,turnConfig,request.TurnController,useRelayStun,effectivePluginPort,request.EnableForward);
                                } catch(Exception ex) when(ex is ArgumentException || ex is InvalidOperationException || ex is IOException) {
                                    await ReplyAsync(socket,send,new RemoteReply{Type="operation.error",Id=originalRequestId,Error="original_start_failed",Data=ex.Message},cancel.Token).ConfigureAwait(false);break;
                                }
                                original=current;originalId=originalRequestId;
                                originalWatch=Task.Run(async()=>{
                                    try {await current.Completion.ConfigureAwait(false);if(!cancel.IsCancellationRequested && !current.IsStopped)throw new IOException("original_worker_stopped");}
                                    catch(Exception) {if(!cancel.IsCancellationRequested && !current.IsStopped)try{await ReplyAsync(socket,send,new RemoteReply{Type="operation.error",Id=originalRequestId,Error="original_worker_stopped"},cancel.Token).ConfigureAwait(false);}catch(Exception){}}
                                    finally {current.Dispose();}
                                });
                                try {await current.SignalAsync("rtc.offer",originalRequestId,request.Data).ConfigureAwait(false);}
                                catch(Exception) {await StopOriginalAsync().ConfigureAwait(false);await ReplyAsync(socket,send,new RemoteReply{Type="operation.error",Id=originalRequestId,Error="original_signal_failed"},cancel.Token).ConfigureAwait(false);}
                                break;
                            }
                            case "rtc.original.ice":
                            {
                                var activeOriginal=original;
                                if(activeOriginal==null || request.Id!=originalId || activeOriginal.IsStopped) {await ReplyAsync(socket,send,new RemoteReply{Type="operation.error",Id=request.Id,Error="rtc_stale_session"},cancel.Token).ConfigureAwait(false);break;}
                                if(string.IsNullOrEmpty(request.Data) || request.Data!.Length>65536) {await ReplyAsync(socket,send,new RemoteReply{Type="operation.error",Id=request.Id,Error="invalid_original_ice"},cancel.Token).ConfigureAwait(false);break;}
                                try {await activeOriginal.SignalAsync("rtc.ice",request.Id,request.Data).ConfigureAwait(false);}
                                catch(Exception ex) when(ex is ObjectDisposedException || ex is IOException || ex is InvalidDataException || ex is InvalidOperationException)
                                {await ReplyAsync(socket,send,new RemoteReply{Type="operation.error",Id=request.Id,Error="original_signal_failed"},cancel.Token).ConfigureAwait(false);}
                                break;
                            }
                            case "rtc.original.stop":
                                if(original==null || request.Id!=originalId) {await ReplyAsync(socket,send,new RemoteReply{Type="operation.error",Id=request.Id,Error="rtc_stale_session"},cancel.Token).ConfigureAwait(false);break;}
                                await StopOriginalAsync().ConfigureAwait(false);await ReplyAsync(socket,send,new RemoteReply{Type="original.stopped",Id=request.Id},cancel.Token).ConfigureAwait(false);break;
                            case "rtc.turn":
                                await ReplyAsync(socket,send,RelayReservation(turnLease,request),cancel.Token).ConfigureAwait(false);break;
                            case "rtc.stop":
                                if(!string.IsNullOrEmpty(request.Id)&&request.Id!=rtcRequestId)break;
                                await StopVideoAsync().ConfigureAwait(false);await WaitNativeIdleAsync(cancel.Token).ConfigureAwait(false);break;
                            case "desktop.snapshot":
                                if (protocol != 2) throw new InvalidDataException("视频和截图要求协议 v2");
                                await HandleSnapshotAsync(socket, send, request, protocol, cancel.Token).ConfigureAwait(false);
                                break;
                            case "rtc.offer": case "video.start":
                                if(protocol!=2) throw new InvalidDataException("视频和截图要求协议 v2");
                                if(mediaOperation is { IsCompleted:false } && video!=null && !video.Active) { await ReplyAsync(socket,send,new RemoteReply{Type="operation.error",Id=request.Id,Error="media_pending"},cancel.Token).ConfigureAwait(false);break; }
                                if(video?.Active==true) {
                                    await ReplyAsync(socket,send,new RemoteReply{Type="operation.error",Id=request.Id,Error="video_already_started"},cancel.Token).ConfigureAwait(false);break;
                                }
                                if(request.Type=="rtc.offer" && (!File.Exists(config.BrowserMediaPath)||request.Data==null||request.Data.Length>65536)) {
                                    await ReplyAsync(socket,send,new RemoteReply{Type="operation.error",Error="webrtc_unavailable",Id=request.Id},cancel.Token).ConfigureAwait(false);break;
                                }
                                MediaRelayInfo? relayMedia=null;
                                if(request.Type=="rtc.offer"&&request.TurnTicket!=null){
                                    relayMedia=turnLease?.Consume(request.TurnTicket);
                                    if(relayMedia==null){
                                        await ReplyAsync(socket,send,new RemoteReply{Type="operation.error",Id=request.Id,Error="turn_ticket_invalid"},cancel.Token).ConfigureAwait(false);
                                        break;
                                    }
                                    request.TurnTicket=null;
                                }
                                audioCancel?.Cancel();session.StopAudio();
                                if(audio!=null) { try { await audio.ConfigureAwait(false); } catch(Exception) { } audio=null; }
                                audioCancel?.Dispose();audioCancel=null;
                                session.ReleaseInput();
                                if(host!.GetCapabilities().UnavailableReason=="native_session_active") { await ReplyAsync(socket,send,new RemoteReply{Type="operation.error",Id=request.Id,Error="native_session_active"},cancel.Token).ConfigureAwait(false);break; }
                                mediaCancel?.Dispose();mediaCancel=CancellationTokenSource.CreateLinkedTokenSource(cancel.Token);
                                var operationToken=mediaCancel.Token;
                                IMediaSource currentVideo;
                                try { currentVideo=video=CreateMediaSource(request.MediaSource??options!.Read().MediaSource,session,request.Type=="rtc.offer"); }
                                catch(Exception ex) when(ex is ArgumentException || ex is NotSupportedException) {
                                    await ReplyAsync(socket,send,new RemoteReply {Type="operation.error",Id=request.Id,Error=ex.Message},cancel.Token).ConfigureAwait(false);break;
                                }
                                bool useRtc = request.Type=="rtc.offer";
                                // Compute 的原生客户端与网页共享宿主预算；原厂 WebSocket 路径保持原有参数。
                                string? bandwidth=useRtc||currentVideo.Source=="compute"?options!.Read().BrowserBandwidth:null;
                                WebRtcBridge? currentRtc=null;
                                string? requestId=request.Id;
                                if(useRtc)rtcRequestId=requestId;
                                await ReplyAsync(socket,send,new RemoteReply { Type="video.pending",Id=requestId },cancel.Token).ConfigureAwait(false);
                                mediaOperation=Task.Run(async()=>{
                                    bool failed=false,cleaned=false;
                                    try {
                                        if(useRtc) {
                                            var ice=options!.Read();
                                            var pointerGate=new PointerSequenceGate();
                                            currentRtc=rtc=new WebRtcBridge(config.BrowserMediaPath,mediaAddress,
                                                async message=>{
                                                    if(message.Type=="rtc.encoding") {
                                                        var encoding=Deserialize<NativeInput>(Encoding.UTF8.GetBytes(message.Data!));
                                                        currentVideo.ConfigureMedia(encoding.Bitrate,encoding.ForceKeyFrame);return;
                                                    }
                                                    if(message.Type=="rtc.control.closed") {
                                                        if(currentVideo.Active) currentVideo.Send(new RemoteRequest{Type="input.release"});
                                                        else session.ReleaseInput();
                                                        inputTiming.Reset();
                                                        message.Id=requestId;
                                                        await ReplyAsync(socket,send,message,operationToken).ConfigureAwait(false);
                                                        return;
                                                    }
                                                    if(message.Type=="rtc.control") {
                                                        await HandleRtcControlAsync(message.Data,access,participant,currentVideo,session,inputTiming,pointerGate,operationToken).ConfigureAwait(false);
                                                        return;
                                                    }
                                                    message.Id=requestId;await ReplyAsync(socket,send,message,operationToken).ConfigureAwait(false);
                                                },operationToken,bandwidth!,ice.StunServer,ice.MediaUdpPort);
                                            if(relayMedia!=null){
                                                await currentRtc.SignalAsync(new RemoteRequest{Type="rtc.relay.config",Data=Json(relayMedia)}).ConfigureAwait(false);
                                                relayMedia=null;
                                            }
                                            await currentRtc.SignalAsync(request).ConfigureAwait(false);
                                        }
                                        await currentVideo.StartAsync(config,mediaAddress,dataDirectory!,async (kind, bytes) => {
                                            if(kind==8) { await ReplyAsync(socket,send,new RemoteReply {Type="video.stats",Id=requestId,Data=Encoding.UTF8.GetString(bytes)},operationToken).ConfigureAwait(false);return; }
                                            if(kind==6) { if(currentRtc!=null)return; await ReplyAsync(socket,send,new RemoteReply { Type="video.format",Data=Encoding.UTF8.GetString(bytes) },operationToken).ConfigureAwait(false);return; }
                                            if(kind==7) { if(bytes.Length==8) await ReplyAsync(socket,send,new RemoteReply { Type="input.feedback",Data=BitConverter.ToSingle(bytes,0).ToString(System.Globalization.CultureInfo.InvariantCulture)+","+BitConverter.ToSingle(bytes,4).ToString(System.Globalization.CultureInfo.InvariantCulture) },operationToken).ConfigureAwait(false); return; }
                                            if(currentRtc!=null && (kind==1||kind==2||kind==4)) { await currentRtc.PacketAsync(kind,bytes).ConfigureAwait(false);return; }
                                            await BinaryAsync(socket,send,bytes,kind,protocol,operationToken).ConfigureAwait(false);
                                        },operationToken,false,bandwidth).ConfigureAwait(false);
                                        // 只在本轮桌面视频已启动后发出标识，旧播放的触点不能串到下一轮。
                                        bool touch=protocol==2&&access.HasTablet&&currentVideo is DirectVideoBridge&&
                                            session is IHostTabletSession tablet&&tablet.TabletAvailable;
                                        tabletStream=touch?Guid.NewGuid().ToString("N"):null;
                                        await ReplyAsync(socket,send,new RemoteReply { Type="video.ready",Id=requestId,
                                            TabletTouch=touch,TabletStream=tabletStream,Data="{\"source\":\""+currentVideo.Source+"\"}" },operationToken).ConfigureAwait(false);
                                        {
                                            Task ended=currentRtc==null?currentVideo.Completion:await Task.WhenAny(currentRtc.Completion,currentVideo.Completion).ConfigureAwait(false);
                                            await ended.ConfigureAwait(false);
                                            if(!operationToken.IsCancellationRequested)throw new IOException("WebRTC 媒体会话提前结束");
                                        }
                                    } catch(Exception ex) {
                                        failed=true;
                                        if(!operationToken.IsCancellationRequested) {
                                            try { File.WriteAllText(Path.Combine(dataDirectory!,"last-video-error.log"),ex.ToString()); } catch(Exception){}
                                            try { await ReplyAsync(socket,send,new RemoteReply{Type="operation.error",Id=requestId,Error="media_failed",Data=ex.Message},cancel.Token).ConfigureAwait(false); }catch(Exception){}
                                        }
                                    } finally {
                                        if(failed&&!cleaned) { currentRtc?.Dispose();if(ReferenceEquals(rtc,currentRtc))rtc=null;currentVideo.Dispose(); if(ReferenceEquals(video,currentVideo))video=null;await WaitNativeIdleAsync(cancel.Token).ConfigureAwait(false); }
                                    }
                                });
                                break;
                            case "video.stop": await StopVideoAsync().ConfigureAwait(false);await WaitNativeIdleAsync(cancel.Token).ConfigureAwait(false); break;
                            case "audio.stop":
                                audioCancel?.Cancel();session.StopAudio();if(audio!=null)try{await audio.ConfigureAwait(false);}catch(Exception){}audio=null;audioCancel?.Dispose();audioCancel=null;break;
                            case "input.send":
                                if (request.Kind == "TextInput")
                                {
                                    if (string.IsNullOrEmpty(request.Data) || request.Data!.Length > 65536)
                                    {
                                        await ReplyAsync(socket, send, new RemoteReply { Type = "operation.error", Id = request.Id, Error = "invalid_text_input" }, cancel.Token).ConfigureAwait(false);
                                        break;
                                    }
                                    try
                                    {
                                        session.SendInput(new HostInputCommand { Kind = HostInputKind.TextInput, Text = request.Data });
                                        await ReplyAsync(socket, send, new RemoteReply { Type = "input.accepted", Id = request.Id }, cancel.Token).ConfigureAwait(false);
                                    }
                                    catch (ArgumentException)
                                    {
                                        await ReplyAsync(socket, send, new RemoteReply { Type = "operation.error", Id = request.Id, Error = "invalid_text_input" }, cancel.Token).ConfigureAwait(false);
                                    }
                                    catch (InvalidOperationException)
                                    {
                                        await ReplyAsync(socket, send, new RemoteReply { Type = "operation.error", Id = request.Id, Error = "input_busy" }, cancel.Token).ConfigureAwait(false);
                                    }
                                    catch (System.ComponentModel.Win32Exception ex)
                                    {
                                        await ReplyAsync(socket, send, new RemoteReply { Type = "operation.error", Id = request.Id, Error = "text_input_failed", Data = ex.Message }, cancel.Token).ConfigureAwait(false);
                                    }
                                    catch (TimeoutException ex)
                                    {
                                        await ReplyAsync(socket, send, new RemoteReply { Type = "operation.error", Id = request.Id, Error = "text_input_failed", Data = ex.Message }, cancel.Token).ConfigureAwait(false);
                                    }
                                    break;
                                }
                                if(video != null) {
                                    var source=video;
                                    bool active=source.Active;
                                    if(active) {
                                        try
                                        {
                                            await inputTiming.BeforeAsync(request.Kind,request.Code,cancel.Token).ConfigureAwait(false);
                                            source.Send(request);
                                            inputTiming.Delivered(request.Kind,request.Code);
                                        }
                                        catch (ArgumentException)
                                        {
                                            await ReplyAsync(socket, send, new RemoteReply { Type = "operation.error", Id = request.Id, Error = "invalid_input" }, cancel.Token).ConfigureAwait(false);
                                            break;
                                        }
                                        catch (InvalidOperationException)
                                        {
                                            await ReplyAsync(socket, send, new RemoteReply { Type = "operation.error", Id = request.Id, Error = "input_busy" }, cancel.Token).ConfigureAwait(false);
                                            break;
                                        }
                                    }
                                    await ReplyAsync(socket,send,new RemoteReply{Type=active?"input.accepted":"input.pending",Id=request.Id},cancel.Token).ConfigureAwait(false);break;
                                }
                                if (!Enum.TryParse(request.Kind, false, out HostInputKind kind) || !Enum.IsDefined(typeof(HostInputKind), kind)) throw new InvalidDataException("未知输入类型");
                                try
                                {
                                    await inputTiming.BeforeAsync(request.Kind,request.Code,cancel.Token).ConfigureAwait(false);
                                    session.SendInput(new HostInputCommand { Kind = kind, VirtualDesktop=request.VirtualDesktop, Code = request.Code, X = request.X, Y = request.Y, Buttons = request.Buttons, LeftTrigger = request.LeftTrigger, RightTrigger = request.RightTrigger, LeftX = request.LeftX, LeftY = request.LeftY, RightX = request.RightX, RightY = request.RightY });
                                    inputTiming.Delivered(request.Kind,request.Code);
                                    await ReplyAsync(socket, send, new RemoteReply { Type = "input.accepted", Id=request.Id }, cancel.Token).ConfigureAwait(false);
                                }
                                catch (ArgumentException)
                                {
                                    await ReplyAsync(socket, send, new RemoteReply { Type = "operation.error", Id = request.Id, Error = "invalid_input" }, cancel.Token).ConfigureAwait(false);
                                }
                                catch (InvalidOperationException)
                                {
                                    await ReplyAsync(socket, send, new RemoteReply { Type = "operation.error", Id = request.Id, Error = "input_busy" }, cancel.Token).ConfigureAwait(false);
                                }
                                catch (System.ComponentModel.Win32Exception ex)
                                {
                                    await ReplyAsync(socket, send, new RemoteReply { Type = "operation.error", Id = request.Id, Error = "input_failed", Data = ex.Message }, cancel.Token).ConfigureAwait(false);
                                }
                                catch (TimeoutException ex)
                                {
                                    await ReplyAsync(socket, send, new RemoteReply { Type = "operation.error", Id = request.Id, Error = "input_failed", Data = ex.Message }, cancel.Token).ConfigureAwait(false);
                                }
                                break;
                            case "input.release": if(video?.Active==true) video.Send(request); else session.ReleaseInput(); inputTiming.Reset(); break;
                            case "clipboard.files.get":
                            {
                                if (clipboardFiles == null || !ClipboardFileBridge.Supported)
                                {
                                    await ReplyAsync(socket, send, new RemoteReply { Type = "operation.error", Id = request.Id, Error = "clipboard_files_unavailable" }, cancel.Token).ConfigureAwait(false);
                                    break;
                                }
                                ClipboardFileSnapshot? snap = ClipboardFileBridge.ReadCurrent();
                                ClipboardFileItem[] items = snap == null ? Array.Empty<ClipboardFileItem>() : clipboardFiles.RegisterSnapshot(snap);
                                await ReplyAsync(socket, send, new RemoteReply { Type = "clipboard.files", Id = request.Id, Sequence = snap?.Sequence ?? 0, ClipboardFileItems = items }, cancel.Token).ConfigureAwait(false);
                                break;
                            }
                            case "clipboard.file.read":
                            {
                                var reply = clipboardFiles?.ReadChunk(request) ?? new RemoteReply { Type = "operation.error", Id = request.Id, Error = "clipboard_files_unavailable" };
                                await ReplyAsync(socket, send, reply, cancel.Token).ConfigureAwait(false);
                                break;
                            }
                            case "clipboard.file.put":
                            {
                                var reply = clipboardFiles?.BeginUpload(request) ?? new RemoteReply { Type = "operation.error", Id = request.Id, Error = "clipboard_files_unavailable" };
                                await ReplyAsync(socket, send, reply, cancel.Token).ConfigureAwait(false);
                                break;
                            }
                            case "clipboard.file.write":
                            {
                                var reply = clipboardFiles?.WriteChunk(request) ?? new RemoteReply { Type = "operation.error", Id = request.Id, Error = "clipboard_files_unavailable" };
                                await ReplyAsync(socket, send, reply, cancel.Token).ConfigureAwait(false);
                                break;
                            }
                            case "clipboard.file.finish":
                            {
                                var reply = clipboardFiles?.FinishUpload(request) ?? new RemoteReply { Type = "operation.error", Id = request.Id, Error = "clipboard_files_unavailable" };
                                await ReplyAsync(socket, send, reply, cancel.Token).ConfigureAwait(false);
                                break;
                            }
                            case "clipboard.files.commit":
                            {
                                if (clipboardFiles == null || !ClipboardFileBridge.Supported)
                                {
                                    await ReplyAsync(socket, send, new RemoteReply { Type = "operation.error", Id = request.Id, Error = "clipboard_files_unavailable" }, cancel.Token).ConfigureAwait(false);
                                    break;
                                }
                                RemoteReply reply;
                                lock (fileClipboardGate)
                                {
                                    reply = clipboardFiles.CommitBatch(request, out long newFileSeq);
                                    if (reply.Type == "clipboard.files.accepted" && newFileSeq != 0)
                                        lock (gate) lastFileClipboardSequence = newFileSeq;
                                }
                                await ReplyAsync(socket, send, reply, cancel.Token).ConfigureAwait(false);
                                break;
                            }
                            case "clipboard.get":
                            {
                                if (!(session is IHostClipboardSession clipboard))
                                {
                                    await ReplyAsync(socket, send, new RemoteReply { Type = "operation.error", Id = request.Id, Error = "clipboard_unavailable" }, cancel.Token).ConfigureAwait(false);
                                    break;
                                }
                                HostClipboardSnapshot? snapshot = clipboard.GetClipboardText();
                                await ReplyAsync(socket, send, new RemoteReply { Type = "clipboard.text", Id = request.Id, Data = ShareableText(snapshot?.Text), Sequence = snapshot?.Sequence ?? 0 }, cancel.Token).ConfigureAwait(false);
                                break;
                            }
                            case "clipboard.image.get":
                            {
                                if (!(session is IHostClipboardImageSession imageClipboard))
                                {
                                    await ReplyAsync(socket, send, new RemoteReply { Type = "operation.error", Id = request.Id, Error = "clipboard_image_unavailable" }, cancel.Token).ConfigureAwait(false);
                                    break;
                                }
                                HostClipboardSnapshot? snapshot;
                                try { snapshot = imageClipboard.GetClipboardImage(); }
                                catch (Exception ex) when (ex is InvalidDataException || ex is ArgumentException || ex is System.ComponentModel.Win32Exception || ex is NotSupportedException)
                                {
                                    await ReplyAsync(socket, send, new RemoteReply { Type = "operation.error", Id = request.Id, Error = "clipboard_image_read_failed", Data = ex.Message }, cancel.Token).ConfigureAwait(false);
                                    break;
                                }
                                byte[]? png = snapshot?.ImagePng;
                                if (png != null && png.Length > 0)
                                {
                                    var meta=new RemoteReply { Type="clipboard.image", Id=request.Id, Sequence=snapshot!.Sequence, Size=png.Length };
                                    await ClipboardPairAsync(socket,send,meta,png,protocol,cancel.Token).ConfigureAwait(false);
                                }
                                else
                                {
                                    await ReplyAsync(socket, send, new RemoteReply { Type = "clipboard.image", Id = request.Id, Sequence = snapshot?.Sequence ?? 0, Size = 0 }, cancel.Token).ConfigureAwait(false);
                                }
                                break;
                            }
                            case "clipboard.image.binary":
                            {
                                if (!(session is IHostClipboardImageSession imageClipboard))
                                {
                                    await ReplyAsync(socket, send, new RemoteReply { Type = "operation.error", Error = "clipboard_image_unavailable" }, cancel.Token).ConfigureAwait(false);
                                    break;
                                }
                                byte[]? png = request.BinaryData;
                                if (png == null || png.Length < 33 || png.Length > 8 * 1024 * 1024 ||
                                    png[0] != 0x89 || png[1] != 0x50 || png[2] != 0x4E || png[3] != 0x47 ||
                                    png[4] != 0x0D || png[5] != 0x0A || png[6] != 0x1A || png[7] != 0x0A)
                                {
                                    await ReplyAsync(socket, send, new RemoteReply { Type = "operation.error", Error = "invalid_clipboard_image" }, cancel.Token).ConfigureAwait(false);
                                    break;
                                }
                                try { imageClipboard.SetClipboardImage(png); }
                                catch (Exception ex) when (ex is InvalidDataException || ex is ArgumentException || ex is System.ComponentModel.Win32Exception || ex is NotSupportedException)
                                {
                                    await ReplyAsync(socket, send, new RemoteReply { Type = "operation.error", Error = "clipboard_image_write_failed", Data = ex.Message }, cancel.Token).ConfigureAwait(false);
                                    break;
                                }
                                HostClipboardSnapshot? snapshot = null;
                                try { snapshot = imageClipboard.GetClipboardImage(); } catch (Exception) { }
                                long seq = snapshot?.Sequence ?? 0;
                                KeyValuePair<WebSocket, SemaphoreSlim>[] otherPeers;
                                lock (gate)
                                {
                                    lastClipboardSequence = seq;
                                    otherPeers = clipboardPeers.Keys
                                        .Where(peer => !ReferenceEquals(peer, socket) && this.authenticated.ContainsKey(peer))
                                        .Select(peer => new KeyValuePair<WebSocket, SemaphoreSlim>(peer, this.authenticated[peer]))
                                        .ToArray();
                                }
                                await ReplyAsync(socket, send, new RemoteReply { Type = "clipboard.image.accepted", Sequence = seq, Size = png.Length }, cancel.Token).ConfigureAwait(false);
                                if (otherPeers.Length > 0)
                                {
                                    RemoteReply syncReply = new RemoteReply { Type = "clipboard.image", Sequence = seq, Size = png.Length };
                                    await Task.WhenAll(otherPeers.Select(async peer =>
                                    {
                                        try
                                        {
                                            await ClipboardPairAsync(peer.Key,peer.Value,syncReply,png,2,cancel.Token).ConfigureAwait(false);
                                        }
                                        catch (Exception) { }
                                    })).ConfigureAwait(false);
                                }
                                break;
                            }
                            case "clipboard.set":
                            {
                                if (!(session is IHostClipboardSession clipboard))
                                {
                                    await ReplyAsync(socket, send, new RemoteReply { Type = "operation.error", Id = request.Id, Error = "clipboard_unavailable" }, cancel.Token).ConfigureAwait(false);
                                    break;
                                }
                                if (request.Data == null || request.Data.Length > 262144)
                                {
                                    await ReplyAsync(socket, send, new RemoteReply { Type = "operation.error", Id = request.Id, Error = "invalid_clipboard_text" }, cancel.Token).ConfigureAwait(false);
                                    break;
                                }
                                clipboard.SetClipboardText(request.Data);
                                HostClipboardSnapshot? snapshot = clipboard.GetClipboardText();
                                long seq = snapshot?.Sequence ?? 0;
                                KeyValuePair<WebSocket, SemaphoreSlim>[] otherPeers;
                                lock (gate)
                                {
                                    lastClipboardSequence = seq;
                                    otherPeers = clipboardPeers.Keys
                                        .Where(peer => !ReferenceEquals(peer, socket) && this.authenticated.ContainsKey(peer))
                                        .Select(peer => new KeyValuePair<WebSocket, SemaphoreSlim>(peer, this.authenticated[peer]))
                                        .ToArray();
                                }
                                await ReplyAsync(socket, send, new RemoteReply { Type = "clipboard.accepted", Id = request.Id, Sequence = seq }, cancel.Token).ConfigureAwait(false);
                                if (otherPeers.Length > 0)
                                {
                                    string syncedText = snapshot?.Text ?? request.Data;
                                    RemoteReply syncReply = new RemoteReply { Type = "clipboard.text", Data = ShareableText(syncedText), Sequence = seq };
                                    await Task.WhenAll(otherPeers.Select(async peer =>
                                    {
                                        try { await ReplyAsync(peer.Key, peer.Value, syncReply, cancel.Token).ConfigureAwait(false); }
                                        catch (Exception) { }
                                    })).ConfigureAwait(false);
                                }
                                break;
                            }
                            case "clipboard.subscribe":
                            {
                                if (!(session is IHostClipboardSession clipboard))
                                {
                                    await ReplyAsync(socket, send, new RemoteReply { Type = "operation.error", Id = request.Id, Error = "clipboard_unavailable" }, cancel.Token).ConfigureAwait(false);
                                    break;
                                }
                                bool subscribe = request.Enabled ?? true;
                                lock (gate)
                                {
                                    if (subscribe)
                                    {
                                        clipboardPeers[socket] = clipboard;
                                        EnsureClipboardWatcher();
                                    }
                                    else clipboardPeers.Remove(socket);
                                }
                                if (subscribe)
                                {
                                    long curFileSeq = ClipboardFileBridge.ReadSequence();
                                    lock (gate) if (lastFileClipboardSequence < 0 && curFileSeq != 0) lastFileClipboardSequence = curFileSeq;
                                    HostClipboardSnapshot? snapshot = clipboard.GetClipboardText();
                                    if (snapshot != null)
                                    {
                                        lock (gate) if (lastClipboardSequence < 0) lastClipboardSequence = snapshot.Sequence;
                                        await ReplyAsync(socket, send, new RemoteReply { Type = "clipboard.text", Id = request.Id, Data = ShareableText(snapshot.Text), Sequence = snapshot.Sequence }, cancel.Token).ConfigureAwait(false);
                                    }
                                }
                                break;
                            }
                            case "session.ping": await ReplyAsync(socket, send, new RemoteReply { Type = "session.pong",Id=request.Id,ControllerCount=protocol==2?assistance.Count:null }, cancel.Token).ConfigureAwait(false); break;
                            default: throw new InvalidDataException("未知消息类型");
                        }
                    }
                }
                catch (Exception ex)
                {
                    // 仅记录已认证会话的宿主操作故障，认证帧及令牌从不写入日志。
                    if (session != null && !(ex is WebSocketException) && !(ex is OperationCanceledException))
                        try { File.WriteAllText(Path.Combine(dataDirectory!, "last-host-error.log"), DateTime.UtcNow.ToString("O")+" session "+ex.GetType().Name); } catch (Exception) { }
                    if (socket?.State == WebSocketState.Open && !cancel.IsCancellationRequested)
                        try { await ReplyAsync(socket, send, new RemoteReply { Type = "session.error", Error = ex is ArgumentException || ex is InvalidDataException ? "invalid_request" : "host_unavailable" }, cancel.Token).ConfigureAwait(false); } catch (Exception) { }
                }
                finally
                {
                    cancel.Cancel();
                    annotations.Leave(annotator);
                    LeaveMobile(socket);
                    files?.Dispose();
                    clipboardFiles?.Dispose();
                    await StopOriginalAsync().ConfigureAwait(false);
                    await StopVideoAsync().ConfigureAwait(false);
                    if(display!=null&&monitors is {} controller)await controller.ReleaseSessionAsync(display).ConfigureAwait(false);
                    if(counted) {
                        lock(gate) { authenticated.Remove(socket!);accessBySocket.Remove(socket!);modernPeers.Remove(socket!);monitorPeers.Remove(socket!);clipboardPeers.Remove(socket!);clipboardFileSessions.Remove(socket!); }
                        await RemoveTelemetryAsync(socket!).ConfigureAwait(false);
                        power!.Disconnect();
                    }
                    if(assistanceWatch!=null)try{await assistanceWatch.ConfigureAwait(false);}catch(Exception){}
                    if(accessWatch!=null)try{await accessWatch.ConfigureAwait(false);}catch(Exception){}
                    if(feedback != null) try { await feedback.ConfigureAwait(false); } catch(Exception) { }
                    bool released=true;
                    try { session?.Close(); } catch (Exception) { released=false; }
                    // 释放输入、音频和原生租约后才允许接管。宿主报告释放失败时拒绝该次申请。
                    if(security!=null&&!workstation.Close(security,released))System.Diagnostics.Trace.TraceWarning("会话状态恢复或退出锁屏未确认");
                    if(participant!=null)assistance.Leave(participant,released);
                    if (audio != null) try { await audio.ConfigureAwait(false); } catch (Exception) { }
                    audioCancel?.Dispose();
                    if (socket != null)
                    {
                        // 错误响应之后完成有界关闭握手，避免立即 Abort 的 TCP RST 丢弃认证结果。
                        if (socket.State == WebSocketState.Open || socket.State == WebSocketState.CloseReceived)
                            try
                            {
                                using (CancellationTokenSource closing = new CancellationTokenSource(1000))
                                    await socket.CloseAsync(WebSocketCloseStatus.NormalClosure, "", closing.Token).ConfigureAwait(false);
                            }
                            catch (Exception) { }
                        socket.Abort();
                        lock (gate) connections.Remove(socket);
                        socket.Dispose();
                    }
                    context.Response.Close();
                }
            }
        }

        private bool NativeVideoAvailable => File.Exists(config.CorePath)&&File.Exists(config.FfmpegPath)&&Directory.Exists(config.AssembliesDirectory);
        private bool VideoAvailable => (host as IHostPlatformVideoServices)?.PlatformVideoAvailable == true ||
            (host as IHostDesktopVideoServices)?.DesktopVideoAvailable==true || NativeVideoAvailable;
        private string? HandleTablet(IHostMediaSession session,IMediaSource? source,string? stream,
            RemoteAccess access,AssistedPeer participant,RemoteRequest request)
        {
            if(stream==null||request.TabletStream!=stream||!(source is DirectVideoBridge)||!source.Active||
                !(session is IHostTabletSession tablet))return "touch_unavailable";
            if(!access.HasTablet||access.Expired||participant.Closing||access.Assisted&&!assistance.Authorizes(participant))
                return "access_denied";
            try{
                if(request.Contacts==null){tablet.SendTablet("cancel",Array.Empty<int>());return "invalid_contacts";}
                tablet.SendTablet(request.Kind??"",request.Contacts);
                return null;
            }catch(ArgumentException){return "invalid_contacts";}
            catch(InvalidOperationException error){return error.Message=="input_busy"?"input_busy":"touch_unavailable";}
            catch(Exception){return "touch_unavailable";}
        }

        private IMediaSource CreateMediaSource(string source,IHostMediaSession session,bool rtc)
        {
            source=OptionStore.NormalizeSource(source);
            IHostDesktopVideoServices? desktop=host as IHostDesktopVideoServices;
            // 统一宿主直接把平台编码帧交给插件，避免原厂辅助进程争用已在服务的四个端口。
            if (source != "compute" && desktop != null && host is IHostPlatformVideoServices platform && platform.PlatformVideoAvailable)
                return new DirectVideoBridge(desktop, session, rtc, host.GetCapabilities().Audio, options!.Read(), platform);
            if(source!="native" && desktop?.DesktopVideoAvailable==true) return new DirectVideoBridge(desktop,session,rtc,host!.GetCapabilities().Audio,options!.Read());
            if(source=="compute")throw new NotSupportedException("compute_unavailable");
            return new NativeVideoBridge(host!.GetCapabilities().NativePeer?session as IHostNativePeerSession:null);
        }
        private static async Task PumpAudioAsync(WebSocket socket, SemaphoreSlim send, IHostMediaSession session, CancellationTokenSource cancel, int protocol)
        {
            try
            {
                while (!cancel.IsCancellationRequested)
                {
                    byte[]? frame = session.ReadAudio(200);
                    if (frame == null) continue;
                    await BinaryAsync(socket,send,frame,1,protocol,cancel.Token).ConfigureAwait(false);
                }
            }
            catch (Exception) when (cancel.IsCancellationRequested) { }
            catch (Exception) { cancel.Cancel(); socket.Abort(); }
        }
        internal static bool IsLocalOriginalBind(string text)=>IPAddress.TryParse(text,out var ip)&&OriginalNetwork.Assigned(ip);
        private async Task WaitNativeIdleAsync(CancellationToken token) {
            for(int retry=0;retry<50&&host!.GetCapabilities().UnavailableReason=="native_session_active";retry++)await Task.Delay(100,token).ConfigureAwait(false);
        }
        private static string Json<T>(T value) {
            using(var stream=new MemoryStream()) { new DataContractJsonSerializer(typeof(T)).WriteObject(stream,value); return Encoding.UTF8.GetString(stream.ToArray()); }
        }
        private static T Deserialize<T>(byte[] value) {
            using(var stream=new MemoryStream(value))return (T)new DataContractJsonSerializer(typeof(T)).ReadObject(stream)!;
        }
        private static async Task BinaryAsync(WebSocket socket,SemaphoreSlim send,byte[] bytes,byte kind,int protocol,CancellationToken token) {
            if(protocol==2) { var framed=new byte[bytes.Length+1];framed[0]=kind;Buffer.BlockCopy(bytes,0,framed,1,bytes.Length);bytes=framed; }
            await send.WaitAsync(token).ConfigureAwait(false);
            try { using(var timeout=CancellationTokenSource.CreateLinkedTokenSource(token)) { timeout.CancelAfter(kind==4?10000:2000);await socket.SendAsync(new ArraySegment<byte>(bytes),WebSocketMessageType.Binary,true,timeout.Token).ConfigureAwait(false); } }
            finally { send.Release(); }
        }
        private async Task BroadcastAsync(RemoteReply reply,CancellationToken token,bool telemetryOnly=false) {
            KeyValuePair<WebSocket,SemaphoreSlim>[] peers;lock(gate) peers=authenticated.Where(peer=>(reply.Scope!="host.auth"||accessBySocket[peer.Key].Profile==null)&&(reply.Type!="config.current"||modernPeers.Contains(peer.Key))&&(reply.Type!="monitor.current"||monitorPeers.Contains(peer.Key))&&(!telemetryOnly||telemetryPeers.Contains(peer.Key))).ToArray();
            await Task.WhenAll(peers.Select(async peer => { try { using(var timeout=CancellationTokenSource.CreateLinkedTokenSource(token)) { timeout.CancelAfter(2000);await ReplyAsync(peer.Key,peer.Value,reply,timeout.Token).ConfigureAwait(false); } } catch(Exception) { peer.Key.Abort(); } })).ConfigureAwait(false);
        }
        private async Task StartTelemetryAsync(WebSocket peer,CancellationToken token) {
            await telemetryGate.WaitAsync(token).ConfigureAwait(false);
            try {
                lock(gate)telemetryPeers.Add(peer);
                if(telemetry != null && !telemetry.HasExited) return;
                LocalWorker.Stop(telemetry);
                telemetry=LocalWorker.Start(config.FeaturesPath,"");
                var current=telemetry;
                telemetryOutput=Task.Run(async () => {
                    try {
                        string? line;
                        while((line=await current.StandardOutput.ReadLineAsync().ConfigureAwait(false))!=null) {
                            if(line.Length>65536) throw new InvalidDataException("监控数据过大");
                            await BroadcastAsync(new RemoteReply { Type="telemetry.sample",Data=line },stop!.Token,true).ConfigureAwait(false);
                        }
                    } catch(Exception) when(stop!.IsCancellationRequested) { }
                });
            } finally { telemetryGate.Release(); }
        }
        private async Task RemoveTelemetryAsync(WebSocket peer) {
            await telemetryGate.WaitAsync().ConfigureAwait(false);
            try {
                lock(gate) { telemetryPeers.Remove(peer); if(telemetryPeers.Count>0)return; }
                LocalWorker.Stop(telemetry);telemetry=null;
                if(telemetryOutput!=null)try{await telemetryOutput.ConfigureAwait(false);}catch(Exception){}
                telemetryOutput=null;
            } finally { telemetryGate.Release(); }
        }
        private static async Task<RemoteRequest> ReceiveAsync(WebSocket socket, CancellationToken token)
        {
            byte[] bytes = new byte[16384];
            using (var message = new MemoryStream()) {
            WebSocketReceiveResult result;
            WebSocketMessageType firstType = WebSocketMessageType.Close;
            bool started = false;
            do
            {
                result = await socket.ReceiveAsync(new ArraySegment<byte>(bytes), token).ConfigureAwait(false);
                if (result.MessageType == WebSocketMessageType.Close) throw new IOException("客户端已关闭连接");
                if (!started) { firstType = result.MessageType; started = true; }
                else if (result.MessageType != firstType) throw new InvalidDataException("消息帧类型不一致");
                message.Write(bytes, 0, result.Count);
                // 文本控制消息上限 1 MiB；图片剪贴板二进制帧（前缀 4 + PNG）上限 8 MiB + 1。
                int limit = firstType == WebSocketMessageType.Binary ? (8 * 1024 * 1024 + 1) : (1024 * 1024);
                if (message.Length > limit) throw new InvalidDataException("消息过大");
            } while (!result.EndOfMessage);
            if (firstType == WebSocketMessageType.Binary)
            {
                byte[] raw = message.ToArray();
                if (raw.Length < 1 || raw[0] != 4) throw new InvalidDataException("不支持的二进制消息类型");
                byte[] payload = new byte[raw.Length - 1];
                Buffer.BlockCopy(raw, 1, payload, 0, payload.Length);
                return new RemoteRequest { Type = "clipboard.image.binary", BinaryData = payload };
            }
            message.Position = 0;
            return (RemoteRequest)new DataContractJsonSerializer(typeof(RemoteRequest)).ReadObject(message)!;
            }
        }
        /// <summary>校验经由 WebRTC DataChannel 收到的控制消息：仅允许授权输入且拒绝非输入管理指令。</summary>
        internal static bool IsControlChannelAllowed(RemoteRequest? request, RemoteAccess access)
        {
            if (request == null || access == null || access.Expired) return false;
            if (request.Type == "input.release") return true;
            if (request.Type != "input.send") return false;
            if (request.Kind == "TextInput" && (string.IsNullOrEmpty(request.Data) || request.Data!.Length > 4096)) return false;
            return access.Allows(request);
        }

        /// <summary>过滤连续指针更新中的乱序旧包，同时绝不丢弃离散按键/滚轮/释放边沿。</summary>
        internal sealed class PointerSequenceGate
        {
            private long lastPointerSequence;
            private readonly object sync = new object();
            internal bool Accept(RemoteRequest request)
            {
                if (request.Type != "input.send" || request.Sequence <= 0) return true;
                if (request.Kind != "MouseMove" && request.Kind != "MouseAbs") return true;
                lock (sync)
                {
                    if (request.Sequence <= lastPointerSequence) return false;
                    lastPointerSequence = request.Sequence;
                    return true;
                }
            }
        }

        private async Task HandleRtcControlAsync(string? raw, RemoteAccess access, AssistedPeer participant, IMediaSource currentVideo, IHostMediaSession session, InputTiming inputTiming, PointerSequenceGate pointerGate, CancellationToken token)
        {
            if (string.IsNullOrEmpty(raw) || raw!.Length > 4096 || token.IsCancellationRequested || !assistance.Authorizes(participant)) return;
            RemoteRequest request;
            try { request = Deserialize<RemoteRequest>(Encoding.UTF8.GetBytes(raw)); }
            catch (Exception) { return; }
            if (!IsControlChannelAllowed(request, access) || !pointerGate.Accept(request)) return;
            try
            {
                if (request.Type == "input.release")
                {
                    if (currentVideo.Active) currentVideo.Send(request);
                    else session.ReleaseInput();
                    inputTiming.Reset();
                    return;
                }
                if (request.Kind == "TextInput")
                {
                    session.SendInput(new HostInputCommand { Kind = HostInputKind.TextInput, Text = request.Data });
                    return;
                }
                if (currentVideo.Active)
                {
                    await inputTiming.BeforeAsync(request.Kind, request.Code, token).ConfigureAwait(false);
                    currentVideo.Send(request);
                    inputTiming.Delivered(request.Kind, request.Code);
                    return;
                }
                if (!Enum.TryParse(request.Kind, false, out HostInputKind kind) || !Enum.IsDefined(typeof(HostInputKind), kind)) return;
                await inputTiming.BeforeAsync(request.Kind, request.Code, token).ConfigureAwait(false);
                session.SendInput(new HostInputCommand
                {
                    Kind = kind, VirtualDesktop = request.VirtualDesktop, Code = request.Code,
                    X = request.X, Y = request.Y, Buttons = request.Buttons,
                    LeftTrigger = request.LeftTrigger, RightTrigger = request.RightTrigger,
                    LeftX = request.LeftX, LeftY = request.LeftY, RightX = request.RightX, RightY = request.RightY
                });
                inputTiming.Delivered(request.Kind, request.Code);
            }
            catch (Exception) { /* 单条非法或瞬时冲突输入丢弃，不中断媒体管道。 */ }
        }

        private static async Task ReplyAsync(WebSocket socket, SemaphoreSlim send, RemoteReply reply, CancellationToken token)
        {
            byte[] bytes;
            using (MemoryStream stream = new MemoryStream()) { new DataContractJsonSerializer(typeof(RemoteReply)).WriteObject(stream, reply); bytes = stream.ToArray(); }
            await send.WaitAsync(token).ConfigureAwait(false);
            try { await socket.SendAsync(new ArraySegment<byte>(bytes), WebSocketMessageType.Text, true, token).ConfigureAwait(false); }
            finally { send.Release(); }
        }
        [DataContract]
        private sealed class SnapshotMetadata
        {
            [DataMember(Name = "capture")] public string Capture { get; set; } = "";
            [DataMember(Name = "width")] public int Width { get; set; }
            [DataMember(Name = "height")] public int Height { get; set; }
        }

        private async Task HandleSnapshotAsync(WebSocket socket, SemaphoreSlim send, RemoteRequest request, int protocol, CancellationToken token)
        {
            string mode;
            int quality;
            try
            {
                mode = DirectScreenCapture.NormalizeMode(request.Capture);
                quality = DirectScreenCapture.NormalizeQuality(request.Quality);
            }
            catch (ArgumentException ex)
            {
                await ReplyAsync(socket, send, new RemoteReply { Type = "operation.error", Id = request.Id, Error = "invalid_snapshot_request", Data = ex.Message }, token).ConfigureAwait(false);
                return;
            }
            DirectScreenCapture captureService = screenCapture ?? throw new ObjectDisposedException(nameof(RemoteGamepadPlugin));
            string? requestId = request.Id;
            await ReplyAsync(socket, send, new RemoteReply { Type = "desktop.pending", Id = requestId }, token).ConfigureAwait(false);
            _ = Task.Run(async () =>
            {
                bool acquired = false;
                try
                {
                    acquired = await snapshotGate.WaitAsync(10000, token).ConfigureAwait(false);
                    if (!acquired) throw new TimeoutException("抓屏并发排队超时");
                    token.ThrowIfCancellationRequested();
                    CapturedFrame frame = captureService.Capture(mode, quality);
                    await BinaryAsync(socket, send, frame.Data, 3, protocol, token).ConfigureAwait(false);
                    string metadata = Json(new SnapshotMetadata { Capture = frame.Capture, Width = frame.Width, Height = frame.Height });
                    await ReplyAsync(socket, send, new RemoteReply { Type = "desktop.ready", Id = requestId, Data = metadata }, token).ConfigureAwait(false);
                }
                catch (Exception ex) when (!(ex is OperationCanceledException && token.IsCancellationRequested))
                {
                    if (!string.IsNullOrEmpty(dataDirectory))
                    {
                        try { File.WriteAllText(Path.Combine(dataDirectory!, "last-snapshot-error.log"), ex.ToString()); } catch (Exception) { }
                    }
                    try { await ReplyAsync(socket, send, new RemoteReply { Type = "operation.error", Id = requestId, Error = "snapshot_failed", Data = ex.Message }, token).ConfigureAwait(false); } catch (Exception) { }
                }
                finally
                {
                    if (acquired) snapshotGate.Release();
                }
            }, token);
        }

        public PluginWebPage? GetPage(string relativePath)
        {
            if (relativePath != "/") return null;
            return new PluginWebPage { ContentType = "text/html", Content = RemoteGamepadPage.Content.Value };
        }
        public void Stop()
        {
            if (listener == null) return;
            StopRelayTray();
            power?.Dispose();
            stop!.Cancel();
            lock (relayServiceGate)
            {
                originalRelay?.Dispose();originalRelay=null;originalRelayError=null;
                originalGateway?.Dispose();originalGateway=null;originalGatewayError=null;
            }
            screenCapture?.Dispose(); screenCapture = null;
            listener.Close();
            StopTunnelPluginListener();
            lock (gate) foreach (WebSocket socket in connections) socket.Abort();
            try { accept?.GetAwaiter().GetResult(); } catch (Exception) { }
            try { clipboardWatcher?.GetAwaiter().GetResult(); } catch (Exception) { }
            Task[] pending;
            lock (gate) pending = workers.ToArray();
            try{if (!Task.WaitAll(pending, 10000)) throw new TimeoutException("插件会话清理超时");}
            finally{workstation.Stop();monitors?.Dispose();monitors=null;}
            LocalWorker.Stop(telemetry);telemetry=null;
            try{telemetryOutput?.GetAwaiter().GetResult();}catch(Exception){}
            listener = null; stop.Dispose(); stop = null; host = null;
        }
    }
}
