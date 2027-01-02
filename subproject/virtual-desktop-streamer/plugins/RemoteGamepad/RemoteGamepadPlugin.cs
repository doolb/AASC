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
        private readonly IAppWindows? appWindows;
        private TaskbarAutoHide? taskbar;
        public RemoteGamepadPlugin() : this(WindowsAppWindows.Supported ? new WindowsAppWindows() : null) { }
        private readonly Func<IOfficeCapture>? openOffice;
        private readonly bool requireCredentials;
        private readonly Func<bool>? canSwitch;
        private readonly IDisplayResolutionBackend? resolutionBackend;
        private readonly Func<(string? Current, RemoteX11DisplayItem[] All)>? readX11Displays;
        private readonly Func<string, bool>? switchX11Display;
        private readonly Func<(int Current, RemoteScreenItem[] All)>? readScreens;
        private readonly Func<int, bool>? switchMonitor;
        private int activeMonitorIndex;

        // 不改变已经发布的插件 SDK。Linux 内嵌宿主显式注入 X11 实现，
        // Windows 的无参入口继续使用当前用户的默认交互桌面。
        internal RemoteGamepadPlugin(IAppWindows? windows, Func<IOfficeCapture>? office = null,
            bool requireCredentials = false, Func<bool>? canSwitch = null,
            IDisplayResolutionBackend? resolutionBackend = null,
            Func<(string? Current, RemoteX11DisplayItem[] All)>? readX11Displays = null,
            Func<string, bool>? switchX11Display = null,
            Func<(int Current, RemoteScreenItem[] All)>? readScreens = null,
            Func<int, bool>? switchMonitor = null)
        {
            appWindows = windows;
            this.canSwitch = canSwitch;
            openOffice = office;
            this.requireCredentials = requireCredentials;
            this.resolutionBackend = resolutionBackend;
            this.readX11Displays = readX11Displays;
            this.switchX11Display = switchX11Display;
            this.readScreens = readScreens ?? (DirectScreenCapture.IsSupported ? ReadWindowsScreens : (Func<(int, RemoteScreenItem[])>?)null);
            this.switchMonitor = switchMonitor ?? (DirectScreenCapture.IsSupported ? SwitchWindowsMonitor : (Func<int, bool>?)null);
            if (openOffice == null && DirectScreenCapture.IsSupported && Environment.UserInteractive)
                openOffice = () => new DirectScreenCapture(() => Volatile.Read(ref activeMonitorIndex));
        }

        private (int Current, RemoteScreenItem[] All) ReadWindowsScreens()
        {
            DirectScreenCapture.MonitorDescriptor[] monitorsList = DirectScreenCapture.EnumerateMonitors();
            if (monitorsList.Length == 0) return (0, Array.Empty<RemoteScreenItem>());
            int current = Volatile.Read(ref activeMonitorIndex);
            if (current < 0 || current >= monitorsList.Length)
            {
                current = 0;
                Volatile.Write(ref activeMonitorIndex, 0);
            }
            RemoteScreenItem[] items = new RemoteScreenItem[monitorsList.Length];
            for (int i = 0; i < monitorsList.Length; i++)
            {
                DirectScreenCapture.MonitorDescriptor m = monitorsList[i];
                items[i] = new RemoteScreenItem
                {
                    Index = m.Index,
                    Width = m.Width,
                    Height = m.Height,
                    Primary = m.Primary,
                    Name = m.DeviceName
                };
            }
            return (current, items);
        }

        private bool SwitchWindowsMonitor(int targetIndex)
        {
            DirectScreenCapture.MonitorDescriptor[] monitorsList = DirectScreenCapture.EnumerateMonitors();
            if (targetIndex < 0 || targetIndex >= monitorsList.Length) return false;
            Volatile.Write(ref activeMonitorIndex, targetIndex);
            return true;
        }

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
        private DisplayResolutionControl? displayResolution;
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
#if LEGACY_PLUGIN_SDK
            // 旧 SDK 仅支持原有的明确 IP 前缀，没有统一宿主的保留 URL 选项。
            reservedLoopback = false;
#else
            reservedLoopback = capabilities.UseReservedLoopbackPrefix;
#endif
            managementPort = capabilities.ManagementPort;
            if (reservedLoopback && capabilities.ListenAddress != "127.0.0.1")
                throw new InvalidDataException("保留 URL 只能用于回环");
            foreach (string prefix in ListenerAddress.HttpPrefixes(reservedLoopback ? "0.0.0.0" : capabilities.ListenAddress, config.Port))
                listener.Prefixes.Add(prefix);
            stop = new CancellationTokenSource();
            try {
                listener.Start(); screenCapture = new DirectScreenCapture(() => Volatile.Read(ref activeMonitorIndex));
                monitors = new VirtualMonitorControl(host as IHostVirtualMonitorServices,
                    () => options!.Read().VirtualMonitor ?? new VirtualMonitorOptions(),
                    state => BroadcastAsync(new RemoteReply { Type="monitor.current", Data=Json(state), Error=state.Error }, stop.Token));
                displayResolution = new DisplayResolutionControl(resolutionBackend);
                // 同一插件的本地、辅助和办公连接看到的是同一个 Windows 任务栏。
                // 未启用时不会查询系统外壳，也不创建定时器。X11 保持原来的窗口能力。
                if (appWindows is WindowsAppWindows) taskbar = new TaskbarAutoHide(new WindowsTaskbar());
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
            catch { taskbar?.Dispose(); taskbar=null; StopRelayTray(); StopTunnelPluginListener(); displayResolution?.Dispose(); displayResolution = null; monitors?.Dispose(); monitors = null; screenCapture?.Dispose(); screenCapture = null; listener.Close(); listener = null; stop.Dispose(); stop = null; throw; }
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
            DisplayResolutionSession? resolutionSession=null;
            SecurityPeer? security=null;
            FileTransferSession? files=null;
            ClipboardFileSession? clipboardFiles=null;
            bool counted = false;
            int protocol = 1;
            OfficeStream? office = null;
            WindowCatalog? windows = null;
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
                    office=null;tabletStream=null;video?.Dispose();video=null;rtc=null;rtcRequestId=null;mediaOperation=null;mediaCancel?.Dispose();mediaCancel=null;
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
                    bool localAllowed=!tunnelOnly&&(!requireCredentials||bearerAuthenticated)&&LoopbackAccessPolicy.IsAllowed(context.Request, host!.GetCapabilities().ManagementPort);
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
                    if(protocol==2&&access.Has("display")&&displayResolution?.Supported==true)resolutionSession=new DisplayResolutionSession();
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
                    // 目录随已认证的插件连接创建。获知能力不会触发枚举，旧客户端没有运行期开销。
                    bool canOffice = protocol == 2 && canMedia && !tunnelOnly && openOffice != null;
                    windows = protocol == 2 && capabilities.Input && access.HasWindowSwitch && appWindows != null
                        && (canSwitch?.Invoke() ?? true)
                        ? new WindowCatalog(appWindows, () => !participant.Closing &&
                            (!access.Assisted || assistance.Authorizes(participant)) && access.Current(dataDirectory!),
                            autoHide: access.HasTaskbarAutoHide ? taskbar : null,
                            onMoveStart: targetId =>
                            {
                                // 远端单窗口触发系统标题栏移动时，立即释放远端左键以终止移动循环，并通知客户端接管拖动本机窗口。
                                if (participant.Closing || cancel.IsCancellationRequested) return;
                                try { session?.SendInput(new HostInputCommand { Kind = HostInputKind.MouseUp, Code = 1 }); }
                                catch (Exception) { }
                                _ = Task.Run(async () =>
                                {
                                    try
                                    {
                                        await ReplyAsync(socket, send, new RemoteReply { Type = "window.moveStart", Target = targetId }, cancel.Token).ConfigureAwait(false);
                                    }
                                    catch (Exception) { }
                                });
                            },
                            onWindowUpdated: (targetId, bounds, title) =>
                            {
                                // 远端聚焦窗口最小化、最大化、位置/尺寸、右键菜单或标题变化时实时推送，消除 1.5s 轮询延迟。
                                if (participant.Closing || cancel.IsCancellationRequested) return;
                                _ = Task.Run(async () =>
                                {
                                    try
                                    {
                                        await ReplyAsync(socket, send, new RemoteReply {
                                            Type = "window.updated", Target = targetId, WindowBounds = bounds,
                                            DesktopWidth = bounds.DesktopWidth, DesktopHeight = bounds.DesktopHeight,
                                            Data = string.IsNullOrEmpty(title) ? null : title
                                        }, cancel.Token).ConfigureAwait(false);
                                    }
                                    catch (Exception) { }
                                });
                            },
                            onCursorChanged: (targetId, cursorId) =>
                            {
                                // 仅在系统标准光标变化时推送单个整数编号，零图片流量。
                                if (participant.Closing || cancel.IsCancellationRequested) return;
                                _ = Task.Run(async () =>
                                {
                                    try
                                    {
                                        await ReplyAsync(socket, send, new RemoteReply {
                                            Type = "window.cursor", Target = targetId, Cursor = cursorId
                                        }, cancel.Token).ConfigureAwait(false);
                                    }
                                    catch (Exception) { }
                                });
                            })
                        : null;
                    // 专用隧道也只能提示普通插件端口。受限回环监听不对外声明局域网地址。
                    string? lan = LanDeviceHint.Resolve(protocol, access, capabilities.ListenAddress, config.Port);
                    string? machineName = null;
                    try
                    {
                        string rawName = (Environment.MachineName ?? "").Trim();
                        if (rawName.Length > 0 && rawName.Length <= 64 && !rawName.Any(char.IsControl))
                            machineName = rawName;
                    }
                    catch (Exception) { }
                    (string? x11Cur, RemoteX11DisplayItem[] x11All) = readX11Displays != null
                        ? readX11Displays()
                        : (null, Array.Empty<RemoteX11DisplayItem>());
                    (int curMon, RemoteScreenItem[] allScreens) = readScreens != null
                        ? readScreens()
                        : (0, Array.Empty<RemoteScreenItem>());
                    await ReplyAsync(socket, send, new RemoteReply { Type = "session.ready", Protocol=protocol,
                        LanAddress=lan, LanPort=lan == null ? 0 : config.Port, HostName=machineName,
                        X11Display=x11Cur, X11Displays=x11All.Length > 0 ? x11All : null,
                        Monitor=allScreens.Length > 0 ? curMon : (int?)null,
                        Screens=allScreens.Length > 0 ? allScreens : null,
                        Office=canOffice, OfficeYuv=canOffice, OfficeRfx=canOffice, WindowSwitch=windows!=null,
                        WindowSingle=windows?.CanSingleWindow==true,
                        WindowMove=windows?.CanWindowMove==true,
                        TaskbarAutoHide=windows?.CanHideTaskbar==true,
                        WorkstationLock=security?.MayLock==true,EndpointMute=security?.MayMute==true,
                        SessionDisplay=display!=null,DisplayResolution=resolutionSession!=null,Annotations=annotator!=null,MediaTurn=turnLease!=null,MediaTurnTcp=turnLease?.Tcp==true,
                        Shortcuts=access.HasShortcuts,AssistanceHost=participant.Host,Assisted=participant.Assisted,ControllerCount=protocol==2?assistance.Count:null,
                        FileRead=access.Delegated("files.read"),FileWrite=access.Delegated("files.write"),FileLimit=files==null?0:FileTransferSession.Limit,
                        Access=access.Profile?.Allow,AccessExpiresAt=access.Profile?.ExpiresAt??0,
                        Authentication=access.Profile!=null?null:(host as IHostAuthenticationSettings)?.GetAuthenticationState(),
                        WebRtc=canMedia&&File.Exists(config.BrowserMediaPath)&&VideoAvailable,
                        OriginalTunnel=originalAllowed && File.Exists(config.BrowserMediaPath),
                        OriginalTunnelPlugin=originalAllowed && File.Exists(config.BrowserMediaPath) && tunnelPluginPort>0,
                        OriginalTunnelForward=originalAllowed && File.Exists(config.BrowserMediaPath),
                        OriginalTunnelQuic=originalAllowed && File.Exists(config.BrowserMediaPath) && HasOfficeTransport(config.BrowserMediaPath),
                        OriginalAccount=originalAllowed && !string.IsNullOrWhiteSpace(config.Account) ? config.Account.Trim() : null,
                        OriginalGatewayRunning=originalGateway?.Running==true,OriginalGatewayError=originalGatewayError??(originalGateway!=null && !originalGateway.Running?"gateway_stopped":null),
                        OriginalRelayRunning=originalRelay?.Running==true,OriginalRelayConnected=originalRelay?.Connected==true,OriginalRelayError=originalRelayError??(originalRelay!=null && !originalRelay.Running?"reverse_stopped":null),
                        Video=canMedia&&VideoAvailable,
                        Snapshot=canMedia&&DirectScreenCapture.IsSupported,
                        Captures=DirectScreenCapture.SupportedCaptures,
                        Telemetry=access.Has("telemetry")&&File.Exists(config.FeaturesPath),Power=access.Has("power")&&Environment.OSVersion.Platform==PlatformID.Win32NT,
                        Audio=canMedia&&capabilities.Audio,Input=canInput&&capabilities.Input,Gamepad=canInput&&capabilities.Gamepad,Rumble=canInput&&capabilities.Rumble,
                        Pen=canInput&&capabilities.Input&&IsPenAvailable(session),PenBackend=canInput&&capabilities.Input?ReadPenBackend(session):null,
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
                        if(request.Type is "window.list" or "window.activate" or "window.release" or "window.resize" or "window.crop"){
                            RemoteReply result = windows == null
                                ? new RemoteReply { Type="operation.error", Id=request.Id, Error="window_unavailable" }
                                : await windows.ExecuteAsync(request,cancel.Token).ConfigureAwait(false);
                            await ReplyAsync(socket,send,result,cancel.Token).ConfigureAwait(false);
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
                        if(request.Type=="input.pen"){
                            string? error=HandlePen(session,access,participant,request);
                            if(error!=null){
                                await ReplyAsync(socket,send,new RemoteReply{Type="operation.error",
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
                            case "display.resolution.status": case "display.resolution.match": case "display.resolution.restore":
                                if (resolutionSession == null || displayResolution == null)
                                {
                                    await ReplyAsync(socket, send, new RemoteReply { Type = "operation.error", Id = request.Id, Error = "unsupported" }, cancel.Token).ConfigureAwait(false);
                                    break;
                                }
                                DisplayResolutionState resState = await displayResolution.ExecuteAsync(resolutionSession, request, monitors, display, cancel.Token).ConfigureAwait(false);
                                await ReplyAsync(socket, send, new RemoteReply {
                                    Type = resState.Error == null ? "display.resolution.current" : "operation.error",
                                    Id = request.Id, Error = resState.Error, Data = Json(resState)
                                }, cancel.Token).ConfigureAwait(false);
                                break;
                            case "monitor.session.status":case "monitor.session.add":case "monitor.session.mode":case "monitor.session.end":
                                var displayReply=await SessionMonitorAsync(display,request,video?.Active==true||mediaOperation is {IsCompleted:false}||
                                    original!=null||rtc!=null,participant,cancel.Token).ConfigureAwait(false);
                                await ReplyAsync(socket,send,displayReply,cancel.Token).ConfigureAwait(false);break;
                            case "monitor.status": case "monitor.ensure": case "monitor.add": case "monitor.remove": case "monitor.mode":
                                lock(gate) monitorPeers.Add(socket);
                                var monitorState = await monitors!.ExecuteAsync(request.Type,request.Target,request.Width,request.Height,cancel.Token).ConfigureAwait(false);
                                await ReplyAsync(socket,send,new RemoteReply { Type=monitorState.Error == null ? "monitor.current" : "operation.error",Id=request.Id,Error=monitorState.Error,Data=Json(monitorState) },cancel.Token).ConfigureAwait(false);
                                break;
                            case "office.start":
                            {
                                OfficeProfile? profile = OfficeProfile.Find(request.Kind);
                                bool busy = video != null || rtc != null || original != null || office != null ||
                                    mediaOperation is { IsCompleted: false } || host.GetCapabilities().UnavailableReason == "native_session_active";
                                if (!canOffice || busy || profile == null || !Guid.TryParseExact(request.Id, "N", out Guid streamId) || streamId == Guid.Empty)
                                {
                                    await ReplyAsync(socket, send, new RemoteReply { Type = "office.failed", Id = request.Id,
                                        Error = busy ? "media_pending" : "office_unavailable" }, cancel.Token).ConfigureAwait(false);
                                    break;
                                }
                                // 扩展只改变画面的表示，不授予新的输入、文件或剪贴板权限。
                                OfficeWire.OfficeMode mode = request.Data == OfficeWire.ClearRfxExtensions
                                    ? OfficeWire.OfficeMode.ClearRfx
                                    : request.Data == OfficeWire.YuvExtensions
                                        ? OfficeWire.OfficeMode.Yuv
                                        : OfficeWire.OfficeMode.Legacy;
                                bool extended = mode != OfficeWire.OfficeMode.Legacy || request.Data == OfficeWire.Extensions;
                                OfficeStream currentOffice = new OfficeStream(streamId, profile, extended, openOffice!, mode,
                                    windows != null ? windows.ReadFocusedCrop : (Func<OfficeCropRect?>?)null);
                                office = currentOffice;
                                mediaCancel?.Dispose();
                                mediaCancel = CancellationTokenSource.CreateLinkedTokenSource(cancel.Token);
                                CancellationToken officeToken = mediaCancel.Token;
                                mediaOperation = Task.Run(() => currentOffice.RunAsync(
                                    () => !participant.Closing && (!access.Assisted || assistance.Authorizes(participant)) && access.Current(dataDirectory!),
                                    bytes => BinaryAsync(socket, send, bytes, OfficeWire.Kind, protocol, officeToken, cancel.Token),
                                    message => ReplyAsync(socket, send, message, cancel.Token), officeToken));
                                break;
                            }
                            case "office.ack": case "office.sync":
                                office?.Receive(request);
                                break;
                            case "audio.start":
                                if (audio != null) throw new InvalidOperationException("音频已经启动");
                                if(video!=null) throw new InvalidOperationException("视频会话已经管理音频");
                                audioCancel=CancellationTokenSource.CreateLinkedTokenSource(cancel.Token);
                                HostAudioFormat format = session.StartAudio();
                                await ReplyAsync(socket, send, new RemoteReply { Type = "audio.ready", SampleRate = format.SampleRate, Channels = format.Channels, BitsPerSample = format.BitsPerSample }, cancel.Token).ConfigureAwait(false);
                                audio = Task.Run(() => PumpAudioAsync(socket, send, session, audioCancel, protocol, cancel.Token));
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
                                    if(request.Scope=="desktop.x11Display") {
                                        if(switchX11Display==null || string.IsNullOrWhiteSpace(request.Target)) {
                                            await ReplyAsync(socket,send,new RemoteReply{Type="operation.error",Id=request.Id,Error="unsupported_setting"},cancel.Token).ConfigureAwait(false);break;
                                        }
                                        // 切换 X11 DISPLAY 前先停止当前办公流、释放输入并恢复旧 DISPLAY 上的临时分辨率。
                                        if(office!=null || mediaOperation is {IsCompleted:false}) {
                                            mediaCancel?.Cancel();
                                            if(mediaOperation!=null) try{await mediaOperation.ConfigureAwait(false);}catch(Exception){}
                                            office=null; mediaOperation=null;
                                        }
                                        windows?.Reset();
                                        if(resolutionSession?.Active==true && displayResolution!=null)
                                            await displayResolution.RestoreAsync(resolutionSession,monitors,display,cancel.Token).ConfigureAwait(false);
                                        if(!switchX11Display(request.Target!)) {
                                            await ReplyAsync(socket,send,new RemoteReply{Type="operation.error",Id=request.Id,Error="display_unavailable"},cancel.Token).ConfigureAwait(false);break;
                                        }
                                        (string? switchedCur, RemoteX11DisplayItem[] switchedAll) = readX11Displays != null
                                            ? readX11Displays()
                                            : (request.Target, Array.Empty<RemoteX11DisplayItem>());
                                        (int switchedMonX11, RemoteScreenItem[] switchedScreensX11) = readScreens != null
                                            ? readScreens()
                                            : (0, Array.Empty<RemoteScreenItem>());
                                        await BroadcastAsync(new RemoteReply {
                                            Type="desktop.displays",
                                            X11Display=switchedCur,
                                            X11Displays=switchedAll.Length > 0 ? switchedAll : null,
                                            Monitor=switchedScreensX11.Length > 0 ? switchedMonX11 : (int?)null,
                                            Screens=switchedScreensX11.Length > 0 ? switchedScreensX11 : null,
                                            WindowSwitch=windows!=null,
                                            WindowSingle=windows?.CanSingleWindow==true,
                                            WindowMove=windows?.CanWindowMove==true,
                                            DisplayResolution=resolutionSession!=null,
                                            Access=access.Profile?.Allow
                                        }, cancel.Token).ConfigureAwait(false);
                                        await BroadcastAsync(new RemoteReply {
                                            Type="config.current", Scope="desktop.x11Display", Id=request.Id,
                                            Data="{\"x11Display\":\"" + (switchedCur ?? "").Replace("\\", "\\\\").Replace("\"", "\\\"") + "\"}"
                                        }, cancel.Token).ConfigureAwait(false);
                                        break;
                                    }
                                    if(request.Scope=="desktop.monitor") {
                                        if(switchMonitor==null || string.IsNullOrWhiteSpace(request.Target) ||
                                            !int.TryParse(request.Target!.Trim(), System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out int targetMonitor)) {
                                            await ReplyAsync(socket,send,new RemoteReply{Type="operation.error",Id=request.Id,Error="unsupported_setting"},cancel.Token).ConfigureAwait(false);break;
                                        }
                                        // 切换采集显示器前先停止当前办公流并重置单窗口裁剪。
                                        if(office!=null || mediaOperation is {IsCompleted:false}) {
                                            mediaCancel?.Cancel();
                                            if(mediaOperation!=null) try{await mediaOperation.ConfigureAwait(false);}catch(Exception){}
                                            office=null; mediaOperation=null;
                                        }
                                        windows?.Reset();
                                        if(!switchMonitor(targetMonitor)) {
                                            await ReplyAsync(socket,send,new RemoteReply{Type="operation.error",Id=request.Id,Error="monitor_unavailable"},cancel.Token).ConfigureAwait(false);break;
                                        }
                                        (string? curX11Mon, RemoteX11DisplayItem[] allX11Mon) = readX11Displays != null
                                            ? readX11Displays()
                                            : (null, Array.Empty<RemoteX11DisplayItem>());
                                        (int switchedMon, RemoteScreenItem[] switchedScreens) = readScreens != null
                                            ? readScreens()
                                            : (targetMonitor, Array.Empty<RemoteScreenItem>());
                                        await BroadcastAsync(new RemoteReply {
                                            Type="desktop.displays",
                                            X11Display=curX11Mon,
                                            X11Displays=allX11Mon.Length > 0 ? allX11Mon : null,
                                            Monitor=switchedMon,
                                            Screens=switchedScreens.Length > 0 ? switchedScreens : null,
                                            WindowSwitch=windows!=null,
                                            WindowSingle=windows?.CanSingleWindow==true,
                                            WindowMove=windows?.CanWindowMove==true,
                                            DisplayResolution=resolutionSession!=null,
                                            Access=access.Profile?.Allow
                                        }, cancel.Token).ConfigureAwait(false);
                                        await BroadcastAsync(new RemoteReply {
                                            Type="config.current", Scope="desktop.monitor", Id=request.Id,
                                            Data="{\"monitor\":" + switchedMon.ToString(System.Globalization.CultureInfo.InvariantCulture) + "}"
                                        }, cancel.Token).ConfigureAwait(false);
                                        break;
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
                                if (office != null) { await ReplyAsync(socket,send,new RemoteReply{Type="operation.error",Id=request.Id,Error="media_pending"},cancel.Token).ConfigureAwait(false);break; }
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
                                    bool useQuic=string.Equals(request.Transport,"quic",StringComparison.OrdinalIgnoreCase) && HasOfficeTransport(config.BrowserMediaPath);
                                    bool turnTcp=turnConfig!=null && request.TurnTcp;
                                    current=forwardOnly
                                        ? OriginalTunnelSession.StartForwardOnly(config.BrowserMediaPath,originalBind,message=>{message.Id=originalRequestId;return ReplyAsync(socket,send,message,cancel.Token);},cancel.Token,effectiveStun,0,turnConfig,request.TurnController,useRelayStun,useQuic,turnTcp)
                                        : OriginalTunnelSession.Start(config.BrowserMediaPath,originalBind,message=>{message.Id=originalRequestId;return ReplyAsync(socket,send,message,cancel.Token);},cancel.Token,effectiveStun,ice.MediaUdpPort,turnConfig,request.TurnController,useRelayStun,effectivePluginPort,request.EnableForward,useQuic,turnTcp);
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
                                if(office!=null || video?.Active==true) {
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
                                // 等待已开始的一次读取或发送结束，再释放采集资源。读取本身限制为 200 毫秒。
                                audioCancel?.Cancel();
                                if (audio != null) try { await audio.ConfigureAwait(false); } catch (Exception) { }
                                session.StopAudio();
                                audio = null; audioCancel?.Dispose(); audioCancel = null;
                                break;
                            case "input.send":
                                if (request.Kind == "TextInput")
                                {
                                    await ReplyAsync(socket, send, TextInputReply(session, request), cancel.Token).ConfigureAwait(false);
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
                                    bool virtualDesktop = request.VirtualDesktop;
                                    float inputX = request.X, inputY = request.Y;
                                    if (kind == HostInputKind.MouseMove && !virtualDesktop &&
                                        DirectScreenCapture.IsSupported &&
                                        DirectScreenCapture.TryMapToVirtualDesktop(Volatile.Read(ref activeMonitorIndex), inputX, inputY, out float vx, out float vy))
                                    {
                                        virtualDesktop = true;
                                        inputX = vx;
                                        inputY = vy;
                                    }
                                    session.SendInput(new HostInputCommand { Kind = kind, VirtualDesktop=virtualDesktop, Code = request.Code, X = inputX, Y = inputY, Buttons = request.Buttons, LeftTrigger = request.LeftTrigger, RightTrigger = request.RightTrigger, LeftX = request.LeftX, LeftY = request.LeftY, RightX = request.RightX, RightY = request.RightY });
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
                    // 先撤销本连接的系统设置，再等待可能较慢的媒体和输入清理。
                    windows?.Reset();
                    cancel.Cancel();
                    annotations.Leave(annotator);
                    LeaveMobile(socket);
                    files?.Dispose();
                    clipboardFiles?.Dispose();
                    await StopOriginalAsync().ConfigureAwait(false);
                    await StopVideoAsync().ConfigureAwait(false);
                    if(resolutionSession!=null&&displayResolution is {} resCtrl)await resCtrl.RestoreAsync(resolutionSession,monitors,display,CancellationToken.None).ConfigureAwait(false);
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
            taskbar?.Dispose();
            taskbar=null;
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
            finally{workstation.Stop();displayResolution?.Dispose();displayResolution=null;monitors?.Dispose();monitors=null;}
            LocalWorker.Stop(telemetry);telemetry=null;
            try{telemetryOutput?.GetAwaiter().GetResult();}catch(Exception){}
            listener = null; stop.Dispose(); stop = null; host = null;
        }

        private static bool HasOfficeTransport(string browserMediaPath)
        {
            string? dir = Path.GetDirectoryName(browserMediaPath);
            if (string.IsNullOrEmpty(dir)) return false;
            return File.Exists(Path.Combine(dir, "OfficeTransport.exe")) || File.Exists(Path.Combine(dir, "OfficeTransport"));
        }
    }
}
