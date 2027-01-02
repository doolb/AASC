using System.Diagnostics;
using System.Globalization;
using System.Net.NetworkInformation;
using System.Net.WebSockets;
using System.Runtime.InteropServices;
using System.Text.Json;
using VirtualDesktopClient.Media;
using VirtualDesktopClient.Shared;

// 只接受隔离测试器在网络名字空间中启动的临时宿主，不开放地址、端口和输入控制参数。
if(!OperatingSystem.IsLinux() || Environment.GetEnvironmentVariable("VD_LOCAL_OFFICE_PROBE")!="1" ||
   NetworkInterface.GetAllNetworkInterfaces().Any(n=>n.NetworkInterfaceType!=NetworkInterfaceType.Loopback))
    return 2;
string? tier=Environment.GetEnvironmentVariable("VD_LOCAL_TIER");
string? token=Console.ReadLine();
if(tier is not ("economy" or "balanced" or "lossless") || token?.Length!=48 || !token.All(char.IsAsciiHexDigitLower))
    return 2;
using var socket=new ClientWebSocket();
socket.Options.Proxy=null;
using var done=new CancellationTokenSource(TimeSpan.FromSeconds(300));
await socket.ConnectAsync(new Uri("ws://127.0.0.1:38960/session"),done.Token);
using var gate=new SemaphoreSlim(1,1);
async Task Send(object message)
{
    await gate.WaitAsync(done.Token);
    try{await socket.SendAsync(JsonSerializer.SerializeToUtf8Bytes(message),WebSocketMessageType.Text,true,done.Token);}
    finally{gate.Release();}
}
await Send(new{type="session.authenticate",protocol=2,token});
token=null;
var clock=Stopwatch.StartNew();
var stream=Guid.NewGuid();
string id=stream.ToString("N");
OfficeCanvas? canvas=null;
long frames=0,bytes=0,resync=0;
async Task Commands()
{
    try
    {
        while(await Console.In.ReadLineAsync(done.Token) is string command)
        {
            if(command=="stats")
                Console.WriteLine($"stats {Interlocked.Read(ref frames)} {Interlocked.Read(ref bytes)} {Interlocked.Read(ref resync)}");
            if(command=="quit")
            {
                await Send(new{type="video.stop"});
                await Task.Delay(150,done.Token);
                return;
            }
        }
    }
    finally{done.Cancel();}
}
async Task Heartbeat()
{
    while(!done.IsCancellationRequested)
    {
        await Task.Delay(5000,done.Token);
        if(socket.State==WebSocketState.Open)await Send(new{type="session.ping"});
    }
}
// 标准输入在部分 Linux 环境下为同步管道，避免阻塞接收循环。
Task input=Task.Run(Commands),ping=Heartbeat();
using var packet=new MemoryStream();
using var jpeg=new JpegDecoder();
byte[] buffer=new byte[128*1024];
try
{
    while(!done.IsCancellationRequested)
    {
        packet.SetLength(0);
        WebSocketReceiveResult part;
        do
        {
            part=await socket.ReceiveAsync(new ArraySegment<byte>(buffer),done.Token);
            if(part.MessageType==WebSocketMessageType.Close)throw new IOException("临时办公连接中断");
            if(packet.Length+part.Count>64*1024*1024)throw new IOException("过大的办公消息");
            packet.Write(buffer,0,part.Count);
        }while(!part.EndOfMessage);
        if(part.MessageType==WebSocketMessageType.Text)
        {
            using var doc=JsonDocument.Parse(packet.ToArray());
            var root=doc.RootElement;
            string? type=root.GetProperty("type").GetString();
            if(type=="session.ready")
            {
                if(canvas!=null || !root.TryGetProperty("officeRfx",out var flag) || flag.ValueKind!=JsonValueKind.True)
                    throw new IOException("宿主未协商 ClearRfx");
                canvas=new OfficeCanvas(stream,tier=="lossless",jpeg.Decode,tier,OfficeWire.OfficeMode.ClearRfx);
                await Send(new{type="office.start",id,kind=tier,data=OfficeWire.ClearRfxExtensions});
            }
            if(type is "session.denied" or "session.error" or "error" or "office.error")
                throw new IOException("临时宿主拒绝办公画面");
            continue;
        }
        if(packet.Length<1 || packet.GetBuffer()[0]!=OfficeWire.Kind || canvas==null)continue;
        var data=packet.GetBuffer().AsSpan(1,(int)packet.Length-1).ToArray();
        Interlocked.Add(ref bytes,packet.Length);
        var result=canvas.Apply(data);
        if(result is OfficeResult.Pending or OfficeResult.Ignore)continue;
        // 只在完成整帧时计数。重同步请求单独统计。
        if(result==OfficeResult.Present)
        {
            if(Interlocked.Increment(ref frames)==1)
                Console.WriteLine($"frame 1 {canvas.Width}x{canvas.Height} {clock.ElapsedMilliseconds}ms");
        }
        else Interlocked.Increment(ref resync);
        await Send(new{type=result==OfficeResult.Present?"office.ack":"office.sync",id,
            data=canvas.Sequence.ToString(CultureInfo.InvariantCulture)});
    }
}
catch(OperationCanceledException)when(done.IsCancellationRequested){}
finally{done.Cancel();}
try{await Task.WhenAll(input,ping).WaitAsync(TimeSpan.FromSeconds(3));}
catch(OperationCanceledException)when(done.IsCancellationRequested){}
return frames>0?0:1;

sealed class JpegDecoder:IDisposable
{
    [DllImport("libturbojpeg.so.0")] private static extern IntPtr tjInitDecompress();
    [DllImport("libturbojpeg.so.0")] private static extern int tjDestroy(IntPtr handle);
    [DllImport("libturbojpeg.so.0")] private static extern int tjDecompress2(IntPtr handle,byte[] src,nuint n,
        [Out]byte[] pixels,int width,int pitch,int height,int format,int flags);
    private IntPtr handle;
    public void Decode(OfficeWire.Area area,byte[] data,byte[] scratch)
    {
        if(handle==IntPtr.Zero)handle=tjInitDecompress();
        if(handle==IntPtr.Zero || area.Width<=0 || area.Height<=0 || (long)area.Width*area.Height*4>scratch.Length ||
            tjDecompress2(handle,data,(nuint)data.Length,scratch,area.Width,area.Width*4,area.Height,8,0)!=0)
            throw new InvalidDataException("测试桌面 JPEG 解码失败");
    }
    public void Dispose(){if(handle!=IntPtr.Zero)tjDestroy(handle);handle=IntPtr.Zero;}
}
