using System.Buffers.Binary;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using SIPSorcery.Net;

// 在独立网络命名空间运行，与真实工作进程通过私有管道协商；所有原协议服务均为假服务。
internal static class OriginalPipeInterop
{
    public static async Task Run(string workerPath)
    {
        using var deadline=new CancellationTokenSource(TimeSpan.FromSeconds(35));
        var listeners=new Dictionary<string,TcpListener>();
        foreach(var item in new[]{("Messaging",38810),("Input",38820),("Video",38830),("Audio",38840)}) {
            var listener=new TcpListener(IPAddress.Loopback,item.Item2);listener.Start();listeners.Add(item.Item1,listener);
        }
        using var udp=new UdpClient(new IPEndPoint(IPAddress.Loopback,38850));
        var address=IPAddress.Parse("10.254.0.1");
        using var client=new RTCPeerConnection(new RTCConfiguration{X_BindAddress=address});
        using var pipeLock=new SemaphoreSlim(1,1);
        var start=new ProcessStartInfo("dotnet"){UseShellExecute=false,RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true};
        foreach(var value in new[]{workerPath,"--original-tunnel",address.ToString(),"38960",""})start.ArgumentList.Add(value);
        using var process=Process.Start(start)??throw new IOException("无法启动原协议工作进程");
        var stderr=process.StandardError.ReadToEndAsync();
        var hostIce=new ConcurrentQueue<string>();var clientIce=new ConcurrentQueue<string>();
        var answer=new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
        var failure=new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
        var json=new JsonSerializerOptions{IncludeFields=true};
        client.onicecandidate+=candidate=>{if(candidate!=null)clientIce.Enqueue(candidate.toJSON());};
        var output=Task.Run(async()=>{
            try {
                while(!deadline.IsCancellationRequested) {
                    string? line=await process.StandardOutput.ReadLineAsync(deadline.Token);if(line==null)break;
                    using var doc=JsonDocument.Parse(line);var root=doc.RootElement;string type=root.GetProperty("type").GetString()??"";
                    if(type=="rtc.answer")answer.TrySetResult(root.GetProperty("data").GetString()!);
                    if(type=="rtc.ice")hostIce.Enqueue(root.GetProperty("data").GetString()!);
                    if(type=="rtc.error")failure.TrySetResult(root.GetProperty("error").GetString()??"error");
                }
            } catch(OperationCanceledException)when(deadline.IsCancellationRequested){}
        });
        async Task Signal(string type,string value)
        {
            byte[] data=JsonSerializer.SerializeToUtf8Bytes(new{type,data=value});byte[] header=new byte[5];header[0]=5;BinaryPrimitives.WriteInt32LittleEndian(header.AsSpan(1),data.Length);
            await pipeLock.WaitAsync(deadline.Token);
            try {await process.StandardInput.BaseStream.WriteAsync(header,deadline.Token);await process.StandardInput.BaseStream.WriteAsync(data,deadline.Token);await process.StandardInput.BaseStream.FlushAsync(deadline.Token);}
            finally {pipeLock.Release();}
        }
        var channels=new ConcurrentDictionary<string,RTCDataChannel>();
        var ready=new Dictionary<string,TaskCompletionSource>();
        var received=new Dictionary<string,TaskCompletionSource<string>>();
        var fins=new Dictionary<string,TaskCompletionSource>();
        try {
            foreach(string label in listeners.Keys.Append("Discovery")) {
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
            var offer=client.createOffer();await client.setLocalDescription(offer);await Signal("rtc.offer",offer.toJSON());
            var first=await Task.WhenAny(answer.Task,failure.Task,Task.Delay(Timeout.Infinite,deadline.Token));
            if(first==failure.Task)throw new IOException("工作进程失败："+await failure.Task);
            if(first!=answer.Task)throw new IOException("工作进程 answer 超时");
            if(!RTCSessionDescriptionInit.TryParse(await answer.Task,out var remote)||client.setRemoteDescription(remote)!=SetDescriptionResultEnum.OK)throw new IOException("工作进程 answer 无效");
            var exchange=Task.Run(async()=>{
                try {while(!deadline.IsCancellationRequested){
                    while(clientIce.TryDequeue(out string? candidate))await Signal("rtc.ice",candidate);
                    while(hostIce.TryDequeue(out string? candidate)){var ice=JsonSerializer.Deserialize<RTCIceCandidateInit>(candidate,json);if(ice!=null)client.addIceCandidate(ice);}
                    await Task.Delay(20,deadline.Token);
                }}catch(OperationCanceledException)when(deadline.IsCancellationRequested){}
            });
            var echo=Task.Run(async()=>await Task.WhenAll(listeners.Select(async entry=>{
                using var incoming=await entry.Value.AcceptTcpClientAsync(deadline.Token);var stream=incoming.GetStream();var bytes=new byte[1024];int count=await stream.ReadAsync(bytes,deadline.Token);await stream.WriteAsync(bytes.AsMemory(0,count),deadline.Token);
                incoming.Client.Shutdown(SocketShutdown.Send);
                if(await stream.ReadAsync(bytes,deadline.Token)!=0)throw new IOException("原协议 TCP 半关闭未传达");
            })));
            var udpEcho=Task.Run(async()=>{var packet=await udp.ReceiveAsync(deadline.Token);await udp.SendAsync(packet.Buffer,packet.RemoteEndPoint,deadline.Token);});
            var readyAll=Task.WhenAll(ready.Values.Select(t=>t.Task));
            first=await Task.WhenAny(readyAll,failure.Task,Task.Delay(Timeout.Infinite,deadline.Token));
            if(first==failure.Task)throw new IOException("工作进程拒绝通道："+await failure.Task);
            if(first!=readyAll)throw new IOException("工作进程通道未就绪");
            foreach(var item in channels){byte[] payload=Encoding.UTF8.GetBytes("pipe-"+item.Key);var frame=new byte[payload.Length+1];Buffer.BlockCopy(payload,0,frame,1,payload.Length);item.Value.send(frame,0,frame.Length);}
            await Task.WhenAll(received.Values.Select(t=>t.Task)).WaitAsync(deadline.Token);
            foreach(var item in received)if(item.Value.Task.Result!="pipe-"+item.Key)throw new IOException("工作进程跨通道数据不匹配");
            await Task.WhenAll(fins.Where(p=>p.Key!="Discovery").Select(p=>p.Value.Task)).WaitAsync(deadline.Token);
            foreach(var item in channels.Where(p=>p.Key!="Discovery"))item.Value.send(new byte[]{1},0,1);
            await Task.WhenAll(echo,udpEcho).WaitAsync(deadline.Token);
            deadline.Cancel();await exchange;
            process.StandardInput.Close();await process.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(10));await output;
            if(process.ExitCode!=0)throw new IOException("工作进程退出失败："+await stderr);
            Console.WriteLine("隔离网络命名空间：真实工作进程、38960/UDP、四路 TCP、UDP 发现与 FIN 往返通过");
        } finally {
            deadline.Cancel();client.Close("test");foreach(var listener in listeners.Values)listener.Stop();
            if(!process.HasExited){process.Kill();await process.WaitForExitAsync();}
        }
    }
}
