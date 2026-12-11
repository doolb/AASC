using System.Collections.Concurrent;
using System.Net;
using System.Net.Sockets;
using System.Text;
using Aasc.Streamer.Plugin.RemoteGamepad;

internal static class OriginalProtocolBridgeChecks
{
    public static async Task Run(Action<bool,string> check)
    {
        using var deadline=new CancellationTokenSource(TimeSpan.FromSeconds(15));
        var listeners=new Dictionary<OriginalChannel,TcpListener>();
        var accepted=new Dictionary<OriginalChannel,TcpClient>();
        using var udp=new UdpClient(new IPEndPoint(IPAddress.Loopback,0));
        var queues=new ConcurrentDictionary<OriginalChannel,ConcurrentQueue<byte[]>>();
        var discovery=new TaskCompletionSource<byte[]>(TaskCreationOptions.RunContinuationsAsynchronously);
        var closed=new TaskCompletionSource<OriginalChannel>(TaskCreationOptions.RunContinuationsAsynchronously);
        var blocked=new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var resume=new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        int blockVideo=0;
        try {
            foreach(var channel in Enum.GetValues<OriginalChannel>()) {
                var listener=new TcpListener(IPAddress.Loopback,0);listener.Start();listeners.Add(channel,listener);queues[channel]=new();
            }
            var ports=listeners.ToDictionary(p=>p.Key,p=>((IPEndPoint)p.Value.LocalEndpoint).Port);
            using var bridge=new OriginalProtocolBridge(ports,((IPEndPoint)udp.Client.LocalEndPoint!).Port,
                async (channel,data)=>{queues[channel].Enqueue(data);if(channel==OriginalChannel.Video&&Interlocked.Exchange(ref blockVideo,0)==1){blocked.TrySetResult();await resume.Task;}},
                data=>{discovery.TrySetResult(data);return Task.CompletedTask;},
                channel=>{closed.TrySetResult(channel);return Task.CompletedTask;});
            foreach(var channel in Enum.GetValues<OriginalChannel>()) {
                await bridge.OpenAsync(channel);accepted.Add(channel,await listeners[channel].AcceptTcpClientAsync(deadline.Token));
                byte[] bytes=Encoding.ASCII.GetBytes("request-"+channel);
                await bridge.WriteAsync(channel,bytes);
                var actual=new byte[bytes.Length];await accepted[channel].GetStream().ReadExactlyAsync(actual,deadline.Token);
                check(bytes.SequenceEqual(actual),channel+" 上行只到对应 TCP 端口");
                byte[] reply=Encoding.ASCII.GetBytes("reply-"+channel);
                await accepted[channel].GetStream().WriteAsync(reply,deadline.Token);
            }
            foreach(var channel in Enum.GetValues<OriginalChannel>()) {
                string expected="reply-"+channel;var parts=new List<byte>();
                while(parts.Count<expected.Length) {
                    if(queues[channel].TryDequeue(out byte[]? bytes))parts.AddRange(bytes);
                    else await Task.Delay(5,deadline.Token);
                }
                check(Encoding.ASCII.GetString(parts.ToArray())==expected,channel+" 下行按通道隔离且接受 TCP 分段");
            }
            var large=Enumerable.Range(0,25000).Select(i=>(byte)(i%251)).ToArray();
            Interlocked.Exchange(ref blockVideo,1);
            await accepted[OriginalChannel.Video].GetStream().WriteAsync(large,deadline.Token);
            await blocked.Task.WaitAsync(deadline.Token);await Task.Delay(100,deadline.Token);
            check(queues[OriginalChannel.Video].Count==1,"发送回调未完成时停止读取以施加背压");resume.TrySetResult();
            var collected=new List<byte>();bool bounded=true;
            while(collected.Count<large.Length) {
                if(queues[OriginalChannel.Video].TryDequeue(out byte[]? chunk)){bounded&=chunk.Length<=16384;collected.AddRange(chunk);}
                else await Task.Delay(5,deadline.Token);
            }
            check(bounded&&large.SequenceEqual(collected),"大 TCP 流按限额切分且字节顺序完整");
            bool duplicate=false;try{await bridge.OpenAsync(OriginalChannel.Video);}catch(InvalidOperationException){duplicate=true;}
            check(duplicate,"拒绝重复通道");
            bool unknown=false;try{await bridge.OpenAsync((OriginalChannel)99);}catch(ArgumentException){unknown=true;}
            check(unknown,"拒绝未知通道及任意目标");
            bool tooLarge=false;try{await bridge.WriteAsync(OriginalChannel.Audio,new byte[16385]);}catch(ArgumentException){tooLarge=true;}
            check(tooLarge,"拒绝超限分块");
            byte[] packet=Encoding.ASCII.GetBytes("discovery");await bridge.SendDiscoveryAsync(packet);
            var request=await udp.ReceiveAsync(deadline.Token);check(request.Buffer.SequenceEqual(packet),"发现 UDP 保留报文边界");
            await udp.SendAsync(packet,request.RemoteEndPoint,deadline.Token);
            check((await discovery.Task.WaitAsync(deadline.Token)).SequenceEqual(packet),"发现 UDP 返回发送会话");
            var audioStream=accepted[OriginalChannel.Audio].GetStream();
            accepted[OriginalChannel.Audio].Client.Shutdown(SocketShutdown.Send);
            check(await closed.Task.WaitAsync(deadline.Token)==OriginalChannel.Audio,"单个通道 EOF 通知上层");
            byte[] afterEof=Encoding.ASCII.GetBytes("after-eof");await bridge.WriteAsync(OriginalChannel.Audio,afterEof);
            var stillOpen=new byte[afterEof.Length];await audioStream.ReadExactlyAsync(stillOpen,deadline.Token);
            check(stillOpen.SequenceEqual(afterEof),"接收 EOF 后反向 TCP 仍可写入");
            bridge.FinishWriting(OriginalChannel.Audio);
            var finished=new byte[1];check(await audioStream.ReadAsync(finished,deadline.Token)==0,"上层 FIN 关闭原协议 TCP 写方向");
            await bridge.StopAsync().WaitAsync(deadline.Token);
            var tail=new byte[1];check(await accepted[OriginalChannel.Video].GetStream().ReadAsync(tail,deadline.Token)==0,"会话停止关闭 TCP 连接");
        } finally {
            foreach(var client in accepted.Values)client.Dispose();
            foreach(var listener in listeners.Values)listener.Stop();
        }
    }
}
