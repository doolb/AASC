using System.Collections.Concurrent;
using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Text.Json;
using SIPSorcery.Net;
using SIPSorceryMedia.Abstractions;

internal static class LanChecks
{
    // 以真实远端 Peer 验证跨机器 UDP/DTLS/SRTP；浏览器解码另由 Windows 页面自测覆盖。
    public static async Task Run(string url, string tokenPath)
    {
        using var deadline = new CancellationTokenSource(60000);
        using var socket = new ClientWebSocket();
        using var writing = new SemaphoreSlim(1,1);
        var target = new Uri(url);
        using var route = new UdpClient();route.Connect(target.Host,target.Port);
        var local = ((IPEndPoint)route.Client.LocalEndPoint!).Address;
        using var peer = new RTCPeerConnection(new RTCConfiguration {X_BindAddress=local,X_UseRtpFeedbackProfile=true});
        peer.addTrack(new MediaStreamTrack(new List<VideoFormat>{new(VideoCodecsEnum.H264,96,90000,"packetization-mode=1;profile-level-id=64002a;level-asymmetry-allowed=1")},MediaStreamStatusEnum.RecvOnly));
        peer.addTrack(new MediaStreamTrack(new AudioFormat(AudioCodecsEnum.OPUS,111,48000,2),MediaStreamStatusEnum.RecvOnly));
        var ready = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var framesReady = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var stopped = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var candidates = new ConcurrentQueue<string>();
        bool remoteSet=false;int frames=0;long bytes=0;string? firstFrame=null;
        async Task Send(object value)
        {
            byte[] data=JsonSerializer.SerializeToUtf8Bytes(value);
            await writing.WaitAsync(deadline.Token);
            try{await socket.SendAsync(data.AsMemory(),WebSocketMessageType.Text,true,deadline.Token);}finally{writing.Release();}
        }
        peer.onicecandidate+=candidate=>{if(candidate!=null)candidates.Enqueue(candidate.toJSON());};
        peer.OnVideoFrameReceived+=(endpoint,timestamp,data,format)=>{
            int count=Interlocked.Increment(ref frames);Interlocked.Add(ref bytes,data.Length);
            if(count==1){
                firstFrame=Path.GetFullPath("artifacts/webrtc-lan-first.h264");
                File.WriteAllBytes(firstFrame,data);if(!OperatingSystem.IsWindows())File.SetUnixFileMode(firstFrame,UnixFileMode.UserRead|UnixFileMode.UserWrite);
            }
            if(count>=20)framesReady.TrySetResult();
        };
        await socket.ConnectAsync(target,deadline.Token);
        await Send(new{type="session.authenticate",protocol=2,token=await File.ReadAllTextAsync(tokenPath)});
        var receive=Task.Run(async()=>{
            try{
                byte[] buffer=new byte[8192];
                while(!deadline.IsCancellationRequested){
                    using var message=new MemoryStream();WebSocketReceiveResult part;
                    do{part=await socket.ReceiveAsync(new ArraySegment<byte>(buffer),deadline.Token);if(part.MessageType==WebSocketMessageType.Close)return;message.Write(buffer,0,part.Count);if(message.Length>131072)throw new IOException("信令超限");}while(!part.EndOfMessage);
                    using var document=JsonDocument.Parse(message.ToArray());var root=document.RootElement;
                    switch(root.GetProperty("type").GetString()){
                        case "session.ready":if(!root.GetProperty("webrtc").GetBoolean())throw new IOException("远端 WebRTC 不可用");ready.TrySetResult();break;
                        case "rtc.answer":
                            if(!RTCSessionDescriptionInit.TryParse(root.GetProperty("data").GetString(),out var answer)||peer.setRemoteDescription(answer)!=SetDescriptionResultEnum.OK)throw new IOException("SDP 应答不兼容");
                            remoteSet=true;break;
                        case "rtc.ice":
                            var candidate=JsonSerializer.Deserialize<RTCIceCandidateInit>(root.GetProperty("data").GetString()!,new JsonSerializerOptions{IncludeFields=true});if(candidate!=null)peer.addIceCandidate(candidate);break;
                        case "rtc.error":case "operation.error":case "session.error":throw new IOException(root.GetProperty("error").GetString());
                        case "session.pong":if(root.TryGetProperty("id",out var id)&&id.GetString()=="lan-stopped")stopped.TrySetResult();break;
                    }
                }
            }catch(Exception error){ready.TrySetException(error);framesReady.TrySetException(error);stopped.TrySetException(error);}
        });
        Task? heartbeat=null;
        try{
            await ready.Task.WaitAsync(deadline.Token);
            var offer=peer.createOffer();await peer.setLocalDescription(offer);
            await Send(new{type="rtc.offer",id="lan-test",data=offer.toJSON()});
            heartbeat=Task.Run(async()=>{
                try{while(!deadline.IsCancellationRequested){if(remoteSet)while(candidates.TryDequeue(out var candidate))await Send(new{type="rtc.ice",id="lan-test",data=candidate});await Send(new{type="session.ping"});await Task.Delay(500,deadline.Token);}}catch(OperationCanceledException){}
            });
            await framesReady.Task.WaitAsync(deadline.Token);
            await Send(new{type="rtc.stop",id="lan-test"});await Send(new{type="session.ping",id="lan-stopped"});await stopped.Task.WaitAsync(deadline.Token);
            Console.WriteLine(JsonSerializer.Serialize(new{passed=true,source=local.ToString(),target=target.Host,frames,bytes,firstFrame,transport="UDP/DTLS/SRTP"}));
        }finally{
            deadline.Cancel();socket.Abort();peer.Close("test_complete");
            if(heartbeat!=null)try{await heartbeat;}catch(Exception){}
            try{await receive;}catch(Exception){}
        }
    }
}
