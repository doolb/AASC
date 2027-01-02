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
    private readonly object keyFrameLock = new();
    private Stream? activeNativeStdin;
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

    public void RequestKeyFrame()
    {
        lock (keyFrameLock)
        {
            if (activeNativeStdin == null) return;
            try
            {
                activeNativeStdin.WriteByte((byte)'K');
                activeNativeStdin.Flush();
            }
            catch (Exception) { }
        }
    }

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
            SourceTimestamps = true, Fps = quality.FramesPerSecond,
            // 300ms 短 GOP 仍在原协议 350ms 关键帧刷新窗口内，较 200ms 减少约 33% 大体积 IDR 帧开销。
            KeyFrameInterval = Math.Max(1, quality.FramesPerSecond * 3 / 10),
            BitrateKbps = quality.BitrateKbps, MaxWidth = options.Width
        };
        if (OperatingSystem.IsLinux() && (capture.Encoder is "auto" or "h264_vaapi" or "h264_vaapi_dri3") &&
            FindVaapiCaptureBinary() is { } nativeCapture)
        {
            if (await TryCaptureVaapiNativeAsync(nativeCapture, capture, screen, options.Height, quality, deliver, token).ConfigureAwait(false))
                return;
        }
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
                ReadOnlyMemory<byte> data = FormatNalsSlice(sample.Data, quality.UseAnnexB);
                long timestamp = (long)(Stopwatch.GetTimestamp() * (1_000_000d / Stopwatch.Frequency));
                await deliver(new VideoFramePacket(timestamp, sample.Width, sample.Height, data,
                    quality.UseAnnexB, sample.KeyFrame)).ConfigureAwait(false);
            }
        }
        string fallbackEncoder = capture.Encoder == "h264_vaapi_dri3" ? "auto" : capture.Encoder;
        try { await DesktopCapture.VideoAsync(capture with { Encoder = fallbackEncoder }, screen, options.Height, Receive, token).ConfigureAwait(false); }
        catch (Exception error) when (!token.IsCancellationRequested && samples.Count == 0 && reader.SampleCount == 0 &&
            fallbackEncoder == "auto" && OperatingSystem.IsWindows() && error is IOException or InvalidDataException)
        {
            // 便携 Windows FFmpeg 有时只提供 OpenH264。在所有硬件和 x264 均无首帧时才回退。
            await DesktopCapture.VideoAsync(capture with { Encoder = "libopenh264" }, screen, options.Height, Receive, token).ConfigureAwait(false);
        }
    }

    private static string? FindVaapiCaptureBinary()
    {
        if (!File.Exists("/dev/dri/renderD128")) return null;
        string path = Path.Combine(AppContext.BaseDirectory, "vd-vaapi-capture");
        return File.Exists(path) ? path : null;
    }

    /// <summary>
    /// 零拷贝 Linux DRI3 + VAAPI 原生采集编码路径：绕过 CPU hwupload 与 fMP4 封装/解封装。
    /// 在独立 LongRunning 阻塞线程上同步读取管道并直发，消除 60 fps 下的异步线程池切换与每帧 CancelAfter 定时器开销；
    /// 若在首帧前失败（如驱动不支持），返回 false 由调用方平滑回退 FFmpeg。
    /// </summary>
    private Task<bool> TryCaptureVaapiNativeAsync(string binary, DesktopOptions capture, DesktopScreen screen,
        int maxHeight, DesktopProfile quality, Func<VideoFramePacket, ValueTask> deliver, CancellationToken token) =>
        Task.Factory.StartNew(() =>
        {
            (int outW, int outH) = DesktopCapture.Scale(screen, capture.MaxWidth, maxHeight);
            // 原生 VAAPI 路径支持 stdin 'K' 即时按需 IDR，采用 2 秒长 GOP + VBR 避免静止时每秒硬刷大体积 IDR。
            int nativeGop = Math.Max(capture.Fps * 2, 60);
            string[] args = [
                screen.Left.ToString(CultureInfo.InvariantCulture),
                screen.Top.ToString(CultureInfo.InvariantCulture),
                screen.Width.ToString(CultureInfo.InvariantCulture),
                screen.Height.ToString(CultureInfo.InvariantCulture),
                outW.ToString(CultureInfo.InvariantCulture),
                outH.ToString(CultureInfo.InvariantCulture),
                capture.Fps.ToString(CultureInfo.InvariantCulture),
                capture.BitrateKbps.ToString(CultureInfo.InvariantCulture),
                nativeGop.ToString(CultureInfo.InvariantCulture),
                "/dev/dri/renderD128"
            ];
            bool delivered = false;
            int deliveredFlag = 0;
            int timedOut = 0;
            long lastActivity = Stopwatch.GetTimestamp();
            using Process proc = LocalProcess.Start(binary, args, input: true);
            lock (keyFrameLock) activeNativeStdin = proc.StandardInput.BaseStream;
            using CancellationTokenRegistration kill = token.Register(() => LocalProcess.Kill(proc));
            // 使用 1Hz 轻量看门狗替代每帧两次 CancelAfter（120次/秒），防卡死的同时消除定时器队列开销。
            using Timer watchdog = new(_ =>
            {
                long limitMs = Volatile.Read(ref deliveredFlag) != 0 ? 12000 : 3500;
                if (Stopwatch.GetElapsedTime(Volatile.Read(ref lastActivity)).TotalMilliseconds > limitMs)
                {
                    Volatile.Write(ref timedOut, 1);
                    LocalProcess.Kill(proc);
                }
            }, null, 1000, 1000);
            try
            {
                Stream stream = proc.StandardOutput.BaseStream;
                byte[] streamHeader = new byte[12];
                stream.ReadExactly(streamHeader);
                Volatile.Write(ref lastActivity, Stopwatch.GetTimestamp());
                if (!streamHeader.AsSpan(0, 8).SequenceEqual("VDVA1\0\0\0"u8))
                    throw new InvalidDataException("invalid_vaapi_stream_header");
                int width = BinaryPrimitives.ReadUInt16LittleEndian(streamHeader.AsSpan(8, 2));
                int height = BinaryPrimitives.ReadUInt16LittleEndian(streamHeader.AsSpan(10, 2));
                byte[] frameHeader = new byte[5];
                // 复用单块按需扩容的帧缓冲（deliver 同步完成网络发送后再读下一帧），消除 60 fps 下每秒 60 次大数组分配。
                byte[] payload = GC.AllocateUninitializedArray<byte>(256 * 1024);
                while (!token.IsCancellationRequested)
                {
                    stream.ReadExactly(frameHeader);
                    int length = BinaryPrimitives.ReadInt32LittleEndian(frameHeader.AsSpan(0, 4));
                    byte flags = frameHeader[4];
                    bool keyFrame = (flags & 1) != 0;
                    bool single4ByteNal = (flags & 2) != 0;
                    if (length is < 5 or > 8 * 1024 * 1024) throw new InvalidDataException("invalid_vaapi_frame");
                    if (payload.Length < length) payload = GC.AllocateUninitializedArray<byte>(Math.Max(length, payload.Length * 2));
                    stream.ReadExactly(payload.AsSpan(0, length));
                    Volatile.Write(ref lastActivity, Stopwatch.GetTimestamp());
                    token.ThrowIfCancellationRequested();
                    if (!delivered)
                    {
                        delivered = true;
                        Volatile.Write(ref deliveredFlag, 1);
                        if (selected != "h264_vaapi_dri3")
                        {
                            selected = "h264_vaapi_dri3";
                            report($"encoder=h264_vaapi_dri3 source={screen.Width}x{screen.Height} out={width}x{height} offset={screen.Left},{screen.Top}");
                        }
                    }
                    ReadOnlyMemory<byte> formatted = single4ByteNal
                        ? FormatSingle4ByteNalFast(payload, length, quality.UseAnnexB)
                        : FormatNalsSlice(payload, length, quality.UseAnnexB);
                    long timestamp = (long)(Stopwatch.GetTimestamp() * (1_000_000d / Stopwatch.Frequency));
                    ValueTask sent = deliver(new VideoFramePacket(timestamp, width, height, formatted,
                        quality.UseAnnexB, keyFrame));
                    if (!sent.IsCompleted) sent.AsTask().GetAwaiter().GetResult();
                    else sent.GetAwaiter().GetResult();
                }
                return delivered;
            }
            catch (Exception error) when (!delivered && !token.IsCancellationRequested &&
                error is IOException or InvalidDataException or OperationCanceledException or System.ComponentModel.Win32Exception)
            {
                return false;
            }
            catch (Exception error) when (token.IsCancellationRequested &&
                error is IOException or EndOfStreamException or ObjectDisposedException or OperationCanceledException)
            {
                return delivered;
            }
            finally
            {
                lock (keyFrameLock)
                {
                    if (ReferenceEquals(activeNativeStdin, proc.StandardInput.BaseStream))
                        activeNativeStdin = null;
                }
                watchdog.Change(Timeout.Infinite, Timeout.Infinite);
                LocalProcess.Kill(proc);
                try { proc.WaitForExit(2000); } catch (Exception) { }
                if (Volatile.Read(ref timedOut) != 0 && delivered && !token.IsCancellationRequested)
                    report("vaapi_capture_watchdog_timeout");
            }
        }, CancellationToken.None, TaskCreationOptions.LongRunning, TaskScheduler.Default);

    /// <summary>
    /// 已知为 4 字节起始码单 NAL（非关键帧单 slice 且无 AUD）时的 O(1) 原地格式化快路径，
    /// 跳过 2.5 MB/s 的整帧 [0,0,1] 字节扫描；若校验不符则安全回退通用解析。
    /// </summary>
    internal static ReadOnlyMemory<byte> FormatSingle4ByteNalFast(byte[] bytes, int count, bool annex)
    {
        if (count > 4 && bytes[0] == 0 && bytes[1] == 0 && bytes[2] == 0 && bytes[3] == 1)
        {
            if (annex)
            {
                bytes[1] = 0; bytes[2] = 0; bytes[3] = 1;
                return bytes.AsMemory(1, count - 1);
            }
            BinaryPrimitives.WriteInt32BigEndian(bytes.AsSpan(0, 4), count - 4);
            return bytes.AsMemory(0, count);
        }
        return FormatNalsSlice(bytes, count, annex);
    }

    // 原协议 H.264 帧格式化：保留数组返回重载供测试使用，热路径直接返回零拷贝 ReadOnlyMemory 切片。
    internal static byte[] FormatNals(byte[] bytes, bool annex)
    {
        ReadOnlyMemory<byte> slice = FormatNalsSlice(bytes, annex);
        if (System.Runtime.InteropServices.MemoryMarshal.TryGetArray(slice, out ArraySegment<byte> seg) &&
            seg.Array != null && seg.Offset == 0 && seg.Count == seg.Array.Length)
            return seg.Array;
        return slice.ToArray();
    }

    private static int FindStartCode(ReadOnlySpan<byte> span, out int prefixLength)
    {
        ReadOnlySpan<byte> marker3 = [0, 0, 1];
        int idx = span.IndexOf(marker3);
        if (idx < 0) { prefixLength = 0; return -1; }
        if (idx > 0 && span[idx - 1] == 0)
        {
            prefixLength = 4;
            return idx - 1;
        }
        prefixLength = 3;
        return idx;
    }

    internal static ReadOnlyMemory<byte> FormatNalsSlice(byte[] bytes, bool annex) =>
        FormatNalsSlice(bytes, bytes.Length, annex);

    internal static ReadOnlyMemory<byte> FormatNalsSlice(byte[] bytes, int count, bool annex)
    {
        ReadOnlySpan<byte> marker4 = [0, 0, 0, 1];
        ReadOnlySpan<byte> marker3 = [0, 0, 1];
        ReadOnlySpan<byte> span = bytes.AsSpan(0, count);
        int firstPrefix = span.StartsWith(marker4) ? 4 : span.StartsWith(marker3) ? 3 : 0;
        if (firstPrefix == 0) throw new InvalidDataException("invalid_annex_b");

        // 最常见热路径：单 NAL 帧（绝大多数 P 帧）。4 字节起始码原地改写偏移 1 零拷贝返回，3 字节直接返回。
        int firstNext = FindStartCode(span[firstPrefix..], out int nextPrefix);
        if (firstNext < 0)
        {
            int nalLen = count - firstPrefix;
            if (nalLen <= 0) throw new InvalidDataException("empty_nal");
            if (annex)
            {
                if (firstPrefix == 3) return bytes.AsMemory(0, count);
                bytes[1] = 0; bytes[2] = 0; bytes[3] = 1;
                return bytes.AsMemory(1, count - 1);
            }
            if (firstPrefix == 4)
            {
                BinaryPrimitives.WriteInt32BigEndian(bytes.AsSpan(0, 4), nalLen);
                return bytes.AsMemory(0, count);
            }
        }

        // 多 NAL 帧（支持混用 4 字节与 3 字节 Annex-B 起始码，例如 VAAPI 的 SPS/PPS/SEI/IDR）：
        if (annex)
        {
            int read = 0, write = 0, prefix = firstPrefix;
            while (read < count)
            {
                int start = read + prefix;
                int rel = FindStartCode(bytes.AsSpan(start, count - start), out int nextPfx);
                int length = rel < 0 ? count - start : rel;
                if (length <= 0) throw new InvalidDataException("empty_nal");
                bytes[write++] = 0;
                bytes[write++] = 0;
                bytes[write++] = 1;
                if (write != start) bytes.AsSpan(start, length).CopyTo(bytes.AsSpan(write));
                write += length;
                read = start + length;
                prefix = nextPfx;
            }
            return bytes.AsMemory(0, write);
        }

        // AVCC 路径：若全部为 4 字节起始码则原地改写零拷贝；若含 3 字节起始码则安全输出新缓冲。
        bool allFour = firstPrefix == 4;
        if (allFour)
        {
            int probe = firstPrefix;
            while (probe < count)
            {
                int rel = FindStartCode(bytes.AsSpan(probe, count - probe), out int pfx);
                if (rel < 0) break;
                if (pfx != 4) { allFour = false; break; }
                probe += rel + pfx;
            }
        }
        if (allFour)
        {
            int read = 0;
            while (read < count)
            {
                int start = read + 4;
                int rel = FindStartCode(bytes.AsSpan(start, count - start), out _);
                int length = rel < 0 ? count - start : rel;
                if (length <= 0) throw new InvalidDataException("empty_nal");
                BinaryPrimitives.WriteInt32BigEndian(bytes.AsSpan(read, 4), length);
                read = start + length;
            }
            return bytes.AsMemory(0, count);
        }
        using MemoryStream avcc = new(count + 16);
        Span<byte> lenBuf = stackalloc byte[4];
        int pos = 0, curPfx = firstPrefix;
        while (pos < count)
        {
            int start = pos + curPfx;
            int rel = FindStartCode(bytes.AsSpan(start, count - start), out int nextPfx);
            int length = rel < 0 ? count - start : rel;
            if (length <= 0) throw new InvalidDataException("empty_nal");
            BinaryPrimitives.WriteInt32BigEndian(lenBuf, length);
            avcc.Write(lenBuf);
            avcc.Write(bytes, start, length);
            pos = start + length;
            curPfx = nextPfx;
        }
        return avcc.ToArray();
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
        Run(token => OperatingSystem.IsLinux() ? PumpLinuxBlockingAsync(deliver, token) : PumpAsync(deliver, token), cancel);

    /// <summary>
    /// Linux 专用独立阻塞音频线程：直接通过 poll() + 同步读消费 parec 20ms PCM 并拆分为标准 1920 字节包直发，
    /// 彻底消除 PeriodicTimer(10ms) + Channel 的 150 次/秒线程池唤醒与自旋开销；
    /// 当音频设备不可用或 PulseAudio sink 挂起超时时自动按节拍补发静音包，保持客户端播放器连续不中断。
    /// </summary>
    private Task PumpLinuxBlockingAsync(Func<ReadOnlyMemory<byte>, ValueTask> deliver, CancellationToken token) =>
        Task.Factory.StartNew(() =>
        {
            static void SendSync(Func<ReadOnlyMemory<byte>, ValueTask> sink, ReadOnlyMemory<byte> block)
            {
                ValueTask vt = sink(block);
                if (!vt.IsCompleted) vt.AsTask().GetAwaiter().GetResult();
                else vt.GetAwaiter().GetResult();
            }

            void EmitSilenceFor(int totalMs)
            {
                long start = Stopwatch.GetTimestamp();
                long emitted = 0;
                while (!token.IsCancellationRequested)
                {
                    double elapsedMs = Stopwatch.GetElapsedTime(start).TotalMilliseconds;
                    if (elapsedMs >= totalMs) break;
                    long due = (long)(elapsedMs / 10.0) + 2;
                    emitted = Math.Max(emitted, due - 6);
                    while (emitted < due && !token.IsCancellationRequested)
                    {
                        SendSync(deliver, Silence);
                        emitted++;
                    }
                    int sleepMs = Math.Min(20, Math.Max(1, totalMs - (int)elapsedMs));
                    if (!token.IsCancellationRequested) Thread.Sleep(sleepMs);
                }
            }

            string? last = null;
            byte[] buffer = new byte[Packet * 2];
            while (!token.IsCancellationRequested)
            {
                string? endpoint;
                try { endpoint = DesktopAudio.EndpointAsync(token).GetAwaiter().GetResult(); }
                catch (OperationCanceledException) when (token.IsCancellationRequested) { return; }
                string current = endpoint ?? "silence";
                if (current != last) { report($"audio endpoint={current} format=48000/2/s16le"); last = current; }
                if (endpoint == null)
                {
                    EmitSilenceFor(2000);
                    continue;
                }

                try
                {
                    using Process proc = DesktopAudio.StartLinuxProcess(endpoint);
                    using CancellationTokenRegistration kill = token.Register(() => LocalProcess.Kill(proc));
                    try
                    {
                        Stream stream = proc.StandardOutput.BaseStream;
                        System.Runtime.InteropServices.SafeHandle? handle = stream switch
                        {
                            System.IO.Pipes.PipeStream pipe => pipe.SafePipeHandle,
                            FileStream file => file.SafeFileHandle,
                            _ => null
                        };
                        int used = 0;
                        // 初始预缓冲 30ms 静音，与原 PumpAsync 保持一致的起播冗余。
                        for (int i = 0; i < 3 && !token.IsCancellationRequested; i++) SendSync(deliver, Silence);
                        long idleStart = 0;
                        long idleEmitted = 0;
                        while (!token.IsCancellationRequested)
                        {
                            // parec 按 ~20ms 周期输出；正常采集期使用 60ms 等待避免边界误判超时多发静音，进入挂起静音态后改用 20ms 节拍补发。
                            int pollMs = idleStart == 0 ? 60 : 20;
                            if (handle != null && !DesktopAudio.WaitReadableLinux(handle, pollMs, token))
                            {
                                if (token.IsCancellationRequested) break;
                                // sink 挂起或短时无输出时按 10ms 节拍补发静音，避免客户端断音重建。
                                if (idleStart == 0) { idleStart = Stopwatch.GetTimestamp(); idleEmitted = 0; }
                                long due = Stopwatch.GetElapsedTime(idleStart).Ticks / (TimeSpan.TicksPerMillisecond * 10) + 1;
                                idleEmitted = Math.Max(idleEmitted, due - 6);
                                while (idleEmitted < due && !token.IsCancellationRequested)
                                {
                                    SendSync(deliver, Silence);
                                    idleEmitted++;
                                }
                                continue;
                            }
                            int read = stream.Read(buffer, used, buffer.Length - used);
                            if (read <= 0) break;
                            idleStart = 0;
                            used += read;
                            int offset = 0;
                            while (used - offset >= Packet)
                            {
                                SendSync(deliver, buffer.AsMemory(offset, Packet));
                                offset += Packet;
                            }
                            if (offset > 0)
                            {
                                int remain = used - offset;
                                if (remain > 0) Buffer.BlockCopy(buffer, offset, buffer, 0, remain);
                                used = remain;
                            }
                        }
                    }
                    finally
                    {
                        LocalProcess.Kill(proc);
                        try { proc.WaitForExit(1500); } catch (Exception) { }
                    }
                }
                catch (Exception) when (token.IsCancellationRequested) { return; }
                catch (Exception ex) when (ex is IOException or InvalidOperationException or System.ComponentModel.Win32Exception)
                {
                    report($"audio fallback=silence reason={ex.GetType().Name}");
                    last = null;
                }
                if (!token.IsCancellationRequested) EmitSilenceFor(2000);
            }
        }, CancellationToken.None, TaskCreationOptions.LongRunning, TaskScheduler.Default);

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
                // 复用 16 槽环形 PCM 缓冲（大于有界通道容量 8），消除音频采集线程每秒 100 次数组分配。
                byte[][] ring = new byte[16][];
                for (int i = 0; i < ring.Length; i++) ring[i] = new byte[Packet];
                int slot = 0, used = 0;
                Task Write(byte[] pcm)
                {
                    for (int offset = 0; offset < pcm.Length;)
                    {
                        byte[] target = ring[slot];
                        int take = Math.Min(Packet - used, pcm.Length - offset);
                        pcm.AsSpan(offset, take).CopyTo(target.AsSpan(used));
                        offset += take;
                        used += take;
                        if (used < Packet) continue;
                        writer.TryWrite(target);
                        slot = (slot + 1) & 15;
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
