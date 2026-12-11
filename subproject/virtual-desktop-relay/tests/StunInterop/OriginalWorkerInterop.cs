using System.Collections.Concurrent;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using Aasc.Streamer.BrowserMedia;
using Aasc.Streamer.Plugin.RemoteGamepad;
using SIPSorcery.Net;

internal static class OriginalWorkerInterop
{
    public static async Task Run()
    {
        using var timeout=new CancellationTokenSource(TimeSpan.FromSeconds(30));
        using var workerStop=new CancellationTokenSource();
        using var udp=new UdpClient(new IPEndPoint(IPAddress.Loopback,0));
        using var route=new UdpClient();route.Connect("192.0.2.1",9);
        var local=((IPEndPoint)route.Client.LocalEndPoint!).Address;
        using var reservation=BundleInterop.ReserveEvenPort(local);int port=((IPEndPoint)reservation.Client.LocalEndPoint!).Port;reservation.Close();
        var listeners=new Dictionary<OriginalChannel,TcpListener>();
        foreach(var name in Enum.GetValues<OriginalChannel>()){var listener=new TcpListener(IPAddress.Loopback,0);listener.Start();listeners.Add(name,listener);}
        var ports=listeners.ToDictionary(p=>p.Key,p=>((IPEndPoint)p.Value.LocalEndpoint).Port);
        foreach(var name in ports.Keys){listeners[name].Stop();listeners[name]=new TcpListener(IPAddress.Loopback,ports[name]);}
        var answer=new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
        var failure=new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
        var hostIce=new ConcurrentQueue<string>();var clientIce=new ConcurrentQueue<string>();
        using var worker=new OriginalTunnelPeer(local,port,"",(type,data,error)=>{
            if(type=="rtc.answer")answer.TrySetResult((string)data!);
            if(type=="rtc.ice")hostIce.Enqueue((string)data!);
            if(type=="rtc.error")failure.TrySetResult(error??"unknown");
        },workerStop,ports,((IPEndPoint)udp.Client.LocalEndPoint!).Port);
        using var client=new RTCPeerConnection(new RTCConfiguration{X_BindAddress=local});
        client.onicecandidate+=candidate=>{if(candidate!=null)clientIce.Enqueue(candidate.toJSON());};
        var json=new JsonSerializerOptions{IncludeFields=true};
        var channels=new ConcurrentDictionary<string,RTCDataChannel>();
        var ready=new Dictionary<string,TaskCompletionSource>();
        var received=new Dictionary<string,TaskCompletionSource<string>>();
        var greetings=new Dictionary<string,TaskCompletionSource>();
        var fins=new Dictionary<string,TaskCompletionSource>();
        var discoveryReply=new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        try {
            foreach(string label in Enum.GetNames<OriginalChannel>().Append("Discovery")) {
                ready[label]=new(TaskCreationOptions.RunContinuationsAsynchronously);
                received[label]=new(TaskCreationOptions.RunContinuationsAsynchronously);
                greetings[label]=new(TaskCreationOptions.RunContinuationsAsynchronously);
                fins[label]=new(TaskCreationOptions.RunContinuationsAsynchronously);
            }
            client.ondatachannel+=dc=>{
                string label=dc.label;
                if(!ready.ContainsKey(label)||!channels.TryAdd(label,dc)){failure.TrySetResult("invalid_server_channel");return;}
                dc.onmessage+=(_,_,data)=>{
                    if(data.Length==1&&data[0]==2)ready[label].TrySetResult();
                    else if(data.Length==1&&data[0]==1)fins[label].TrySetResult();
                    else if(data.Length>1&&data[0]==0){
                        string value=Encoding.UTF8.GetString(data,1,data.Length-1);
                        if(label=="Discovery"&&value=="probe-discovery")discoveryReply.TrySetResult();
                        else if(value=="greeting-"+label){if(!ready[label].Task.IsCompleted)failure.TrySetResult("data_before_ready");greetings[label].TrySetResult();}
                        else received[label].TrySetResult(value);
                    }
                };
                if(label!="Discovery"){int opened=0;void Open(){if(Interlocked.Exchange(ref opened,1)==0)dc.send(new byte[]{3},0,1);}dc.onopen+=Open;if(dc.readyState==RTCDataChannelState.open)Open();}
            };
            await client.createDataChannel("Bootstrap",new RTCDataChannelInit{ordered=true});
            var offer=client.createOffer();await client.setLocalDescription(offer);
            await worker.SignalAsync(JsonSerializer.SerializeToUtf8Bytes(new{type="rtc.offer",data=offer.toJSON()}));
            if(!RTCSessionDescriptionInit.TryParse(await answer.Task.WaitAsync(timeout.Token),out var remote)||client.setRemoteDescription(remote)!=SetDescriptionResultEnum.OK)throw new IOException("工作组件 answer 无效");
            var exchange=Task.Run(async()=>{
                while(!timeout.IsCancellationRequested && !workerStop.IsCancellationRequested){
                    while(clientIce.TryDequeue(out string? candidate))await worker.SignalAsync(JsonSerializer.SerializeToUtf8Bytes(new{type="rtc.ice",data=candidate}));
                    while(hostIce.TryDequeue(out string? candidate)){var ice=JsonSerializer.Deserialize<RTCIceCandidateInit>(candidate,json);if(ice!=null)client.addIceCandidate(ice);}
                    await Task.Delay(20,timeout.Token);
                }
            });
            // 模拟真实原厂先应答发现，收到 hello 后才开启四路 TCP；OPEN 在此之前已发出。
            await ready["Discovery"].Task.WaitAsync(timeout.Token);
            var probe=Encoding.UTF8.GetBytes("\0probe-discovery");channels["Discovery"].send(probe,0,probe.Length);
            var request=await udp.ReceiveAsync(timeout.Token);await udp.SendAsync(request.Buffer,request.RemoteEndPoint,timeout.Token);
            await discoveryReply.Task.WaitAsync(timeout.Token);await Task.Delay(250,timeout.Token);
            var hello=new byte[18];hello[0]=0;hello[17]=1;channels["Discovery"].send(hello,0,hello.Length);
            var receivedHello=await udp.ReceiveAsync(timeout.Token);if(receivedHello.Buffer.Length!=17)throw new IOException("原厂 hello 报文边界错误");
            foreach(var listener in listeners.Values)listener.Start();
            var echo=Task.Run(async()=>await Task.WhenAll(listeners.Select(async entry=>{
                using var incoming=await entry.Value.AcceptTcpClientAsync(timeout.Token);var stream=incoming.GetStream();
                await stream.WriteAsync(Encoding.UTF8.GetBytes("greeting-"+entry.Key),timeout.Token);
                var bytes=new byte[1024];int count=await stream.ReadAsync(bytes,timeout.Token);await stream.WriteAsync(bytes.AsMemory(0,count),timeout.Token);
            })));
            var udpEcho=Task.Run(async()=>{var packet=await udp.ReceiveAsync(timeout.Token);await udp.SendAsync(packet.Buffer,packet.RemoteEndPoint,timeout.Token);});
            var readyAll=Task.WhenAll(ready.Values.Select(t=>t.Task));
            var first=await Task.WhenAny(readyAll,failure.Task,Task.Delay(Timeout.Infinite,timeout.Token));
            if(first==failure.Task)throw new IOException("工作组件拒绝会话："+await failure.Task);
            if(first!=readyAll)throw new IOException("工作组件通道超时："+string.Join(",",ready.Where(v=>!v.Value.Task.IsCompleted).Select(v=>v.Key)));
            await Task.WhenAll(greetings.Where(p=>p.Key!="Discovery").Select(p=>p.Value.Task)).WaitAsync(timeout.Token);
            if(failure.Task.IsCompleted)throw new IOException("原厂数据早于 READY："+await failure.Task);
            foreach(var pair in channels){byte[] payload=Encoding.UTF8.GetBytes("message-"+pair.Key);byte[] frame=new byte[payload.Length+1];Buffer.BlockCopy(payload,0,frame,1,payload.Length);pair.Value.send(frame,0,frame.Length);}
            await Task.WhenAll(received.Values.Select(t=>t.Task)).WaitAsync(timeout.Token);
            foreach(var pair in received)if(pair.Value.Task.Result!="message-"+pair.Key)throw new IOException("工作组件数据串路");
            await Task.WhenAll(fins.Where(p=>p.Key!="Discovery").Select(p=>p.Value.Task)).WaitAsync(timeout.Token);
            foreach(var pair in channels.Where(p=>p.Key!="Discovery"))pair.Value.send(new byte[]{1},0,1);
            await Task.WhenAll(echo,udpEcho).WaitAsync(timeout.Token);
            await worker.StopAsync();timeout.Cancel();try{await exchange;}catch(OperationCanceledException){}
            foreach(string mode in new[]{"frame","bootstrap","unordered","unknown","before-open"}) {Console.WriteLine("验证拒绝："+mode);await RejectInvalid(local,ports,((IPEndPoint)udp.Client.LocalEndPoint!).Port,mode);}
            Console.WriteLine($"原协议工作组件五通道、本机 UDP 端口 {port}、双向数据与 TCP FIN 通过");
        } finally {timeout.Cancel();client.Close("test");foreach(var listener in listeners.Values)listener.Stop();}
    }

    private static async Task RejectInvalid(IPAddress local,Dictionary<OriginalChannel,int> ports,int discoveryPort,string mode)
    {
        using var deadline=new CancellationTokenSource(TimeSpan.FromSeconds(20));using var stop=new CancellationTokenSource();
        var answer=new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
        var rejected=new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
        var ready=new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var toClient=new ConcurrentQueue<string>();var toHost=new ConcurrentQueue<string>();
        var json=new JsonSerializerOptions{IncludeFields=true};
        using var worker=new OriginalTunnelPeer(local,0,"",(type,data,error)=>{
            if(type=="rtc.answer")answer.TrySetResult((string)data!);
            if(type=="rtc.ice")toClient.Enqueue((string)data!);
            if(type=="rtc.error")rejected.TrySetResult(error??"");
        },stop,ports,discoveryPort);
        using var client=new RTCPeerConnection(new RTCConfiguration{X_BindAddress=local});
        client.onicecandidate+=c=>{if(c!=null)toHost.Enqueue(c.toJSON());};
        var discovery=new TaskCompletionSource<RTCDataChannel>(TaskCreationOptions.RunContinuationsAsynchronously);
        client.ondatachannel+=channel=>{
            if(channel.label=="Discovery"){channel.onmessage+=(_,_,data)=>{if(data.Length==1&&data[0]==2)ready.TrySetResult();};discovery.TrySetResult(channel);}
            if(mode=="before-open"&&channel.label=="Messaging"){
                int sent=0;void SendBad(){if(Interlocked.Exchange(ref sent,1)==0)channel.send(new byte[]{0,1},0,2);}
                channel.onopen+=SendBad;if(channel.readyState==RTCDataChannelState.open)SendBad();
            }
        };
        var origin=await client.createDataChannel(mode=="unknown"?"Unknown":mode=="unordered"?"Discovery":"Bootstrap",new RTCDataChannelInit{ordered=mode!="unordered"});
        var originOpen=new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);origin.onopen+=()=>originOpen.TrySetResult();
        var offer=client.createOffer();await client.setLocalDescription(offer);
        await worker.SignalAsync(JsonSerializer.SerializeToUtf8Bytes(new{type="rtc.offer",data=offer.toJSON()}));
        if(!RTCSessionDescriptionInit.TryParse(await answer.Task.WaitAsync(deadline.Token),out var remote)||client.setRemoteDescription(remote)!=SetDescriptionResultEnum.OK)throw new IOException("拒绝测试 answer 无效");
        var exchange=Task.Run(async()=>{
            try {
                while(!deadline.IsCancellationRequested&&!stop.IsCancellationRequested){
                    while(toHost.TryDequeue(out string? candidate))await worker.SignalAsync(JsonSerializer.SerializeToUtf8Bytes(new{type="rtc.ice",data=candidate}));
                    while(toClient.TryDequeue(out string? candidate)){var ice=JsonSerializer.Deserialize<RTCIceCandidateInit>(candidate,json);if(ice!=null)client.addIceCandidate(ice);}
                    await Task.Delay(20,deadline.Token);
                }
            } catch(OperationCanceledException) when(deadline.IsCancellationRequested || stop.IsCancellationRequested) { }
        });
        try {
            if(mode=="frame"){await ready.Task.WaitAsync(deadline.Token);(await discovery.Task.WaitAsync(deadline.Token)).send(new byte[]{1},0,1);} // 发现通道不支持 FIN。
            if(mode=="bootstrap"){await originOpen.Task.WaitAsync(deadline.Token);origin.send(new byte[]{0,1},0,2);}
            string expected=mode switch {"frame"=>"original_channel_failed","bootstrap"=>"invalid_bootstrap_frame","before-open"=>"invalid_or_overflow_original_frame",_=>"invalid_original_channel"};
            if(await rejected.Task.WaitAsync(deadline.Token)!=expected)throw new IOException("非法通道或帧未触发明确拒绝："+mode);
        } finally {await worker.StopAsync();deadline.Cancel();client.Close("test");await exchange;}
    }
}
