using System.Text.Json;
using ScreenCapture.NET;

// 独立进程隔离 D3D/WinRT 生命周期，二进制图像仅写标准输出，错误写标准错误。
try
{
    if (args.Length == 1 && args[0] == "probe")
    {
        var captures = new List<string> { "bitblt" };
        if (Probe("dxgi")) captures.Add("dxgi");
        if (Probe("wgc")) captures.Add("wgc");
        var encoders = new List<string> { "cpu" };
        if (NvJpeg.Probe()) encoders.Add("gpu");
        Console.WriteLine(JsonSerializer.Serialize(new { captures, encoders }));
        return 0;
    }
    if (args.Length != 3 || !int.TryParse(args[2], out int quality) || quality is < 1 or > 100)
        throw new ArgumentException("用法: capture方式 编码器 画质");
    string capture = args[0], encoder = args[1];
    if (encoder is not ("cpu" or "gpu")) throw new ArgumentException("未知编码方式");
    var frame = capture == "bitblt" ? GdiPixels.Capture() : Capture(capture);
    byte[] jpeg = encoder == "gpu" ? NvJpeg.Encode(frame.Data, frame.Width, frame.Height, quality)
                                     : CpuJpeg.Encode(frame.Data, frame.Width, frame.Height, quality);
    var output = Console.OpenStandardOutput();
    var header = new byte[12];
    System.Buffers.Binary.BinaryPrimitives.WriteInt32LittleEndian(header, frame.Width);
    System.Buffers.Binary.BinaryPrimitives.WriteInt32LittleEndian(header.AsSpan(4), frame.Height);
    System.Buffers.Binary.BinaryPrimitives.WriteInt32LittleEndian(header.AsSpan(8), jpeg.Length);
    await output.WriteAsync(header); await output.WriteAsync(jpeg); await output.FlushAsync();
    return 0;
}
catch (Exception ex) { Console.Error.WriteLine(ex.Message); return 1; }

static IScreenCaptureService MakeService(string method) => method switch
{
    "dxgi" when DX11ScreenCaptureService.IsSupported() => new DX11ScreenCaptureService(),
    "wgc" when WGCScreenCaptureService.IsSupported() => new WGCScreenCaptureService(),
    _ => throw new PlatformNotSupportedException($"采集方式 {method} 不可用")
};
static bool Probe(string method)
{
    try
    {
        using var service = MakeService(method);
        return service.GetGraphicsCards().Any(card => service.GetDisplays(card).Any());
    }
    catch { return false; }
}
static PixelFrame Capture(string method)
{
    using var service = MakeService(method);
    var displays = service.GetGraphicsCards().SelectMany(service.GetDisplays).ToArray();
    if (displays.Length == 0) throw new InvalidOperationException("没有可采集的显示器");
    var display = displays[0];
    using var screen = service.GetScreenCapture(display);
    var zone = screen.RegisterCaptureZone(new CaptureRegion(0, 0, display.Width, display.Height));
    CaptureResult result;
    var until = DateTime.UtcNow.AddSeconds(5);
    do { result = screen.CaptureScreen(); }
    while (result is CaptureResult.NoChange or CaptureResult.Timeout && DateTime.UtcNow < until);
    if (result != CaptureResult.NewFrame) throw new InvalidOperationException($"{method} 未取得画面：{result} {screen.LastError?.Message}");
    using var frame = zone.AcquireFrame();
    byte[] data = frame.RawBuffer.ToArray();
    if (data.Length != checked(display.Width * display.Height * 4)) throw new InvalidOperationException("采集数据尺寸不匹配");
    return new PixelFrame(data, display.Width, display.Height);
}
internal sealed record PixelFrame(byte[] Data, int Width, int Height);
