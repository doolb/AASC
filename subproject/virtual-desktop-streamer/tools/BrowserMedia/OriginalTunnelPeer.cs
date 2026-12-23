using System.Buffers.Binary;
using System.Net;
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
    private readonly OriginalProtocolTunnel tunnel;
    private readonly CancellationTokenSource stop;
    private readonly Action<string,object?,string?> reply;
    private readonly object gate=new();
    private readonly Dictionary<string,ChannelState> channels=new();
    private readonly List<RTCIceCandidateInit> pendingIce=new();
    private readonly List<Task> readers=new();
    private readonly SemaphoreSlim signal=new(1,1);
    private static readonly JsonSerializerOptions Json=new(){IncludeFields=true};
    private bool answered;
    private bool bootstrapSeen;
    private int failed,disposed,sctpTuned;
    public bool Failed=>Volatile.Read(ref failed)!=0;

    internal OriginalTunnelPeer(IPAddress bind,int port,string stun,Action<string,object?,string?> reply,CancellationTokenSource stop,RTCIceServer? turn=null)
        : this(bind,port,stun,reply,stop,null,0,turn) { }

    // 测试使用本机临时端口，正式进程只使用原协议固定目标。
    internal OriginalTunnelPeer(IPAddress bind,int port,string stun,Action<string,object?,string?> reply,CancellationTokenSource stop,Dictionary<OriginalChannel,int>? testPorts,int discoveryPort,RTCIceServer? turn=null)
    {
        this.stop=stop;this.reply=reply;
        var config=new RTCConfiguration{X_BindAddress=bind};
        if(!string.IsNullOrEmpty(stun))config.iceServers=new List<RTCIceServer>{new(){urls=stun}};
        if(turn!=null){
            // 中转回退独立协商，TURN/TCP 的出站连接不能复用插件监听中的 TCP 端口。
            config.iceTransportPolicy=RTCIceTransportPolicy.relay;
            config.iceServers=new List<RTCIceServer>{turn};
        }
        peer=new RTCPeerConnection(config,turn==null?port:0);
        tunnel=testPorts==null?new OriginalProtocolTunnel(SendAsync):new OriginalProtocolTunnel(testPorts,discoveryPort,SendAsync);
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
                    foreach(string label in Enum.GetNames<OriginalChannel>().Append("Discovery")) {
                        var channel=await peer.createDataChannel(label,new RTCDataChannelInit{ordered=true});
                        RegisterChannel(channel);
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
            bool open=state.Name.HasValue && !state.Ready && data.Length==1 && (data[0]==3 || (state.Name==OriginalChannel.Audio && data[0]==6));
            if(protocol!=DataChannelPayloadProtocols.WebRTC_Binary || data.Length<1 || data.Length>MaxFrame || (!state.Ready && !open) || !state.Input.Writer.TryWrite(data))Fail("invalid_or_overflow_original_frame");
        };
        channel.onclose+=()=>{if(!stop.IsCancellationRequested)Fail("original_channel_closed");};
        void Start(){if(Interlocked.Exchange(ref state.Started,1)!=0)return;TuneSctpLowLatency();lock(gate)readers.Add(RunChannelAsync(state));}
        channel.onopen+=Start;
        if(channel.readyState==RTCDataChannelState.open)Start();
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
                // 客户端实际需要 TCP 时才请求；发现和 hello 不依赖四路 TCP 预先监听。Audio 通道支持 OPEN_OPUS(6) 启用 64 kbps Opus 压缩。
                byte[] command=await state.Input.Reader.ReadAsync(stop.Token);
                bool opusOpen=state.Name==OriginalChannel.Audio && command.Length==1 && command[0]==6;
                if(!opusOpen && (command.Length!=1 || command[0]!=3))throw new InvalidDataException("original_open_required");
                if(opusOpen)state.AudioOpus=new AudioOpusStreamEncoder();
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
                await tunnel.ReceiveAsync(state.Name,data);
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
        reply("rtc.error",null,error);stop.Cancel();peer.Close(error);tunnel.Dispose();
    }
    internal async Task StopAsync()
    {
        Dispose();Task[] pending;lock(gate)pending=readers.ToArray();
        try{await Task.WhenAll(pending);}catch(Exception){}
        try{await tunnel.StopAsync();}catch(Exception){}
    }
    public void Dispose()
    {
        if(Interlocked.Exchange(ref disposed,1)!=0)return;
        stop.Cancel();peer.Close("original_stopped");tunnel.Dispose();
        lock(gate)foreach(var channel in channels.Values){channel.Input.Writer.TryComplete();channel.AudioOpus?.Dispose();}
    }
    private sealed class ChannelState(RTCDataChannel channel,OriginalChannel? name)
    {
        internal readonly RTCDataChannel Channel=channel;
        internal readonly OriginalChannel? Name=name;
        internal readonly Channel<byte[]> Input=System.Threading.Channels.Channel.CreateBounded<byte[]>(new BoundedChannelOptions(QueueDepth){SingleReader=true,FullMode=BoundedChannelFullMode.Wait});
        internal readonly SemaphoreSlim Sending=new(1,1);
        internal readonly TaskCompletionSource OutboundReady=new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal AudioOpusStreamEncoder? AudioOpus;
        internal volatile bool Ready;
        internal int Started;
    }

    /// <summary>将原协议 38840 TCP 字节流（[Int32 len][48kHz 双声道 16-bit PCM]）实时压缩为 10 ms / 64 kbps Opus 帧与静音合并帧。</summary>
    private sealed class AudioOpusStreamEncoder : IDisposable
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
