using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading.Channels;
using Aasc.Streamer.Plugin.RemoteGamepad;
using VirtualDesktop.Server.Platform;

namespace Aasc.WindowsUnifiedHost;

/// <summary>插件经过 HostMediaHub 的音频订阅、输入所有权和权限检查后才访问平台设备。</summary>
internal sealed class WindowsPluginBackend(PlatformOptions options, string[] accounts, Action<string> log) :
    IHostMediaBackend, IHostInputFeedbackBackend, IHostAccountBackend, IHostClipboardBackend,
    IHostClipboardImageBackend, IHostDesktopVideoServices, IHostPlatformVideoServices, IHostPenBackend
{
    private readonly WindowsInputInjectionBackend input = new(options, log);
    private readonly WindowsAudioCaptureBackend audio = new(log);
    private readonly WindowsPenOutput penOutput = new(() =>
    {
        DesktopScreen[] screens = DesktopScreen.List();
        if (screens.Length == 0) return (0, 0, 0, 0);
        DesktopScreen s = (uint)options.Monitor < screens.Length ? screens[options.Monitor] : screens[0];
        return (s.Left, s.Top, s.Width, s.Height);
    });
    private readonly CancellationTokenSource lifetime = new();
    public event Action? Revoked;
    public IPenOutput? PenOutput => penOutput;

    public HostMediaCapabilities GetCapabilities() => new()
    {
        Audio = true, Input = true, TextInput = true, Gamepad = input.GamepadAvailable,
        Rumble = input.RumbleAvailable, Clipboard = input.ClipboardAvailable, ClipboardImage = input.ClipboardAvailable
    };

    public bool DesktopVideoAvailable => HostVideoEncoders.DesktopAvailable;
    public IDesktopVideoSession OpenDesktopVideo(DesktopVideoConfiguration configuration) =>
        new WindowsComputeSession(options, configuration, log);

    public bool PlatformVideoAvailable => !lifetime.IsCancellationRequested;
    public IDesktopVideoSession OpenPlatformVideo(DesktopVideoConfiguration configuration) =>
        new PlatformVideoSession(options, configuration, log, lifetime.Token);

    public bool AuthenticateAccount(string account) =>
        accounts.Contains(account.Trim(), StringComparer.OrdinalIgnoreCase);

    public void StartAudio(Action<byte[], int, int> publish)
    {
        Task started = audio.StartCaptureAsync(block =>
        {
            publish(block.ToArray(), 0, block.Length);
            return ValueTask.CompletedTask;
        }, lifetime.Token);
        _ = started.ContinueWith(failed =>
        {
            log("plugin audio failed " + failed.Exception!.GetBaseException().GetType().Name);
            Revoked?.Invoke();
        }, CancellationToken.None, TaskContinuationOptions.OnlyOnFaulted, TaskScheduler.Default);
    }

    public void StopAudio() => audio.StopCaptureAsync(CancellationToken.None).GetAwaiter().GetResult();
    public void ReleaseInput() => input.ReleaseAll();

    public void SendInput(HostInputCommand command) => input.Inject(new RemoteRequest
    {
        Kind = command.Kind.ToString(), Code = command.Code, Data = command.Text,
        X = command.X, Y = command.Y, VirtualDesktop = command.VirtualDesktop,
        Buttons = command.Buttons, LeftTrigger = command.LeftTrigger, RightTrigger = command.RightTrigger,
        LeftX = command.LeftX, LeftY = command.LeftY, RightX = command.RightX, RightY = command.RightY
    });

    public HostGamepadFeedback? ReadInputFeedback()
    {
        if (!input.RumbleAvailable) return null;
        int motors = input.Feedback;
        return new() { LeftMotor = (motors & 255) / 255f, RightMotor = (motors >> 8 & 255) / 255f,
            TimestampUtcTicks = DateTime.UtcNow.Ticks };
    }

    [DllImport("user32.dll")] private static extern uint GetClipboardSequenceNumber();

    private HostClipboardSnapshot? Read(bool image)
    {
        if (!input.ClipboardAvailable) return null;
        uint sequence = GetClipboardSequenceNumber();
        byte[] bytes = input.ReadClipboardAsync(image, lifetime.Token).GetAwaiter().GetResult();
        if (bytes.Length == 0 || sequence != GetClipboardSequenceNumber()) return null;
        return image ? new() { Sequence = sequence, Kind = HostClipboardKind.Image, ImagePng = bytes }
            : new() { Sequence = sequence, Kind = HostClipboardKind.Text, Text = Encoding.UTF8.GetString(bytes) };
    }
    public HostClipboardSnapshot? GetClipboardText() => Read(false);
    public HostClipboardSnapshot? GetClipboardImage() => Read(true);
    public HostClipboardSnapshot? ReadClipboardChange(long lastSequence) =>
        lastSequence == GetClipboardSequenceNumber() ? null : GetClipboardText();
    public HostClipboardSnapshot? ReadClipboardAnyChange(long lastSequence) =>
        lastSequence == GetClipboardSequenceNumber() ? null : GetClipboardText() ?? GetClipboardImage();
    public void SetClipboardText(string text) =>
        input.WriteClipboardAsync(Encoding.UTF8.GetBytes(text), false, lifetime.Token).GetAwaiter().GetResult();
    public void SetClipboardImage(byte[] pngBytes) =>
        input.WriteClipboardAsync(pngBytes, true, lifetime.Token).GetAwaiter().GetResult();

    public void Dispose()
    {
        lifetime.Cancel();
        try { penOutput.Dispose(); } catch (Exception) { }
        try { audio.DisposeAsync().AsTask().GetAwaiter().GetResult(); }
        finally { input.DisposeAsync().GetAwaiter().GetResult(); lifetime.Dispose(); }
    }
}

/// <summary>帧间编码具有依赖关系，队列满时等待下游消费。切换码率时从新一代 IDR 开始。</summary>
internal sealed class PlatformVideoSession : IDesktopVideoSession
{
    private readonly Channel<DesktopVideoFrame> frames = Channel.CreateBounded<DesktopVideoFrame>(
        new BoundedChannelOptions(2) { SingleWriter = true, SingleReader = true, FullMode = BoundedChannelFullMode.Wait });
    private readonly object gate = new();
    private readonly CancellationTokenSource stop;
    private readonly Task capture;
    private CancellationTokenSource? current;
    private int bitrate;
    private long lastIdr;

    public PlatformVideoSession(PlatformOptions options, DesktopVideoConfiguration profile, Action<string> log,
        CancellationToken lifetime)
    {
        int fps = Math.Clamp(profile.FrameRate, 5, options.Fps);
        bitrate = Math.Clamp(profile.TargetBitrate / 1000, 256, 100000);
        stop = CancellationTokenSource.CreateLinkedTokenSource(lifetime);
        capture = Task.Run(async () =>
        {
            try
            {
                int generation = 0;
                await using WindowsDesktopCaptureBackend source = new(options with
                {
                    Width = profile.MaxWidth > 0 ? Math.Clamp(profile.MaxWidth, 320, options.Width) : options.Width,
                    Height = profile.MaxHeight > 0 ? Math.Clamp(profile.MaxHeight, 180, options.Height) : options.Height
                }, log);
                string display = source.EnumerateDisplays()[options.Monitor].Id;
                while (!stop.IsCancellationRequested)
                {
                    using CancellationTokenSource segment = CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
                    int kbps;
                    lock (gate) { current = segment; kbps = bitrate; }
                    source.Configure(new(fps, kbps, true));
                    generation++;
                    Stopwatch clock = Stopwatch.StartNew();
                    long bytes = 0;
                    double actual = 0;
                    try
                    {
                        await source.StartCaptureAsync(display, frame =>
                        {
                            if (frame.IsKeyFrame) Volatile.Write(ref lastIdr, Stopwatch.GetTimestamp());
                            bytes += frame.Payload.Length;
                            if (clock.ElapsedMilliseconds >= 1000)
                            {
                                actual = 8d * bytes / clock.Elapsed.TotalSeconds;
                                bytes = 0;
                                clock.Restart();
                            }
                            return frames.Writer.WriteAsync(new()
                            {
                                AnnexB = frame.Payload.ToArray(), KeyFrame = frame.IsKeyFrame, Generation = generation,
                                Width = frame.Width, Height = frame.Height, Timestamp100ns = frame.TimestampUs * 10,
                                Duration100ns = 10000000 / fps, ActualBitrate = actual, BudgetExceeded = actual > kbps * 1000d
                            }, segment.Token);
                        }, segment.Token).ConfigureAwait(false);
                        if (!segment.IsCancellationRequested) throw new EndOfStreamException("platform_capture_ended");
                    }
                    finally { lock (gate) current = null; }
                }
            }
            catch (Exception error) { frames.Writer.TryComplete(error); }
            finally { frames.Writer.TryComplete(); }
        });
    }

    public void Configure(int targetBitrate, bool forceKeyFrame)
    {
        lock (gate)
        {
            int kbps = targetBitrate > 0 ? Math.Clamp(targetBitrate / 1000, 256, 100000) : bitrate;
            // 短 GOP 本身可满足刚收到关键帧时的重复请求，避免连续重启编码器。
            long previous = Volatile.Read(ref lastIdr);
            if (kbps == bitrate && (!forceKeyFrame || previous == 0 || Stopwatch.GetElapsedTime(previous).TotalMilliseconds < 300)) return;
            bitrate = kbps;
            current?.Cancel();
        }
    }

    public DesktopVideoFrame? ReadFrame()
    {
        // SDK 读取期间持有插件租约，短超时让停止、切换参数和撤权均可及时取得该租约。
        using CancellationTokenSource timeout = CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
        timeout.CancelAfter(80);
        try { return frames.Reader.ReadAsync(timeout.Token).AsTask().GetAwaiter().GetResult(); }
        catch (OperationCanceledException) when (timeout.IsCancellationRequested) { return null; }
    }

    public void Dispose()
    {
        stop.Cancel();
        try { capture.GetAwaiter().GetResult(); }
        finally { stop.Dispose(); }
    }
}
