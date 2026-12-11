using System.Collections.Concurrent;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text.Json;
using Concentus;
using SIPSorcery.Net;
using SIPSorceryMedia.Abstractions;

namespace VirtualDesktopClient.Media;

// 信令沿用已认证插件连接；UDP 回调只交付有界队列，不在网络线程运行视频解码。
internal sealed class RtcVideoReceiver : IAsyncDisposable
{
    private readonly RTCPeerConnection peer;
    private readonly Func<object,Task> send;
    private readonly Action<EncodedVideoSample> video;
    private readonly Action<ReadOnlyMemory<byte>> audio;
    private readonly Action<Exception> failed;
    private readonly IOpusDecoder opus=OpusCodecFactory.CreateDecoder(48000,2);
    private readonly short[] pcm=new short[5760*2];
    private readonly ConcurrentQueue<string> localIce=new();
    private readonly List<RTCIceCandidateInit> remoteIce=[];
    private readonly CancellationTokenSource stop=new();
    private readonly SemaphoreSlim signal=new(1,1);
    private readonly TaskCompletionSource connected=new(TaskCreationOptions.RunContinuationsAsynchronously);
    private static readonly JsonSerializerOptions Json=new(){IncludeFields=true};
    public string Id { get; }="wpf-"+Guid.NewGuid().ToString("N");
    public long Bytes;
    private bool answered,needKey=true;
    private int width,height,disposed;
    private uint? lastTime;
    private long time;
    private Task? icePump;

    public RtcVideoReceiver(string host,Func<object,Task> send,Action<EncodedVideoSample> video,Action<ReadOnlyMemory<byte>> audio,Action<Exception> failed,string stunServer="")
    {
        this.send=send;this.video=video;this.audio=audio;this.failed=failed;
        using var route=new UdpClient();route.Connect(host,38960);
        var config=new RTCConfiguration{X_BindAddress=((IPEndPoint)route.Client.LocalEndPoint!).Address,X_UseRtpFeedbackProfile=true};
        if(!string.IsNullOrEmpty(stunServer))config.iceServers=new List<RTCIceServer>{new RTCIceServer{urls=stunServer}};
        peer=new RTCPeerConnection(config);
        peer.addTrack(new MediaStreamTrack(new List<VideoFormat>{
            new(VideoCodecsEnum.H264,96,90000,"packetization-mode=1;profile-level-id=42e02a;level-asymmetry-allowed=1"),
            new(VideoCodecsEnum.H264,97,90000,"packetization-mode=1;profile-level-id=4d002a;level-asymmetry-allowed=1"),
            new(VideoCodecsEnum.H264,98,90000,"packetization-mode=1;profile-level-id=64002a;level-asymmetry-allowed=1")},MediaStreamStatusEnum.RecvOnly));
        peer.addTrack(new MediaStreamTrack(new AudioFormat(AudioCodecsEnum.OPUS,111,48000,2,"stereo=1"),MediaStreamStatusEnum.RecvOnly));
        peer.onicecandidate+=candidate=>{if(candidate!=null&&localIce.Count<128)localIce.Enqueue(candidate.toJSON());};
        peer.onconnectionstatechange+=state=>{if(state==RTCPeerConnectionState.connected)connected.TrySetResult();if(state==RTCPeerConnectionState.failed)Fail(new IOException("WebRTC ICE/DTLS 连接失败"));};
        peer.OnVideoFrameReceived+=(_,timestamp,data,_)=>{
            if(stop.IsCancellationRequested)return;
            try{
                Interlocked.Add(ref Bytes,data.Length);var size=H264Dimensions.Read(data);
                if(size is {} value&&(width!=value.Width||height!=value.Height)){width=value.Width;height=value.Height;needKey=true;}
                bool key=AnnexB.HasIdr(data);if(width==0||height==0||(needKey&&!key))return;
                long duration=lastTime.HasValue?(uint)(timestamp-lastTime.Value)*10000000L/90000:333333;
                if(duration<=0||duration>100000000){needKey=true;lastTime=timestamp;return;}
                lastTime=timestamp;time+=duration;needKey=false;video(new(data,time,duration,key,width,height));
            }catch(Exception error){Fail(error);}
        };
        peer.OnRtpPacketReceived+=(_,kind,packet)=>{
            if(kind!=SDPMediaTypesEnum.audio||stop.IsCancellationRequested)return;
            try{lock(pcm){int samples=opus.Decode(packet.Payload,pcm,5760,false);audio(MemoryMarshal.AsBytes(pcm.AsSpan(0,samples*2)).ToArray());}}
            catch(Exception error){Fail(error);}
        };
    }
    public async Task StartAsync(string? source=null)
    {
        var offer=peer.createOffer();await peer.setLocalDescription(offer);
        await send(new{type="audio.stop"});await send(new{type="rtc.offer",id=Id,data=offer.toJSON(),mediaSource=source});
        icePump=PumpIce();
        await connected.Task.WaitAsync(TimeSpan.FromSeconds(55),stop.Token);
    }
    private async Task PumpIce()
    {
        try{while(!stop.IsCancellationRequested){await signal.WaitAsync(stop.Token);try{if(answered)while(localIce.TryDequeue(out var candidate))await send(new{type="rtc.ice",id=Id,data=candidate});}finally{signal.Release();}await Task.Delay(50,stop.Token);}}
        catch(OperationCanceledException){}catch(Exception error){Fail(error);}
    }
    public async Task SignalAsync(JsonElement message)
    {
        if(stop.IsCancellationRequested||!message.TryGetProperty("id",out var id)||id.GetString()!=Id)return;
        await signal.WaitAsync(stop.Token);
        try{
            switch(message.GetProperty("type").GetString()){
                case "rtc.answer":
                    if(!RTCSessionDescriptionInit.TryParse(message.GetProperty("data").GetString(),out var answer)||peer.setRemoteDescription(answer)!=SetDescriptionResultEnum.OK)throw new IOException("WebRTC H264 协商失败");
                    answered=true;foreach(var candidate in remoteIce)peer.addIceCandidate(candidate);remoteIce.Clear();break;
                case "rtc.ice":
                    var ice=JsonSerializer.Deserialize<RTCIceCandidateInit>(message.GetProperty("data").GetString()!,Json)??throw new IOException("ICE 数据无效");
                    if(answered)peer.addIceCandidate(ice);else if(remoteIce.Count<128)remoteIce.Add(ice);break;
                case "rtc.error":
                    string? reason=message.GetProperty("error").GetString();
                    throw new IOException(reason=="media_udp_start_failed_check_port"?"WebRTC 媒体启动失败，请检查宿主 UDP 端口是否已占用":"WebRTC："+reason);
            }
        }catch(Exception error){Fail(error);}finally{signal.Release();}
    }
    private void Fail(Exception error){if(stop.IsCancellationRequested)return;connected.TrySetException(error);failed(error);}
    public async ValueTask DisposeAsync()
    {
        if(Interlocked.Exchange(ref disposed,1)!=0)return;
        stop.Cancel();peer.Close("client_stopped");if(icePump!=null)await icePump;
        // 与正在执行的信令串行结束；不销毁可能仍被已排队回调引用的信号量。
        await signal.WaitAsync();try{peer.Dispose();lock(pcm)opus.Dispose();}finally{signal.Release();}
    }
}
