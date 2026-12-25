using System.Collections.Concurrent;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using Aasc.Streamer.Plugin.RemoteGamepad;
using SIPSorcery.Net;

if(args.Length==2 && args[0]=="--plugin-tunnel-test"){await Phase4APluginTunnelInterop.Run(args[1]);return;}
if(args.Length==2 && args[0]=="--port-forward-test"){await Phase4BPortForwardInterop.Run(args[1]);return;}
if(args.Length==3 && args[0]=="--phone-host"){await OriginalGatewayInterop.RunPhoneHost(args[1],args[2]);return;}
if(args.Length==3 && args[0] is "--nat-host" or "--nat-client"){await OriginalGatewayInterop.RunNat(args[0],args[1],args[2]);return;}
if(args.Length==4 && args[0]=="--gateway-test"){await OriginalGatewayInterop.Run(args[1],args[2],args[3]);return;}
if(args.Length!=1)throw new ArgumentException("需要 BrowserMedia 可执行文件路径");
using var deadline=new CancellationTokenSource(TimeSpan.FromSeconds(35));
var listeners=new Dictionary<string,TcpListener>();
foreach(var item in new[]{("Messaging",38810),("Input",38820),("Video",38830),("Audio",38840)}){
    var listener=new TcpListener(IPAddress.Loopback,item.Item2);listener.Start();listeners.Add(item.Item1,listener);
}
using var udp=new UdpClient(new IPEndPoint(IPAddress.Loopback,38850));
var address=IPAddress.Parse("10.254.0.1");
using var client=new RTCPeerConnection(new RTCConfiguration{X_BindAddress=address});
var hostIce=new ConcurrentQueue<string>();var clientIce=new ConcurrentQueue<string>();
var answer=new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
var failure=new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
var json=new JsonSerializerOptions{IncludeFields=true};
client.onicecandidate+=candidate=>{if(candidate!=null)clientIce.Enqueue(candidate.toJSON());};
using var bridge=WebRtcBridge.CreateOriginal(args[0],address.ToString(),message=>{
    if(message.Type=="rtc.answer")answer.TrySetResult(message.Data!);
    if(message.Type=="rtc.ice")hostIce.Enqueue(message.Data!);
    if(message.Type=="rtc.error")failure.TrySetResult(message.Error??"error");
    return Task.CompletedTask;
},deadline.Token,"",38960);
var channels=new ConcurrentDictionary<string,RTCDataChannel>();
var ready=new Dictionary<string,TaskCompletionSource>();
var received=new Dictionary<string,TaskCompletionSource<string>>();
var fins=new Dictionary<string,TaskCompletionSource>();
try {
    foreach(string label in listeners.Keys.Append("Discovery")){
        ready[label]=new(TaskCreationOptions.RunContinuationsAsynchronously);received[label]=new(TaskCreationOptions.RunContinuationsAsynchronously);fins[label]=new(TaskCreationOptions.RunContinuationsAsynchronously);
    }
    client.ondatachannel+=dc=>{
        string label=dc.label;if(!ready.ContainsKey(label)||!channels.TryAdd(label,dc)){failure.TrySetResult("invalid_server_channel");return;}
        dc.onmessage+=(_,_,data)=>{
            if(data.Length==1&&data[0]==2)ready[label].TrySetResult();
            else if(data.Length==1&&data[0]==1)fins[label].TrySetResult();
            else if(data.Length>1&&data[0]==0)received[label].TrySetResult(Encoding.UTF8.GetString(data,1,data.Length-1));
        };
        if(label!="Discovery"){int opened=0;void Open(){if(Interlocked.Exchange(ref opened,1)==0)dc.send(new byte[]{3},0,1);}dc.onopen+=Open;if(dc.readyState==RTCDataChannelState.open)Open();}
    };
    await client.createDataChannel("Bootstrap",new RTCDataChannelInit{ordered=true});
    var offer=client.createOffer();await client.setLocalDescription(offer);
    await bridge.SignalAsync(new RemoteRequest{Type="rtc.offer",Data=offer.toJSON()});
    var first=await Task.WhenAny(answer.Task,failure.Task,bridge.Completion,Task.Delay(Timeout.Infinite,deadline.Token));
    if(first==failure.Task)throw new IOException("插件桥失败："+await failure.Task);
    if(first==bridge.Completion){await bridge.Completion;throw new IOException("插件桥提前退出");}
    if(first!=answer.Task)throw new IOException("插件桥 answer 超时");
    if(!RTCSessionDescriptionInit.TryParse(await answer.Task,out var remote)||client.setRemoteDescription(remote)!=SetDescriptionResultEnum.OK)throw new IOException("插件桥 answer 无效");
    var exchange=Task.Run(async()=>{
        try {while(!deadline.IsCancellationRequested){
            while(clientIce.TryDequeue(out string? candidate))await bridge.SignalAsync(new RemoteRequest{Type="rtc.ice",Data=candidate});
            while(hostIce.TryDequeue(out string? candidate)){var ice=JsonSerializer.Deserialize<RTCIceCandidateInit>(candidate,json);if(ice!=null)client.addIceCandidate(ice);}
            await Task.Delay(20,deadline.Token);
        }}catch(OperationCanceledException)when(deadline.IsCancellationRequested){}
    });
    var echo=Task.Run(async()=>await Task.WhenAll(listeners.Select(async entry=>{
        using var incoming=await entry.Value.AcceptTcpClientAsync(deadline.Token);var stream=incoming.GetStream();var bytes=new byte[1024];int count=await stream.ReadAsync(bytes,deadline.Token);await stream.WriteAsync(bytes.AsMemory(0,count),deadline.Token);
        incoming.Client.Shutdown(SocketShutdown.Send);if(await stream.ReadAsync(bytes,deadline.Token)!=0)throw new IOException("TCP FIN 未送达");
    })));
    var udpEcho=Task.Run(async()=>{var packet=await udp.ReceiveAsync(deadline.Token);await udp.SendAsync(packet.Buffer,packet.RemoteEndPoint,deadline.Token);});
    var readyAll=Task.WhenAll(ready.Values.Select(t=>t.Task));
    first=await Task.WhenAny(readyAll,failure.Task,bridge.Completion,Task.Delay(Timeout.Infinite,deadline.Token));
    if(first==failure.Task)throw new IOException("插件桥拒绝："+await failure.Task);
    if(first==bridge.Completion){await bridge.Completion;throw new IOException("插件桥提前退出");}
    if(first!=readyAll)throw new IOException("插件桥通道超时");
    foreach(var item in channels){byte[] payload=Encoding.UTF8.GetBytes("plugin-"+item.Key);var frame=new byte[payload.Length+1];Buffer.BlockCopy(payload,0,frame,1,payload.Length);item.Value.send(frame,0,frame.Length);}
    await Task.WhenAll(received.Values.Select(t=>t.Task)).WaitAsync(deadline.Token);
    foreach(var item in received)if(item.Value.Task.Result!="plugin-"+item.Key)throw new IOException("插件桥跨通道数据不匹配");
    await Task.WhenAll(fins.Where(p=>p.Key!="Discovery").Select(p=>p.Value.Task)).WaitAsync(deadline.Token);
    foreach(var item in channels.Where(p=>p.Key!="Discovery"))item.Value.send(new byte[]{1},0,1);
    await Task.WhenAll(echo,udpEcho).WaitAsync(deadline.Token);
    deadline.Cancel();await exchange;
    Console.WriteLine("隔离网络：插件进程桥、38960/UDP、四路 TCP、UDP 发现与 FIN 往返通过");
} finally {deadline.Cancel();bridge.Dispose();client.Close("test");foreach(var listener in listeners.Values)listener.Stop();}
udp.Dispose();
await OriginalEntryInterop.Run(args[0]);
