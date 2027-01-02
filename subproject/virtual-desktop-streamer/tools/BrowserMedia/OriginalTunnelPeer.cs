using System.Buffers.Binary;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Text.Json;
using System.Threading.Channels;
using Aasc.Streamer.Plugin.RemoteGamepad;
using Concentus;
using Concentus.Enums;
using SIPSorcery.Net;

namespace Aasc.Streamer.BrowserMedia;

/// <summary>私有管道控制的原协议 WebRTC 工作组件；调用者负责认证与信令身份绑定。</summary>
internal sealed class OriginalTunnelPeer : IDisposable
{
    // 入站有界队列覆盖突发控制/消息分片，出站背压阈值适配 4G/5G 高 RTT 大关键帧推送。
    private const int QueueDepth=256, MaxFrame=16385;
    private readonly RTCPeerConnection peer;
    private readonly OriginalProtocolTunnel? tunnel;
    private readonly CancellationTokenSource stop;
    private readonly Action<string,object?,string?> reply;
    private readonly object gate=new();
    private readonly Dictionary<string,ChannelState> channels=new();
    private readonly List<RTCIceCandidateInit> pendingIce=new();
    private readonly List<Task> readers=new();
    private readonly SemaphoreSlim signal=new(1,1);
    private readonly int pluginPort;
    private readonly bool enableForward,forwardOnly;
    private readonly Func<IPAddress,int,bool,IPAddress?>? restrictTarget;
    private ForwardTunnelHost? forwardHost;
    private Channel<byte[]>? pluginInbound;
    private CancellationTokenSource? pluginCancel;
    private TcpClient? pluginSocket;
    private static readonly JsonSerializerOptions Json=new(){IncludeFields=true};
    private bool answered;
    private bool bootstrapSeen;
    private int failed,disposed,sctpTuned;
    public bool Failed=>Volatile.Read(ref failed)!=0;

    // 只有独立宿主能注入已鉴权的处理器。原版 BrowserMedia 的构造及命令行路径保持不变。
    internal Func<RTCDataChannel,CancellationToken,Task>? Desktop {get;init;}
    internal bool DesktopForward {get;init;}
    internal Func<RTCPeerConnection,CancellationToken,Task>? NativeChannels {get;init;}
    internal Action<RTCPeerConnection>? DesktopTracks {get;init;}

    internal OriginalTunnelPeer(IPAddress bind,int port,string stun,Action<string,object?,string?> reply,CancellationTokenSource stop,RTCIceServer? turn=null,int pluginPort=0,bool enableForward=false,bool forwardOnly=false,Func<IPAddress,int,bool,IPAddress?>? restrictTarget=null)
        : this(bind,port,stun,reply,stop,null,0,turn,pluginPort,enableForward,forwardOnly,restrictTarget) { }

    // 测试使用本机临时端口，正式进程只使用原协议固定目标。
    internal OriginalTunnelPeer(IPAddress bind,int port,string stun,Action<string,object?,string?> reply,CancellationTokenSource stop,Dictionary<OriginalChannel,int>? testPorts,int discoveryPort,RTCIceServer? turn=null,int pluginPort=0,bool enableForward=false,bool forwardOnly=false,Func<IPAddress,int,bool,IPAddress?>? restrictTarget=null)
    {
        this.restrictTarget=restrictTarget;
        this.stop=stop;this.reply=reply;this.pluginPort=pluginPort;this.enableForward=enableForward||forwardOnly;this.forwardOnly=forwardOnly;
        var config=new RTCConfiguration{X_BindAddress=bind};
        if(!string.IsNullOrEmpty(stun))config.iceServers=new List<RTCIceServer>{new(){urls=stun}};
        if(turn!=null){
            // 中转回退独立协商，TURN/TCP 的出站连接不能复用插件监听中的 TCP 端口。
            config.iceTransportPolicy=RTCIceTransportPolicy.relay;
            config.iceServers=new List<RTCIceServer>{turn};
        }
        peer=new RTCPeerConnection(config,turn==null?port:0);
        // 仅端口转发轻量模式不创建 OriginalProtocolTunnel，完全不触碰原厂 38810-38850 端口。
        tunnel=forwardOnly?null:(testPorts==null?new OriginalProtocolTunnel(SendAsync):new OriginalProtocolTunnel(testPorts,discoveryPort,SendAsync));
        peer.onicecandidate+=candidate=>{if(candidate!=null&&!stop.IsCancellationRequested)reply("rtc.ice",candidate.toJSON(),null);};
        peer.onconnectionstatechange+=state=>{
            if(!stop.IsCancellationRequested)reply("rtc.state",state.ToString(),null);
            // disconnected 仍可能由底层保活恢复。只有最终失败和关闭才终止，信令和授权仍可单独中止。
            if(state is RTCPeerConnectionState.failed or RTCPeerConnectionState.closed)Fail("original_ice_disconnected");
        };
        peer.ondatachannel+=AcceptBootstrap;
    }

    internal async Task SignalAsync(byte[] bytes)
    {
        if(bytes.Length>131072)throw new InvalidDataException("original_signal_too_large");
        await signal.WaitAsync(stop.Token);
        try {
            using var json=JsonDocument.Parse(bytes);var root=json.RootElement;
            string type=root.GetProperty("type").GetString()??"";
            string data=root.GetProperty("data").GetString()??"";
            if(data.Length>65536)throw new InvalidDataException("original_signal_too_large");
            switch(type) {
                case "rtc.offer":
                    if(answered || !RTCSessionDescriptionInit.TryParse(data,out var offer) || offer.type!=RTCSdpType.offer)throw new InvalidDataException("invalid_original_offer");
                    // 该版本 SIPSorcery 不暴露远端 DCEP 可靠性，业务通道由宿主以明确的可靠有序参数创建。
                    IEnumerable<string> coreLabels=forwardOnly
                        ? ["Discovery"]
                        : Enum.GetNames<OriginalChannel>().Append("Discovery");
                    foreach(string label in coreLabels) {
                        var channel=await peer.createDataChannel(label,new RTCDataChannelInit{ordered=true});
                        RegisterChannel(channel);
                    }
                    if(NativeChannels!=null) {
                        if(!forwardOnly || Desktop!=null)throw new InvalidOperationException("native_mode_conflict");
                        await NativeChannels(peer,stop.Token);
                    }
                    if(Desktop!=null) {
                        if(!forwardOnly)throw new InvalidOperationException("desktop_mode_conflict");
                        // 独立宿主可在同一条已校验的 ICE 连接上挂载单向实时媒体，不重复申请 TURN。
                        DesktopTracks?.Invoke(peer);
                        RTCDataChannel desktop=await peer.createDataChannel("Desktop",new RTCDataChannelInit{ordered=true});
                        lock(gate)readers.Add(ServeDesktopAsync(desktop,Desktop));
                    }
                    // 宿主已开启专用隧道插件回环端口时，附加可靠有序的 Plugin DataChannel 供受控辅助插件会话复用。
                    if(!forwardOnly && pluginPort is >=1024 and <=65535) {
                        var pluginChannel=await peer.createDataChannel("Plugin",new RTCDataChannelInit{ordered=true});
                        RegisterPluginChannel(pluginChannel);
                    }
                    // 协商启用端口转发时，附加可靠有序 ForwardTcp 与不可靠无序 ForwardUdp（避免队头阻塞）。
                    if(NativeChannels==null && enableForward && (Desktop==null || DesktopForward)) {
                        forwardHost=new ForwardTunnelHost(stop.Token,restrictTarget);
                        var fwdTcp=await peer.createDataChannel("ForwardTcp",new RTCDataChannelInit{ordered=true});
                        forwardHost.AttachTcp(fwdTcp);
                        var fwdUdp=await peer.createDataChannel("ForwardUdp",new RTCDataChannelInit{ordered=false,maxRetransmits=0});
                        forwardHost.AttachUdp(fwdUdp);
                    }
                    if(peer.setRemoteDescription(offer)!=SetDescriptionResultEnum.OK)throw new InvalidDataException("original_offer_rejected");
                    answered=true;
                    foreach(var candidate in pendingIce)peer.addIceCandidate(candidate);
                    pendingIce.Clear();
                    var answer=peer.createAnswer();await peer.setLocalDescription(answer);
                    reply("rtc.answer",answer.toJSON(),null);break;
                case "rtc.ice":
                    var ice=JsonSerializer.Deserialize<RTCIceCandidateInit>(data,Json)??throw new InvalidDataException("invalid_original_ice");
                    if(answered)peer.addIceCandidate(ice);
                    else {if(pendingIce.Count>=128)throw new InvalidDataException("too_many_original_candidates");pendingIce.Add(ice);}
                    break;
                default:throw new InvalidDataException("invalid_original_signal");
            }
        } finally {signal.Release();}
    }

    private async Task ServeDesktopAsync(RTCDataChannel channel,Func<RTCDataChannel,CancellationToken,Task> serve)
    {
        try {await serve(channel,stop.Token);}
        catch(OperationCanceledException) when(stop.IsCancellationRequested){return;}
        catch(Exception){Fail("desktop_channel_failed");return;}
        if(!stop.IsCancellationRequested)Fail("desktop_channel_closed");
    }

    private void AcceptBootstrap(RTCDataChannel channel)
    {
        if(stop.IsCancellationRequested)return;
        lock(gate) {if(channel.label!="Bootstrap" || bootstrapSeen){Fail("invalid_original_channel");return;}bootstrapSeen=true;}
        channel.onmessage+=(_,_,_)=>Fail("invalid_bootstrap_frame");
    }

    private void RegisterChannel(RTCDataChannel channel)
    {
        if(stop.IsCancellationRequested)return;
        OriginalChannel? name=null;
        if(channel.label!="Discovery") {
            if(!Enum.TryParse(channel.label,out OriginalChannel parsed) || !Enum.IsDefined(typeof(OriginalChannel),parsed) || parsed.ToString()!=channel.label){Fail("invalid_original_channel");return;}
            name=parsed;
        }
        if(!channel.ordered || channel.maxPacketLifeTime.HasValue || channel.maxRetransmits.HasValue){Fail("unreliable_original_channel");return;}
        var state=new ChannelState(channel,name);
        lock(gate) {if(channels.ContainsKey(channel.label)){Fail("duplicate_original_channel");return;}channels.Add(channel.label,state);}
        channel.onmessage+=(_,protocol,data)=>{
            if(stop.IsCancellationRequested)return;
            bool open=state.Name.HasValue && !state.Ready && data.Length==1 &&
                (data[0]==3 || (state.Name==OriginalChannel.Audio && data[0]==6) || (state.Name==OriginalChannel.Input && data[0]==8));
            if(protocol!=DataChannelPayloadProtocols.WebRTC_Binary || data.Length<1 || data.Length>MaxFrame || (!state.Ready && !open) || !state.Input.Writer.TryWrite(data))Fail("invalid_or_overflow_original_frame");
        };
        channel.onclose+=()=>{if(!stop.IsCancellationRequested)Fail("original_channel_closed");};
        void Start(){if(Interlocked.Exchange(ref state.Started,1)!=0)return;TuneSctpLowLatency();lock(gate)readers.Add(RunChannelAsync(state));}
        channel.onopen+=Start;
        if(channel.readyState==RTCDataChannelState.open)Start();
    }

    // 受控插件辅助通道故障严格隔离在本通道内，绝不触发 Fail 影响主音视频/键鼠隧道。
    private void RegisterPluginChannel(RTCDataChannel channel)
    {
        if(stop.IsCancellationRequested)return;
        var inbound=System.Threading.Channels.Channel.CreateBounded<byte[]>(new BoundedChannelOptions(1024){SingleReader=true,FullMode=BoundedChannelFullMode.Wait});
        var localCancel=CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
        var sending=new SemaphoreSlim(1,1);
        int started=0;
        lock(gate) {
            pluginInbound=inbound;
            pluginCancel=localCancel;
        }
        void AbortPluginOnly()
        {
            try { localCancel.Cancel(); } catch(Exception) { }
            inbound.Writer.TryComplete();
            TcpClient? activeSocket;
            lock(gate) { activeSocket=pluginSocket; pluginSocket=null; }
            try { activeSocket?.Dispose(); } catch(Exception) { }
        }
        channel.onmessage+=(_,protocol,data)=>{
            if(localCancel.IsCancellationRequested)return;
            if(protocol!=DataChannelPayloadProtocols.WebRTC_Binary || data.Length<1 || data.Length>MaxFrame || !inbound.Writer.TryWrite(data))
                AbortPluginOnly();
        };
        channel.onclose+=AbortPluginOnly;
        void Start()
        {
            if(Interlocked.Exchange(ref started,1)!=0)return;
            TuneSctpLowLatency();
            lock(gate) readers.Add(RunPluginChannelAsync(channel,inbound,sending,localCancel,AbortPluginOnly));
        }
        channel.onopen+=Start;
        if(channel.readyState==RTCDataChannelState.open)Start();
    }

    private async Task RunPluginChannelAsync(RTCDataChannel channel,Channel<byte[]> inbound,SemaphoreSlim sending,CancellationTokenSource localCancel,Action abortPlugin)
    {
        async Task SendPluginFrameAsync(byte[] frame)
        {
            await sending.WaitAsync(localCancel.Token);
            try {
                long deadline=Environment.TickCount64+20000;
                while(channel.bufferedAmount>262144UL) {
                    if(Environment.TickCount64>=deadline)throw new TimeoutException("plugin_channel_backpressure");
                    await Task.Delay(1,localCancel.Token);
                }
                if(channel.readyState!=RTCDataChannelState.open)throw new IOException("plugin_channel_closed");
                channel.send(frame,0,frame.Length);
            } finally { sending.Release(); }
        }
        try {
            byte[] openCommand=await inbound.Reader.ReadAsync(localCancel.Token);
            if(openCommand.Length!=1 || openCommand[0]!=3)return;
            var tcp=new TcpClient{NoDelay=true};
            lock(gate) {
                if(localCancel.IsCancellationRequested){tcp.Dispose();return;}
                pluginSocket=tcp;
            }
            await tcp.ConnectAsync(IPAddress.Loopback,pluginPort,localCancel.Token);
            await SendPluginFrameAsync([2]);
            using var stream=tcp.GetStream();
            var toRemote=Task.Run(async()=>{
                var buffer=new byte[MaxFrame-1];
                try {
                    while(!localCancel.IsCancellationRequested) {
                        int n=await stream.ReadAsync(buffer,localCancel.Token);
                        if(n==0) { await SendPluginFrameAsync([1]); return; }
                        var frame=new byte[n+1];frame[0]=0;Buffer.BlockCopy(buffer,0,frame,1,n);
                        await SendPluginFrameAsync(frame);
                    }
                } catch(Exception) { abortPlugin(); }
            });
            var toLocal=Task.Run(async()=>{
                try {
                    await foreach(var frame in inbound.Reader.ReadAllAsync(localCancel.Token)) {
                        if(frame.Length==1 && frame[0]==1) { try{tcp.Client.Shutdown(SocketShutdown.Send);}catch(Exception){} return; }
                        if(frame.Length<=1 || frame[0]!=0) { abortPlugin(); return; }
                        await stream.WriteAsync(frame.AsMemory(1),localCancel.Token);
                    }
                } catch(Exception) { abortPlugin(); }
            });
            await Task.WhenAll(toRemote,toLocal);
        } catch(Exception) { /* 插件辅助通道异常仅清理自身，不影响主媒体隧道。 */ }
        finally {
            abortPlugin();
            localCancel.Dispose();
            sending.Dispose();
        }
    }

    private void TuneSctpLowLatency()
    {
        // 首次通道打开时调优 SIPSorcery SctpDataSender：消除 50 ms 阶梯节流、1 s 最小重传与 4.3 KiB 首帧慢启动。
        try {
            var assoc=peer.sctp?.RTCSctpAssociation;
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

    private async Task RunChannelAsync(ChannelState state)
    {
        try {
            if(state.Name.HasValue){
                // 客户端实际需要 TCP 时才请求；发现和 hello 不依赖四路 TCP 预先监听。
                // Audio 支持 OPEN_OPUS(6) 启用 64 kbps Opus 压缩；Input 支持 OPEN_BITRATE_CAP(8) 将原厂测速限流至 1 MiB。
                byte[] command=await state.Input.Reader.ReadAsync(stop.Token);
                bool opusOpen=state.Name==OriginalChannel.Audio && command.Length==1 && command[0]==6;
                bool inputCapOpen=state.Name==OriginalChannel.Input && command.Length==1 && command[0]==8;
                if(!opusOpen && !inputCapOpen && (command.Length!=1 || command[0]!=3))throw new InvalidDataException("original_open_required");
                if(opusOpen)state.AudioOpus=new AudioOpusStreamEncoder();
                if(inputCapOpen)state.InputBitrateCap=new InputBitrateCapFilter(1_048_576);
                if(tunnel==null)throw new InvalidOperationException("forward_only_mode");
                await tunnel.OpenAsync(state.Name.Value);
            }
            state.Ready=true;
            await SendAsync(state.Name,new byte[]{2});
            state.OutboundReady.TrySetResult();
            await foreach(var data in state.Input.Reader.ReadAllAsync(stop.Token)) {
                // Discovery 通道 9 字节 Ping（type=4）直接回发 9 字节 Pong（type=5）测量真实媒体 RTT，不转发到本机 38850。
                if(!state.Name.HasValue && data.Length==9 && data[0]==4) {
                    var pong=new byte[9];pong[0]=5;Buffer.BlockCopy(data,1,pong,1,8);
                    await SendAsync(null,pong);
                    continue;
                }
                if(tunnel!=null)await tunnel.ReceiveAsync(state.Name,data);
            }
        } catch(OperationCanceledException) when(stop.IsCancellationRequested) { }
        catch(Exception){Fail("original_channel_failed");}
    }

    private async Task SendAsync(OriginalChannel? name,byte[] data)
    {
        string label=name?.ToString()??"Discovery";ChannelState state;
        lock(gate) {if(!channels.TryGetValue(label,out state!))throw new InvalidOperationException("original_channel_not_open");}
        // 原厂可能在 TCP 建立后立即发数据，必须保证 READY 先于数据和 FIN 送达。
        if(data.Length!=1 || data[0]!=2)await state.OutboundReady.Task.WaitAsync(stop.Token);
        await state.Sending.WaitAsync(stop.Token);
        try {
            // Input 通道启用 1 MiB 测速限流时：保留前 1 MiB 供客户端完成真实公网测速，其余测速字节在宿主本机就地丢弃。
            if(name==OriginalChannel.Input && state.InputBitrateCap!=null && !(data.Length==1 && data[0]==2)) {
                if(data.Length==1 && data[0]==1) {
                    await SendFrameLockedAsync(name,state,data);
                } else if(data.Length>1 && data[0]==0) {
                    foreach(var packet in state.InputBitrateCap.FilterTcpChunk(data.AsSpan(1)))
                        await SendFrameLockedAsync(name,state,packet);
                } else {
                    throw new InvalidDataException("invalid_input_tunnel_frame");
                }
                return;
            }
            // Audio 通道启用 Opus 压缩时：将原厂 [Int32 len][PCM] 压缩为 10 ms / 64 kbps Opus 帧（type=6）与静音合并帧（type=7）。
            if(name==OriginalChannel.Audio && state.AudioOpus!=null && !(data.Length==1 && data[0]==2)) {
                if(data.Length==1 && data[0]==1) {
                    if(state.AudioOpus.FlushSilence() is {} silence)await SendFrameLockedAsync(name,state,silence);
                    await SendFrameLockedAsync(name,state,data);
                } else if(data.Length>1 && data[0]==0) {
                    foreach(var packet in state.AudioOpus.EncodeTcpChunk(data.AsSpan(1)))
                        await SendFrameLockedAsync(name,state,packet);
                } else {
                    throw new InvalidDataException("invalid_audio_tunnel_frame");
                }
                return;
            }
            await SendFrameLockedAsync(name,state,data);
        } finally {state.Sending.Release();}
    }

    private async Task SendFrameLockedAsync(OriginalChannel? name,ChannelState state,byte[] data)
    {
        long deadline=Environment.TickCount64+10000;
        // Video 通道收紧至 64 KiB 防止画面变化突发造成数百毫秒 SCTP 排队；控制/音频/RTT 探针保留 256 KiB 不受视频反压阻塞。
        ulong maxBuffered=name==OriginalChannel.Video?65536UL:262144UL;
        while(state.Channel.bufferedAmount>maxBuffered) {
            if(Environment.TickCount64>=deadline){Fail("original_channel_backpressure");throw new TimeoutException("original_channel_backpressure");}
            await Task.Delay(1,stop.Token);
        }
        if(state.Channel.readyState!=RTCDataChannelState.open){Fail("original_channel_closed");throw new InvalidOperationException("original_channel_closed");}
        state.Channel.send(data,0,data.Length);
    }

    private void Fail(string error)
    {
        if(stop.IsCancellationRequested || Interlocked.Exchange(ref failed,1)!=0)return;
        reply("rtc.error",null,error);stop.Cancel();peer.Close(error);forwardHost?.Dispose();tunnel?.Dispose();
    }
    internal async Task StopAsync()
    {
        Dispose();Task[] pending;lock(gate)pending=readers.ToArray();
        try{await Task.WhenAll(pending);}catch(Exception){}
        if(forwardHost!=null)await forwardHost.StopAsync();
        if(tunnel!=null)try{await tunnel.StopAsync();}catch(Exception){}
        peer.Dispose();
    }
    public void Dispose()
    {
        if(Interlocked.Exchange(ref disposed,1)!=0)return;
        stop.Cancel();peer.Close("original_stopped");forwardHost?.Dispose();tunnel?.Dispose();
        lock(gate) {
            foreach(var channel in channels.Values){channel.Input.Writer.TryComplete();channel.AudioOpus?.Dispose();}
            pluginInbound?.Writer.TryComplete();
            try{pluginCancel?.Cancel();}catch(Exception){}
            try{pluginSocket?.Dispose();}catch(Exception){}
            pluginSocket=null;
        }
    }
    private sealed class ChannelState(RTCDataChannel channel,OriginalChannel? name)
    {
        internal readonly RTCDataChannel Channel=channel;
        internal readonly OriginalChannel? Name=name;
        internal readonly Channel<byte[]> Input=System.Threading.Channels.Channel.CreateBounded<byte[]>(new BoundedChannelOptions(QueueDepth){SingleReader=true,FullMode=BoundedChannelFullMode.Wait});
        internal readonly SemaphoreSlim Sending=new(1,1);
        internal readonly TaskCompletionSource OutboundReady=new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal AudioOpusStreamEncoder? AudioOpus;
        internal InputBitrateCapFilter? InputBitrateCap;
        internal volatile bool Ready;
        internal int Started;
    }

    /// <summary>将原厂 38820 下行初始带宽测速载荷截顶为指定上限（默认 1 MiB），超出部分在宿主本机回环直接丢弃。</summary>
    internal sealed class InputBitrateCapFilter
    {
        private const int MaxRecognizedTotalBytes=64*1024*1024;
        private readonly int capBytes;
        private readonly byte[] header=new byte[4];
        private int headerPos,stage,remainingForward,remainingDiscard;

        internal InputBitrateCapFilter(int capBytes)
        {
            this.capBytes=capBytes&~1;
        }

        internal List<byte[]> FilterTcpChunk(ReadOnlySpan<byte> chunk)
        {
            var output=new List<byte[]>(2);
            if(stage==2){
                if(!chunk.IsEmpty)output.Add(WrapData(chunk));
                return output;
            }
            if(stage==0){
                int take=Math.Min(4-headerPos,chunk.Length);
                chunk[..take].CopyTo(header.AsSpan(headerPos));
                headerPos+=take;chunk=chunk[take..];
                if(headerPos<4)return output;
                // Input 由 NetworkBinaryReader 读取，长度是大端。音频单独使用本机 PCM 格式。
                int total=BinaryPrimitives.ReadInt32BigEndian(header);
                if(total<=0 || total>MaxRecognizedTotalBytes){
                    output.Add(WrapData(header));
                    stage=2;
                    if(!chunk.IsEmpty)output.Add(WrapData(chunk));
                    return output;
                }
                // 保持偶数长度，与原厂 TryMeasureBitrate 将长度折半分两次读取的逻辑严格对齐。
                int forwarded=Math.Min(total,capBytes)&~1;
                remainingForward=forwarded;
                remainingDiscard=total-forwarded;
                var rewritten=new byte[5];
                rewritten[0]=0;
                BinaryPrimitives.WriteInt32BigEndian(rewritten.AsSpan(1,4),forwarded);
                output.Add(rewritten);
                stage=remainingForward==0 && remainingDiscard==0?2:1;
            }
            while(stage==1 && !chunk.IsEmpty){
                if(remainingForward>0){
                    int take=Math.Min(remainingForward,chunk.Length);
                    output.Add(WrapData(chunk[..take]));
                    remainingForward-=take;chunk=chunk[take..];
                } else if(remainingDiscard>0){
                    int skip=Math.Min(remainingDiscard,chunk.Length);
                    remainingDiscard-=skip;chunk=chunk[skip..];
                }
                if(remainingForward==0 && remainingDiscard==0)stage=2;
            }
            if(stage==2 && !chunk.IsEmpty)output.Add(WrapData(chunk));
            return output;
        }

        private static byte[] WrapData(ReadOnlySpan<byte> payload)
        {
            var frame=new byte[payload.Length+1];
            frame[0]=0;
            payload.CopyTo(frame.AsSpan(1));
            return frame;
        }
    }

    /// <summary>将原协议 38840 TCP 字节流（[Int32 len][48kHz 双声道 16-bit PCM]）实时压缩为 10 ms / 64 kbps Opus 帧与静音合并帧。</summary>
    internal sealed class AudioOpusStreamEncoder : IDisposable
    {
        private const int FrameBytes=1920, FrameSamples=480, MaxSilenceBatch=5;
        private readonly IOpusEncoder encoder;
        private readonly byte[] header=new byte[4];
        private readonly byte[] pcm=new byte[FrameBytes];
        private readonly short[] samples=new short[FrameSamples*2];
        private readonly byte[] encoded=new byte[1024];
        private int headerPos,remainingPayload,pcmPos,pendingSilence;

        internal AudioOpusStreamEncoder()
        {
            OpusCodecFactory.AttemptToUseNativeLibrary=false;
            encoder=OpusCodecFactory.CreateEncoder(48000,2,OpusApplication.OPUS_APPLICATION_RESTRICTED_LOWDELAY);
            encoder.Bitrate=64000;
            encoder.Complexity=5;
            encoder.UseVBR=true;
        }

        internal List<byte[]> EncodeTcpChunk(ReadOnlySpan<byte> chunk)
        {
            var output=new List<byte[]>(4);
            while(!chunk.IsEmpty) {
                if(remainingPayload==0) {
                    int need=4-headerPos;
                    int take=Math.Min(need,chunk.Length);
                    chunk[..take].CopyTo(header.AsSpan(headerPos));
                    headerPos+=take;chunk=chunk[take..];
                    if(headerPos<4)break;
                    headerPos=0;
                    int len=BinaryPrimitives.ReadInt32LittleEndian(header);
                    if(len<=0 || len>65536 || (len&3)!=0)throw new InvalidDataException("invalid_audio_pcm_header");
                    remainingPayload=len;
                }
                int payTake=Math.Min(remainingPayload,chunk.Length);
                var paySpan=chunk[..payTake];
                chunk=chunk[payTake..];
                remainingPayload-=payTake;
                while(!paySpan.IsEmpty) {
                    int copy=Math.Min(FrameBytes-pcmPos,paySpan.Length);
                    paySpan[..copy].CopyTo(pcm.AsSpan(pcmPos));
                    pcmPos+=copy;paySpan=paySpan[copy..];
                    if(pcmPos<FrameBytes)continue;
                    pcmPos=0;
                    if(pcm.AsSpan().IndexOfAnyExcept((byte)0)<0) {
                        pendingSilence++;
                        if(pendingSilence>=MaxSilenceBatch) { output.Add([7,(byte)pendingSilence]); pendingSilence=0; }
                    } else {
                        if(pendingSilence>0) { output.Add([7,(byte)pendingSilence]); pendingSilence=0; }
                        for(int i=0;i<samples.Length;i++)samples[i]=BinaryPrimitives.ReadInt16LittleEndian(pcm.AsSpan(i*2));
                        int n=encoder.Encode(samples,FrameSamples,encoded,encoded.Length);
                        var frame=new byte[n+1];frame[0]=6;Buffer.BlockCopy(encoded,0,frame,1,n);
                        output.Add(frame);
                    }
                }
            }
            return output;
        }

        internal byte[]? FlushSilence()
        {
            if(pendingSilence<=0)return null;
            byte count=(byte)Math.Min(pendingSilence,255);
            pendingSilence=0;
            return [7,count];
        }

        public void Dispose()=>(encoder as IDisposable)?.Dispose();
    }
}
