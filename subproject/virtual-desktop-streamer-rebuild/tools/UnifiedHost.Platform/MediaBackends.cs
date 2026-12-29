using System.Buffers.Binary;
using System.Diagnostics;
using System.Globalization;
using System.Threading.Channels;
using VirtualDesktop.Server.Config;
using VirtualDesktop.Server.Platform;
using VirtualDesktopClient.Media;

namespace Aasc.VirtualDesktop.Host;

public sealed record PlatformOptions(string Ffmpeg = "", string Encoder = "auto", int Width = 1920,
    int Height = 1080, int Fps = 60, int Kbps = 20000, int Monitor = 0, bool Clipboard = false, bool Measure = false)
{
    // 仅通知同进程的可选窗口适配器。原协议切屏和办公使用同一组显示器坐标。
    internal Action<DisplayDescriptor>? SelectedDisplay { get; init; }

    public void Validate()
    {
        if (Width is < 320 or > 7680 || Height is < 180 or > 4320 || Monitor is < 0 or > 63 ||
            Fps is < 5 or > 60 || Kbps is < 256 or > 100000 ||
            Encoder is not ("auto" or "h264_vaapi" or "h264_nvenc" or "h264_qsv" or "h264_amf" or "libx264" or "libopenh264"))
            throw new ArgumentException("invalid_capture_parameters");
        if (Ffmpeg != "" && (!Path.IsPathFullyQualified(Ffmpeg) || !File.Exists(Ffmpeg)))
            throw new FileNotFoundException("ffmpeg_missing");
    }
}

/// <summary>每个设备只允许一个活动采集任务。切屏、强制 IDR 和断开均等待旧任务退出。</summary>
public abstract class CaptureLifetime : IAsyncDisposable
{
    private readonly object sync = new();
    private CancellationTokenSource? stop;
    private Task? running;
    private bool disposed;

    protected Task Run(Func<CancellationToken, Task> capture, CancellationToken cancel)
    {
        lock (sync)
        {
            ObjectDisposedException.ThrowIf(disposed, this);
            if (running is { IsCompleted: false }) throw new InvalidOperationException("capture_already_active");
            stop?.Dispose();
            stop = CancellationTokenSource.CreateLinkedTokenSource(cancel);
            CancellationToken token = stop.Token;
            return running = Task.Run(async () =>
            {
                try { await capture(token).ConfigureAwait(false); }
                catch (Exception ex) when (token.IsCancellationRequested &&
                    ex is IOException or ObjectDisposedException or OperationCanceledException or InvalidOperationException) { }
            }, CancellationToken.None);
        }
    }

    public async Task StopCaptureAsync(CancellationToken cancel)
    {
        Task? current;
        lock (sync) { stop?.Cancel(); current = running; }
        if (current != null) await current.WaitAsync(cancel).ConfigureAwait(false);
    }

    public async ValueTask DisposeAsync()
    {
        lock (sync) { if (disposed) return; disposed = true; }
        try { await StopCaptureAsync(CancellationToken.None).ConfigureAwait(false); }
        finally { stop?.Dispose(); }
    }
}

public class PlatformDesktopCaptureBackend : CaptureLifetime, IOriginalDesktopCaptureBackend
{
    private readonly PlatformOptions options;
    private readonly Action<string> report;
    private DesktopProfile profile;
    private string? selected;
    public PlatformDesktopCaptureBackend(PlatformOptions options, Action<string> report)
    {
        options.Validate();
        this.options = options;
        this.report = report;
        profile = new(options.Fps, options.Kbps, true);
        DesktopScreen.Initialize();
    }

    public IReadOnlyList<DisplayDescriptor> EnumerateDisplays() =>
        DesktopScreen.List().Select((screen, index) => new DisplayDescriptor(
            index.ToString(CultureInfo.InvariantCulture), $"屏幕 {index + 1}",
            screen.Width, screen.Height, options.Fps, screen.Primary, screen.Left, screen.Top)).ToArray();

    public void Configure(DesktopProfile value) => profile = value;

    public Task StartCaptureAsync(string displayId, Func<VideoFramePacket, ValueTask> deliver, CancellationToken cancel)
    {
        DesktopScreen[] screens = DesktopScreen.List();
        if (!int.TryParse(displayId, CultureInfo.InvariantCulture, out int index) || (uint)index >= screens.Length)
            throw new InvalidOperationException("monitor_removed");
        return Run(token => CaptureAsync(screens[index], profile, deliver, token), cancel);
    }

    private async Task CaptureAsync(DesktopScreen screen, DesktopProfile quality,
        Func<VideoFramePacket, ValueTask> deliver, CancellationToken token)
    {
        DesktopOptions capture = new()
        {
            Ffmpeg = options.Ffmpeg, Encoder = selected ?? options.Encoder,
            SourceTimestamps = true, Fps = quality.FramesPerSecond, KeyFrameInterval = Math.Max(1, quality.FramesPerSecond / 5),
            BitrateKbps = quality.BitrateKbps, MaxWidth = options.Width
        };
        FragmentedMp4Reader reader = new();
        Queue<EncodedVideoSample> samples = new();
        reader.SampleReady += samples.Enqueue;
        async Task Receive(string encoder, byte[] box, bool frame)
        {
            reader.Feed(box);
            while (samples.TryDequeue(out EncodedVideoSample? sample))
            {
                if (selected != encoder)
                {
                    selected = encoder;
                    report($"encoder={encoder} source={screen.Width}x{screen.Height} offset={screen.Left},{screen.Top}");
                }
                // 原协议从 AVC 参数集开始解码。拆包器已在每一个 IDR 前附加 SPS/PPS。
                byte[] data = FormatNals(sample.Data, quality.UseAnnexB);
                long timestamp = (long)(Stopwatch.GetTimestamp() * (1_000_000d / Stopwatch.Frequency));
                await deliver(new VideoFramePacket(timestamp, sample.Width, sample.Height, data,
                    quality.UseAnnexB, sample.KeyFrame)).ConfigureAwait(false);
            }
        }
        try { await DesktopCapture.VideoAsync(capture, screen, options.Height, Receive, token).ConfigureAwait(false); }
        catch (Exception error) when (!token.IsCancellationRequested && samples.Count == 0 && reader.SampleCount == 0 &&
            capture.Encoder == "auto" && OperatingSystem.IsWindows() && error is IOException or InvalidDataException)
        {
            // 便携 Windows FFmpeg 有时只提供 OpenH264。在所有硬件和 x264 均无首帧时才回退。
            await DesktopCapture.VideoAsync(capture with { Encoder = "libopenh264" }, screen, options.Height, Receive, token).ConfigureAwait(false);
        }
    }

    // FragmentedMp4Reader 统一产出四字节起始码。按原协议移除多余 0 或改写成 AVCC 长度，
    // 这样多 slice 的帧也不会受厂商转换缓冲区只多留 16 字节的限制。
    internal static byte[] FormatNals(byte[] bytes, bool annex)
    {
        ReadOnlySpan<byte> marker = [0, 0, 0, 1];
        if (!bytes.AsSpan().StartsWith(marker)) throw new InvalidDataException("invalid_annex_b");
        int read = 0, write = 0;
        while (read < bytes.Length)
        {
            int start = read + 4;
            int next = bytes.AsSpan(start).IndexOf(marker);
            int length = next < 0 ? bytes.Length - start : next;
            if (length <= 0) throw new InvalidDataException("empty_nal");
            if (annex)
            {
                bytes[write++] = 0;
                bytes[write++] = 0;
                bytes[write++] = 1;
                bytes.AsSpan(start, length).CopyTo(bytes.AsSpan(write));
                write += length;
            }
            else
            {
                BinaryPrimitives.WriteInt32BigEndian(bytes.AsSpan(read), length);
                write += length + 4;
            }
            read = start + length;
        }
        return write == bytes.Length ? bytes : bytes[..write];
    }
}

public sealed class LinuxX11DesktopCaptureBackend(PlatformOptions options, Action<string> report)
    : PlatformDesktopCaptureBackend(options, report);
public sealed class WindowsDesktopCaptureBackend(PlatformOptions options, Action<string> report)
    : PlatformDesktopCaptureBackend(options, report);

/// <summary>PCM 采集与网络发送解耦。静音或设备暂时丢失时仍按 10ms 节拍发送，避免反复创建客户端播放器。</summary>
public class PlatformAudioCaptureBackend(Action<string> report) : CaptureLifetime, IAudioCaptureBackend
{
    public AudioCaptureFormat Format => new(48000, 2, 16);
    private const int Packet = 1920;
    private static readonly byte[] Silence = new byte[Packet];

    public Task StartCaptureAsync(Func<ReadOnlyMemory<byte>, ValueTask> deliver, CancellationToken cancel) =>
        Run(token => PumpAsync(deliver, token), cancel);

    private async Task PumpAsync(Func<ReadOnlyMemory<byte>, ValueTask> deliver, CancellationToken token)
    {
        Channel<byte[]> queue = Channel.CreateBounded<byte[]>(new BoundedChannelOptions(8)
            { SingleReader = true, SingleWriter = true, FullMode = BoundedChannelFullMode.DropOldest });
        using CancellationTokenSource source = CancellationTokenSource.CreateLinkedTokenSource(token);
        Task reader = ReadEndpointAsync(queue.Writer, source.Token);
        try
        {
            // PeriodicTimer 会合并迟到的节拍。以绝对时间核算 480 样本块，避免高负载时 PCM 永久慢于声卡。
            long origin = Stopwatch.GetTimestamp(), written = 0;
            using PeriodicTimer ticker = new(TimeSpan.FromMilliseconds(10));
            do
            {
                if (reader.IsCompleted) await reader.ConfigureAwait(false);
                long due = Stopwatch.GetElapsedTime(origin).Ticks / (TimeSpan.TicksPerMillisecond * 10) + 3;
                written = Math.Max(written, due - 8);
                while (written < due)
                {
                    token.ThrowIfCancellationRequested();
                    await deliver(queue.Reader.TryRead(out byte[]? block) ? block : Silence).ConfigureAwait(false);
                    written++;
                }
            } while (await ticker.WaitForNextTickAsync(token).ConfigureAwait(false));
        }
        finally
        {
            source.Cancel();
            try { await reader.ConfigureAwait(false); }
            catch (OperationCanceledException) when (source.IsCancellationRequested) { }
        }
    }

    private async Task ReadEndpointAsync(ChannelWriter<byte[]> writer, CancellationToken token)
    {
        string? last = null;
        while (!token.IsCancellationRequested)
        {
            string? endpoint = await DesktopAudio.EndpointAsync(token).ConfigureAwait(false);
            string current = endpoint ?? "silence";
            if (current != last) { report($"audio endpoint={current} format=48000/2/s16le"); last = current; }
            if (endpoint != null)
            {
                byte[] pending = new byte[Packet];
                int used = 0;
                Task Write(byte[] pcm)
                {
                    for (int offset = 0; offset < pcm.Length;)
                    {
                        int take = Math.Min(Packet - used, pcm.Length - offset);
                        pcm.AsSpan(offset, take).CopyTo(pending.AsSpan(used));
                        offset += take;
                        used += take;
                        if (used < Packet) continue;
                        writer.TryWrite(pending);
                        pending = new byte[Packet];
                        used = 0;
                    }
                    return Task.CompletedTask;
                }
                try { await DesktopAudio.RunAsync(endpoint, Write, token).ConfigureAwait(false); }
                catch (Exception) when (token.IsCancellationRequested) { return; }
                catch (Exception ex) when (ex is IOException or InvalidOperationException or System.Runtime.InteropServices.COMException or System.ComponentModel.Win32Exception)
                {
                    report($"audio fallback=silence reason={ex.GetType().Name}");
                    last = null;
                }
            }
            await Task.Delay(2000, token).ConfigureAwait(false);
        }
    }
}

public sealed class LinuxAudioCaptureBackend(Action<string> report) : PlatformAudioCaptureBackend(report);
public sealed class WindowsAudioCaptureBackend(Action<string> report) : PlatformAudioCaptureBackend(report);
