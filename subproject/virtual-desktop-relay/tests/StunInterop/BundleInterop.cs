using System.Collections.Concurrent;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using SIPSorcery.Net;
using SIPSorceryMedia.Abstractions;

internal static class BundleInterop
{
    public static UdpClient ReserveEvenPort(IPAddress address)
    {
        for(int attempt=0;attempt<128;attempt++) {
            var candidate=new UdpClient(new IPEndPoint(address,0));
            if((((IPEndPoint)candidate.Client.LocalEndPoint!).Port&1)==0)return candidate;
            candidate.Dispose();
        }
        throw new IOException("无法取得可用偶数 UDP 端口");
    }
    public static async Task Run()
    {
        using var route = new UdpClient();
        // UDP Connect 仅选择本机路由，不发送报文；测试中不访问该保留地址。
        route.Connect("192.0.2.1", 9);
        var local = ((IPEndPoint)route.Client.LocalEndPoint!).Address;
        using var reservation = ReserveEvenPort(local);
        int hostPort = ((IPEndPoint)reservation.Client.LocalEndPoint!).Port;
        reservation.Close();
        using var host = new RTCPeerConnection(new RTCConfiguration {X_BindAddress=local}, hostPort);
        using var client = new RTCPeerConnection(new RTCConfiguration {X_BindAddress=local});
        var deadline = TimeSpan.FromSeconds(25);
        var toHost = new ConcurrentQueue<RTCIceCandidateInit>();
        var toClient = new ConcurrentQueue<RTCIceCandidateInit>();
        var json = new JsonSerializerOptions {IncludeFields=true};
        client.onicecandidate += c => { if(c!=null)toHost.Enqueue(JsonSerializer.Deserialize<RTCIceCandidateInit>(c.toJSON(),json)!); };
        host.onicecandidate += c => { if(c!=null)toClient.Enqueue(JsonSerializer.Deserialize<RTCIceCandidateInit>(c.toJSON(),json)!); };
        var messageToHost = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
        var messageToClient = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
        var audioReceived = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        host.ondatachannel += channel => channel.onmessage += (_,_,data) => { messageToHost.TrySetResult(Encoding.UTF8.GetString(data));channel.send("host-reply"); };
        client.OnAudioFrameReceived += _ => audioReceived.TrySetResult();
        host.addTrack(new MediaStreamTrack(new AudioFormat(AudioCodecsEnum.OPUS,111,48000,2),MediaStreamStatusEnum.SendOnly));
        client.addTrack(new MediaStreamTrack(new AudioFormat(AudioCodecsEnum.OPUS,111,48000,2),MediaStreamStatusEnum.RecvOnly));
        var dataChannel = await client.createDataChannel("test",new RTCDataChannelInit {ordered=true});
        var opened = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        dataChannel.onopen += () => opened.TrySetResult();
        dataChannel.onmessage += (_,_,data) => messageToClient.TrySetResult(Encoding.UTF8.GetString(data));
        var offer=client.createOffer();await client.setLocalDescription(offer);
        if(host.setRemoteDescription(offer)!=SetDescriptionResultEnum.OK)throw new Exception("宿主拒绝 offer");
        var answer=host.createAnswer();await host.setLocalDescription(answer);
        if(client.setRemoteDescription(answer)!=SetDescriptionResultEnum.OK)throw new Exception("客户端拒绝 answer");
        using var stop = new CancellationTokenSource(deadline);
        var exchange=Task.Run(async()=>{
            while(!stop.IsCancellationRequested) {
                while(toHost.TryDequeue(out var c))host.addIceCandidate(c);
                while(toClient.TryDequeue(out var c))client.addIceCandidate(c);
                await Task.Delay(20,stop.Token);
            }
        });
        try {
            await opened.Task.WaitAsync(deadline);
            dataChannel.send("client-request");
            if(await messageToHost.Task.WaitAsync(deadline)!="client-request" || await messageToClient.Task.WaitAsync(deadline)!="host-reply")throw new Exception("双向数据通道内容不一致");
            // RTP 负载只用于检查传输，不声称解码或音质通过。
            host.SendAudio(960,new byte[]{0xf8,0xff,0xfe});
            await audioReceived.Task.WaitAsync(deadline);
            Console.WriteLine($"同一 WebRTC 会话双向 DataChannel 与音频 RTP 通过；宿主 UDP 端口 {hostPort}");
        } finally { stop.Cancel();try{await exchange;}catch(OperationCanceledException){}host.Close("test");client.Close("test"); }
    }
}
