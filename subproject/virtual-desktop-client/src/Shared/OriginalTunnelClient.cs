using System.Collections.Concurrent;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Net.Security;
using System.Net.WebSockets;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.Json;
using System.Threading.Channels;
using SIPSorcery.Net;

namespace VirtualDesktopClient.Shared;

internal sealed record OriginalTunnelOptions(Uri Gateway,string GatewayFingerprint,X509Certificate2 Certificate,Uri? Relay,string RelayFingerprint,string HostId,string StunServer,bool ReverseRelay=false);

/// <summary>将认证后的原协议 UDP 聚合通道适配为当前进程使用的回环动态端口。</summary>
internal sealed class OriginalTunnelClient : IAsyncDisposable
{
    private const int MaxChunk=16384,MaxQueued=32;
    private static readonly JsonSerializerOptions Json=new(){IncludeFields=true};
    private readonly OriginalTunnelOptions options;
    private readonly Action<Exception> failed;
    private readonly CancellationTokenSource stop;
    private readonly ClientWebSocket signal;
    private RelayWebSocketStream? reverseStream;
    private HttpMessageInvoker? reverseHttp;
    private readonly RTCPeerConnection peer;
    private readonly UdpClient discovery=new(new IPEndPoint(IPAddress.Loopback,0));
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
    private int disposed,failedOnce,transportClosed;
    internal int DiscoveryPort=>((IPEndPoint)discovery.Client.LocalEndPoint!).Port;
    internal int Port(string name)=>((IPEndPoint)streams[name].Listener!.LocalEndpoint).Port;
    internal Task WaitForTcpAsync(CancellationToken cancel)=>Task.WhenAll(streams.Values.Where(state=>state.Listener!=null).Select(state=>state.Ready.Task)).WaitAsync(TimeSpan.FromSeconds(15),cancel);

    private OriginalTunnelClient(OriginalTunnelOptions options,Action<Exception> failed,CancellationToken cancel)
    {
        this.options=options;this.failed=failed;stop=CancellationTokenSource.CreateLinkedTokenSource(cancel);
        ClientWebSocket? createdSignal=null;RTCPeerConnection? createdPeer=null;
        try {
            if(options.ReverseRelay && options.Relay==null)throw new ArgumentException("反向连接需要 Relay 目录地址");
            if(options.Gateway.Scheme!="wss" || options.Gateway.AbsolutePath!="/original" || options.Gateway.Query.Length!=0 || options.Gateway.Fragment.Length!=0 || options.Gateway.UserInfo.Length!=0)throw new ArgumentException("原协议网关地址无效");
            signal=createdSignal=options.ReverseRelay?new ClientWebSocket():RelayDirectoryClient.CreateSocket(options.Gateway,"/original",options.GatewayFingerprint,options.Certificate);
            Uri routeTarget=options.ReverseRelay?options.Relay!:options.Gateway;
            using var route=new UdpClient();route.Connect(routeTarget.Host,routeTarget.Port);
            var config=new RTCConfiguration{X_BindAddress=((IPEndPoint)route.Client.LocalEndPoint!).Address};
            if(!string.IsNullOrEmpty(options.StunServer))config.iceServers=new List<RTCIceServer>{new(){urls=options.StunServer}};
            peer=createdPeer=new RTCPeerConnection(config);
            foreach(string name in new[]{"Messaging","Input","Video","Audio"}) {
                var listener=new TcpListener(IPAddress.Loopback,0);listener.Start(1);streams.Add(name,new StreamState(name,listener));
            }
            streams.Add("Discovery",new StreamState("Discovery",null));
            peer.onicecandidate+=candidate=>{
                if(candidate==null || stop.IsCancellationRequested)return;
                if(localIce.Count>=128){Fail(new IOException("UDP 聚合候选地址过多"));return;}
                localIce.Enqueue(candidate.toJSON());
            };
            peer.onconnectionstatechange+=state=>{
                if(state==RTCPeerConnectionState.connected)connected.TrySetResult();
                if(state is RTCPeerConnectionState.failed or RTCPeerConnectionState.disconnected or RTCPeerConnectionState.closed)Fail(new IOException("UDP 聚合连接已断开"));
            };
            peer.ondatachannel+=RegisterChannel;
        } catch {
            foreach(var state in streams.Values)state.Listener?.Stop();
            createdPeer?.Dispose();createdSignal?.Dispose();discovery.Dispose();stop.Dispose();throw;
        }
    }

    internal static async Task<OriginalTunnelClient> ConnectAsync(OriginalTunnelOptions options,Action<Exception> failed,CancellationToken cancel)
    {
        var session=new OriginalTunnelClient(options,failed,cancel);
        try {await session.StartAsync();return session;}
        catch {await session.DisposeAsync();throw;}
    }

    private async Task StartAsync()
    {
        using var deadline=CancellationTokenSource.CreateLinkedTokenSource(stop.Token);deadline.CancelAfter(TimeSpan.FromSeconds(20));
        if(options.ReverseRelay){
            reverseStream=await RelayWebSocketStream.ConnectAsync(options.Relay!,options.RelayFingerprint,options.Certificate,options.HostId,deadline.Token);
            int taken=0;
            var handler=new SocketsHttpHandler{UseProxy=false,ConnectCallback=(_,_)=>{
                if(Interlocked.Exchange(ref taken,1)!=0)throw new IOException("Relay 路由不能重复使用");
                return ValueTask.FromResult<Stream>(reverseStream!);
            },SslOptions=new SslClientAuthenticationOptions{
                ClientCertificates=new X509CertificateCollection{options.Certificate},
                RemoteCertificateValidationCallback=RelayDirectoryClient.CertificateValidator(options.GatewayFingerprint)
            }};
            reverseHttp=new HttpMessageInvoker(handler,true);
            await signal.ConnectAsync(options.Gateway,reverseHttp,deadline.Token);
        } else await signal.ConnectAsync(options.Gateway,deadline.Token);
        using(var first=await ReceiveSignal(deadline.Token)) {
            string kind=first.RootElement.GetProperty("type").GetString()??"";
            if(kind=="gateway.challenge") {
                if(options.Relay==null)throw new IOException("宿主要求 Relay 授权，请填写目录和宿主身份");
                string challenge=first.RootElement.GetProperty("challenge").GetString()??"";
                string grant=await RelayDirectoryClient.GrantAsync(options.Relay,options.RelayFingerprint,options.Certificate,options.HostId,challenge,deadline.Token);
                await SendSignal(new{type="gateway.authenticate",token=grant},deadline.Token);
                using var ready=await ReceiveSignal(deadline.Token);ValidateGateway(ready.RootElement);
            } else ValidateGateway(first.RootElement);
        }
        await peer.createDataChannel("Bootstrap",new RTCDataChannelInit{ordered=true});
        var offer=peer.createOffer();await peer.setLocalDescription(offer);
        await SendSignal(new{type="rtc.original.offer",id,data=offer.toJSON()},deadline.Token);
        tasks.Add(Observe(SignalLoop));tasks.Add(Observe(IceLoop));
        tasks.Add(Observe(DiscoverySend));tasks.Add(Observe(DiscoveryReceive));
        foreach(var state in streams.Values.Where(s=>s.Listener!=null))tasks.Add(Observe(()=>RunTcp(state)));
        await Task.WhenAll(connected.Task,streams["Discovery"].Ready.Task).WaitAsync(deadline.Token);
    }

    private static void ValidateGateway(JsonElement root)
    {
        if(root.GetProperty("type").GetString()!="gateway.ready" || !root.TryGetProperty("protocol",out var version) || version.GetInt32()!=2)throw new IOException("原协议聚合网关版本不兼容");
    }

    private void RegisterChannel(RTCDataChannel channel)
    {
        if(stop.IsCancellationRequested)return;
        if(!streams.TryGetValue(channel.label,out var state) || Interlocked.Exchange(ref state.Seen,1)!=0){Fail(new IOException("原协议聚合通道无效"));return;}
        channel.onmessage+=(_,protocol,bytes)=>{
            if(stop.IsCancellationRequested)return;
            if(protocol!=DataChannelPayloadProtocols.WebRTC_Binary || bytes.Length<1 || bytes.Length>MaxChunk+1){Fail(new IOException("原协议聚合消息无效"));return;}
            if(bytes.Length==1 && bytes[0]==2){if(!state.Ready.TrySetResult())Fail(new IOException("原协议通道重复就绪"));return;}
            if(!state.Ready.Task.IsCompletedSuccessfully || !state.Inbound.Writer.TryWrite(bytes))Fail(new IOException("原协议通道数据过早或积压"));
        };
        channel.onclose+=()=>{if(!stop.IsCancellationRequested)Fail(new IOException("原协议聚合通道已关闭"));};
        state.Channel.TrySetResult(channel);
    }

    private async Task RunTcp(StreamState state)
    {
        using var client=await state.Listener!.AcceptTcpClientAsync(stop.Token);
        lock(state.Gate){if(stop.IsCancellationRequested)throw new OperationCanceledException(stop.Token);state.Client=client;}
        if(client.Client.RemoteEndPoint is not IPEndPoint source || !IPAddress.IsLoopback(source.Address))throw new IOException("原协议本机连接来源无效");
        var channel=await state.Channel.Task.WaitAsync(stop.Token);
        await WaitOpen(channel,stop.Token);await SendChannel(state,new byte[]{3});
        await state.Ready.Task.WaitAsync(TimeSpan.FromSeconds(15),stop.Token);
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
            try{
                await foreach(var frame in state.Inbound.Reader.ReadAllAsync(tcpCancel.Token)){
                    if(frame[0]==1 && frame.Length==1){client.Client.Shutdown(SocketShutdown.Send);return;}
                    if(frame[0]!=0 || frame.Length==1)throw new IOException("原协议 TCP 通道消息无效");
                    await stream.WriteAsync(frame.AsMemory(1),tcpCancel.Token);
                }
            }catch(Exception){tcpCancel.Cancel();throw;}
        }
        await Task.WhenAll(SendLocal(),ReceiveRemote());
    }

    private async Task DiscoverySend()
    {
        var state=streams["Discovery"];await state.Ready.Task.WaitAsync(stop.Token);
        while(!stop.IsCancellationRequested){
            var packet=await discovery.ReceiveAsync(stop.Token);if(!IPAddress.IsLoopback(packet.RemoteEndPoint.Address) || packet.Buffer.Length<1 || packet.Buffer.Length>MaxChunk)throw new IOException("原协议发现报文无效");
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
            await discovery.SendAsync(frame.AsMemory(1),target,stop.Token);
        }
    }

    private static async Task WaitOpen(RTCDataChannel channel,CancellationToken cancel)
    {
        long deadline=Environment.TickCount64+15000;
        while(channel.readyState!=RTCDataChannelState.open){if(Environment.TickCount64>=deadline)throw new TimeoutException("原协议通道未打开");await Task.Delay(10,cancel);}
    }

    private async Task SendChannel(StreamState state,byte[] frame)
    {
        var channel=await state.Channel.Task.WaitAsync(stop.Token);await state.Sending.WaitAsync(stop.Token);
        try {
            long deadline=Environment.TickCount64+5000;
            while(channel.bufferedAmount>262144){if(Environment.TickCount64>=deadline)throw new TimeoutException("原协议通道发送积压");await Task.Delay(5,stop.Token);}
            if(channel.readyState!=RTCDataChannelState.open)throw new IOException("原协议通道已关闭");channel.send(frame,0,frame.Length);
        } finally {state.Sending.Release();}
    }

    private async Task SignalLoop()
    {
        while(!stop.IsCancellationRequested){
            using var doc=await ReceiveSignal(stop.Token);var root=doc.RootElement;
            string type=root.GetProperty("type").GetString()??"";
            if(root.TryGetProperty("id",out var incomingId) && incomingId.GetString()!=id)throw new IOException("原协议聚合会话不匹配");
            switch(type){
                case "rtc.answer":
                    if(answered.Task.IsCompleted || !RTCSessionDescriptionInit.TryParse(root.GetProperty("data").GetString(),out var remote) || peer.setRemoteDescription(remote)!=SetDescriptionResultEnum.OK)throw new IOException("原协议聚合协商失败");
                    foreach(var ice in remoteIce)peer.addIceCandidate(ice);remoteIce.Clear();answered.TrySetResult();break;
                case "rtc.ice":
                    var candidate=JsonSerializer.Deserialize<RTCIceCandidateInit>(root.GetProperty("data").GetString()!,Json)??throw new IOException("原协议 ICE 数据无效");
                    if(answered.Task.IsCompletedSuccessfully)peer.addIceCandidate(candidate);else {if(remoteIce.Count>=128)throw new IOException("原协议 ICE 候选过多");remoteIce.Add(candidate);}break;
                case "rtc.state":break;
                case "rtc.error":case "operation.error":throw new IOException("原协议聚合连接被宿主拒绝");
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

    private Task Observe(Func<Task> work)=>Task.Run(async()=>{
        try{await work();}catch(OperationCanceledException)when(stop.IsCancellationRequested){}catch(Exception error){Fail(error);}
    });
    private void Fail(Exception error)
    {
        if(stop.IsCancellationRequested || Interlocked.Exchange(ref failedOnce,1)!=0)return;
        connected.TrySetException(error);answered.TrySetException(error);foreach(var state in streams.Values){state.Ready.TrySetException(error);state.Channel.TrySetException(error);}
        stop.Cancel();CloseTransport();try{failed(error);}catch(Exception){}
    }

    private void CloseTransport()
    {
        if(Interlocked.Exchange(ref transportClosed,1)!=0)return;
        try{signal.Abort();}catch(Exception){}
        try{reverseStream?.Dispose();reverseHttp?.Dispose();}catch(Exception){}
        try{peer.Close("client_stopped");}catch(Exception){}
        discovery.Dispose();
        foreach(var state in streams.Values){
            try{state.Listener?.Stop();lock(state.Gate)state.Client?.Close();}catch(Exception){}
            state.Inbound.Writer.TryComplete();
        }
    }

    public async ValueTask DisposeAsync()
    {
        if(Interlocked.Exchange(ref disposed,1)!=0)return;
        stop.Cancel();CloseTransport();
        try{await Task.WhenAll(tasks);}catch(Exception){}
        peer.Dispose();signal.Dispose();stop.Dispose();
    }

    private sealed class StreamState(string name,TcpListener? listener)
    {
        internal readonly string Name=name;
        internal readonly TcpListener? Listener=listener;
        internal readonly object Gate=new();
        internal TcpClient? Client;
        internal readonly TaskCompletionSource<RTCDataChannel> Channel=new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal readonly TaskCompletionSource Ready=new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal readonly Channel<byte[]> Inbound=System.Threading.Channels.Channel.CreateBounded<byte[]>(new BoundedChannelOptions(MaxQueued){SingleReader=true,FullMode=BoundedChannelFullMode.Wait});
        internal readonly SemaphoreSlim Sending=new(1,1);
        internal int Seen;
    }
}
