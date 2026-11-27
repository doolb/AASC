using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Text.Json;
using System.Threading.Channels;

/// <summary>仅供实机验收的 UDP 限速器：两端 ICE 必须由测试重写至此，绝不用于生产中转。</summary>
internal static class UdpBandwidthRelay
{
    public static async Task Run(string address,string reportPath)
    {
        using var stop=new CancellationTokenSource(TimeSpan.FromMinutes(5));
        using var upstream=new UdpClient(new IPEndPoint(IPAddress.Parse(address),0));
        using var downstream=new UdpClient(new IPEndPoint(IPAddress.Parse(address),0));
        IPEndPoint? source=null,destination=null;
        var queue=Channel.CreateBounded<byte[]>(new BoundedChannelOptions(128){SingleReader=true,SingleWriter=true,FullMode=BoundedChannelFullMode.Wait});
        long forwarded=0,received=0,dropped=0;var timer=Stopwatch.StartNew();
        var report=new {server=upstream.Client.LocalEndPoint!.ToString(),client=downstream.Client.LocalEndPoint!.ToString(),limitBytesPerSecond=300000};
        Console.WriteLine(JsonSerializer.Serialize(report));
        await File.WriteAllTextAsync(reportPath,JsonSerializer.Serialize(report));
        var receive=Task.Run(async()=>{
            while(!stop.IsCancellationRequested) {
                var packet=await upstream.ReceiveAsync(stop.Token);source=packet.RemoteEndPoint;
                Interlocked.Add(ref received,packet.Buffer.Length);
                if(destination!=null&&!queue.Writer.TryWrite(packet.Buffer))Interlocked.Increment(ref dropped);
            }
        });
        var reverse=Task.Run(async()=>{
            while(!stop.IsCancellationRequested) {
                var packet=await downstream.ReceiveAsync(stop.Token);destination=packet.RemoteEndPoint;
                if(source!=null)await upstream.SendAsync(packet.Buffer,source,stop.Token);
            }
        });
        var send=Task.Run(async()=>{
            // 按报文计时，并将IP/UDP开销计入预算；不依赖修改整机网卡或其他会话的限速规则。
            double due=0;
            await foreach(var bytes in queue.Reader.ReadAllAsync(stop.Token)) {
                due=Math.Max(due,timer.Elapsed.TotalMilliseconds)+(bytes.Length+28)*1000.0/300000;
                double delay=due-timer.Elapsed.TotalMilliseconds;
                if(delay>0)await Task.Delay(TimeSpan.FromMilliseconds(delay),stop.Token);
                if(destination!=null){await downstream.SendAsync(bytes,destination,stop.Token);Interlocked.Add(ref forwarded,bytes.Length+28);}
            }
        });
        try {
            while(!stop.IsCancellationRequested) {
                await Task.Delay(1000,stop.Token);
                await File.WriteAllTextAsync(reportPath,JsonSerializer.Serialize(new{report.server,report.client,report.limitBytesPerSecond,received,forwarded,dropped,seconds=timer.Elapsed.TotalSeconds,source=source?.ToString(),destination=destination?.ToString()}));
                if(receive.IsFaulted||reverse.IsFaulted||send.IsFaulted)await Task.WhenAll(receive,reverse,send);
            }
        }catch(OperationCanceledException)when(stop.IsCancellationRequested){}
        finally{stop.Cancel();try{await Task.WhenAll(receive,reverse,send);}catch(OperationCanceledException){}}
    }
}
