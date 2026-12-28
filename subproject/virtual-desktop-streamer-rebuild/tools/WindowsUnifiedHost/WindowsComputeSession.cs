using System.Diagnostics;
using Vortice;
using Vortice.Direct3D;
using Vortice.Direct3D11;
using Vortice.DXGI;
using static Vortice.Direct3D11.D3D11;

namespace Aasc.WindowsUnifiedHost;

/// <summary>
/// 优先使用插件的 DXGI 直接采集。部分驱动虽能创建 DuplicateOutput，却不交付第一帧。
/// 此时只替换桌面像素来源，仍使用同一 GPU 插件的共享纹理编码接口。
/// </summary>
internal sealed class WindowsComputeSession : IDesktopVideoSession
{
    private readonly Action<string> log;
    private readonly DesktopVideoConfiguration profile;
    private readonly DisplayDescriptor display;
    private readonly Stopwatch first = Stopwatch.StartNew();
    private IDesktopVideoSession? direct;
    private GdiSharedTexture? shared;
    private bool presented;
    private bool closed;

    public WindowsComputeSession(PlatformOptions options, DesktopVideoConfiguration profile, Action<string> log)
    {
        this.log = log;
        this.profile = profile;
        WindowsDesktopCaptureBackend source = new(options, log);
        try { display = source.EnumerateDisplays()[options.Monitor]; }
        finally { source.DisposeAsync().GetAwaiter().GetResult(); }
        if (display.IsPrimary) direct = HostVideoEncoders.OpenDesktop(profile);
    }

    public DesktopVideoFrame? ReadFrame()
    {
        ObjectDisposedException.ThrowIf(closed, this);
        if (direct != null)
        {
            DesktopVideoFrame? frame = direct.ReadFrame();
            if (frame != null)
            {
                if (!presented) log($"encoder=d3d12-compute capture=dxgi size={frame.Width}x{frame.Height}");
                presented = true;
                return frame;
            }
            if (presented || first.ElapsedMilliseconds < 1500) return null;
            direct.Dispose();
            direct = null;
            log("compute dxgi first frame timeout, using GDI with D3D11 shared texture");
        }
        shared ??= new(display, profile, log);
        DesktopVideoFrame result = shared.ReadFrame();
        if (!presented) log($"encoder=d3d12-compute capture=gdi-shared size={result.Width}x{result.Height} encodeMs={result.EncodeMilliseconds:F1}");
        presented = true;
        return result;
    }

    public void Configure(int targetBitrate, bool forceKeyFrame)
    {
        ObjectDisposedException.ThrowIf(closed, this);
        direct?.Configure(targetBitrate, forceKeyFrame);
        profile.TargetBitrate = targetBitrate;
    }

    public void Dispose()
    {
        if (closed) return;
        closed = true;
        try { direct?.Dispose(); }
        finally { shared?.Dispose(); }
    }
}

/// <summary>共享同一适配器的 BGRA 纹理。每次上传后释放互斥键 0，插件完成该帧前纹理保持有效。</summary>
internal sealed class GdiSharedTexture : IDisposable
{
    private readonly Action<string> log;
    private readonly int width, height;
    private readonly GdiDesktopBuffer pixels;
    private long samples, captureTicks, uploadTicks, encodeTicks;
    private readonly DesktopVideoConfiguration profile;
    private readonly Stopwatch clock = Stopwatch.StartNew();
    private readonly ID3D11Device device;
    private readonly ID3D11DeviceContext context;
    private readonly ID3D11Texture2D texture;
    private readonly IDXGIKeyedMutex mutex;
    private readonly IPluginVideoEncoderSession encoder;
    private readonly long handle;
    private long bytes;
    private long measuredAt;
    private double actual;

    internal GdiSharedTexture(DisplayDescriptor screen, DesktopVideoConfiguration profile, Action<string> log)
    {
        this.log = log;
        this.profile = profile;
        int boundX = profile.MaxWidth > 0 ? profile.MaxWidth : 4096;
        int boundY = profile.MaxHeight > 0 ? profile.MaxHeight : 4096;
        if (profile.OrientBounds && (screen.Width > screen.Height) != (boundX > boundY)) (boundX, boundY) = (boundY, boundX);
        double scale = Math.Min(1, Math.Min(Math.Min(boundX / (double)screen.Width, boundY / (double)screen.Height),
            Math.Sqrt(4194304d / screen.Width / screen.Height)));
        width = (int)(screen.Width * scale) & ~1;
        height = (int)(screen.Height * scale) & ~1;
        if (width < 16 || height < 16) throw new ArgumentException("invalid_capture_size");
        try
        {
            pixels = new(screen, width, height);
            D3D11CreateDevice(null, DriverType.Hardware, DeviceCreationFlags.BgraSupport,
                [FeatureLevel.Level_11_1, FeatureLevel.Level_11_0], out device, out _, out context).CheckError();
            using IDXGIDevice dxgi = device.QueryInterface<IDXGIDevice>();
            using IDXGIAdapter adapter = dxgi.GetAdapter();
            Luid luid = adapter.Description.Luid;
            texture = device.CreateTexture2D(new Texture2DDescription
            {
                Width = (uint)width, Height = (uint)height, MipLevels = 1, ArraySize = 1,
                Format = Format.B8G8R8A8_UNorm, SampleDescription = new SampleDescription(1, 0),
                Usage = ResourceUsage.Default, BindFlags = BindFlags.ShaderResource | BindFlags.RenderTarget,
                MiscFlags = ResourceOptionFlags.SharedKeyedMutex
            });
            mutex = texture.QueryInterface<IDXGIKeyedMutex>();
            using IDXGIResource resource = texture.QueryInterface<IDXGIResource>();
            handle = resource.SharedHandle;
            encoder = HostVideoEncoders.Open(new()
            {
                Width = width, Height = height, Qp = profile.Qp,
                AdapterLuid = ((long)luid.HighPart << 32) | (uint)luid.LowPart
            });
        }
        catch { Dispose(); throw; }
    }

    internal DesktopVideoFrame ReadFrame()
    {
        long entered = Stopwatch.GetTimestamp();
        nint source = pixels.Read();
        long captured = Stopwatch.GetTimestamp();
        mutex.AcquireSync(0, 500);
        try { context.UpdateSubresource(texture, 0, null, source, checked((uint)width * 4), 0); }
        finally { mutex.ReleaseSync(0); }
        long uploaded = Stopwatch.GetTimestamp();
        long timestamp = clock.Elapsed.Ticks;
        // 共享纹理入口本身是全帧内编码。D3D12 插件独占读取之后才会返回本帧。
        VideoEncoderPacket packet = encoder.Encode(new() { SharedTextureHandle = handle, Timestamp = timestamp, ForceKeyFrame = true });
        captureTicks += captured - entered;
        uploadTicks += uploaded - captured;
        encodeTicks += Stopwatch.GetTimestamp() - uploaded;
        samples++;
        if (samples == 10 || samples % 120 == 0)
        {
            double unit = 1000d / Stopwatch.Frequency / samples;
            log($"compute samples={samples} captureMs={captureTicks * unit:F2} uploadMs={uploadTicks * unit:F2} encodeMs={encodeTicks * unit:F2}");
        }
        bytes += packet.AnnexB.Length;
        if (timestamp - measuredAt >= TimeSpan.TicksPerSecond)
        {
            actual = bytes * 8d * TimeSpan.TicksPerSecond / (timestamp - measuredAt);
            bytes = 0;
            measuredAt = timestamp;
        }
        return new()
        {
            AnnexB = packet.AnnexB, Timestamp100ns = timestamp, Duration100ns = TimeSpan.TicksPerSecond / profile.FrameRate,
            Width = width, Height = height, KeyFrame = packet.KeyFrame, Generation = 1,
            Qp = profile.Qp, ActualBitrate = actual, BudgetExceeded = profile.TargetBitrate > 0 && actual > profile.TargetBitrate,
            EncodeMilliseconds = packet.EncodeMilliseconds
        };
    }

    public void Dispose()
    {
        try { encoder?.Dispose(); }
        finally { mutex?.Dispose(); texture?.Dispose(); context?.Dispose(); device?.Dispose(); pixels?.Dispose(); }
    }
}
