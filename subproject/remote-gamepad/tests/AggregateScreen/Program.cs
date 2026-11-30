using System.Buffers.Binary;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using RemoteGamepad;

// 使用真实聚合服务和画面监听器，截图替身生成大图以覆盖分帧和队列背压。
using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(30));
int basePort = FindPorts();
var screen = ScreenServer.RunAsync(IPAddress.Loopback, basePort + 3, stop.Token);
var server = AggregateServer.RunAsync(IPAddress.Loopback, basePort + 2, basePort, stop.Token);
using var proxy = new AggregateClient("127.0.0.1", basePort + 2);
var client = proxy.RunAsync(stop.Token);
try
{
    await Until(() => proxy.IsConnected);
    using (var streamClient = new TcpClient())
    {
        await streamClient.ConnectAsync(IPAddress.Loopback, proxy.ScreenPort, stop.Token);
        var stream = streamClient.GetStream();
        await stream.WriteAsync("VDF1"u8.ToArray(), stop.Token);
        using var caps = await ReadJson(stream);
        if (!caps.RootElement.GetProperty("snapshot").GetBoolean()) throw new Exception("能力响应无截图");
        var request = Encoding.UTF8.GetBytes("{\"type\":\"snapshot\",\"quality\":42,\"encoder\":\"cpu\"}");
        var header = new byte[4]; BinaryPrimitives.WriteInt32LittleEndian(header, request.Length);
        await stream.WriteAsync(header, stop.Token); await stream.WriteAsync(request, stop.Token);
        using var response = await ReadJson(stream);
        int length = response.RootElement.GetProperty("length").GetInt32();
        // 客户端暂时不读取，验证聚合关闭帧不会提前丢弃排队中的图片。
        await Task.Delay(200, stop.Token);
        var image = new byte[length]; await stream.ReadFrameExactlyAsync(image, stop.Token);
        if (!image.SequenceEqual(GdiCapture.Image)) throw new Exception("聚合画面数据不完整");
    }
    if (!proxy.IsConnected) throw new Exception("关闭画面导致聚合断开");
    Console.WriteLine("PASS: VGM3 聚合截图，大图分帧完整，关闭截图保持连接");
}
finally { stop.Cancel(); proxy.Dispose(); await Task.WhenAll(server, screen, client); }

// 旧客户端保持 VGM2 协议，连接新版服务端并实际转发控制数据。
using var oldClientStop = new CancellationTokenSource(TimeSpan.FromSeconds(10));
int oldBase = FindPorts();
using var oldTarget = new TcpListener(IPAddress.Loopback, oldBase);
oldTarget.Start();
var newServer = AggregateServer.RunAsync(IPAddress.Loopback, oldBase + 2, oldBase, oldClientStop.Token);
var targetTask = Task.Run(async () =>
{
    using var peer = await oldTarget.AcceptTcpClientAsync(oldClientStop.Token);
    var bytes = new byte[4]; await peer.GetStream().ReadFrameExactlyAsync(bytes, oldClientStop.Token);
    if (!bytes.SequenceEqual("VGP2"u8.ToArray())) throw new Exception("旧客户端控制数据错误");
    await peer.GetStream().WriteAsync(new byte[] { 42 }, oldClientStop.Token);
});
try
{
    using var oldClient = new TcpClient();
    await oldClient.ConnectAsync(IPAddress.Loopback, oldBase + 2, oldClientStop.Token);
    var stream = oldClient.GetStream(); await stream.WriteAsync("VGM2"u8.ToArray(), oldClientStop.Token);
    var ack = new byte[1]; await stream.ReadFrameExactlyAsync(ack, oldClientStop.Token);
    if (ack[0] != 1) throw new Exception("新版服务端未接受 VGM2");
    await stream.WriteAsync(new byte[] { 1, 1, 1, 0, 0, 0, 0, 0 }, oldClientStop.Token);
    await stream.WriteAsync(new byte[] { 2, 1, 1, 0, 0, 0, 4, 0, (byte)'V', (byte)'G', (byte)'P', (byte)'2' }, oldClientStop.Token);
    var header = new byte[8]; await stream.ReadFrameExactlyAsync(header, oldClientStop.Token);
    if (header[0] != 2 || header[1] != 1 || header[6] != 1) throw new Exception("旧客户端控制响应帧错误");
    await stream.ReadFrameExactlyAsync(ack, oldClientStop.Token);
    if (ack[0] != 42) throw new Exception("旧客户端控制响应错误");
    await targetTask;
    Console.WriteLine("PASS: 旧版 VGM2 客户端可使用新版服务端控制通道");
}
finally { oldClientStop.Cancel(); oldTarget.Stop(); await newServer; }

// 模拟旧服务端拒绝 VGM3、接受 VGM2，验证回退且画面访问不会关闭聚合。
using var legacyStop = new CancellationTokenSource(TimeSpan.FromSeconds(15));
using var legacyListener = new TcpListener(IPAddress.Loopback, 0);
legacyListener.Start();
int legacyPort = ((IPEndPoint)legacyListener.LocalEndpoint).Port;
var legacy = Task.Run(async () =>
{
    using (var first = await legacyListener.AcceptTcpClientAsync(legacyStop.Token))
    {
        var magic = new byte[4]; await first.GetStream().ReadFrameExactlyAsync(magic, legacyStop.Token);
        if (!magic.SequenceEqual("VGM3"u8.ToArray())) throw new Exception("未先协商 VGM3");
    }
    using var second = await legacyListener.AcceptTcpClientAsync(legacyStop.Token);
    var stream = second.GetStream(); var oldMagic = new byte[4];
    await stream.ReadFrameExactlyAsync(oldMagic, legacyStop.Token);
    if (!oldMagic.SequenceEqual("VGM2"u8.ToArray())) throw new Exception("未回退 VGM2");
    await stream.WriteAsync(new byte[] { 1 }, legacyStop.Token);
    using var session = new MultiplexSession(second, async (_, token) => { await Task.Yield(); throw new IOException("未配置"); });
    await session.RunAsync(legacyStop.Token);
});
using var fallback = new AggregateClient("127.0.0.1", legacyPort);
var fallbackTask = fallback.RunAsync(legacyStop.Token);
try
{
    await Until(() => fallback.IsConnected);
    using var unsupported = new TcpClient(); await unsupported.ConnectAsync(IPAddress.Loopback, fallback.ScreenPort);
    using var readTimeout = new CancellationTokenSource(TimeSpan.FromSeconds(3));
    if (await unsupported.GetStream().ReadAsync(new byte[1], readTimeout.Token) != 0) throw new Exception("旧协议画面应关闭");
    if (!fallback.IsConnected) throw new Exception("旧协议画面请求关闭了聚合会话");
    Console.WriteLine("PASS: VGM2 旧服务端回退和画面安全拒绝");
}
finally
{
    legacyStop.Cancel(); fallback.Dispose(); legacyListener.Stop();
    try { await Task.WhenAll(legacy, fallbackTask); } catch (OperationCanceledException) { }
}

static int FindPorts()
{
    for (int port = 31000; port < 61000; port += 4)
    {
        var a = new TcpListener(IPAddress.Loopback, port + 2); var b = new TcpListener(IPAddress.Loopback, port + 3);
        try { a.Start(); b.Start(); return port; } catch (SocketException) { } finally { a.Stop(); b.Stop(); }
    }
    throw new IOException("没有可用测试端口");
}
static async Task Until(Func<bool> condition)
{
    for (int i = 0; i < 200; i++) { if (condition()) return; await Task.Delay(25); }
    throw new TimeoutException("连接超时");
}
static async Task<JsonDocument> ReadJson(NetworkStream stream)
{
    var header = new byte[4]; await stream.ReadFrameExactlyAsync(header, CancellationToken.None);
    int length = BinaryPrimitives.ReadInt32LittleEndian(header); var data = new byte[length];
    await stream.ReadFrameExactlyAsync(data, CancellationToken.None); return JsonDocument.Parse(data);
}
internal static class GdiCapture
{
    internal sealed record Frame(byte[] Data, int Width, int Height);
    internal static readonly byte[] Image = CreateImage();
    private static byte[] CreateImage() { var bytes = new byte[2 * 1024 * 1024]; new Random(42).NextBytes(bytes); bytes[0] = 255; bytes[1] = 216; bytes[^2] = 255; bytes[^1] = 217; return bytes; }
    public static Frame Capture(int quality) => quality == 42 ? new Frame(Image, 2, 3) : throw new Exception("画质错误");
}
