using System.Buffers.Binary;
using System.Diagnostics;
using System.Globalization;
using VirtualDesktop.Server.Config;

namespace VirtualDesktop.Server.Platform;

/// <summary>FFmpeg 每帧一个 MP4 片段。视频和截图都从同一显示器采集，客户端直接使用现有解码器。</summary>
internal static class DesktopCapture
{
    internal static (int Width, int Height) Scale(DesktopScreen screen, int maxWidth, int maxHeight)
    {
        double scale = Math.Min(1, Math.Min((double)maxWidth / screen.Width, (double)maxHeight / screen.Height));
        int width = (int)(screen.Width * scale) & ~1, height = (int)(screen.Height * scale) & ~1;
        if (width < 16 || height < 16) throw new InvalidDataException("invalid_screen_size");
        return (width, height);
    }

    internal static string[] Arguments(DesktopOptions options, DesktopScreen screen, int maxHeight, bool snapshot)
    {
        (int width, int height) = Scale(screen, options.MaxWidth, maxHeight);
        string fps = options.Fps.ToString(CultureInfo.InvariantCulture);
        string keyInterval = options.KeyFrameInterval > 0 ? Math.Min(options.KeyFrameInterval, options.Fps).ToString(CultureInfo.InvariantCulture) : fps;
        string bitrate = options.BitrateKbps.ToString(CultureInfo.InvariantCulture) + "k";
        bool vaapi = !snapshot && options.Encoder == "h264_vaapi";
        bool vaapiGpu = vaapi && options.VaapiGpuScale;
        List<string> args = ["-nostdin", "-hide_banner", "-loglevel", "error", "-filter_threads", vaapiGpu ? "1" : "2"];
        if (vaapi) args.AddRange(["-vaapi_device", "/dev/dri/renderD128"]);
        // 采集源的尺寸、时钟和像素格式由设备提供，无需扫描多帧来猜测输入类型。
        args.AddRange(["-probesize", "32", "-analyzeduration", "0",
            "-f", OperatingSystem.IsWindows() ? "gdigrab" : "x11grab", "-framerate", fps,
            "-draw_mouse", "1", "-video_size", $"{screen.Width}x{screen.Height}"]);
        if (OperatingSystem.IsWindows())
            args.AddRange(["-offset_x", screen.Left.ToString(CultureInfo.InvariantCulture), "-offset_y",
                screen.Top.ToString(CultureInfo.InvariantCulture), "-i", "desktop"]);
        else
            args.AddRange(["-i", $"{X11Connection.Display}+{screen.Left},{screen.Top}"]);
        bool sameSize = width == screen.Width && height == screen.Height;
        string filter = vaapiGpu
            ? (sameSize
                ? "format=bgr0,setsar=1,hwupload,scale_vaapi=format=nv12"
                : $"format=bgr0,setsar=1,hwupload,scale_vaapi=w={width}:h={height}:format=nv12")
            : $"scale={width}:{height}:flags=fast_bilinear,setsar=1";
        args.AddRange(["-an", "-vf", vaapi && !vaapiGpu ? filter + ",format=nv12,hwupload" : filter]);
        if (snapshot)
        {
            args.AddRange(["-frames:v", "1", "-c:v", "mjpeg", "-q:v", "4", "-f", "image2pipe", "pipe:1"]);
            return args.ToArray();
        }
        if (options.SourceTimestamps) args.AddRange(["-fps_mode", "passthrough"]);
        args.AddRange(["-c:v", options.Encoder, "-threads", vaapiGpu ? "1" : "4", "-bf", "0", "-g", keyInterval,
            "-b:v", bitrate, "-maxrate", bitrate, "-bufsize", bitrate]);
        if (!vaapi) args.AddRange(["-pix_fmt", "yuv420p"]);
        switch (options.Encoder)
        {
            case "h264_vaapi": args.AddRange(["-compression_level", "7"]); break;
            case "libx264": args.AddRange(["-preset", "ultrafast", "-tune", "zerolatency", "-sc_threshold", "0"]); break;
            case "h264_nvenc": args.AddRange(["-preset", "p2", "-tune", "ull", "-zerolatency", "1"]); break;
            case "h264_qsv": args.AddRange(["-async_depth", "1"]); break;
            case "h264_amf": args.AddRange(["-usage", "ultralowlatency"]); break;
        }
        args.AddRange(["-movflags", "+empty_moov+default_base_moof+frag_every_frame+skip_trailer",
            "-flush_packets", "1", "-f", "mp4", "pipe:1"]);
        return args.ToArray();
    }

    internal static async Task<byte[]> SnapshotAsync(DesktopOptions options, DesktopScreen screen, CancellationToken cancel)
    {
        byte[] image = await LocalProcess.ReadAsync(options.EncoderPath, Arguments(options, screen, 4320, true),
            8 * 1024 * 1024, cancel, 10);
        if (image.Length < 4 || image[0] != 255 || image[1] != 216) throw new IOException("snapshot_unavailable");
        return image;
    }

    internal static IEnumerable<string> Candidates(string configured)
    {
        if (configured != "auto") { yield return configured; yield break; }
        if (OperatingSystem.IsWindows() || File.Exists("/dev/nvidia0")) yield return "h264_nvenc";
        if (OperatingSystem.IsLinux() && File.Exists("/dev/dri/renderD128")) yield return "h264_vaapi";
        if (OperatingSystem.IsWindows() || File.Exists("/dev/dri/renderD128")) yield return "h264_qsv";
        if (OperatingSystem.IsWindows()) yield return "h264_amf";
        yield return "libx264";
    }

    internal static Task VideoAsync(DesktopOptions options, DesktopScreen screen, int maxHeight,
        Func<string, byte[], bool, Task> deliver, CancellationToken cancel) =>
        ChooseAsync(Candidates(options.Encoder).ToArray(), (name, forward) =>
        {
            if (name == "h264_vaapi" && options.VaapiGpuScale)
                return CaptureVaapiWithFallbackAsync(options with { Encoder = name }, screen, maxHeight, forward,
                    options.Encoder == "auto", cancel);
            return CaptureAsync(options with { Encoder = name }, screen, maxHeight, forward,
                options.Encoder == "auto" && name != "libx264", cancel);
        }, deliver, cancel);

    private static async Task CaptureVaapiWithFallbackAsync(DesktopOptions options, DesktopScreen screen, int maxHeight,
        Func<byte[], bool, Task> deliver, bool probing, CancellationToken cancel)
    {
        bool producedFrame = false;
        try
        {
            await CaptureAsync(options with { VaapiGpuScale = true }, screen, maxHeight, (box, frame) =>
            {
                if (frame) producedFrame = true;
                return deliver(box, frame);
            }, true, cancel).ConfigureAwait(false);
        }
        catch (Exception error) when (!producedFrame && !cancel.IsCancellationRequested &&
            error is IOException or InvalidDataException or OperationCanceledException)
        {
            // 若旧 VAAPI 驱动不支持 bgr0 直接上传至 scale_vaapi，自动回退常规 CPU swscale + VAAPI 编码。
            await CaptureAsync(options with { VaapiGpuScale = false }, screen, maxHeight, deliver, probing, cancel).ConfigureAwait(false);
        }
    }

    internal static async Task ChooseAsync(string[] names, Func<string, Func<byte[], bool, Task>, Task> capture,
        Func<string, byte[], bool, Task> deliver, CancellationToken cancel)
    {
        // 编码器能写出 ftyp 不代表能完成硬件初始化。首帧以前收集有限的初始化片段，
        // 第一帧准备好才允许发往播放端。一旦交付，整个会话只能使用选中的这一路。
        foreach (string name in names)
        {
            cancel.ThrowIfCancellationRequested();
            List<byte[]> pending = [];
            int buffered = 0;
            bool sent = false;
            try
            {
                await capture(name, async (box, frame) =>
                {
                    cancel.ThrowIfCancellationRequested();
                    if (!sent && !frame)
                    {
                        buffered = checked(buffered + box.Length);
                        if (pending.Count >= 32 || buffered > 2 * 1024 * 1024) throw new InvalidDataException("video_init_limit");
                        pending.Add(box);
                        return;
                    }
                    sent = true;
                    foreach (byte[] header in pending) await deliver(name, header, false);
                    pending.Clear();
                    await deliver(name, box, frame);
                });
                if (!sent) throw new IOException("video_start_failed");
                return;
            }
            catch (Exception error) when (!sent && !cancel.IsCancellationRequested && name != names[^1] &&
                error is IOException or InvalidDataException or OperationCanceledException or System.ComponentModel.Win32Exception)
            {
                // 仅记录预定义编码器标识，不泄露命令行、路径和 FFmpeg 的错误文本。
                Console.Error.WriteLine($"编码器 {name} 启动失败，正在尝试下一项。");
            }
        }
        throw new IOException("no_video_encoder");
    }

    private static async Task CaptureAsync(DesktopOptions options, DesktopScreen screen, int maxHeight,
        Func<byte[], bool, Task> deliver, bool probing, CancellationToken cancel)
    {
        using Process encoder = LocalProcess.Start(options.EncoderPath, Arguments(options, screen, maxHeight, false));
        using CancellationTokenSource limit = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        using CancellationTokenRegistration timeout = limit.Token.Register(() => LocalProcess.Kill(encoder));
        try
        {
            Stream stream = encoder.StandardOutput.BaseStream;
            byte[] header = new byte[8];
            long probeEnd = Environment.TickCount64 + 4000;
            while (!cancel.IsCancellationRequested)
            {
                // 复用单个 CancellationTokenSource 重设读超时，避免 60 fps 下每秒分配百余个链接令牌与定时器。
                limit.CancelAfter(TimeSpan.FromMilliseconds(probing ? Math.Max(1, probeEnd - Environment.TickCount64) : 12000));
                await stream.ReadExactlyAsync(header, limit.Token);
                int length = BinaryPrimitives.ReadInt32BigEndian(header);
                if (length is < 8 or > 8 * 1024 * 1024) throw new InvalidDataException("invalid_video_box");
                byte[] box = new byte[length];
                header.CopyTo(box, 0);
                await stream.ReadExactlyAsync(box.AsMemory(8), limit.Token);
                limit.CancelAfter(Timeout.InfiniteTimeSpan);
                limit.Token.ThrowIfCancellationRequested();
                bool frame = header.AsSpan(4).SequenceEqual("mdat"u8);
                if (frame) probing = false;
                await deliver(box, frame);
            }
        }
        finally
        {
            LocalProcess.Kill(encoder);
            await encoder.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(3));
        }
    }
}
