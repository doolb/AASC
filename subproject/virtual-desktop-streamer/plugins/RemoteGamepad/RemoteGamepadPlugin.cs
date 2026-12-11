using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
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
    [DataContract]
    public sealed class RemoteRequest
    {
        [DataMember(Name = "type")] public string Type { get; set; } = "";
        [DataMember(Name="nativeComputeEnabled",EmitDefaultValue=false)] public bool? NativeComputeEnabled { get; set; }
        [DataMember(Name="mediaSource",EmitDefaultValue=false)] public string? MediaSource { get; set; }
        [DataMember(Name="encodingResolution",EmitDefaultValue=false)] public string? EncodingResolution { get; set; }
        [DataMember(Name="maxWidth")] public int MaxWidth { get; set; }
        [DataMember(Name="maxHeight")] public int MaxHeight { get; set; }
        [DataMember(Name="monitorMode", EmitDefaultValue=false)] public string? MonitorMode { get; set; }
        [DataMember(Name="target", EmitDefaultValue=false)] public string? Target { get; set; }
        [DataMember(Name="width")] public int Width { get; set; }
        [DataMember(Name="height")] public int Height { get; set; }
        [DataMember(Name = "scope", EmitDefaultValue=false)] public string? Scope { get; set; }
        [DataMember(Name = "id", EmitDefaultValue=false)] public string? Id { get; set; }
        [DataMember(Name = "protocol")] public int Protocol { get; set; }
        [DataMember(Name = "data", EmitDefaultValue=false)] public string? Data { get; set; }
        [DataMember(Name = "token")] public string? Token { get; set; }
        [DataMember(Name = "virtualDesktop")] public bool VirtualDesktop { get; set; }
        [DataMember(Name = "autoSleep")] public bool AutoSleep { get; set; }
        [DataMember(Name = "enabled", EmitDefaultValue = false)] public bool? Enabled { get; set; }
        [DataMember(Name = "browserBandwidth",EmitDefaultValue=false)] public string? BrowserBandwidth { get; set; }
        [DataMember(Name = "stunServer",EmitDefaultValue=false)] public string? StunServer { get; set; }
        [DataMember(Name = "mediaUdpPort",EmitDefaultValue=false)] public int? MediaUdpPort { get; set; }
        [DataMember(Name = "originalBind",EmitDefaultValue=false)] public string? OriginalBind { get; set; }
        [DataMember(Name = "capture", EmitDefaultValue = false)] public string? Capture { get; set; }
        [DataMember(Name = "quality")] public int Quality { get; set; }
        [DataMember(Name = "kind")] public string? Kind { get; set; }
        [DataMember(Name = "code")] public int Code { get; set; }
        [DataMember(Name = "x")] public float X { get; set; }
        [DataMember(Name = "y")] public float Y { get; set; }
        [DataMember(Name = "buttons")] public int Buttons { get; set; }
        [DataMember(Name = "leftTrigger")] public int LeftTrigger { get; set; }
        [DataMember(Name = "rightTrigger")] public int RightTrigger { get; set; }
        [DataMember(Name = "leftX")] public int LeftX { get; set; }
        [DataMember(Name = "leftY")] public int LeftY { get; set; }
        [DataMember(Name = "rightX")] public int RightX { get; set; }
        [DataMember(Name = "rightY")] public int RightY { get; set; }
        [DataMember(Name = "absolutePointerMode")] public string? AbsolutePointerMode { get; set; }
        [IgnoreDataMember] public byte[]? BinaryData { get; set; }
    }

    [DataContract]
    internal sealed class HostAuthenticationReply
    {
        [DataMember(Name="supported")] public bool Supported { get; set; }
        [DataMember(Name="configured")] public bool Configured { get; set; }
        [DataMember(Name="revision")] public long Revision { get; set; }
        // 旧版统一网页未识别 scope，仍须看到同一个权威 autoSleep，不能误清空其界面状态。
        [DataMember(Name="autoSleep")] public bool AutoSleep { get; set; }
    }

    [DataContract]
    public sealed class RemoteReply
    {
        [DataMember(Name = "type")] public string Type { get; set; } = "";
        [DataMember(Name = "scope", EmitDefaultValue=false)] public string? Scope { get; set; }
        [DataMember(Name = "authentication", EmitDefaultValue=false)] public HostAuthenticationState? Authentication { get; set; }
        [DataMember(Name = "id", EmitDefaultValue=false)] public string? Id { get; set; }
        [DataMember(Name = "protocol")] public int Protocol { get; set; }
        [DataMember(Name = "data", EmitDefaultValue=false)] public string? Data { get; set; }
        [DataMember(Name = "error", EmitDefaultValue = false)] public string? Error { get; set; }
        [DataMember(Name = "video")] public bool Video { get; set; }
        [DataMember(Name = "webrtc")] public bool WebRtc { get; set; }
        [DataMember(Name = "originalTunnel", EmitDefaultValue=false)] public bool OriginalTunnel { get; set; }
        [DataMember(Name = "originalGatewayRunning", EmitDefaultValue=false)] public bool OriginalGatewayRunning { get; set; }
        [DataMember(Name = "originalGatewayError", EmitDefaultValue=false)] public string? OriginalGatewayError { get; set; }
        [DataMember(Name = "originalRelayRunning", EmitDefaultValue=false)] public bool OriginalRelayRunning { get; set; }
        [DataMember(Name = "originalRelayConnected", EmitDefaultValue=false)] public bool OriginalRelayConnected { get; set; }
        [DataMember(Name = "originalRelayError", EmitDefaultValue=false)] public string? OriginalRelayError { get; set; }
        [DataMember(Name = "snapshot")] public bool Snapshot { get; set; }
        [DataMember(Name = "captures", EmitDefaultValue = false)] public string[]? Captures { get; set; }
        [DataMember(Name = "telemetry")] public bool Telemetry { get; set; }
        [DataMember(Name = "power")] public bool Power { get; set; }
        [DataMember(Name = "audio")] public bool Audio { get; set; }
        [DataMember(Name = "input")] public bool Input { get; set; }
        [DataMember(Name = "gamepad")] public bool Gamepad { get; set; }
        [DataMember(Name = "rumble")] public bool Rumble { get; set; }
        [DataMember(Name = "clipboard")] public bool Clipboard { get; set; }
        [DataMember(Name = "clipboardImage")] public bool ClipboardImage { get; set; }
        [DataMember(Name = "textInput")] public bool TextInput { get; set; }
        [DataMember(Name = "sequence", EmitDefaultValue = false)] public long Sequence { get; set; }
        [DataMember(Name = "size", EmitDefaultValue = false)] public int Size { get; set; }
        [DataMember(Name = "sampleRate")] public int SampleRate { get; set; }
        [DataMember(Name = "channels")] public int Channels { get; set; }
        [DataMember(Name = "bitsPerSample")] public int BitsPerSample { get; set; }
    }

    [DataContract]
    public sealed class RemoteConfig
    {
        [DataMember(Name = "port")] public int Port { get; set; } = 38960;
        [DataMember(Name = "corePath")] public string CorePath { get; set; } = "";
        [DataMember(Name = "browserMediaPath")] public string BrowserMediaPath { get; set; } = "";
        [DataMember(Name = "featuresPath")] public string FeaturesPath { get; set; } = "";
        [DataMember(Name = "assembliesDirectory")] public string AssembliesDirectory { get; set; } = "";
        [DataMember(Name = "ffmpegPath")] public string FfmpegPath { get; set; } = "";
        [DataMember(Name = "account")] public string Account { get; set; } = "";
    }

    /// <summary>插件内置端口服务；无外部服务端进程，所有采集与注入均通过宿主能力代理。</summary>
    public sealed class RemoteGamepadPlugin : IStreamerPlugin, IPluginWebProvider
    {
        private readonly object gate = new object();
        private readonly HashSet<WebSocket> connections = new HashSet<WebSocket>();
        private readonly HashSet<Task> workers = new HashSet<Task>();
        private HttpListener? listener;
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
        private readonly HashSet<WebSocket> modernPeers=new HashSet<WebSocket>();
        private readonly HashSet<WebSocket> telemetryPeers=new HashSet<WebSocket>();
        private readonly Dictionary<WebSocket, SemaphoreSlim> authenticated = new Dictionary<WebSocket, SemaphoreSlim>();
        private readonly SemaphoreSlim configGate = new SemaphoreSlim(1,1);
        private readonly SemaphoreSlim telemetryGate = new SemaphoreSlim(1,1);
        private readonly SemaphoreSlim snapshotGate = new SemaphoreSlim(1, 1);
        private System.Diagnostics.Process? telemetry;
        private Task? telemetryOutput;
        private DirectScreenCapture? screenCapture;
        private VirtualMonitorControl? monitors;
        private readonly HashSet<WebSocket> monitorPeers = new HashSet<WebSocket>();
        private readonly Dictionary<WebSocket, IHostClipboardSession> clipboardPeers = new Dictionary<WebSocket, IHostClipboardSession>();
        private Task? clipboardWatcher;
        private long lastClipboardSequence = -1;

        public void Start(PluginContext context)
        {
            if (listener != null) throw new InvalidOperationException("插件已启动");
            host = context.HostMedia ?? throw new InvalidOperationException("宿主未提供媒体接口");
            dataDirectory = context.DataDirectory;
            HostMediaCapabilities capabilities = host.GetCapabilities();
            if (!capabilities.Audio && !capabilities.Input && capabilities.UnavailableReason != "native_session_active") throw new InvalidOperationException("需要安装媒体桥接补丁");
            config = new RemoteConfig();
            options = new OptionStore(context.DataDirectory);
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
            foreach (string prefix in ListenerAddress.HttpPrefixes(capabilities.ListenAddress, config.Port))
                listener.Prefixes.Add(prefix);
            stop = new CancellationTokenSource();
            try {
                listener.Start(); screenCapture = new DirectScreenCapture();
                monitors = new VirtualMonitorControl(host as IHostVirtualMonitorServices,
                    () => options!.Read().VirtualMonitor ?? new VirtualMonitorOptions(),
                    state => BroadcastAsync(new RemoteReply { Type="monitor.current", Data=Json(state), Error=state.Error }, stop.Token));
                monitors.Start(); accept = Task.Run(AcceptAsync);
                originalGatewayError=null;
                try {originalGateway=OriginalGatewayService.Start(context.DataDirectory,config.BrowserMediaPath,config.Port);}
                catch(Exception){originalGatewayError="gateway_start_failed";}
                originalRelayError=null;
                try {originalRelay=OriginalReverseService.Start(context.DataDirectory,config.BrowserMediaPath,originalGateway);}
                catch(Exception){originalRelayError="reverse_start_failed";}
            }
            catch { monitors?.Dispose(); monitors = null; screenCapture?.Dispose(); screenCapture = null; listener.Close(); listener = null; stop.Dispose(); stop = null; throw; }
        }

        private async Task AcceptAsync()
        {
            while (!stop!.IsCancellationRequested)
            {
                HttpListenerContext context;
                try { context = await listener!.GetContextAsync().ConfigureAwait(false); }
                catch (Exception) when (stop.IsCancellationRequested) { break; }
                lock (gate)
                {
                    workers.RemoveWhere(task => task.IsCompleted);
                    if (workers.Count >= 12) { context.Response.StatusCode = 503; context.Response.Close(); continue; }
                    // 独立处理认证和媒体，慢客户端不能阻塞整个监听器。
                    workers.Add(Task.Run(() => HandleAsync(context)));
                }
            }
        }

        private async Task HandleAsync(HttpListenerContext context)
        {
            string mediaAddress = string.Empty;
            WebSocket? socket = null;
            IHostMediaSession? session = null;
            Task? audio = null;
            CancellationTokenSource? audioCancel = null;
            Task? feedback = null;
            bool counted = false;
            int protocol = 1;
            IMediaSource? video = null;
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
                    video?.Dispose();video=null;rtc=null;rtcRequestId=null;mediaOperation=null;mediaCancel?.Dispose();mediaCancel=null;
                    inputTiming.Reset();
                }
                try
                {
                    if (context.Request.HttpMethod == "GET" && context.Request.Url!.AbsolutePath == "/" && !context.Request.IsWebSocketRequest)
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
                    bool bearerAuthenticated=first.Type=="session.authenticate" && first.Token!=null && host!.Authenticate("Bearer "+first.Token);
                    bool localAllowed=LoopbackAccessPolicy.IsAllowed(context.Request, host!.GetCapabilities().ManagementPort);
                    bool authenticated = first.Type == "session.authenticate" && (
                        localAllowed || bearerAuthenticated ||
                        (!string.IsNullOrWhiteSpace(first.Token) && (host as IHostAccountAuthentication)?.AuthenticateAccount(first.Token!) == true));
                    first.Token = null;
                    if (!authenticated) { await ReplyAsync(socket, send, new RemoteReply { Type = "session.error", Error = "unauthorized" }, cancel.Token).ConfigureAwait(false); return; }
                    mediaAddress = ListenerAddress.MediaAddress(host!.GetCapabilities().ListenAddress, context.Request.LocalEndPoint?.Address);
                    protocol = first.Protocol == 2 ? 2 : 1;
                    bool originalAllowed=protocol==2 && localAllowed && bearerAuthenticated;
                    session = host!.OpenSession();
                    lock(gate) { this.authenticated.Add(socket, send); if(protocol==2)modernPeers.Add(socket); }
                    power!.Connect(); counted=true;
                    HostMediaCapabilities capabilities = host.GetCapabilities();
                    await ReplyAsync(socket, send, new RemoteReply { Type = "session.ready", Protocol=protocol,
                        Authentication=(host as IHostAuthenticationSettings)?.GetAuthenticationState(),
                        WebRtc=File.Exists(config.BrowserMediaPath)&&VideoAvailable,
                        OriginalTunnel=originalAllowed && File.Exists(config.BrowserMediaPath),
                        OriginalGatewayRunning=originalGateway?.Running==true,OriginalGatewayError=originalGatewayError??(originalGateway!=null && !originalGateway.Running?"gateway_stopped":null),
                        OriginalRelayRunning=originalRelay?.Running==true,OriginalRelayConnected=originalRelay?.Connected==true,OriginalRelayError=originalRelayError??(originalRelay!=null && !originalRelay.Running?"reverse_stopped":null),
                        Video=VideoAvailable,
                        Snapshot=DirectScreenCapture.IsSupported,
                        Captures=DirectScreenCapture.SupportedCaptures,
                        Telemetry=File.Exists(config.FeaturesPath),Power=Environment.OSVersion.Platform==PlatformID.Win32NT, Audio = capabilities.Audio, Input = capabilities.Input, Gamepad = capabilities.Gamepad, Rumble = capabilities.Rumble, Clipboard = capabilities.Clipboard, ClipboardImage = capabilities.ClipboardImage, TextInput = capabilities.TextInput }, cancel.Token).ConfigureAwait(false);
                    if(protocol==2) await ReplyAsync(socket,send,new RemoteReply { Type="config.current",Data=Json(options!.Read()) },cancel.Token).ConfigureAwait(false);
                    if(protocol==2 && host is IHostNativeEncoderSettings nativeSettings)
                        await ReplyAsync(socket,send,new RemoteReply {Type="config.current",Scope="video.nativeEncoder",Data=Json(nativeSettings.GetNativeEncoderState())},cancel.Token).ConfigureAwait(false);
                    if(protocol==2) feedback = Task.Run(async () => {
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
                        switch (request.Type)
                        {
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
                                if(host!.GetCapabilities().UnavailableReason=="native_session_active") {await ReplyAsync(socket,send,new RemoteReply{Type="operation.error",Id=request.Id,Error="native_session_active"},cancel.Token).ConfigureAwait(false);break;}
                                string originalBind=request.OriginalBind??"127.0.0.1";
                                if(!IsLocalOriginalBind(originalBind)) {await ReplyAsync(socket,send,new RemoteReply{Type="operation.error",Id=request.Id,Error="invalid_original_bind"},cancel.Token).ConfigureAwait(false);break;}
                                if(originalWatch?.IsCompleted==true)await StopOriginalAsync().ConfigureAwait(false);
                                if(original!=null) {await ReplyAsync(socket,send,new RemoteReply{Type="operation.error",Id=request.Id,Error="original_already_started"},cancel.Token).ConfigureAwait(false);break;}
                                string originalRequestId=request.Id!;
                                OriginalTunnelSession current;
                                try {
                                    var ice=options!.Read();
                                    current=OriginalTunnelSession.Start(config.BrowserMediaPath,originalBind,message=>{message.Id=originalRequestId;return ReplyAsync(socket,send,message,cancel.Token);},cancel.Token,ice.StunServer,ice.MediaUdpPort);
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
                            case "rtc.stop": await StopVideoAsync().ConfigureAwait(false);await WaitNativeIdleAsync(cancel.Token).ConfigureAwait(false);break;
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
                                            currentRtc=rtc=new WebRtcBridge(config.BrowserMediaPath,mediaAddress,
                                                message=>{
                                                    if(message.Type=="rtc.encoding") {
                                                        var encoding=Deserialize<NativeInput>(Encoding.UTF8.GetBytes(message.Data!));
                                                        currentVideo.ConfigureMedia(encoding.Bitrate,encoding.ForceKeyFrame);return Task.CompletedTask;
                                                    }
                                                    message.Id=requestId;return ReplyAsync(socket,send,message,operationToken);
                                                },operationToken,bandwidth!,ice.StunServer,ice.MediaUdpPort);
                                            await currentRtc.SignalAsync(request).ConfigureAwait(false);
                                        }
                                        await currentVideo.StartAsync(config,mediaAddress,dataDirectory!,async (kind, bytes) => {
                                            if(kind==8) { await ReplyAsync(socket,send,new RemoteReply {Type="video.stats",Id=requestId,Data=Encoding.UTF8.GetString(bytes)},operationToken).ConfigureAwait(false);return; }
                                            if(kind==6) { if(currentRtc!=null)return; await ReplyAsync(socket,send,new RemoteReply { Type="video.format",Data=Encoding.UTF8.GetString(bytes) },operationToken).ConfigureAwait(false);return; }
                                            if(kind==7) { if(bytes.Length==8) await ReplyAsync(socket,send,new RemoteReply { Type="input.feedback",Data=BitConverter.ToSingle(bytes,0).ToString(System.Globalization.CultureInfo.InvariantCulture)+","+BitConverter.ToSingle(bytes,4).ToString(System.Globalization.CultureInfo.InvariantCulture) },operationToken).ConfigureAwait(false); return; }
                                            if(currentRtc!=null && (kind==1||kind==2||kind==4)) { await currentRtc.PacketAsync(kind,bytes).ConfigureAwait(false);return; }
                                            await BinaryAsync(socket,send,bytes,kind,protocol,operationToken).ConfigureAwait(false);
                                        },operationToken,false,bandwidth).ConfigureAwait(false);
                                        await ReplyAsync(socket,send,new RemoteReply { Type="video.ready",Id=requestId,Data="{\"source\":\""+currentVideo.Source+"\"}" },operationToken).ConfigureAwait(false);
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
                            case "clipboard.get":
                            {
                                if (!(session is IHostClipboardSession clipboard))
                                {
                                    await ReplyAsync(socket, send, new RemoteReply { Type = "operation.error", Id = request.Id, Error = "clipboard_unavailable" }, cancel.Token).ConfigureAwait(false);
                                    break;
                                }
                                HostClipboardSnapshot? snapshot = clipboard.GetClipboardText();
                                await ReplyAsync(socket, send, new RemoteReply { Type = "clipboard.text", Id = request.Id, Data = snapshot?.Text ?? "", Sequence = snapshot?.Sequence ?? 0 }, cancel.Token).ConfigureAwait(false);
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
                                    await ReplyAsync(socket, send, new RemoteReply { Type = "clipboard.image", Id = request.Id, Sequence = snapshot!.Sequence, Size = png.Length }, cancel.Token).ConfigureAwait(false);
                                    await BinaryAsync(socket, send, png, 4, protocol, cancel.Token).ConfigureAwait(false);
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
                                            await ReplyAsync(peer.Key, peer.Value, syncReply, cancel.Token).ConfigureAwait(false);
                                            await BinaryAsync(peer.Key, peer.Value, png, 4, 2, cancel.Token).ConfigureAwait(false);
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
                                    RemoteReply syncReply = new RemoteReply { Type = "clipboard.text", Data = syncedText, Sequence = seq };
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
                                    HostClipboardSnapshot? snapshot = clipboard.GetClipboardText();
                                    if (snapshot != null)
                                    {
                                        lock (gate) if (lastClipboardSequence < 0) lastClipboardSequence = snapshot.Sequence;
                                        await ReplyAsync(socket, send, new RemoteReply { Type = "clipboard.text", Id = request.Id, Data = snapshot.Text, Sequence = snapshot.Sequence }, cancel.Token).ConfigureAwait(false);
                                    }
                                }
                                break;
                            }
                            case "session.ping": await ReplyAsync(socket, send, new RemoteReply { Type = "session.pong",Id=request.Id }, cancel.Token).ConfigureAwait(false); break;
                            default: throw new InvalidDataException("未知消息类型");
                        }
                    }
                }
                catch (Exception ex)
                {
                    // 仅记录已认证会话的宿主操作故障，认证帧及令牌从不写入日志。
                    if (session != null && !(ex is WebSocketException) && !(ex is OperationCanceledException))
                        try { File.WriteAllText(Path.Combine(dataDirectory!, "last-host-error.log"), ex.ToString()); } catch (Exception) { }
                    if (socket?.State == WebSocketState.Open && !cancel.IsCancellationRequested)
                        try { await ReplyAsync(socket, send, new RemoteReply { Type = "session.error", Error = ex is ArgumentException || ex is InvalidDataException ? "invalid_request" : "host_unavailable" }, cancel.Token).ConfigureAwait(false); } catch (Exception) { }
                }
                finally
                {
                    cancel.Cancel();
                    await StopOriginalAsync().ConfigureAwait(false);
                    await StopVideoAsync().ConfigureAwait(false);
                    if(counted) {
                        lock(gate) { authenticated.Remove(socket!);modernPeers.Remove(socket!);monitorPeers.Remove(socket!);clipboardPeers.Remove(socket!); }
                        await RemoveTelemetryAsync(socket!).ConfigureAwait(false);
                        power!.Disconnect();
                    }
                    if(feedback != null) try { await feedback.ConfigureAwait(false); } catch(Exception) { }
                    try { session?.Close(); } catch (Exception) { }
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
        private bool VideoAvailable => (host as IHostDesktopVideoServices)?.DesktopVideoAvailable==true || NativeVideoAvailable;
        private IMediaSource CreateMediaSource(string source,IHostMediaSession session,bool rtc)
        {
            source=OptionStore.NormalizeSource(source);
            IHostDesktopVideoServices? desktop=host as IHostDesktopVideoServices;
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
        internal static bool IsLocalOriginalBind(string text)
        {
            if(!IPAddress.TryParse(text,out var ip) || ip.AddressFamily!=System.Net.Sockets.AddressFamily.InterNetwork)return false;
            byte[] b=ip.GetAddressBytes();
            bool local=b[0]==127 || b[0]==10 || (b[0]==172 && b[1]>=16 && b[1]<=31) || (b[0]==192 && b[1]==168) || (b[0]==169 && b[1]==254);
            if(!local)return false;
            if(IPAddress.IsLoopback(ip))return true;
            return System.Net.NetworkInformation.NetworkInterface.GetAllNetworkInterfaces().SelectMany(n=>n.GetIPProperties().UnicastAddresses).Any(a=>a.Address.Equals(ip));
        }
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
        private void EnsureClipboardWatcher()
        {
            if (clipboardWatcher != null && !clipboardWatcher.IsCompleted) return;
            clipboardWatcher = Task.Run(WatchClipboardAsync);
        }

        private async Task WatchClipboardAsync()
        {
            try
            {
                while (!stop!.IsCancellationRequested)
                {
                    await Task.Delay(300, stop.Token).ConfigureAwait(false);
                    IHostClipboardSession? reader = null;
                    long seen;
                    lock (gate)
                    {
                        if (clipboardPeers.Count == 0) { clipboardWatcher = null; return; }
                        reader = clipboardPeers.Values.FirstOrDefault();
                        seen = lastClipboardSequence;
                    }
                    if (reader == null) continue;
                    HostClipboardSnapshot? changed = null;
                    try
                    {
                        changed = reader is IHostClipboardImageSession imageReader
                            ? imageReader.ReadClipboardAnyChange(seen)
                            : reader.ReadClipboardChange(seen);
                    }
                    catch (ObjectDisposedException) { continue; }
                    catch (Exception) { continue; }
                    if (changed == null || changed.Kind == HostClipboardKind.None) continue;
                    KeyValuePair<WebSocket, SemaphoreSlim>[] targets;
                    lock (gate)
                    {
                        lastClipboardSequence = changed.Sequence;
                        targets = clipboardPeers.Keys
                            .Where(peer => authenticated.ContainsKey(peer))
                            .Select(peer => new KeyValuePair<WebSocket, SemaphoreSlim>(peer, authenticated[peer]))
                            .ToArray();
                    }
                    if (targets.Length == 0) continue;
                    if (changed.Kind == HostClipboardKind.Image && changed.ImagePng != null && changed.ImagePng.Length > 0)
                    {
                        byte[] png = changed.ImagePng;
                        RemoteReply meta = new RemoteReply { Type = "clipboard.image", Sequence = changed.Sequence, Size = png.Length };
                        await Task.WhenAll(targets.Select(async peer =>
                        {
                            try
                            {
                                using (var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop.Token))
                                {
                                    timeout.CancelAfter(10000);
                                    await ReplyAsync(peer.Key, peer.Value, meta, timeout.Token).ConfigureAwait(false);
                                    await BinaryAsync(peer.Key, peer.Value, png, 4, 2, timeout.Token).ConfigureAwait(false);
                                }
                            }
                            catch (Exception) { peer.Key.Abort(); }
                        })).ConfigureAwait(false);
                    }
                    else
                    {
                        RemoteReply reply = new RemoteReply { Type = "clipboard.text", Data = changed.Text, Sequence = changed.Sequence };
                        await Task.WhenAll(targets.Select(async peer =>
                        {
                            try
                            {
                                using (var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop.Token))
                                {
                                    timeout.CancelAfter(2000);
                                    await ReplyAsync(peer.Key, peer.Value, reply, timeout.Token).ConfigureAwait(false);
                                }
                            }
                            catch (Exception) { peer.Key.Abort(); }
                        })).ConfigureAwait(false);
                    }
                }
            }
            catch (OperationCanceledException) { }
            finally
            {
                lock (gate) clipboardWatcher = null;
            }
        }

        private async Task BroadcastAsync(RemoteReply reply,CancellationToken token,bool telemetryOnly=false) {
            KeyValuePair<WebSocket,SemaphoreSlim>[] peers;lock(gate) peers=authenticated.Where(peer=>(reply.Type!="config.current"||modernPeers.Contains(peer.Key))&&(reply.Type!="monitor.current"||monitorPeers.Contains(peer.Key))&&(!telemetryOnly||telemetryPeers.Contains(peer.Key))).ToArray();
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
            using (Stream stream = typeof(RemoteGamepadPlugin).Assembly.GetManifestResourceStream("remote-gamepad.html")!)
            using (StreamReader reader = new StreamReader(stream, Encoding.UTF8)) return new PluginWebPage { ContentType = "text/html", Content = reader.ReadToEnd() };
        }
        public void Stop()
        {
            if (listener == null) return;
            power?.Dispose();
            stop!.Cancel();
            originalRelay?.Dispose();originalRelay=null;originalRelayError=null;
            originalGateway?.Dispose();originalGateway=null;originalGatewayError=null;
            monitors?.Dispose(); monitors = null;
            screenCapture?.Dispose(); screenCapture = null;
            listener.Close();
            lock (gate) foreach (WebSocket socket in connections) socket.Abort();
            try { accept?.GetAwaiter().GetResult(); } catch (Exception) { }
            try { clipboardWatcher?.GetAwaiter().GetResult(); } catch (Exception) { }
            Task[] pending;
            lock (gate) pending = workers.ToArray();
            if (!Task.WaitAll(pending, 10000)) throw new TimeoutException("插件会话清理超时");
            LocalWorker.Stop(telemetry);telemetry=null;
            try{telemetryOutput?.GetAwaiter().GetResult();}catch(Exception){}
            listener = null; stop.Dispose(); stop = null; host = null;
        }
    }
}
