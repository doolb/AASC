using System.Buffers.Binary;
using System.Collections.Concurrent;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Net.Security;
using System.Net.WebSockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.Json;
using System.Threading.Channels;
using Concentus;
using SIPSorcery.Net;

namespace VirtualDesktopClient.Shared;

internal record OriginalTunnelOptions(Uri Gateway,string GatewayFingerprint,X509Certificate2 Certificate,Uri? Relay,string RelayFingerprint,string HostId,string StunServer,bool ReverseRelay=false)
{
    // 仅报告阶段和候选种类，不向日志暴露地址、凭证或信令正文。
    internal string HostName {get;init;}="";
    internal string AttemptId {get;init;}=Guid.NewGuid().ToString("N")[..8];
    internal string TargetTag=>RelayDevice.TargetTag(HostName,HostId)+" session="+AttemptId;
    internal bool RetryDirect {get;init;}
    // Windows 公网卡片使用六轮，移动端继续按原来的两轮预算执行。
    internal bool WindowsPublic {get;init;}
    internal int DirectLimit => WindowsPublic ? 6 : 2;
    // 手动切换权限独立于本次是否选择自动回退，仅用于客户端界面。
    internal bool CanSwitchTurn {get;init;}
    internal bool AllowTurn {get;init;}
    internal bool RequireTurn {get;init;}
    internal bool EnableForward {get;init;}=true;
    internal bool ForwardOnly {get;init;}
    internal virtual TunnelChannelPlan CreatePlan() => new(this);
    internal Action<string>? Diagnostic {get;init;}
    internal Action<string>? Progress {get;init;}
}

/// <summary>
/// 每轮 ICE 单独持有通道状态。完整原协议代理和仅转发共用认证与协商，
/// 仅转发不创建任何四通道代理，转发管理器也不会跨重试复用。
/// </summary>
internal class TunnelChannelPlan(OriginalTunnelOptions options) : IDisposable
{
    private int tcpSeen, udpSeen;
    internal PortForwardManager? Forward { get; private set; }
    internal virtual string GatewayPath => "/original";
    internal virtual string SessionName => "原协议聚合";
    internal virtual bool ProxyOriginal => !options.ForwardOnly;
    internal virtual bool SupportsQuic => true;
    internal virtual bool CanRelay => options.AllowTurn;
    internal virtual RTCPeerConnection CreatePeer(RTCConfiguration configuration) => new(configuration);

    internal virtual void Validate(JsonElement gateway, bool relayed)
    {
        if (options.ForwardOnly && (!Enabled("portForward") || !Enabled("forwardOnly")))
            throw new IOException("宿主未开启端口转发，或当前账号尚未授予 port.forward 权限");
        bool Enabled(string name) => gateway.TryGetProperty(name, out JsonElement value) && value.ValueKind == JsonValueKind.True;
    }

    internal void OpenForward(CancellationToken token) => Forward = new PortForwardManager(token);

    internal virtual object Offer(string id, string data, bool allowTurn, bool enablePlugin) =>
        new { type = "rtc.original.offer", id, data, allowTurn, enablePlugin, enableForward = Forward != null, forwardOnly = options.ForwardOnly };

    internal virtual object Offer(string id, string data, bool allowTurn, bool enablePlugin, string? transport, bool turnTcp) =>
        string.IsNullOrEmpty(transport) && !turnTcp
            ? Offer(id, data, allowTurn, enablePlugin)
            : new { type = "rtc.original.offer", id, data, allowTurn, turnTcp, transport, enablePlugin, enableForward = Forward != null, forwardOnly = options.ForwardOnly };

    // ForwardTcp、ForwardUdp 分别只接纳第一个通道。其余标签由原协议注册表继续做白名单检查。
    internal virtual bool Register(RTCDataChannel channel) => Register(new SipsorceryTunnelChannel(channel));

    internal virtual bool Register(ITunnelChannel channel)
    {
        switch (channel.Label)
        {
            case "ForwardTcp":
                if (Interlocked.Exchange(ref tcpSeen, 1) == 0) Forward?.AttachTcp(channel);
                break;
            case "ForwardUdp":
                if (Interlocked.Exchange(ref udpSeen, 1) == 0) Forward?.AttachUdp(channel);
                break;
            default: return false;
        }
        options.Diagnostic?.Invoke($"DataChannel 注册 · {channel.Label} · dcId={channel.ChannelId}");
        return true;
    }

    internal virtual async Task WaitReadyAsync(Action<string> report, CancellationToken cancel)
    {
        if (ProxyOriginal || Forward == null) return;
        report("等待端口转发通道");
        await Forward.WaitReadyAsync(cancel).ConfigureAwait(false);
    }
    public virtual void Dispose() => Forward?.Dispose();
}

/// <summary>仅在当前设备会话切换时传递一次。保留私钥句柄的独立引用，不把证书密码或私钥导出到字符串。</summary>
internal sealed class TunnelReconnect : IDisposable
{
    private OriginalTunnelOptions? pending;
    internal string Account {get;}
    internal TunnelReconnect(OriginalTunnelOptions original,string account,bool relay)
    {
        if(!original.ReverseRelay||original.Relay==null||string.IsNullOrWhiteSpace(account))
            throw new InvalidOperationException("请先建立反向聚合连接");
        var copy=new X509Certificate2(original.Certificate);
        try{
            if(!copy.HasPrivateKey)throw new InvalidOperationException("无法复用临时证书，请重新选择证书连接");
            pending=original with{Certificate=copy,AllowTurn=relay,RequireTurn=relay};
            Account=account;
        }catch{copy.Dispose();throw;}
    }
    internal OriginalTunnelOptions Take()=>Interlocked.Exchange(ref pending,null)??throw new InvalidOperationException("本次重连已经结束");
    public void Dispose()=>Interlocked.Exchange(ref pending,null)?.Certificate.Dispose();
}

/// <summary>将认证后的原协议 UDP 聚合通道适配为当前进程使用的回环动态端口。</summary>
internal sealed partial class OriginalTunnelClient : IAsyncDisposable
{
    private const int MaxChunk=16384;
    // 按通道类型配置有界接收队列：公网 TURN / SCTP 重传释放或高码率关键帧突发可达数百片，避免过小阈值误杀会话。
    private static int QueueCapacity(string name)=>name switch {
        "Video"=>2048,
        "Plugin"=>1024,
        "Audio"=>512,
        _=>256
    };
    private static readonly JsonSerializerOptions Json=new(){IncludeFields=true};
    private readonly OriginalTunnelOptions options;
    private readonly Action<Exception> failed;
    private readonly CancellationTokenSource stop;
    private readonly ClientWebSocket signal;
    private RelayWebSocketStream? reverseStream;
    private HttpMessageInvoker? reverseHttp;
    private RTCPeerConnection? peer;
    private OfficePeer? quicPeer;
    private QuicTunnelMux? quicMux;
    private OfficePath? quicPath;
    private string? remoteQuicAnswer;
    private bool quicMode;
    private readonly TunnelChannelPlan plan;
    internal TunnelChannelPlan ChannelPlan => plan;
    private readonly UdpClient? discovery;
    private readonly Dictionary<string,StreamState> streams=new(StringComparer.Ordinal);
    private readonly ConcurrentQueue<string> localIce=new();
    private readonly List<RTCIceCandidateInit> remoteIce=[];
    private readonly SemaphoreSlim sendGate=new(1,1);
    private readonly TaskCompletionSource connected=new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly TaskCompletionSource answered=new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly object discoveryGate=new();
    private readonly List<Task> tasks=[];
    private readonly string id="original-"+Guid.NewGuid().ToString("N");
    private IPEndPoint? discoveryTarget;
    private int disposed,transportClosed,sctpTuned,finalSummaryLogged;
    private static readonly string[] CoreTcpChannels=["Messaging","Input","Video","Audio"];
    private static readonly string[] ChannelOrder=["Messaging","Input","Video","Audio","Discovery","Plugin"];
    // 0 协商中，1 已交给播放器，2 已失败。协商错误由 ConnectAsync 抛出，避免首轮失败取消整个播放器。
    private int phase;
    private Exception? startupFailure;
    private enum Attempt { Direct,Turn,Tcp }
    private readonly Attempt attempt;
    private readonly int round;
    private int iceConnected;
    private long answeredAt;
    private bool tcpFallback;
    private long lastGrant;
    private long tunnelRttMs=-1;
    private bool rttProbeSupported,audioOpusSupported,inputBitrateCapSupported,pluginChannelSupported,portForwardSupported,forwardOnlySupported,quicTunnelSupported;
    private volatile bool audioOpusEnabled,inputBitrateCapEnabled;
    private string stage="初始化";
    private readonly long createdAt=Environment.TickCount64;
    private string transport="";
    private sealed class IceFailure(string message,bool timedOut):TimeoutException(message)
    {
        internal bool TimedOut {get;}=timedOut;
    }
    // 反向代理只负责信令，实际数据路径以 ICE 最终选中的候选对为准。
    internal IPEndPoint? SelectedRemote=>peer?.GetRtpChannel().NominatedEntry?.RemoteCandidate.DestinationEndPoint;
    internal bool Relayed {
        get{
            if(quicPath!=null)return quicPath.Relayed;
            var pair=peer?.GetRtpChannel().NominatedEntry;
            return pair!=null&&(pair.LocalCandidate.type==RTCIceCandidateType.relay||pair.RemoteCandidate.type==RTCIceCandidateType.relay);
        }
    }
    internal string IcePathCode {
        get {
            if(quicPath!=null)return !quicPath.Relayed?"udp-direct":quicPath.TurnTcp?"turn-tcp":"turn-udp";
            var pair=peer?.GetRtpChannel()?.NominatedEntry;
            if(pair==null)return "unknown";
            bool relayed=pair.LocalCandidate.type==RTCIceCandidateType.relay||pair.RemoteCandidate.type==RTCIceCandidateType.relay;
            if(!relayed)return "udp-direct";
            return transport.Contains("TCP",StringComparison.OrdinalIgnoreCase)?"turn-tcp":"turn-udp";
        }
    }
    internal string PathLabel {
        get {
            if(quicPath!=null)return (options.ReverseRelay?"反向信令":"直接信令")+" · "+quicPath.Label;
            var pair=peer?.GetRtpChannel().NominatedEntry;
            string route=pair==null?"待确认":pair.LocalCandidate.type==RTCIceCandidateType.relay||pair.RemoteCandidate.type==RTCIceCandidateType.relay?"TURN 中转"+transport:"UDP 直达";
            return (options.ReverseRelay?"反向信令":"直接信令")+" · "+route;
        }
    }
    // 在隧道入口独立计量视频，排除音频、就绪消息及通道头。
    private long videoPayloadBytes;
    private long videoDiagnosticMark;
    internal long VideoPayloadBytes=>Interlocked.Read(ref videoPayloadBytes);
    internal int DiscoveryPort=>discovery==null?0:((IPEndPoint)discovery.Client.LocalEndPoint!).Port;
    /// <summary>经真实 WebRTC 媒体隧道测得的双向往返延迟（毫秒），未就绪或旧宿主不支持时为空。</summary>
    internal long? TunnelRttMs { get { long v=Interlocked.Read(ref tunnelRttMs); return v>=0?v:null; } }
    /// <summary>宿主网关是否支持 Audio 通道 64 kbps Opus 实时压缩。</summary>
    internal bool AudioOpusSupported => audioOpusSupported;
    /// <summary>仅当宿主支持且未开启原厂局部加密时启用 Audio Opus 压缩；须在连接本地 Audio 端口前调用。</summary>
    internal void EnableAudioOpus(bool enabled) => audioOpusEnabled = enabled && audioOpusSupported;
    /// <summary>宿主网关是否支持 Input 通道 1 MiB 带宽测速限流。</summary>
    internal bool InputBitrateCapSupported => inputBitrateCapSupported;
    /// <summary>仅当宿主支持且未开启原厂局部加密时启用 Input 1 MiB 测速限流；须在连接本地 Input 端口前调用。</summary>
    internal void EnableInputBitrateCap(bool enabled) => inputBitrateCapEnabled = enabled && inputBitrateCapSupported;
    /// <summary>宿主网关是否支持受控 Plugin DataChannel，用于公网辅助插件会话（中文输入/剪贴板/文件）。</summary>
    internal bool PluginChannelSupported => pluginChannelSupported;
    /// <summary>宿主网关与当前账号是否支持受控端口转发（TCP/UDP）及轻量仅端口转发模式。</summary>
    internal bool PortForwardSupported => portForwardSupported;
    internal bool ForwardOnlySupported => forwardOnlySupported;
    internal PortForwardManager? PortForward => plan.Forward;
    /// <summary>本地回环代理端口，供辅助插件会话发起 Relay 短期签发认证。</summary>
    internal int PluginPort => streams.TryGetValue("Plugin",out var s)?s.LocalPort:0;
    /// <summary>收到音频网络载荷时的真实字节回调，供界面统计真实公网码率。</summary>
    internal Action<int>? AudioNetworkBytes { get; set; }
    /// <summary>宿主在完成端到端 mTLS 与 Relay 短期授权验签后可选下发的原厂 Streamer 账户名。</summary>
    internal string? ResolvedAccount { get; private set; }
    internal int Port(string name)=>((IPEndPoint)streams[name].Listener!.LocalEndpoint).Port;
    internal Task WaitForTcpAsync(CancellationToken cancel)=>Task.WhenAll(CoreTcpChannels.Select(name=>streams[name].Ready.Task)).WaitAsync(TimeSpan.FromSeconds(15),cancel);

    private OriginalTunnelClient(OriginalTunnelOptions options,Action<Exception> failed,CancellationToken cancel,Attempt attempt,int round)
    {
        this.attempt=attempt;this.round=round;
        this.options=options;plan=options.CreatePlan();this.failed=failed;stop=CancellationTokenSource.CreateLinkedTokenSource(cancel);
        ClientWebSocket? createdSignal=null;
        try {
            if(options.ReverseRelay && options.Relay==null)throw new ArgumentException("反向连接需要 Relay 目录地址");
            if(options.Gateway.Scheme!="wss" || options.Gateway.AbsolutePath!=plan.GatewayPath || options.Gateway.Query.Length!=0 || options.Gateway.Fragment.Length!=0 || options.Gateway.UserInfo.Length!=0)throw new ArgumentException("原协议网关地址无效");
            signal=createdSignal=options.ReverseRelay?new ClientWebSocket():RelayDirectoryClient.CreateSocket(options.Gateway,plan.GatewayPath,options.GatewayFingerprint,options.Certificate);
            // 局域网仅转发使用固定 IP，不能因系统代理设置将内层连接送到局域网外。
            if(!plan.ProxyOriginal && !options.ReverseRelay)signal.Options.Proxy=null;
            if(plan.ProxyOriginal) {
                discovery=new UdpClient(new IPEndPoint(IPAddress.Loopback,0));
                foreach(string name in CoreTcpChannels.Append("Plugin")) {
                    var listener=new TcpListener(IPAddress.Loopback,0);listener.Start(1);streams.Add(name,new StreamState(name,listener,((IPEndPoint)listener.LocalEndpoint).Port));
                }
            }
            streams.Add("Discovery",new StreamState("Discovery",null,DiscoveryPort));
        } catch {
            foreach(var state in streams.Values)state.Listener?.Stop();
            createdSignal?.Dispose();discovery?.Dispose();stop.Dispose();throw;
        }
    }

    internal static async Task<OriginalTunnelClient> ConnectAsync(OriginalTunnelOptions options,Action<Exception> failed,CancellationToken cancel)
    {
        if(options.RequireTurn&&(!options.AllowTurn||!options.ReverseRelay||options.Relay==null))
            throw new ArgumentException("仅反向连接可选择授权中转");
        Attempt current=options.RequireTurn?Attempt.Turn:Attempt.Direct;
        for(int round=1;;round++){
            cancel.ThrowIfCancellationRequested();
            var session=new OriginalTunnelClient(options,failed,cancel,current,round);
            try {
                await session.StartAsync();
                if(Interlocked.CompareExchange(ref session.phase,1,0)!=0)throw session.startupFailure??new IOException("聚合会话已结束");
                return session;
            } catch(IceFailure error) when(!cancel.IsCancellationRequested&&session.WaitingForIce&&session.NextAttempt is Attempt next){
                // 同一轮可能先收到宿主的错误，也可能本地先超时。只在此处消费重试次数，
                // 先关闭旧信令与媒体，再等待宿主释放独占租约。取消后不再拨下一条路由。
                await session.DisposeAsync();
                cancel.ThrowIfCancellationRequested();
                current=next;
                string result=error.TimedOut?"超时":"失败";
                string message=current switch {
                    Attempt.Direct=>$"直达未连通，正在重试同一台电脑（{round+1}/{options.DirectLimit}）",
                    Attempt.Turn=>$"直达{result}，尝试授权中转",
                    _=>$"UDP 中转{result}，尝试 TCP 中转"
                };
                options.Diagnostic?.Invoke(current==Attempt.Direct?"ICE direct retry":message);
                options.Progress?.Invoke(message);
                await Task.Delay(800,cancel);
            } catch {await session.DisposeAsync();throw;}
        }
    }

    // 允许中转与仅直达互斥。仅在直达轮次尚未用尽时再次配对，TURN/TCP 还需目录明确授权。
    private bool CanRelay=>plan.CanRelay;
    private bool DirectOnlyRetry=>options.ReverseRelay&&options.RetryDirect&&!CanRelay;
    private Attempt? NextAttempt=>attempt switch {
        Attempt.Direct when DirectOnlyRetry&&round<options.DirectLimit=>Attempt.Direct,
        Attempt.Direct when options.ReverseRelay&&CanRelay=>Attempt.Turn,
        Attempt.Turn when options.ReverseRelay&&CanRelay&&tcpFallback=>Attempt.Tcp,
        _=>null
    };
    private int IceWaitSeconds=>DirectOnlyRetry?7:NextAttempt.HasValue?6:14;

    // ICE 选通后还要做 DTLS/QUIC 与通道握手，期间 peer 可能尚未进入 connected。
    // 记住曾经连通过的事实，不能把后续故障、认证拒绝或已交付会话当成打洞失败。
    private bool WaitingForIce=>(answered.Task.IsCompletedSuccessfully || quicMode)&&Volatile.Read(ref iceConnected)==0&&
        !connected.Task.IsCompletedSuccessfully;
    private bool NegotiatingIce=>Volatile.Read(ref phase)==0&&!stop.IsCancellationRequested&&WaitingForIce;

    private IceFailure IceError(string reason)
    {
        // 原因来自本地固定分类。候选仍只报告类别，禁止输出地址、SDP、令牌或宿主错误原文。
        long now=Environment.TickCount64;
        options.Diagnostic?.Invoke($"ICE {reason} · round={round} · route={attempt} · AllowTurnFallback={CanRelay} · check={now-answeredAt}ms · elapsed={now-createdAt}ms");
        bool timedOut=reason is "timeout" or "deadline";
        string result=timedOut?"超时":"失败";
        if(attempt!=Attempt.Direct)return new IceFailure($"授权中转{transport} ICE 协商{result}，请检查网络、有效期和服务配额",timedOut);
        string count=DirectOnlyRetry?$"（{round}/{options.DirectLimit}）":"";
        string hint=options.ReverseRelay&&!options.AllowTurn&&(!options.WindowsPublic||options.CanSwitchTurn)?"，或在「公网」开启「允许回退 Relay 中转」后重试":"";
        return new IceFailure($"直达 ICE 协商{result}{count}，请检查双方 UDP 网络{hint}",timedOut);
    }

    // 认证通过后才创建媒体连接，未授权请求不能提前分配 TURN 资源。
    private async Task PreparePeerAsync(CancellationToken cancel)
    {
        Uri routeTarget=options.ReverseRelay?options.Relay!:options.Gateway;
        var config=new RTCConfiguration();
        string? endpoint=null;
        if(!string.IsNullOrEmpty(options.StunServer))config.iceServers=new List<RTCIceServer>{new(){urls=options.StunServer}};
        if(attempt!=Attempt.Direct){
            var turn=await RelayTurnClient.RequestAsync(options.Relay!,options.RelayFingerprint,options.Certificate,options.HostId,cancel,attempt==Attempt.Tcp,enabled=>tcpFallback=enabled);
            transport=turn.urls.EndsWith("=tcp",StringComparison.Ordinal)?" (TCP)":" (UDP)";
            config.iceTransportPolicy=RTCIceTransportPolicy.relay;
            config.iceServers=new List<RTCIceServer>{turn};endpoint=turn.urls;
        }
        config.X_BindAddress=await MediaSourceAddress.ChooseAsync(routeTarget.DnsSafeHost,routeTarget.Port,cancel,endpoint);
        peer=plan.CreatePeer(config);
        options.Diagnostic?.Invoke($"ICE start · round={round} · route={attempt} · family={config.X_BindAddress.AddressFamily} · stun={attempt==Attempt.Direct&&!string.IsNullOrEmpty(options.StunServer)}");
        peer.oniceconnectionstatechange+=state=>{
            if(state==RTCIceConnectionState.connected)Interlocked.Exchange(ref iceConnected,1);
            options.Diagnostic?.Invoke("ICE check "+state);
        };
        peer.onicecandidate+=candidate=>{
            if(candidate==null || stop.IsCancellationRequested)return;
            if(localIce.Count>=128){Fail(new IOException("UDP 聚合候选地址过多"));return;}
            options.Diagnostic?.Invoke("本地候选 "+candidate.type);
            localIce.Enqueue(candidate.toJSON());
        };
        int disrupted=0;
        peer.onconnectionstatechange+=state=>{
            options.Diagnostic?.Invoke("ICE "+state);
            if(stop.IsCancellationRequested)return;
            // 暂时断连时底层仍继续探测。掌握最终结果前不关闭通道，也不另建连接或重放输入。
            switch(state){
                case RTCPeerConnectionState.connected:
                    TuneSctpLowLatency();
                    connected.TrySetResult();
                    if(Interlocked.Exchange(ref disrupted,0)!=0)options.Progress?.Invoke("聚合链路已恢复 · "+PathLabel);
                    break;
                case RTCPeerConnectionState.disconnected:
                    if(Interlocked.Exchange(ref disrupted,1)==0)options.Progress?.Invoke("聚合链路暂时中断，正在检查连接");
                    break;
                case RTCPeerConnectionState.failed:
                    Fail(NegotiatingIce?IceError("local-failed"):new IOException("UDP 聚合连接已断开"));
                    break;
                case RTCPeerConnectionState.closed:
                    Fail(new IOException("UDP 聚合连接已断开"));break;
            }
        };
        peer.ondatachannel+=dc=>RegisterChannel(new SipsorceryTunnelChannel(dc));
    }

    private void ReportStage(string name)
    {
        stage=name;
        options.Progress?.Invoke(plan.SessionName+" · "+name);
    }

    private async Task StartAsync()
    {
        using var deadline=CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
        deadline.CancelAfter(TimeSpan.FromSeconds(20));
        try {await NegotiateAsync(deadline.Token);}
        catch(OperationCanceledException)when(startupFailure!=null){throw startupFailure;}
        catch(Exception error)when(!stop.IsCancellationRequested&&deadline.IsCancellationRequested&&
            error is OperationCanceledException or WebSocketException or IOException){
            throw new TimeoutException(plan.SessionName+stage+"超时");
        }
    }

    private async Task NegotiateAsync(CancellationToken cancel)
    {
        ReportStage(options.ReverseRelay?"反向路由配对":"连接网关");
        if(options.ReverseRelay){
            options.Diagnostic?.Invoke("OriginalTunnelOptions.HostId · route.open");
            reverseStream=await RelayWebSocketStream.ConnectAsync(options.Relay!,options.RelayFingerprint,options.Certificate,options.HostId,cancel);
            int taken=0;
            var handler=new SocketsHttpHandler{UseProxy=false,ConnectCallback=(_,_)=>{
                if(Interlocked.Exchange(ref taken,1)!=0)throw new IOException("Relay 路由不能重复使用");
                return ValueTask.FromResult<Stream>(reverseStream!);
            },SslOptions=new SslClientAuthenticationOptions{
                ClientCertificates=new X509CertificateCollection{options.Certificate},
                RemoteCertificateValidationCallback=RelayDirectoryClient.CertificateValidator(options.GatewayFingerprint)
            }};
            ReportStage("验证网关");
            reverseHttp=new HttpMessageInvoker(handler,true);
            await signal.ConnectAsync(options.Gateway,reverseHttp,cancel);
            options.Diagnostic?.Invoke("route.open · gateway TLS verified");
        } else await signal.ConnectAsync(options.Gateway,cancel);
        ReportStage("等待网关挑战");
        using(var first=await ReceiveSignal(cancel)) {
            string kind=first.RootElement.GetProperty("type").GetString()??"";
            if(kind=="gateway.challenge") {
                if(options.Relay==null)throw new IOException("宿主要求 Relay 授权，请填写目录和宿主身份");
                string challenge=first.RootElement.GetProperty("challenge").GetString()??"";
                ReportStage("向目录请求短期授权");
                string grant=await RelayDirectoryClient.GrantAsync(options.Relay,options.RelayFingerprint,options.Certificate,options.HostId,challenge,cancel);
                string? forwardToken=null;
                if(options.EnableForward && first.RootElement.TryGetProperty("forwardChallenge",out var fc) && fc.ValueKind==JsonValueKind.String && !string.IsNullOrEmpty(fc.GetString())) {
                    try { forwardToken=await RelayDirectoryClient.GrantPluginAsync(options.Relay,options.RelayFingerprint,options.Certificate,options.HostId,fc.GetString()!,cancel); }
                    catch(Exception) when(plan.ProxyOriginal) { forwardToken=null; }
                }
                ReportStage("验证网关授权");
                await SendSignal(new{type="gateway.authenticate",token=grant,forwardToken},cancel);
                lastGrant=Environment.TickCount64;
                using var ready=await ReceiveSignal(cancel);ValidateGateway(ready.RootElement);
            } else {
                if(options.Relay!=null)throw new IOException("网关未请求指定的目录授权，已停止连接");
                ValidateGateway(first.RootElement);
            }
        }
        ReportStage(attempt switch {Attempt.Turn=>"准备 UDP 中转",Attempt.Tcp=>"准备 TCP 中转",_=>"准备直达媒体"});
        bool usePlugin=plan.ProxyOriginal && pluginChannelSupported;
        bool useForward=options.EnableForward && portForwardSupported;
        if(quicTunnelSupported && plan.SupportsQuic && OfficePeer.Installed) {
            await NegotiateQuicAsync(usePlugin,useForward,cancel);
            return;
        }
        await PreparePeerAsync(cancel);
        ReportStage("生成信令");
        await peer!.createDataChannel("Bootstrap",new RTCDataChannelInit{ordered=true}).WaitAsync(cancel);
        var offer=peer.createOffer();await peer.setLocalDescription(offer).WaitAsync(cancel);
        if(useForward)plan.OpenForward(stop.Token);
        await SendSignal(plan.Offer(id,offer.toJSON(),attempt!=Attempt.Direct,usePlugin,null,attempt==Attempt.Tcp),cancel);
        tasks.Add(Observe("网关信令",SignalLoop));tasks.Add(Observe("候选发送",IceLoop));
        if(plan.ProxyOriginal) {
            tasks.Add(Observe("发现发送",DiscoverySend));tasks.Add(Observe("发现接收",DiscoveryReceive));
            foreach(string name in CoreTcpChannels)tasks.Add(Observe(name,()=>RunTcp(streams[name])));
            // 辅助插件通道独立隔离运行，其生命周期和异常绝不触发主音视频隧道 Fail。
            if(usePlugin)tasks.Add(RunPluginTcp(streams["Plugin"]));
        }
        if(rttProbeSupported)tasks.Add(Observe("隧道测速",ProbeRttLoop));
        if(options.Diagnostic!=null)tasks.Add(Observe("五通道摘要",DiagnosticSummaryLoop));
        try {
            ReportStage("等待信令应答");
            await answered.Task.WaitAsync(TimeSpan.FromSeconds(10),cancel);
            // 只有合法应答后的 ICE 检查可以重建。20 秒启动预算可能在此用尽，
            // 必须区分本轮预算、用户取消和后台已经报告的真实错误。
            ReportStage("ICE 候选协商");
            try {await connected.Task.WaitAsync(TimeSpan.FromSeconds(IceWaitSeconds),cancel);}
            catch(TimeoutException error) when(error is not IceFailure&&startupFailure==null&&NegotiatingIce){throw IceError("timeout");}
            catch(OperationCanceledException) when(cancel.IsCancellationRequested&&startupFailure==null&&NegotiatingIce){throw IceError("deadline");}
            if(attempt!=Attempt.Direct&&!Relayed)throw new IOException("未选中所需的 TURN 中转，已停止连接");
            options.Diagnostic?.Invoke($"ICE 最终路径 · {PathLabel} · path={IcePathCode}");
            ReportStage("等待发现通道");
            await streams["Discovery"].Ready.Task.WaitAsync(TimeSpan.FromSeconds(6),cancel);
            await plan.WaitReadyAsync(ReportStage,cancel);
        } catch(TimeoutException error) when(error is not IceFailure&&startupFailure==null){
            throw new TimeoutException(plan.SessionName+stage+"超时");
        }
    }

    /// <summary>双栈 IPv4+IPv6 OfficeTransport（pion/ice/v4 + QUIC）隧道协商路径。</summary>
    private async Task NegotiateQuicAsync(bool usePlugin,bool useForward,CancellationToken cancel)
    {
        quicMode=true;
        RTCIceServer? turn=null;
        if(attempt!=Attempt.Direct) {
            turn=await RelayTurnClient.RequestAsync(options.Relay!,options.RelayFingerprint,options.Certificate,options.HostId,cancel,attempt==Attempt.Tcp,enabled=>tcpFallback=enabled);
            transport=turn.urls.EndsWith("=tcp",StringComparison.Ordinal)?" (TCP)":" (UDP)";
        }
        string stun=!string.IsNullOrWhiteSpace(options.StunServer)
            ? options.StunServer
            : options.ReverseRelay && options.Relay!=null ? $"stun:{options.Relay.Host}:{options.Relay.Port}" : "";
        quicPeer=new OfficePeer();
        using var abortReg=cancel.Register(quicPeer.Abort);
        options.Diagnostic?.Invoke($"ICE start · round={round} · route={attempt} · transport=quic · dualStack=True · stun={!string.IsNullOrEmpty(stun)}");
        ReportStage("收集双栈候选");
        string localCandidates;
        try {
            localCandidates=await quicPeer.StartTunnelGatherAsync(server:false,stun,turn,cancel);
        } catch(OfficeIceException) when(startupFailure==null && !stop.IsCancellationRequested) {
            throw IceError("local-failed");
        }
        if(useForward)plan.OpenForward(stop.Token);
        ReportStage("发送双栈信令");
        await SendSignal(plan.Offer(id,localCandidates,attempt!=Attempt.Direct,usePlugin,"quic",attempt==Attempt.Tcp),cancel);
        tasks.Add(Observe("网关信令",SignalLoop));
        try {
            ReportStage("等待信令应答");
            await answered.Task.WaitAsync(TimeSpan.FromSeconds(10),cancel);
            ReportStage("双栈 ICE 与 QUIC 协商");
            string answerJson=remoteQuicAnswer??throw new IOException("双栈隧道应答缺失");
            try {
                quicPath=await quicPeer.CompleteTunnelAsync(answerJson,turn,cancel);
            } catch(OfficeIceException) when(startupFailure==null && NegotiatingIce) {
                throw IceError("local-failed");
            } catch(TimeoutException error) when(error is not IceFailure && startupFailure==null && NegotiatingIce) {
                throw IceError("timeout");
            } catch(OperationCanceledException) when(cancel.IsCancellationRequested && startupFailure==null && NegotiatingIce) {
                throw IceError("deadline");
            }
            if(attempt!=Attempt.Direct && !quicPath.Relayed)throw new IOException("未选中所需的 TURN 中转，已停止连接");
            Interlocked.Exchange(ref iceConnected,1);
            connected.TrySetResult();
            options.Diagnostic?.Invoke($"ICE 最终路径 · {PathLabel} · path={IcePathCode}");

            quicMux=new QuicTunnelMux(quicPeer,stop.Token,err=>Fail(err));
            RegisterChannel(quicMux.OpenChannel("Discovery"));
            if(plan.ProxyOriginal) {
                foreach(string name in CoreTcpChannels)RegisterChannel(quicMux.OpenChannel(name));
                if(usePlugin)RegisterChannel(quicMux.OpenChannel("Plugin"));
            }
            if(useForward) {
                plan.Register(quicMux.OpenChannel("ForwardTcp"));
                plan.Register(quicMux.OpenChannel("ForwardUdp"));
            }
            tasks.Add(Observe("QUIC 接收",()=>quicMux.RunReadLoopAsync()));
            if(plan.ProxyOriginal) {
                tasks.Add(Observe("发现发送",DiscoverySend));tasks.Add(Observe("发现接收",DiscoveryReceive));
                foreach(string name in CoreTcpChannels)tasks.Add(Observe(name,()=>RunTcp(streams[name])));
                if(usePlugin)tasks.Add(RunPluginTcp(streams["Plugin"]));
            }
            if(rttProbeSupported)tasks.Add(Observe("隧道测速",ProbeRttLoop));
            if(options.Diagnostic!=null)tasks.Add(Observe("五通道摘要",DiagnosticSummaryLoop));

            ReportStage("等待发现通道");
            await streams["Discovery"].Ready.Task.WaitAsync(TimeSpan.FromSeconds(6),cancel);
            await plan.WaitReadyAsync(ReportStage,cancel);
        } catch(TimeoutException error) when(error is not IceFailure && startupFailure==null) {
            throw new TimeoutException(plan.SessionName+stage+"超时");
        }
    }

    private void ValidateGateway(JsonElement root)
    {
        if(root.GetProperty("type").GetString()!="gateway.ready" || !root.TryGetProperty("protocol",out var version) || version.GetInt32()!=2)throw new IOException("原协议聚合网关版本不兼容");
        if(root.TryGetProperty("account",out var acct) && acct.ValueKind==JsonValueKind.String){
            string text=(acct.GetString()??"").Trim();
            if(text.Length is >=1 and <=128 && !text.Any(char.IsControl))ResolvedAccount=text;
        }
        rttProbeSupported=root.TryGetProperty("rttProbe",out var probe) && probe.ValueKind==JsonValueKind.True;
        audioOpusSupported=root.TryGetProperty("audioOpus",out var opus) && opus.ValueKind==JsonValueKind.True;
        inputBitrateCapSupported=root.TryGetProperty("inputBitrateCap",out var cap) && cap.ValueKind==JsonValueKind.True;
        pluginChannelSupported=root.TryGetProperty("pluginChannel",out var plug) && plug.ValueKind==JsonValueKind.True;
        portForwardSupported=root.TryGetProperty("portForward",out var pf) && pf.ValueKind==JsonValueKind.True;
        forwardOnlySupported=root.TryGetProperty("forwardOnly",out var fo) && fo.ValueKind==JsonValueKind.True;
        quicTunnelSupported=root.TryGetProperty("quicTunnel",out var qt) && qt.ValueKind==JsonValueKind.True;
        plan.Validate(root,attempt!=Attempt.Direct);
    }

    private void RegisterChannel(ITunnelChannel channel)
    {
        if(stop.IsCancellationRequested)return;
        if(peer!=null)TuneSctpLowLatency();
        if(plan.Register(channel))return;
        if(!streams.TryGetValue(channel.Label,out var state) || Interlocked.Exchange(ref state.Seen,1)!=0){Fail(new IOException("原协议聚合通道无效"));return;}
        Volatile.Write(ref state.DcId,channel.ChannelId);
        options.Diagnostic?.Invoke($"DataChannel 注册 · {state.Name} · dcId={channel.ChannelId} · port={state.LocalPort}");
        bool isPlugin=state.Name=="Plugin";
        channel.MessageReceived+=bytes=>{
            if(stop.IsCancellationRequested)return;
            if(bytes.Length<1 || bytes.Length>MaxChunk+1){
                if(isPlugin){ClosePluginOnly(state);return;}
                Fail(new IOException("原协议聚合消息无效"));return;
            }
            long nowMs=Environment.TickCount64-createdAt;
            long received=Interlocked.Increment(ref state.Received);
            Interlocked.Add(ref state.RxBytes,bytes.Length);
            Interlocked.CompareExchange(ref state.FirstBytes,bytes.Length,-1);
            UpdateMax(ref state.MaxBytes,bytes.Length);
            Volatile.Write(ref state.LastRxMs,nowMs);
            if(state.Name=="Input" && (received==1 || received%128==0))
                options.Diagnostic?.Invoke($"Input 收包 · count={received} · bytes={bytes.Length}");
            if(bytes.Length==1 && bytes[0]==2){
                Volatile.Write(ref state.ReadyMs,nowMs);
                if(!state.Ready.TrySetResult()){
                    if(isPlugin){ClosePluginOnly(state);return;}
                    Fail(new IOException("原协议通道重复就绪"));return;
                }
                options.Diagnostic?.Invoke($"DataChannel READY · {state.Name} · dcId={channel.ChannelId} · at={nowMs} ms");
                return;
            }
            if(Interlocked.CompareExchange(ref state.FirstDataBytes,bytes.Length,-1)==-1)
                options.Diagnostic?.Invoke($"通道首数据包 · {state.Name} · dcId={channel.ChannelId} · bytes={bytes.Length} · frameType={bytes[0]} · at={nowMs} ms");
            // Discovery 通道 9 字节 Pong（type=5）直接用单调时钟计算真实隧道 RTT，不进入发现 UDP 队列。
            if(channel.Label=="Discovery" && state.Ready.Task.IsCompletedSuccessfully && bytes.Length==9 && bytes[0]==5){
                long sent=System.Buffers.Binary.BinaryPrimitives.ReadInt64LittleEndian(bytes.AsSpan(1,8));
                double ms=(System.Diagnostics.Stopwatch.GetTimestamp()-sent)*1000d/System.Diagnostics.Stopwatch.Frequency;
                if(ms is >=0 and <=60000)Interlocked.Exchange(ref tunnelRttMs,(long)Math.Round(ms));
                return;
            }
            if(channel.Label=="Video" && bytes[0]==0 && bytes.Length>1 && state.Ready.Task.IsCompletedSuccessfully)
            {
                long total=Interlocked.Add(ref videoPayloadBytes,bytes.Length-1);
                long mark=Volatile.Read(ref videoDiagnosticMark);
                if(mark==0 || total-mark>=1024*1024){Volatile.Write(ref videoDiagnosticMark,total);options.Diagnostic?.Invoke($"Video DataChannel 收包 · {total} B");}
            }
            if(!state.Ready.Task.IsCompletedSuccessfully)
            {
                if(state.Name=="Video")
                {
                    Interlocked.Increment(ref state.Dropped);
                    options.Diagnostic?.Invoke($"Video READY 前丢弃 · {Volatile.Read(ref state.Dropped)}");
                    return;
                }
                if(isPlugin){ClosePluginOnly(state);return;}
                Fail(new IOException($"原协议 {state.Name} 通道数据过早"));
                return;
            }
            if(state.Inbound.Writer.TryWrite(bytes))return;
            if(state.Name=="Video" || state.Name=="Audio")
            {
                // 媒体可恢复：优先丢弃最旧包，让最新数据继续进入解码器；后续关键帧会重建视频参考链。
                if(state.Inbound.Reader.TryRead(out byte[]? dropped))Interlocked.Increment(ref state.Dropped);
                if(state.Inbound.Writer.TryWrite(bytes))
                {
                    options.Diagnostic?.Invoke($"{state.Name} 队列积压丢弃 · {Volatile.Read(ref state.Dropped)}");
                    return;
                }
            }
            if(isPlugin){ClosePluginOnly(state);return;}
            if(state.Name=="Input")
            {
                bool tcpAccepted=Volatile.Read(ref state.TcpAccepted)!=0;
                options.Diagnostic?.Invoke($"Input 队列溢出 · count={received} · ready={state.Ready.Task.IsCompletedSuccessfully} · tcp={tcpAccepted} · capacity={QueueCapacity(state.Name)}");
            }
            Fail(new IOException($"原协议 {state.Name} 通道积压"));
        };
        channel.Closed+=()=>{
            if(isPlugin){ClosePluginOnly(state);return;}
            if(!stop.IsCancellationRequested)Fail(new IOException("原协议聚合通道已关闭"));
        };
        state.Channel.TrySetResult(channel);
    }

    private void ClosePluginOnly(StreamState state)
    {
        try {
            lock(state.Gate) {
                try{state.PluginCancel?.Cancel();}catch(Exception){}
                try{state.Client?.Close();}catch(Exception){}
                state.Client=null;
            }
            state.Inbound.Writer.TryComplete();
            state.Ready.TrySetCanceled();
        } catch(Exception) { }
    }

    private async Task RunPluginTcp(StreamState state)
    {
        using var localCancel=CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
        lock(state.Gate) state.PluginCancel=localCancel;
        try {
            using var client=await state.Listener!.AcceptTcpClientAsync(localCancel.Token);
            long acceptMs=Environment.TickCount64-createdAt;
            Volatile.Write(ref state.TcpAcceptMs,acceptMs);
            options.Diagnostic?.Invoke($"本地 TCP accept · Plugin · port={state.LocalPort} · at={acceptMs} ms");
            client.NoDelay=true;
            lock(state.Gate) {
                if(localCancel.IsCancellationRequested)return;
                state.Client=client;
                Volatile.Write(ref state.TcpAccepted,1);
            }
            if(client.Client.RemoteEndPoint is not IPEndPoint source || !IPAddress.IsLoopback(source.Address))return;
            var channel=await state.Channel.Task.WaitAsync(TimeSpan.FromSeconds(15),localCancel.Token);
            await WaitOpen(channel,localCancel.Token);
            await SendPluginChannel(state,new byte[]{3},localCancel.Token);
            await state.Ready.Task.WaitAsync(TimeSpan.FromSeconds(15),localCancel.Token);
            long tcpReadyMs=Environment.TickCount64-createdAt;
            Volatile.Write(ref state.TcpReadyMs,tcpReadyMs);
            options.Diagnostic?.Invoke($"本地 TCP READY · Plugin · port={state.LocalPort} · at={tcpReadyMs} ms");
            using var stream=client.GetStream();
            async Task SendLocal()
            {
                try {
                    var buffer=new byte[MaxChunk];
                    while(!localCancel.IsCancellationRequested) {
                        int length=await stream.ReadAsync(buffer,localCancel.Token);
                        if(length==0) { await SendPluginChannel(state,new byte[]{1},localCancel.Token); return; }
                        var frame=new byte[length+1];Buffer.BlockCopy(buffer,0,frame,1,length);
                        await SendPluginChannel(state,frame,localCancel.Token);
                    }
                } catch(Exception) { localCancel.Cancel(); }
            }
            async Task ReceiveRemote()
            {
                try {
                    await foreach(var frame in state.Inbound.Reader.ReadAllAsync(localCancel.Token)) {
                        if(frame[0]==1 && frame.Length==1) { try{client.Client.Shutdown(SocketShutdown.Send);}catch(Exception){} return; }
                        if(frame[0]!=0 || frame.Length==1) { localCancel.Cancel(); return; }
                        await stream.WriteAsync(frame.AsMemory(1),localCancel.Token);
                    }
                } catch(Exception) { localCancel.Cancel(); }
            }
            await Task.WhenAll(SendLocal(),ReceiveRemote());
        } catch(Exception ex) when(!stop.IsCancellationRequested) {
            options.Diagnostic?.Invoke($"Plugin 辅助通道结束 · {ex.GetType().Name}");
        } catch(Exception) { }
        finally {
            lock(state.Gate) { state.PluginCancel=null; state.Client=null; }
            state.Inbound.Writer.TryComplete();
        }
    }

    private async Task SendPluginChannel(StreamState state,byte[] frame,CancellationToken cancel)
    {
        var channel=await state.Channel.Task.WaitAsync(cancel);await state.Sending.WaitAsync(cancel);
        try {
            long deadline=Environment.TickCount64+20000;
            while(channel.BufferedAmount>262144) {
                if(Environment.TickCount64>=deadline)throw new TimeoutException("辅助插件通道发送积压");
                await Task.Delay(1,cancel);
            }
            if(!channel.IsOpen)throw new IOException("辅助插件通道已关闭");
            channel.Send(frame);
            Interlocked.Increment(ref state.TxPkts);
            Interlocked.Add(ref state.TxBytes,frame.Length);
        } finally { state.Sending.Release(); }
    }

    private void TuneSctpLowLatency()
    {
        // 首次建连或通道注册时调优客户端 SIPSorcery SctpDataSender，缩短上行键鼠与 RTT 探针发包及丢包重传延迟。
        try {
            var assoc=peer?.sctp?.RTCSctpAssociation;
            if(assoc==null)return;
            var sender=typeof(SctpAssociation).GetField("_dataSender",BindingFlags.NonPublic|BindingFlags.Instance)?.GetValue(assoc);
            if(sender==null)return;
            if(Interlocked.Exchange(ref sctpTuned,1)!=0)return;
            const BindingFlags flags=BindingFlags.NonPublic|BindingFlags.Instance;
            var type=sender.GetType();
            type.GetField("_burstPeriodMilliseconds",flags)?.SetValue(sender,2);
            type.GetField("_rtoMinimumMilliseconds",flags)?.SetValue(sender,200);
            type.GetField("_rtoInitialMilliseconds",flags)?.SetValue(sender,400);
            var cwndField=type.GetField("_congestionWindow",flags);
            if(cwndField?.GetValue(sender) is uint cwnd && cwnd<65536u)cwndField.SetValue(sender,65536u);
        } catch(Exception) { }
    }

    private async Task RunTcp(StreamState state)
    {
        using var client=await state.Listener!.AcceptTcpClientAsync(stop.Token);
        long acceptMs=Environment.TickCount64-createdAt;
        Volatile.Write(ref state.TcpAcceptMs,acceptMs);
        options.Diagnostic?.Invoke($"本地 TCP accept · {state.Name} · port={state.LocalPort} · at={acceptMs} ms");
        client.NoDelay=true;client.SendBufferSize=1024*1024;
        lock(state.Gate){if(stop.IsCancellationRequested)throw new OperationCanceledException(stop.Token);state.Client=client;Volatile.Write(ref state.TcpAccepted,1);}
        if(state.Name=="Input")options.Diagnostic?.Invoke("Input TCP accept");
        if(client.Client.RemoteEndPoint is not IPEndPoint source || !IPAddress.IsLoopback(source.Address))throw new IOException("原协议本机连接来源无效");
        var channel=await state.Channel.Task.WaitAsync(stop.Token);
        await WaitOpen(channel,stop.Token);
        bool useAudioOpus=state.Name=="Audio" && audioOpusEnabled;
        bool useInputCap=state.Name=="Input" && inputBitrateCapEnabled;
        byte openCode=(byte)(useAudioOpus?6:useInputCap?8:3);
        await SendChannel(state,new byte[]{openCode});
        await state.Ready.Task.WaitAsync(TimeSpan.FromSeconds(15),stop.Token);
        long tcpReadyMs=Environment.TickCount64-createdAt;
        Volatile.Write(ref state.TcpReadyMs,tcpReadyMs);
        options.Diagnostic?.Invoke($"本地 TCP READY · {state.Name} · port={state.LocalPort} · at={tcpReadyMs} ms");
        using var stream=client.GetStream();
        using var tcpCancel=CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
        async Task SendLocal(){
            try{
                var buffer=new byte[MaxChunk];
                while(true){
                    int length=await stream.ReadAsync(buffer,tcpCancel.Token);
                    if(length==0){await SendChannel(state,new byte[]{1});return;}
                    var frame=new byte[length+1];Buffer.BlockCopy(buffer,0,frame,1,length);await SendChannel(state,frame);
                }
            }catch(Exception){tcpCancel.Cancel();throw;}
        }
        async Task ReceiveRemote(){
            IOpusDecoder? opusDecoder=null;
            short[]? pcmShorts=null;
            byte[]? pcmPacket=null;
            byte[]? silencePacket=null;
            try{
                if(useAudioOpus){
                    OpusCodecFactory.AttemptToUseNativeLibrary=false;
                    opusDecoder=OpusCodecFactory.CreateDecoder(48000,2);
                    pcmShorts=new short[960*2];
                    pcmPacket=new byte[4+pcmShorts.Length*2];
                    silencePacket=new byte[4+1920];
                    BinaryPrimitives.WriteInt32LittleEndian(silencePacket.AsSpan(0,4),1920);
                }
                await foreach(var frame in state.Inbound.Reader.ReadAllAsync(tcpCancel.Token)){
                    if(frame[0]==1 && frame.Length==1){options.Diagnostic?.Invoke($"远端 FIN · {state.Name}");client.Client.Shutdown(SocketShutdown.Send);return;}
                    if(useAudioOpus && frame[0]==6 && frame.Length>1){
                        AudioNetworkBytes?.Invoke(frame.Length-1);
                        int samples=opusDecoder!.Decode(frame.AsSpan(1),pcmShorts!,960,false);
                        int pcmBytes=samples*4;
                        if(pcmBytes<=0 || pcmBytes+4>pcmPacket!.Length)throw new IOException("原协议音频 Opus 解码长度无效");
                        BinaryPrimitives.WriteInt32LittleEndian(pcmPacket.AsSpan(0,4),pcmBytes);
                        MemoryMarshal.AsBytes(pcmShorts.AsSpan(0,samples*2)).CopyTo(pcmPacket.AsSpan(4,pcmBytes));
                        await stream.WriteAsync(pcmPacket.AsMemory(0,4+pcmBytes),tcpCancel.Token);
                        continue;
                    }
                    if(useAudioOpus && frame[0]==7 && frame.Length==2 && frame[1]>0){
                        AudioNetworkBytes?.Invoke(2);
                        for(int i=0;i<frame[1];i++)await stream.WriteAsync(silencePacket!,tcpCancel.Token);
                        continue;
                    }
                    if(frame[0]!=0 || frame.Length==1)throw new IOException("原协议 TCP 通道消息无效");
                    if(state.Name=="Audio")AudioNetworkBytes?.Invoke(frame.Length-1);
                    await stream.WriteAsync(frame.AsMemory(1),tcpCancel.Token);
                }
            }catch(Exception){tcpCancel.Cancel();throw;}
            finally{(opusDecoder as IDisposable)?.Dispose();}
        }
        await Task.WhenAll(SendLocal(),ReceiveRemote());
    }

    private async Task DiscoverySend()
    {
        var state=streams["Discovery"];await state.Ready.Task.WaitAsync(stop.Token);
        while(!stop.IsCancellationRequested){
            var packet=await discovery!.ReceiveAsync(stop.Token);if(!IPAddress.IsLoopback(packet.RemoteEndPoint.Address) || packet.Buffer.Length<1 || packet.Buffer.Length>MaxChunk)throw new IOException("原协议发现报文无效");
            lock(discoveryGate)discoveryTarget=packet.RemoteEndPoint;
            var frame=new byte[packet.Buffer.Length+1];Buffer.BlockCopy(packet.Buffer,0,frame,1,packet.Buffer.Length);await SendChannel(state,frame);
        }
    }

    private async Task DiscoveryReceive()
    {
        var state=streams["Discovery"];
        await foreach(var frame in state.Inbound.Reader.ReadAllAsync(stop.Token)){
            if(frame[0]!=0 || frame.Length<2)throw new IOException("原协议发现通道消息无效");
            IPEndPoint? target;lock(discoveryGate)target=discoveryTarget;
            if(target==null)throw new IOException("原协议发现响应没有请求");
            await discovery!.SendAsync(frame.AsMemory(1),target,stop.Token);
        }
    }

    private async Task ProbeRttLoop()
    {
        var state=streams["Discovery"];await state.Ready.Task.WaitAsync(stop.Token);
        var ping=new byte[9];ping[0]=4;
        while(!stop.IsCancellationRequested){
            System.Buffers.Binary.BinaryPrimitives.WriteInt64LittleEndian(ping.AsSpan(1,8),System.Diagnostics.Stopwatch.GetTimestamp());
            await SendChannel(state,ping);
            await Task.Delay(1000,stop.Token);
        }
    }

    private static async Task WaitOpen(ITunnelChannel channel,CancellationToken cancel)
    {
        long deadline=Environment.TickCount64+15000;
        while(!channel.IsOpen){if(Environment.TickCount64>=deadline)throw new TimeoutException("原协议通道未打开");await Task.Delay(10,cancel);}
    }

    private async Task SendChannel(StreamState state,byte[] frame)
    {
        var channel=await state.Channel.Task.WaitAsync(stop.Token);await state.Sending.WaitAsync(stop.Token);
        try {
            long deadline=Environment.TickCount64+10000;
            // 出站水位收紧回 256 KiB（保留 10 秒超时与 1 ms 轮询），兼顾低延迟与外网抗抖动。
            while(channel.BufferedAmount>262144)
            {
                if(Environment.TickCount64>=deadline)
                {
                    if(state.Name=="Video" || state.Name=="Audio")
                    {
                        Interlocked.Increment(ref state.Dropped);
                        options.Diagnostic?.Invoke($"{state.Name} 出站积压丢弃 · {Volatile.Read(ref state.Dropped)}");
                        return;
                    }
                    throw new TimeoutException("原协议通道发送积压");
                }
                await Task.Delay(1,stop.Token);
            }
            if(!channel.IsOpen)throw new IOException("原协议通道已关闭");
            channel.Send(frame);
            Interlocked.Increment(ref state.TxPkts);
            Interlocked.Add(ref state.TxBytes,frame.Length);
        } finally {state.Sending.Release();}
    }

    private static void UpdateMax(ref long target,long value)
    {
        long current=Volatile.Read(ref target);
        while(value>current){
            long observed=Interlocked.CompareExchange(ref target,value,current);
            if(observed==current)return;
            current=observed;
        }
    }

    // 统一输出五通道脱敏摘要（仅路径、通道标签、dcId、本地端口、时序与字节/包计数，不记录任何载荷内容）。
    private void EmitChannelSummary(string reason)
    {
        if(options.Diagnostic==null)return;
        long elapsed=Environment.TickCount64-createdAt;
        string rtt=TunnelRttMs?.ToString()??"--";
        options.Diagnostic.Invoke($"五通道摘要({reason}) · ice={IcePathCode} · rtt={rtt} ms · elapsed={elapsed} ms");
        foreach(string name in ChannelOrder){
            if(!streams.TryGetValue(name,out var s))continue;
            if(name=="Plugin" && !pluginChannelSupported && Volatile.Read(ref s.Seen)==0)continue;
            options.Diagnostic.Invoke(
                $"通道[{name}] dc={Volatile.Read(ref s.DcId)} port={s.LocalPort} rdy={Volatile.Read(ref s.ReadyMs)}ms "+
                $"tcp={Volatile.Read(ref s.TcpAcceptMs)}/{Volatile.Read(ref s.TcpReadyMs)}ms "+
                $"rx={Volatile.Read(ref s.Received)}/{Volatile.Read(ref s.RxBytes)}B "+
                $"first={Volatile.Read(ref s.FirstBytes)}/{Volatile.Read(ref s.FirstDataBytes)} "+
                $"max={Volatile.Read(ref s.MaxBytes)} last={Volatile.Read(ref s.LastRxMs)}ms "+
                $"tx={Volatile.Read(ref s.TxPkts)}/{Volatile.Read(ref s.TxBytes)}B drop={Volatile.Read(ref s.Dropped)}");
        }
    }

    private async Task DiagnosticSummaryLoop()
    {
        if(options.Diagnostic==null)return;
        await connected.Task.WaitAsync(stop.Token);
        while(!stop.IsCancellationRequested){
            await Task.Delay(2000,stop.Token);
            EmitChannelSummary("periodic");
        }
    }

    private static string CandidateKind(string? text)
    {
        foreach(string kind in new[]{"host","srflx","prflx","relay"})
            if(text?.Contains(" typ "+kind,StringComparison.Ordinal)==true)return kind;
        return "未知";
    }

    private async Task SignalLoop()
    {
        while(!stop.IsCancellationRequested){
            using var doc=await ReceiveSignal(stop.Token);var root=doc.RootElement;
            string type=root.GetProperty("type").GetString()??"";
            if(root.TryGetProperty("id",out var incomingId) && incomingId.GetString()!=id)throw new IOException("原协议聚合会话不匹配");
            switch(type){
                case "gateway.renew":
                    if(options.Relay==null || incomingId.ValueKind!=JsonValueKind.String || Environment.TickCount64-lastGrant<3000)
                        throw new IOException("网关续验请求无效");
                    lastGrant=Environment.TickCount64;
                    string challenge=root.GetProperty("challenge").GetString()??"";
                    // 续验必须在原租约内完成。失败时只给出固定的阶段和耗时，不输出挑战或响应内容。
                    string grant;
                    try {grant=await RelayDirectoryClient.GrantAsync(options.Relay,options.RelayFingerprint,options.Certificate,options.HostId,challenge,stop.Token);}
                    catch(TimeoutException error) when(!stop.IsCancellationRequested){
                        long elapsed=Environment.TickCount64-lastGrant;
                        options.Diagnostic?.Invoke($"网关续验 · {error.Message} · {elapsed} ms");
                        throw new TimeoutException("网关续验失败，"+error.Message);
                    }
                    await SendSignal(new{type="gateway.renewed",id,token=grant},stop.Token);
                    options.Diagnostic?.Invoke("已响应网关续验");break;
                case "rtc.answer":
                    if(quicMode){
                        if(answered.Task.IsCompleted)throw new IOException("原协议聚合协商失败");
                        string ansData=root.GetProperty("data").GetString()??"";
                        if(string.IsNullOrWhiteSpace(ansData))throw new IOException("原协议聚合协商失败");
                        remoteQuicAnswer=ansData;answeredAt=Environment.TickCount64;answered.TrySetResult();break;
                    }
                    if(answered.Task.IsCompleted || !RTCSessionDescriptionInit.TryParse(root.GetProperty("data").GetString(),out var remote) || remote.type!=RTCSdpType.answer || peer!.setRemoteDescription(remote)!=SetDescriptionResultEnum.OK)throw new IOException("原协议聚合协商失败");
                    foreach(var ice in remoteIce)peer.addIceCandidate(ice);
                    remoteIce.Clear();answeredAt=Environment.TickCount64;answered.TrySetResult();break;
                case "rtc.ice":
                    if(quicMode)break;
                    var candidate=JsonSerializer.Deserialize<RTCIceCandidateInit>(root.GetProperty("data").GetString()!,Json)??throw new IOException("原协议 ICE 数据无效");
                    options.Diagnostic?.Invoke("远端候选 "+CandidateKind(candidate.candidate));
                    if(answered.Task.IsCompletedSuccessfully)peer!.addIceCandidate(candidate);else {if(remoteIce.Count>=128)throw new IOException("原协议 ICE 候选过多");remoteIce.Add(candidate);}break;
                case "rtc.state":
                    // 远端字段只能写入已知状态，不能将任意响应拼接进诊断日志。
                    if(root.TryGetProperty("data",out var state)&&state.ValueKind==JsonValueKind.String&&
                        state.GetString() is "connected" or "disconnected" or "failed" or "closed")
                        options.Diagnostic?.Invoke("宿主 ICE "+state.GetString());
                    break;
                case "rtc.error":case "operation.error":
                    string? code=root.TryGetProperty("error",out var detail)&&detail.ValueKind==JsonValueKind.String?detail.GetString():null;
                    string? extra=root.TryGetProperty("data",out var extraProp)&&extraProp.ValueKind==JsonValueKind.String?extraProp.GetString():null;
                    // 宿主可能先报告直达或 UDP 中转失败。其他错误保留原语义，不触发重试。
                    if(code=="original_ice_disconnected"&&NegotiatingIce)throw IceError("host-failed");
                    string reason=code switch {
                        "original_ice_disconnected"=>"ICE 连接中断",
                        "original_not_authorized"=>"未获授权",
                        "forward_not_authorized"=>"账号未获 port.forward 端口转发权限",
                        "original_worker_stopped"=>"聚合工作进程已停止",
                        "original_start_failed"=>extra=="media_busy"?"宿主上一会话正在释放，请稍后重试":"聚合工作进程启动失败",
                        "native_session_active"=>"宿主已有活动会话",
                        "original_already_started"=>"宿主已有聚合会话",
                        "original_channel_backpressure"=>"媒体通道发送积压超时",
                        "original_channel_failed"=>"媒体通道异常中断",
                        "original_channel_closed"=>"媒体通道已关闭",
                        "invalid_or_overflow_original_frame"=>"媒体帧超限或溢出",
                        "original_signal_failed"=>"信令转发失败",
                        "rtc_stale_session"=>"会话已过期",
                        "HttpRequestException" or "InvalidDataException" or "InvalidOperationException" or "SocketException" or "WebSocketException" or "ArgumentException" or "IOException" or "NullReferenceException" or "TimeoutException" or "FormatException" or "TaskCanceledException" or "JsonException"=>code,
                        _=>!string.IsNullOrEmpty(code) && code.Length<=48 && code.All(c=>char.IsAsciiLetterOrDigit(c)||c=='_')?"协商失败（"+code+"）":"协商失败"
                    };
                    throw new IOException("原协议聚合连接被宿主拒绝："+reason);
                case "original.stopped":throw new IOException("原协议聚合会话已停止");
                default:throw new IOException("原协议信令消息无效");
            }
        }
    }

    private async Task IceLoop()
    {
        while(!stop.IsCancellationRequested){
            while(localIce.TryDequeue(out var candidate))await SendSignal(new{type="rtc.original.ice",id,data=candidate},stop.Token);
            await Task.Delay(20,stop.Token);
        }
    }

    private async Task SendSignal(object value,CancellationToken cancel)
    {
        byte[] bytes=JsonSerializer.SerializeToUtf8Bytes(value);await sendGate.WaitAsync(cancel);
        try {await signal.SendAsync(bytes.AsMemory(),WebSocketMessageType.Text,true,cancel);}finally{sendGate.Release();}
    }

    private async Task<JsonDocument> ReceiveSignal(CancellationToken cancel)
    {
        using var body=new MemoryStream();var buffer=new byte[8192];ValueWebSocketReceiveResult part;
        do {part=await signal.ReceiveAsync(buffer.AsMemory(),cancel);if(part.MessageType!=WebSocketMessageType.Text || body.Length+part.Count>131072)throw new IOException("原协议信令消息无效");body.Write(buffer,0,part.Count);}while(!part.EndOfMessage);
        return JsonDocument.Parse(body.ToArray());
    }

    private Task Observe(string name,Func<Task> work)=>Task.Run(async()=>{
        try{await work();}
        catch(OperationCanceledException)when(stop.IsCancellationRequested){}
        catch(Exception error){
            if(stop.IsCancellationRequested)return;
            try{options.Diagnostic?.Invoke($"聚合任务 {name} · {Environment.TickCount64-createdAt} ms · {error.GetType().Name}");}
            finally{Fail(error);}
        }
    });
    private void Fail(Exception error)
    {
        if(stop.IsCancellationRequested || Interlocked.CompareExchange(ref startupFailure,error,null)!=null)return;
        bool notify=Interlocked.Exchange(ref phase,2)==1;
        connected.TrySetException(error);answered.TrySetException(error);foreach(var state in streams.Values){state.Ready.TrySetException(error);state.Channel.TrySetException(error);}
        stop.Cancel();CloseTransport();if(notify)try{failed(error);}catch(Exception){}
    }

    private void CloseTransport()
    {
        if(Interlocked.Exchange(ref transportClosed,1)!=0)return;
        if(Interlocked.Exchange(ref finalSummaryLogged,1)==0 && (peer!=null || quicPeer!=null) && (connected.Task.IsCompletedSuccessfully || streams.Values.Any(s=>Volatile.Read(ref s.Seen)!=0)))
            EmitChannelSummary("final");
        try{plan.Dispose();}catch(Exception){}
        try{signal.Abort();}catch(Exception){}
        try{reverseStream?.Dispose();reverseHttp?.Dispose();}catch(Exception){}
        try{quicMux?.CloseAll();}catch(Exception){}
        try{quicPeer?.Abort();}catch(Exception){}
        try{peer?.Close("client_stopped");}catch(Exception){}
        discovery?.Dispose();
        foreach(var state in streams.Values){
            try{state.Listener?.Stop();lock(state.Gate){try{state.PluginCancel?.Cancel();}catch(Exception){}state.Client?.Close();}}catch(Exception){}
            state.Inbound.Writer.TryComplete();
        }
    }

    public async ValueTask DisposeAsync()
    {
        if(Interlocked.Exchange(ref disposed,1)!=0)return;
        stop.Cancel();CloseTransport();
        try{await Task.WhenAll(tasks);}catch(Exception){}
        if(quicPeer!=null)try{await quicPeer.DisposeAsync();}catch(Exception){}
        peer?.Dispose();signal.Dispose();stop.Dispose();
    }

    private sealed class StreamState(string name,TcpListener? listener,int localPort)
    {
        internal readonly string Name=name;
        internal readonly TcpListener? Listener=listener;
        internal readonly int LocalPort=localPort;
        internal readonly object Gate=new();
        internal TcpClient? Client;
        internal CancellationTokenSource? PluginCancel;
        internal readonly TaskCompletionSource<ITunnelChannel> Channel=new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal readonly TaskCompletionSource Ready=new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal readonly Channel<byte[]> Inbound=System.Threading.Channels.Channel.CreateBounded<byte[]>(new BoundedChannelOptions(QueueCapacity(name)){SingleReader=true,FullMode=BoundedChannelFullMode.Wait});
        internal readonly SemaphoreSlim Sending=new(1,1);
        internal int Seen;
        internal int DcId=-1;
        internal long Dropped;
        internal long Received;
        internal long RxBytes;
        internal long FirstBytes=-1;
        internal long FirstDataBytes=-1;
        internal long MaxBytes;
        internal long LastRxMs=-1;
        internal long ReadyMs=-1;
        internal long TcpAcceptMs=-1;
        internal long TcpReadyMs=-1;
        internal long TxPkts;
        internal long TxBytes;
        internal int TcpAccepted;
    }
}
