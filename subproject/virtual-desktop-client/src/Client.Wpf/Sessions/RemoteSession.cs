using System.Text.Json;
using VirtualDesktopClient.Media;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Sessions;

// 两种连接共用窗口与播放器；能力来自所选会话，禁止把插件操作发送到原协议。
internal abstract class RemoteSession : IAsyncDisposable
{
    public Action<ReadOnlyMemory<byte>>? Video { get; set; }
    public Action<EncodedVideoSample>? Sample { get; set; }
    public Action<ReadOnlyMemory<byte>>? Audio { get; set; }
    public Action<ReadOnlyMemory<byte>>? Snapshot { get; set; }
    public Action<ReadOnlyMemory<byte>>? ClipboardImage { get; set; }
    public Action<JsonElement>? Message { get; set; }
    public Action<float,float>? Feedback { get; set; }
    public Action<string>? Status { get; set; }
    public Action<Exception>? Failed { get; set; }
    public abstract long BytesReceived { get; }
    public abstract JsonElement Capabilities { get; }
    public virtual bool Direct => false;
    public string ActualTransport { get; protected set; }="";
    public virtual Task StartMediaAsync(string transport,string? source=null,bool audio=false){ActualTransport=Direct?"direct":transport;return SendAsync(new{type="video.start",mediaSource=source});}
    public abstract Task ConnectAsync(string address,int port,string credential,bool startVideo=false);
    public abstract Task SendAsync(object message);
    public virtual Task SendBinaryAsync(byte kind,ReadOnlyMemory<byte> payload)=>Task.FromException(new NotSupportedException("当前连接不支持二进制发送"));
    public abstract Task StopMediaAsync();
    public abstract ValueTask DisposeAsync();
}

internal sealed class PluginRemoteSession : RemoteSession
{
    private readonly PluginSessionClient client=new();
    private readonly DesktopRoutePlan? desktop;
    private readonly bool attachForward;
    internal bool Standalone => desktop != null;
    internal OriginalTunnelClient? DesktopTunnel => client.DesktopTunnel;
    internal DesktopRoutePlan? DesktopSwitch => client.DesktopSwitch;
    internal FileTransferClient? Files=>client.Files;
    private RtcVideoReceiver? rtc;
    private readonly MediaRouteClient routes;
    private readonly SemaphoreSlim mediaGate=new(1,1);
    private CancellationTokenSource? starting;
    internal string Route {get;set;}="direct";
    internal string MediaFamily=>rtc?.RemoteFamily??"";
    internal string ActiveRoute=>DesktopTunnel?.PathLabel??rtc?.PathLabel??"未知";
    internal string ControlPath=>Standalone?"Desktop DataChannel":ActualTransport=="webrtc"&&rtc?.ControlChannelOpen==true?"UDP DataChannel":"WebSocket";
    internal RtcVideoReading? ReadVideoQuality()=>ActualTransport=="webrtc"?DesktopTunnel?.DesktopMedia?.Quality??rtc?.Health.Read():null;
    public PluginRemoteSession()=>routes=new MediaRouteClient(client);
    internal PluginRemoteSession(DesktopRoutePlan request,bool attachForward):this()
    {
        desktop=request;
        this.attachForward=attachForward;
    }
    private string host="";
    private int pluginPort;
    public override long BytesReceived => client.BytesReceived+(DesktopTunnel?.DesktopMedia?.Bytes??0)+(rtc==null?0:Interlocked.Read(ref rtc.Bytes));
    public override JsonElement Capabilities => client.Capabilities;
    public override Task ConnectAsync(string address,int port,string credential,bool startVideo=false)
    {
        host=address;pluginPort=port;client.Video=b=>{if(rtc==null)Video?.Invoke(b);};client.Audio=b=>Audio?.Invoke(b);client.Snapshot=b=>Snapshot?.Invoke(b);client.ClipboardImage=b=>ClipboardImage?.Invoke(b);
        if(Standalone)client.DesktopVideo=sample=>Sample?.Invoke(sample);
        client.Message=m=>{if(routes.Receive(m))return;var receiver=rtc;if(receiver!=null)_=SignalAsync(receiver,m);Message?.Invoke(m);};client.Feedback=(a,b)=>Feedback?.Invoke(a,b);
        client.Status=s=>Status?.Invoke(s);client.Failed=e=>Failed?.Invoke(e);
        return desktop==null ? client.ConnectAsync(address,port,credential,startVideo)
            : client.ConnectDesktopRouteAsync(desktop, enableForward:attachForward);
    }
    public override Task SendAsync(object message)
    {
        var receiver=rtc;
        if(ActualTransport=="webrtc"&&receiver?.ControlChannelOpen==true&&TrySerializeDataChannelControl(message,out string payload)&&receiver.TrySendControl(payload))
            return Task.CompletedTask;
        return client.SendAsync(message);
    }
    private static bool TrySerializeDataChannelControl(object message,out string payload)
    {
        payload="";
        string json=JsonSerializer.Serialize(message);
        if(System.Text.Encoding.UTF8.GetByteCount(json)>4096)return false;
        using var doc=JsonDocument.Parse(json);
        if(doc.RootElement.ValueKind!=JsonValueKind.Object||!doc.RootElement.TryGetProperty("type",out var typeProp))return false;
        string? type=typeProp.GetString();
        if(type!="input.send"&&type!="input.release")return false;
        payload=json;
        return true;
    }
    public override Task SendBinaryAsync(byte kind,ReadOnlyMemory<byte> payload)=>client.SendBinaryAsync(kind,payload);
    private async Task SignalAsync(RtcVideoReceiver receiver,JsonElement message)
    {try{await receiver.SignalAsync(message);}catch(OperationCanceledException){}catch(Exception error){if(ReferenceEquals(rtc,receiver))Failed?.Invoke(error);}}
    public override async Task StartMediaAsync(string transport,string? source=null,bool audio=false)
    {
        if(!await mediaGate.WaitAsync(0))throw new InvalidOperationException("上一轮媒体尚未结束");
        using var attempt=new CancellationTokenSource();
        starting=attempt;
        try{
            if(rtc!=null)throw new InvalidOperationException("请先停止当前视频");
            if(Standalone){
                await client.StartDesktopVideoAsync(transport=="webrtc",audio,source:source);
                ActualTransport=transport;
                return;
            }
            if(transport!="webrtc"){await base.StartMediaAsync(transport,source);return;}
            var modes=routes.Modes(Route);
            foreach(string mode in modes){
                attempt.Token.ThrowIfCancellationRequested();
                Status?.Invoke("正在协商 WebRTC "+(mode=="direct"?"直达":"TURN / "+mode.ToUpperInvariant()));
                var relay=mode=="direct"?null:await routes.ReserveAsync(mode,attempt.Token);
                attempt.Token.ThrowIfCancellationRequested();
                RtcVideoReceiver? receiver=null;
                var bind=await MediaSourceAddress.ChooseAsync(host,pluginPort,attempt.Token,relay?.urls);
                receiver=new RtcVideoReceiver(bind,client.SendAsync,
                    sample=>{if(ReferenceEquals(rtc,receiver))Sample?.Invoke(sample);},
                    bytes=>{if(ReferenceEquals(rtc,receiver))Audio?.Invoke(bytes);},
                    error=>{if(ReferenceEquals(rtc,receiver))Failed?.Invoke(error);},client.StunServer,relay);
                receiver.ControlChannelChanged=open=>{
                    if(!ReferenceEquals(rtc,receiver))return;
                    Status?.Invoke($"WebRTC · {receiver.PathLabel} · 控制：{(open?"UDP DataChannel":"WebSocket")}");
                };
                rtc=receiver;
                try{
                    await receiver.StartAsync(source,modes.Length>1,attempt.Token);
                    attempt.Token.ThrowIfCancellationRequested();
                    ActualTransport=transport;Status?.Invoke($"WebRTC · {receiver.PathLabel} · 控制：{ControlPath}");return;
                }catch{
                    bool retry=receiver.CanFallback&&mode!=modes[^1]&&!attempt.IsCancellationRequested;
                    await CloseMediaAsync();
                    if(!retry)throw;
                }
            }
        }finally{starting=null;mediaGate.Release();}
    }
    private async Task CloseMediaAsync()
    {
        // 先解除接收器回调，再串行等待宿主释放编码与音频，避免重选时仍使用旧的信令编号。
        var receiver=rtc;rtc=null;ActualTransport="";
        try{if(receiver!=null)await client.SendAsync(new{type="rtc.stop",id=receiver.Id});await client.StopMediaAsync();}
        finally{if(receiver!=null)await receiver.DisposeAsync();}
    }
    public override async Task StopMediaAsync()
    {
        try{Volatile.Read(ref starting)?.Cancel();}catch(ObjectDisposedException){}
        await mediaGate.WaitAsync();
        try{await CloseMediaAsync();}finally{mediaGate.Release();}
    }
    public override async ValueTask DisposeAsync()
    {
        try{if(starting!=null||rtc!=null)await StopMediaAsync();}
        catch(Exception){}
        finally{await client.DisposeAsync();}
    }
}
