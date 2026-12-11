using System.Collections.Concurrent;
using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using Aasc.Streamer.Plugin.RemoteGamepad;
using Aasc.Streamer.Plugin.Sdk;
using SIPSorcery.Net;

internal static class OriginalEntryInterop
{
    private const string Token="original-test-token";
    public static async Task Run(string worker)
    {
        string directory=Path.Combine(Path.GetTempPath(),"aasc-original-entry-"+Guid.NewGuid().ToString("N"));Directory.CreateDirectory(directory);
        using var deadline=new CancellationTokenSource(TimeSpan.FromSeconds(35));
        var listeners=new Dictionary<string,TcpListener>();
        foreach(var item in new[]{("Messaging",38810),("Input",38820),("Video",38830),("Audio",38840)}){var listener=new TcpListener(IPAddress.Loopback,item.Item2);listener.Start();listeners.Add(item.Item1,listener);}
        using var udp=new UdpClient(new IPEndPoint(IPAddress.Loopback,38850));
        File.WriteAllText(Path.Combine(directory,"remote-gamepad.json"),JsonSerializer.Serialize(new{port=38960,browserMediaPath=worker}));
        File.WriteAllText(Path.Combine(directory,"remote-options.json"),"{\"mediaUdpPort\":38960}");
        var plugin=new RemoteGamepadPlugin();
        plugin.Start(new PluginContext{Id="remote-gamepad",DataDirectory=directory,HostMedia=new FakeHost()});
        try {
            await Rejected("",null,"回环免令牌",deadline.Token);
            await Rejected("account-only",null,"原协议账号名",deadline.Token);
            await Rejected(Token,"http://outside.example","外部 Origin",deadline.Token);
            await Rejected(Token,null,"非回环地址",deadline.Token,"10.254.0.1");
            using var ws=new ClientWebSocket();ws.Options.Proxy=null;await ws.ConnectAsync(new Uri("ws://127.0.0.1:38960/session"),deadline.Token);
            await Send(ws,new{type="session.authenticate",protocol=2,token=Token},deadline.Token);
            using(var hello=await Receive(ws,deadline.Token))if(!hello.RootElement.GetProperty("originalTunnel").GetBoolean())throw new IOException("合法会话未获得本机原协议能力");
            using(await Receive(ws,deadline.Token)){}
            await Send(ws,new{type="rtc.original.offer",id="invalid-bind",data="{}",originalBind="8.8.8.8"},deadline.Token);
            using(var invalidBind=await Receive(ws,deadline.Token))if(invalidBind.RootElement.GetProperty("error").GetString()!="invalid_original_bind")throw new IOException("公网绑定未拒绝");
            using var client=new RTCPeerConnection(new RTCConfiguration{X_BindAddress=IPAddress.Parse("10.254.0.1")});
            var hostIce=new ConcurrentQueue<string>();var clientIce=new ConcurrentQueue<string>();
            var answer=new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
            var stopped=new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var failure=new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
            var json=new JsonSerializerOptions{IncludeFields=true};
            var channels=new ConcurrentDictionary<string,RTCDataChannel>();var ready=new Dictionary<string,TaskCompletionSource>();var received=new Dictionary<string,TaskCompletionSource<string>>();var fins=new Dictionary<string,TaskCompletionSource>();
            foreach(string label in listeners.Keys.Append("Discovery")){ready[label]=new(TaskCreationOptions.RunContinuationsAsynchronously);received[label]=new(TaskCreationOptions.RunContinuationsAsynchronously);fins[label]=new(TaskCreationOptions.RunContinuationsAsynchronously);}
            client.ondatachannel+=dc=>{
                string label=dc.label;if(!ready.ContainsKey(label)||!channels.TryAdd(label,dc)){failure.TrySetResult("invalid_channel");return;}
                dc.onmessage+=(_,_,data)=>{
                    if(data.Length==1&&data[0]==2)ready[label].TrySetResult();else if(data.Length==1&&data[0]==1)fins[label].TrySetResult();else if(data.Length>1&&data[0]==0)received[label].TrySetResult(Encoding.UTF8.GetString(data,1,data.Length-1));
                };
                if(label!="Discovery"){int opened=0;void Open(){if(Interlocked.Exchange(ref opened,1)==0)dc.send(new byte[]{3},0,1);}dc.onopen+=Open;if(dc.readyState==RTCDataChannelState.open)Open();}
            };
            client.onicecandidate+=candidate=>{if(candidate!=null)clientIce.Enqueue(candidate.toJSON());};
            await client.createDataChannel("Bootstrap",new RTCDataChannelInit{ordered=true});
            var read=Task.Run(async()=>{
                try {while(!deadline.IsCancellationRequested){
                    using var msg=await Receive(ws,deadline.Token);var root=msg.RootElement;string type=root.GetProperty("type").GetString()??"";
                    if(type=="rtc.answer")answer.TrySetResult(root.GetProperty("data").GetString()!);
                    if(type=="rtc.ice")hostIce.Enqueue(root.GetProperty("data").GetString()!);
                    if(type=="original.stopped")stopped.TrySetResult();
                    if(type=="rtc.error"||type=="operation.error")failure.TrySetResult(root.GetProperty("error").GetString()??type);
                }}catch(Exception)when(deadline.IsCancellationRequested){}
            });
            var offer=client.createOffer();await client.setLocalDescription(offer);
            await Send(ws,new{type="rtc.original.offer",id="original-test",data=offer.toJSON(),originalBind="10.254.0.1"},deadline.Token);
            var first=await Task.WhenAny(answer.Task,failure.Task,Task.Delay(Timeout.Infinite,deadline.Token));
            if(first==failure.Task)throw new IOException("插件拒绝："+await failure.Task);
            if(first!=answer.Task)throw new IOException("插件 answer 超时");
            if(!RTCSessionDescriptionInit.TryParse(await answer.Task,out var remote)||client.setRemoteDescription(remote)!=SetDescriptionResultEnum.OK)throw new IOException("插件 answer 无效");
            var sendGate=new SemaphoreSlim(1,1);
            async Task SafeSend(object value){await sendGate.WaitAsync(deadline.Token);try{await Send(ws,value,deadline.Token);}finally{sendGate.Release();}}
            var exchange=Task.Run(async()=>{
                try {while(!deadline.IsCancellationRequested){
                    while(clientIce.TryDequeue(out string? value))await SafeSend(new{type="rtc.original.ice",id="original-test",data=value});
                    while(hostIce.TryDequeue(out string? value)){var candidate=JsonSerializer.Deserialize<RTCIceCandidateInit>(value,json);if(candidate!=null)client.addIceCandidate(candidate);}
                    await Task.Delay(20,deadline.Token);
                }}catch(OperationCanceledException)when(deadline.IsCancellationRequested){}
            });
            var echo=Task.Run(async()=>await Task.WhenAll(listeners.Select(async entry=>{
                using var incoming=await entry.Value.AcceptTcpClientAsync(deadline.Token);var stream=incoming.GetStream();var bytes=new byte[1024];int count=await stream.ReadAsync(bytes,deadline.Token);await stream.WriteAsync(bytes.AsMemory(0,count),deadline.Token);
                incoming.Client.Shutdown(SocketShutdown.Send);if(await stream.ReadAsync(bytes,deadline.Token)!=0)throw new IOException("TCP 半关闭未到达");
            })));
            var udpEcho=Task.Run(async()=>{var packet=await udp.ReceiveAsync(deadline.Token);await udp.SendAsync(packet.Buffer,packet.RemoteEndPoint,deadline.Token);});
            var allReady=Task.WhenAll(ready.Values.Select(t=>t.Task));first=await Task.WhenAny(allReady,failure.Task,Task.Delay(Timeout.Infinite,deadline.Token));
            if(first==failure.Task)throw new IOException("插件通道失败："+await failure.Task);if(first!=allReady)throw new IOException("插件通道未就绪");
            using(var competitor=new ClientWebSocket()) {
                competitor.Options.Proxy=null;await competitor.ConnectAsync(new Uri("ws://127.0.0.1:38960/session"),deadline.Token);
                await Send(competitor,new{type="session.authenticate",protocol=2,token=Token},deadline.Token);
                using(await Receive(competitor,deadline.Token)){}using(await Receive(competitor,deadline.Token)){}
                await Send(competitor,new{type="rtc.original.offer",id="competing",data=offer.toJSON()},deadline.Token);
                using(var blocked=await Receive(competitor,deadline.Token)) {
                    if(blocked.RootElement.GetProperty("error").GetString()!="original_start_failed" || blocked.RootElement.GetProperty("data").GetString()!="media_busy")throw new IOException("第二个原协议会话未受租约限制");
                }
                competitor.Abort();
            }
            foreach(var item in channels){byte[] body=Encoding.UTF8.GetBytes("entry-"+item.Key);var frame=new byte[body.Length+1];Buffer.BlockCopy(body,0,frame,1,body.Length);item.Value.send(frame,0,frame.Length);}
            await Task.WhenAll(received.Values.Select(t=>t.Task)).WaitAsync(deadline.Token);
            foreach(var item in received)if(item.Value.Task.Result!="entry-"+item.Key)throw new IOException("原协议数据串路");
            await Task.WhenAll(fins.Where(p=>p.Key!="Discovery").Select(p=>p.Value.Task)).WaitAsync(deadline.Token);
            foreach(var item in channels.Where(p=>p.Key!="Discovery"))item.Value.send(new byte[]{1},0,1);
            await Task.WhenAll(echo,udpEcho).WaitAsync(deadline.Token);
            await SafeSend(new{type="rtc.original.stop",id="original-test"});
            await stopped.Task.WaitAsync(deadline.Token);
            if(failure.Task.IsCompleted)throw new IOException("正常停止异常："+await failure.Task);
            if(!MediaLease.Gate.Wait(0))throw new IOException("原协议会话退出后未归还媒体租约");MediaLease.Gate.Release();
            deadline.Cancel();await exchange;ws.Abort();await read;client.Close("test");sendGate.Dispose();
            Console.WriteLine("插件本机入口：令牌与来源限制、真实信令、38960/UDP、五通道和正常停止通过");
        } finally {
            deadline.Cancel();plugin.Stop();foreach(var listener in listeners.Values)listener.Stop();
            try{Directory.Delete(directory,true);}catch(IOException){}
        }
    }
    private static async Task Rejected(string token,string? origin,string label,CancellationToken cancel,string address="127.0.0.1")
    {
        using var ws=new ClientWebSocket();ws.Options.Proxy=null;if(origin!=null)ws.Options.SetRequestHeader("Origin",origin);
        await ws.ConnectAsync(new Uri("ws://"+address+":38960/session"),cancel);await Send(ws,new{type="session.authenticate",protocol=2,token},cancel);
        using(var ready=await Receive(ws,cancel))if(ready.RootElement.TryGetProperty("originalTunnel",out var enabled)&&enabled.GetBoolean())throw new IOException(label+" 不应获得隧道能力");
        using(await Receive(ws,cancel)){}
        await Send(ws,new{type="rtc.original.offer",id="denied",data="{}"},cancel);
        using(var reply=await Receive(ws,cancel))if(reply.RootElement.GetProperty("error").GetString()!="original_not_authorized")throw new IOException(label+" 未被拒绝");
        ws.Abort();
    }
    private static async Task Send(ClientWebSocket ws,object message,CancellationToken cancel)
    {byte[] bytes=JsonSerializer.SerializeToUtf8Bytes(message);await ws.SendAsync(bytes,WebSocketMessageType.Text,true,cancel);}
    private static async Task<JsonDocument> Receive(ClientWebSocket ws,CancellationToken cancel)
    {
        using var data=new MemoryStream();var bytes=new byte[8192];WebSocketReceiveResult part;
        do{part=await ws.ReceiveAsync(new ArraySegment<byte>(bytes),cancel);if(part.MessageType==WebSocketMessageType.Close)throw new IOException("插件连接关闭");data.Write(bytes,0,part.Count);if(data.Length>131072)throw new IOException("消息超限");}while(!part.EndOfMessage);
        return JsonDocument.Parse(data.ToArray());
    }
    private sealed class FakeHost:IHostMediaServices,IHostAccountAuthentication
    {
        public HostMediaCapabilities GetCapabilities()=>new(){ListenAddress="0.0.0.0",Input=true};
        public bool Authenticate(string authorization)=>authorization=="Bearer "+Token;
        public bool AuthenticateAccount(string account)=>account=="account-only";
        public IHostMediaSession OpenSession()=>new FakeSession();
    }
    private sealed class FakeSession:IHostMediaSession
    {
        public HostAudioFormat StartAudio()=>new();public byte[]? ReadAudio(int timeoutMilliseconds)=>null;public void StopAudio(){}public void SendInput(HostInputCommand command){}public void ReleaseInput(){}public void Close(){}
    }
}
