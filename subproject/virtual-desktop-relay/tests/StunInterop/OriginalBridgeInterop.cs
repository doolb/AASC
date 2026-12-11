using System.Collections.Concurrent;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using Aasc.Streamer.Plugin.RemoteGamepad;
using SIPSorcery.Net;

// 仅测试使用的接线：验证 DataChannel 与宿主桥接原语；不作为授权或生产服务。
internal static class OriginalBridgeInterop
{
    public static async Task Run()
    {
        using var timeout=new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var endpoints=new Dictionary<OriginalChannel,TcpListener>();
        var hostChannels=new ConcurrentDictionary<OriginalChannel,RTCDataChannel>();
        var clientChannels=new Dictionary<OriginalChannel,RTCDataChannel>();
        var ready=new ConcurrentDictionary<OriginalChannel,TaskCompletionSource>();
        var received=new ConcurrentDictionary<OriginalChannel,TaskCompletionSource<string>>();
        var finReceived=new ConcurrentDictionary<OriginalChannel,TaskCompletionSource>();
        var finHandled=new ConcurrentDictionary<OriginalChannel,TaskCompletionSource>();
        var failures=new TaskCompletionSource<Exception>(TaskCreationOptions.RunContinuationsAsynchronously);
        using var udp=new UdpClient(new IPEndPoint(IPAddress.Loopback,0));
        using var route=new UdpClient();route.Connect("192.0.2.1",9);
        var local=((IPEndPoint)route.Client.LocalEndPoint!).Address;
        using var reservation=BundleInterop.ReserveEvenPort(local);
        int port=((IPEndPoint)reservation.Client.LocalEndPoint!).Port;reservation.Close();
        using var host=new RTCPeerConnection(new RTCConfiguration{X_BindAddress=local},port);
        using var client=new RTCPeerConnection(new RTCConfiguration{X_BindAddress=local});
        var hostIce=new ConcurrentQueue<RTCIceCandidateInit>();var clientIce=new ConcurrentQueue<RTCIceCandidateInit>();
        var json=new JsonSerializerOptions{IncludeFields=true};
        client.onicecandidate+=c=>{if(c!=null)hostIce.Enqueue(JsonSerializer.Deserialize<RTCIceCandidateInit>(c.toJSON(),json)!);};
        host.onicecandidate+=c=>{if(c!=null)clientIce.Enqueue(JsonSerializer.Deserialize<RTCIceCandidateInit>(c.toJSON(),json)!);};
        foreach(var name in Enum.GetValues<OriginalChannel>()) {
            var listener=new TcpListener(IPAddress.Loopback,0);listener.Start();endpoints.Add(name,listener);
            ready[name]=new(TaskCreationOptions.RunContinuationsAsynchronously);
            received[name]=new(TaskCreationOptions.RunContinuationsAsynchronously);
            finReceived[name]=new(TaskCreationOptions.RunContinuationsAsynchronously);
            finHandled[name]=new(TaskCreationOptions.RunContinuationsAsynchronously);
        }
        var ports=endpoints.ToDictionary(p=>p.Key,p=>((IPEndPoint)p.Value.LocalEndpoint).Port);
        RTCDataChannel? discoveryChannel=null;
        using var tunnel=new OriginalProtocolTunnel(ports,((IPEndPoint)udp.Client.LocalEndPoint!).Port,
            (name,data)=>{var channel=name.HasValue?hostChannels[name.Value]:discoveryChannel!;channel.send(data,0,data.Length);return Task.CompletedTask;});
        foreach(var bad in new[]{Array.Empty<byte>(),new byte[]{1},new byte[]{2,1},new byte[]{0},new byte[16386]}) {
            bool rejected=false;try{await tunnel.ReceiveAsync(null,bad);}catch(ArgumentException){rejected=true;}
            if(!rejected)throw new IOException("非法原协议帧未被拒绝");
        }
        void WhenOpen(RTCDataChannel channel,Func<Task> start)
        {
            int started=0;
            async void Begin(){if(Interlocked.Exchange(ref started,1)!=0)return;try{await start();channel.send("ready");}catch(Exception ex){failures.TrySetResult(ex);}}
            channel.onopen+=Begin;
            if(channel.readyState==RTCDataChannelState.open)Begin();
        }
        host.ondatachannel+=channel=>{
            if(channel.label=="Discovery") {
                discoveryChannel=channel;
                channel.onmessage+=async (_,_,data)=>{try{await tunnel.ReceiveAsync(null,data);}catch(Exception ex){failures.TrySetResult(ex);}};
                WhenOpen(channel,()=>Task.CompletedTask);
                return;
            }
            if(!Enum.TryParse(channel.label,out OriginalChannel name)||!Enum.IsDefined(typeof(OriginalChannel),name)){failures.TrySetResult(new Exception("通道标签非法"));return;}
            hostChannels[name]=channel;
            channel.onmessage+=async (_,_,data)=>{try{await tunnel.ReceiveAsync(name,data);if(data.Length==1&&data[0]==1)finHandled[name].TrySetResult();}catch(Exception ex){failures.TrySetResult(ex);}};
            WhenOpen(channel,()=>tunnel.OpenAsync(name));
        };
        try {
            foreach(var name in Enum.GetValues<OriginalChannel>()) {
                var channel=await client.createDataChannel(name.ToString(),new RTCDataChannelInit{ordered=true});clientChannels.Add(name,channel);
                channel.onmessage+=(_,_,data)=>{
                    string text=Encoding.UTF8.GetString(data);
                    if(text=="ready")ready[name].TrySetResult();
                    else if(data.Length>1 && data[0]==0)received[name].TrySetResult(Encoding.UTF8.GetString(data,1,data.Length-1));
                    else if(data.Length==1 && data[0]==1)finReceived[name].TrySetResult();
                };
            }
            var discoveryReady=new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var discoveryResponse=new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
            var clientDiscovery=await client.createDataChannel("Discovery",new RTCDataChannelInit{ordered=true});
            clientDiscovery.onmessage+=(_,_,data)=>{string value=Encoding.UTF8.GetString(data);if(value=="ready")discoveryReady.TrySetResult();else if(data.Length>1&&data[0]==0)discoveryResponse.TrySetResult(Encoding.UTF8.GetString(data,1,data.Length-1));};
            var offer=client.createOffer();await client.setLocalDescription(offer);
            if(host.setRemoteDescription(offer)!=SetDescriptionResultEnum.OK)throw new IOException("offer 拒绝");
            var answer=host.createAnswer();await host.setLocalDescription(answer);
            if(client.setRemoteDescription(answer)!=SetDescriptionResultEnum.OK)throw new IOException("answer 拒绝");
            var exchange=Task.Run(async()=>{
                while(!timeout.IsCancellationRequested){while(hostIce.TryDequeue(out var c))host.addIceCandidate(c);while(clientIce.TryDequeue(out var c))client.addIceCandidate(c);await Task.Delay(20,timeout.Token);}
            });
            var echo=Task.Run(async()=>{
                await Task.WhenAll(endpoints.Select(async entry=>{
                    using var incoming=await entry.Value.AcceptTcpClientAsync(timeout.Token);
                    var stream=incoming.GetStream();var buffer=new byte[1024];int length=await stream.ReadAsync(buffer,timeout.Token);
                    await stream.WriteAsync(buffer.AsMemory(0,length),timeout.Token);
                }));
            });
            var udpEcho=Task.Run(async()=>{var packet=await udp.ReceiveAsync(timeout.Token);await udp.SendAsync(packet.Buffer,packet.RemoteEndPoint,timeout.Token);});
            var allReady=Task.WhenAll(ready.Values.Select(t=>t.Task).Append(discoveryReady.Task));
            var first=await Task.WhenAny(allReady,failures.Task,Task.Delay(Timeout.Infinite,timeout.Token));
            if(first==failures.Task)throw await failures.Task;
            if(first!=allReady)throw new IOException("数据通道未全部就绪："+string.Join(",",ready.Where(v=>!v.Value.Task.IsCompleted).Select(v=>v.Key))+", discovery="+discoveryReady.Task.IsCompleted);
            await allReady;
            foreach(var item in clientChannels){var payload=Encoding.UTF8.GetBytes("data-"+item.Key);var frame=new byte[payload.Length+1];Buffer.BlockCopy(payload,0,frame,1,payload.Length);item.Value.send(frame,0,frame.Length);}
            var discoveryData=Encoding.UTF8.GetBytes("discovery");var discoveryFrame=new byte[discoveryData.Length+1];Buffer.BlockCopy(discoveryData,0,discoveryFrame,1,discoveryData.Length);clientDiscovery.send(discoveryFrame,0,discoveryFrame.Length);
            await Task.WhenAll(received.Values.Select(t=>t.Task).Append(discoveryResponse.Task)).WaitAsync(timeout.Token);
            foreach(var item in received)if(item.Value.Task.Result!="data-"+item.Key)throw new IOException("原协议通道串路");
            if(discoveryResponse.Task.Result!="discovery")throw new IOException("发现报文不一致");
            await Task.WhenAll(finReceived.Values.Select(t=>t.Task)).WaitAsync(timeout.Token);
            foreach(var channel in clientChannels.Values)channel.send(new byte[]{1},0,1);
            await Task.WhenAll(finHandled.Values.Select(t=>t.Task)).WaitAsync(timeout.Token);
            if(failures.Task.IsCompleted)throw await failures.Task;
            await Task.WhenAll(echo,udpEcho).WaitAsync(timeout.Token);
            await tunnel.StopAsync().WaitAsync(timeout.Token);
            timeout.Cancel();try{await exchange;}catch(OperationCanceledException){}
            Console.WriteLine($"四路 TCP 与 UDP 发现经同一 WebRTC UDP 会话往返通过，宿主端口 {port}");
        } finally {host.Close("test");client.Close("test");foreach(var listener in endpoints.Values)listener.Stop();}
    }
}
