#nullable enable
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Text;
using System.Threading;
using System.Threading.Channels;
using System.Threading.Tasks;
using ObfN_C290;
using VirtualDesktop.Interfaces;
using VirtualDesktop.Mobile;
using VirtualDesktop.Net;
using Xenko.VR;

namespace Aasc.VirtualDesktop.Host;

/// <summary>
/// 一个实例对应一次完整的原协议连接。所有平台共享同一控制面，平台层只负责桌面与设备。
/// 先绑定设置回调，确保 Client 在 TCP 接通后立即发送的 Reload 不会被丢弃。
/// </summary>
public sealed class OriginalControlSessionHandler
{
    private readonly UnifiedProtocolHost host;
    private readonly IOriginalDesktopCaptureBackend video;
    private readonly IAudioCaptureBackend audio;
    private readonly IOriginalInputBackend input;
    private readonly Action<string> report;
    private readonly SharedUserSettings user = new();
    private readonly SharedMobileSettings mobile = new();
    private readonly SharedStreamerSettings streamer = new();
    private readonly Dictionary<MessageType, Action<NetMessage>> handlers;
    private readonly Channel<(MessageType Kind, byte[] Body)> clipboard =
        Channel.CreateBounded<(MessageType, byte[])>(new BoundedChannelOptions(4)
        { SingleReader = true, SingleWriter = true, FullMode = BoundedChannelFullMode.Wait });
    private readonly TaskCompletionSource settingsReady = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly TaskCompletionSource disconnected = new(TaskCreationOptions.RunContinuationsAsynchronously);
    // 事件驱动唤醒 VideoLoopAsync，替代无条件 40ms 轮询，消除每秒 25 次空闲线程池唤醒并加速切屏/IDR 响应。
    private readonly SemaphoreSlim videoWakeup = new(0, 1);
    private readonly int maxFps, maxKbps;
    private readonly bool enableClipboard;
    private readonly Func<bool>? canSwitchX11Display;
    private readonly Func<bool>? cycleX11Display;
    private int monitor, switchCount, reloadCount, keyFrame;
    private long frames, videoBytes, pcmBytes, audible, idrs;
    private long started;
    private (DisplayDescriptor Display, int Width, int Height, int Fps, bool Legacy)? sentFormat;

    public OriginalControlSessionHandler(UnifiedProtocolHost host, IOriginalDesktopCaptureBackend video,
        IAudioCaptureBackend audio, IOriginalInputBackend input, Action<string> report,
        int monitor = 0, int maxFps = 60, int maxKbps = 20000, bool enableClipboard = false, bool measure = false,
        Func<bool>? canSwitchX11Display = null, Func<bool>? cycleX11Display = null)
    {
        this.host = host;
        this.video = video;
        this.audio = audio;
        this.input = input;
        this.report = report;
        this.monitor = monitor;
        this.maxFps = maxFps;
        this.maxKbps = maxKbps;
        this.enableClipboard = enableClipboard;
        this.canSwitchX11Display = canSwitchX11Display;
        this.cycleX11Display = cycleX11Display;
        if (monitor < 0 || maxFps is < 5 or > 120 || maxKbps is < 256 or > 100000)
            throw new ArgumentOutOfRangeException(nameof(monitor));
        if (audio.Format is not { SampleRate: 48000, Channels: 2, BitsPerSample: 16 })
            throw new ArgumentException("原协议要求 48kHz 双声道 16 位 PCM");
        handlers = new()
        {
            [MessageType.BeginStreaming] = RequestKeyFrame,
            [MessageType.ForceKeyFrame] = RequestKeyFrame,
            [MessageType.ShowDesktop] = RequestKeyFrame,
            [MessageType.SwitchMonitor] = _ => { Interlocked.Increment(ref switchCount); SignalVideoLoop(); },
            [MessageType.DisposeGamepadEmulation] = _ => input.ReleaseGamepad(),
            [MessageType.UpdateRequired] = _ => Reply(MessageType.UpdateUnavailable),
            [MessageType.Disconnect] = _ => disconnected.TrySetResult(),
            [MessageType.Exit] = _ => disconnected.TrySetResult(),
            [MessageType.ClipboardRequestText] = QueueClipboard,
            [MessageType.ClipboardRequestImage] = QueueClipboard,
            [MessageType.ClipboardChanged] = QueueClipboard,
            [MessageType.ClipboardText] = QueueClipboard,
            [MessageType.ClipboardImage] = QueueClipboard
        };
        // 设置的全量及增量消息交由原 NetworkSettingsBase 解析，不能先消费池化消息的读指针。
        user.InitializeAsClient(host.ControlChannel);
        mobile.InitializeAsClient(host.ControlChannel);
        streamer.CanLaunchSteamVR = false;
        streamer.ActiveCodec = VideoCodec.H264;
        streamer.AdapterName = host.ComputerInfo.Name;
        streamer.CanSwitchMonitor = video.EnumerateDisplays().Count > 1 || canSwitchX11Display?.Invoke() == true;
        // 旧版 Android 已开始上传输入时不会读取测速数据。默认使用原厂关闭自动测速的合法零长度头。
        streamer.AutoAdjustBitrate = measure;
        streamer.InitializeAsServer(host.ControlChannel);
        host.ControlChannel.ObfM_21488(Dispatch);
    }

    private void SignalVideoLoop()
    {
        if (videoWakeup.CurrentCount == 0)
        {
            try { videoWakeup.Release(); } catch (SemaphoreFullException) { }
        }
    }

    private void RequestKeyFrame(NetMessage _)
    {
        Interlocked.Exchange(ref keyFrame, 1);
        SignalVideoLoop();
    }

    /// <summary>外部（如辅助插件 config.set desktop.x11Display）切换 X11 DISPLAY 后触发热重建视频与输入，不断开原协议会话。</summary>
    public void RequestDisplayReload()
    {
        Interlocked.Increment(ref reloadCount);
        SignalVideoLoop();
    }

    private void Dispatch(object? sender, NetMessage message)
    {
        MessageType kind = message.ObfM_21470();
        if (!settingsReady.Task.IsCompleted) report($"handshake type={kind} length={message.ObfM_21476()-5}");
        if (user.IsInitialized && mobile.IsInitialized) settingsReady.TrySetResult();
        if (handlers.TryGetValue(kind, out Action<NetMessage>? receive)) receive(message);
        else SignalVideoLoop();
    }

    private void QueueClipboard(NetMessage message)
    {
        if (!enableClipboard || !settingsReady.Task.IsCompletedSuccessfully) return;
        // NetMessage 在事件返回后立即归还对象池。只为被允许的操作复制有上限的正文。
        if (!clipboard.Writer.TryWrite((message.ObfM_21470(), message.ObfM_2147A().ToArray())))
            throw new InvalidDataException("clipboard_queue_limit");
    }

    private void Reply(MessageType kind, ReadOnlySpan<byte> body = default)
    {
        if (body.Length > OriginalWire.MaximumControlPayload) throw new InvalidDataException("clipboard_limit");
        NetMessage message = NetMessage.ObfM_21481(kind, body.Length);
        body.CopyTo(message.ObfM_2147C());
        message.ObfM_2147D(body.Length);
        host.SendControlMessage(message);
    }

    private async Task ClipboardLoopAsync(CancellationToken token)
    {
        await foreach ((MessageType kind, byte[] body) in clipboard.Reader.ReadAllAsync(token).ConfigureAwait(false))
        {
            try
            {
                switch (kind)
                {
                    case MessageType.ClipboardChanged when body.Length == 1 && body[0] < 2:
                        Reply(body[0] == 0 ? MessageType.ClipboardRequestText : MessageType.ClipboardRequestImage);
                        break;
                    case MessageType.ClipboardRequestText:
                        byte[] text = await input.ReadClipboardAsync(false, token).ConfigureAwait(false);
                        Reply(MessageType.ClipboardText, Encoding.Unicode.GetBytes(Encoding.UTF8.GetString(text) + '\0'));
                        break;
                    case MessageType.ClipboardRequestImage:
                        byte[] image = await input.ReadClipboardAsync(true, token).ConfigureAwait(false);
                        if (image.Length > 0) Reply(MessageType.ClipboardImage, image);
                        break;
                    case MessageType.ClipboardText when body.Length % 2 == 0 && body.Length <= 524290:
                        string value = Encoding.Unicode.GetString(body).TrimEnd('\0');
                        if (value.Contains('\0')) break;
                        await input.WriteClipboardAsync(Encoding.UTF8.GetBytes(value), false, token).ConfigureAwait(false);
                        Reply(MessageType.ClipboardCopied);
                        break;
                    case MessageType.ClipboardImage:
                        await input.WriteClipboardAsync(body, true, token).ConfigureAwait(false);
                        Reply(MessageType.ClipboardCopied);
                        break;
                }
            }
            catch (Exception error) when (error is IOException or InvalidDataException or NotSupportedException)
            {
                report("clipboard_unavailable " + error.GetType().Name);
            }
        }
    }

    private DesktopProfile Profile()
    {
        int rate = mobile.MeasuredBandwidth > 0 ? mobile.MeasuredBandwidth : maxKbps * 1000;
        if (float.IsFinite(user.DesktopBitrateLimit))
            rate = Math.Min(rate, mobile.HmdType.ObfM_212A8(Math.Clamp(user.DesktopBitrateLimit, 0, 1)));
        return new(Math.Clamp(mobile.DesktopFramerate, 5, maxFps), Math.Clamp(rate / 1000, 256, maxKbps), mobile.UseAnnexB);
    }

    /// <summary>只允许在原发现服务验证过的 ConnectionID 唤醒后接收同一对端。超时后由上层重新发布身份。</summary>
    public async Task RunAsync(IPAddress peer, CancellationToken cancel)
    {
        using CancellationTokenSource lifetime = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        CancellationToken token = lifetime.Token;
        List<Task> workers = new();
        try
        {
            await host.AcceptChannelsAsync(peer, token).ConfigureAwait(false);
            report($"connected peer={peer} control={host.ControlPort} input={host.InputPort} video={host.VideoPort} audio={host.AudioPort}");
            // 原厂 TryMeasureBitrate 会等待大端长度头。即使关闭自动测速也必须发送 0 长度。
            using (CancellationTokenSource handshake = CancellationTokenSource.CreateLinkedTokenSource(token))
            {
                handshake.CancelAfter(TimeSpan.FromSeconds(12));
                using CancellationTokenRegistration stopMeasure = handshake.Token.Register(host.InputChannel.ObfM_21408);
                await Task.Run(() => host.InputChannel.ObfM_2143A(streamer.AutoAdjustBitrate ? 6000000 : 0), token).ConfigureAwait(false);
                await settingsReady.Task.WaitAsync(handshake.Token).ConfigureAwait(false);
            }
            report($"settings user={user.IsInitialized} mobile={mobile.IsInitialized} hmd={(int)mobile.HmdType} annexB={mobile.UseAnnexB} bps={mobile.MeasuredBandwidth}");
            started = Stopwatch.GetTimestamp();
            host.StartInput(token);
            workers.Add(VideoLoopAsync(token));
            workers.Add(audio.StartCaptureAsync(SendAudio, token));
            workers.Add(ClipboardLoopAsync(token));
            workers.Add(WatchAsync(token));
            Task ended = await Task.WhenAny(workers.Append(disconnected.Task)).ConfigureAwait(false);
            await ended.ConfigureAwait(false);
        }
        finally
        {
            lifetime.Cancel();
            host.ControlChannel.ObfM_21489(Dispatch);
            await host.DisconnectSessionAsync().ConfigureAwait(false);
            foreach (Task task in workers)
            {
                try { await task.ConfigureAwait(false); }
                catch (OperationCanceledException) when (token.IsCancellationRequested) { }
                catch (Exception error) { report($"worker_stop {error.GetType().Name}"); }
            }
            input.ReleaseAll();
            report($"disconnected frames={frames} idr={idrs} videoBytes={videoBytes} pcmBytes={pcmBytes} nonSilentBlocks={audible} inputFrame={host.LastInputFrame}");
        }
    }

    private ValueTask SendAudio(ReadOnlyMemory<byte> pcm)
    {
        host.SendAudioPcm(pcm);
        Interlocked.Add(ref pcmBytes, pcm.Length);
        if (pcm.Span.ContainsAnyExcept((byte)0)) Interlocked.Increment(ref audible);
        return ValueTask.CompletedTask;
    }

    private async Task WatchAsync(CancellationToken token)
    {
        long next = 5;
        while (host.IsSessionConnected && !disconnected.Task.IsCompleted)
        {
            await Task.Delay(100, token).ConfigureAwait(false);
            double seconds = Stopwatch.GetElapsedTime(started).TotalSeconds;
            if (seconds < next) continue;
            next += 5;
            report($"media elapsed={seconds:F2}s frames={frames} fps={frames/seconds:F1} videoBytes={videoBytes} pcmBytes={pcmBytes} nonSilentBlocks={audible} inputFrame={host.LastInputFrame}");
        }
        if (host.InputError is InvalidDataException bad) throw bad;
    }

    private async Task VideoLoopAsync(CancellationToken token)
    {
        while (!token.IsCancellationRequested)
        {
            bool reloaded = Interlocked.Exchange(ref reloadCount, 0) != 0;
            int pendingSwitch = Interlocked.Exchange(ref switchCount, 0);
            if (reloaded)
            {
                input.ReloadDisplay();
                monitor = 0;
                sentFormat = null;
            }
            IReadOnlyList<DisplayDescriptor> displays = video.EnumerateDisplays();
            if (displays.Count == 0) throw new IOException("no_desktop");
            if (pendingSwitch != 0)
            {
                int nextIndex = monitor + pendingSwitch;
                // 当前 DISPLAY 仅单屏或已切到末尾时，若 Linux 宿主支持多 X11 会话（如 :0 / :1），轮换到下一个 DISPLAY。
                if (cycleX11Display != null && (displays.Count <= 1 || nextIndex >= displays.Count))
                {
                    if (cycleX11Display())
                    {
                        Interlocked.Exchange(ref reloadCount, 0);
                        input.ReloadDisplay();
                        displays = video.EnumerateDisplays();
                        if (displays.Count == 0) throw new IOException("no_desktop");
                        monitor = 0;
                        sentFormat = null;
                    }
                    else
                    {
                        monitor = (monitor % displays.Count + pendingSwitch % displays.Count) % displays.Count;
                    }
                }
                else
                {
                    monitor = (monitor % displays.Count + pendingSwitch % displays.Count) % displays.Count;
                }
            }
            else if (monitor >= displays.Count)
            {
                monitor = 0;
            }
            DisplayDescriptor display = displays[monitor];
            DesktopProfile profile = Profile();
            bool legacy = mobile.HmdType < HmdType.ObfF_15ED4;
            input.SelectDisplay(display);
            video.Configure(profile);
            Interlocked.Exchange(ref keyFrame, 0);
            using CancellationTokenSource segment = CancellationTokenSource.CreateLinkedTokenSource(token);
            long first = 0, lastIdr = 0, pendingSince = 0;
            ValueTask Deliver(VideoFramePacket frame)
            {
                segment.Token.ThrowIfCancellationRequested();
                if (first == 0)
                {
                    if (!frame.IsKeyFrame) return ValueTask.CompletedTask;
                    Volatile.Write(ref first, Stopwatch.GetTimestamp());
                    var format = (display, frame.Width, frame.Height, profile.FramesPerSecond, legacy);
                    if (sentFormat != format)
                    {
                        host.SendVideoFormat(display, frame.Width, frame.Height, profile.FramesPerSecond, legacy);
                        sentFormat = format;
                        report($"format H264 {frame.Width}x{frame.Height} fps={profile.FramesPerSecond} kbps={profile.BitrateKbps} monitor={display.Id} bounds={display.Left},{display.Top},{display.Width},{display.Height}");
                    }
                }
                host.SendVideoFrame(frame, input.Feedback, profile.UseAnnexB);
                Interlocked.Increment(ref frames);
                if (frame.IsKeyFrame)
                {
                    Volatile.Write(ref lastIdr, Stopwatch.GetTimestamp());
                    Interlocked.Increment(ref idrs);
                }
                Interlocked.Add(ref videoBytes, frame.Payload.Length);
                return ValueTask.CompletedTask;
            }

            Task pump = video.StartCaptureAsync(display.Id, Deliver, segment.Token);
            try
            {
                while (!pump.IsCompleted && !token.IsCancellationRequested)
                {
                    int waitMs = pendingSince != 0 ? 40 : 500;
                    Task waitSignal = videoWakeup.WaitAsync(waitMs, token);
                    await Task.WhenAny(pump, waitSignal).ConfigureAwait(false);
                    if (pump.IsCompleted) break;
                    if (Volatile.Read(ref switchCount) != 0 || Volatile.Read(ref reloadCount) != 0 || Profile() != profile) break;
                    // 短 GOP 保证正常负载下很快就有新 IDR。先让流水线连续送帧，避免周期性的请求造成黑屏。
                    if (Interlocked.Exchange(ref keyFrame, 0) != 0 && pendingSince == 0 && Volatile.Read(ref first) != 0)
                    {
                        pendingSince = Stopwatch.GetTimestamp();
                        video.RequestKeyFrame();
                        report("video refresh requested");
                    }
                    if (pendingSince == 0) continue;
                    long delivered = Volatile.Read(ref lastIdr);
                    if (delivered >= pendingSince)
                    {
                        report($"video refresh delivered ms={Stopwatch.GetElapsedTime(pendingSince, delivered).TotalMilliseconds:F1}");
                        pendingSince = 0;
                    }
                    else if (Stopwatch.GetElapsedTime(pendingSince) > TimeSpan.FromMilliseconds(350))
                    {
                        report("video refresh timed out, restarting encoder");
                        break;
                    }
                }
            }
            finally
            {
                // FFmpeg 命令行不能在运行期请求 IDR。只重建视频编码进程，保持 TCP、声音和输入不变。
                segment.Cancel();
                try { await pump.ConfigureAwait(false); }
                catch (OperationCanceledException) when (segment.IsCancellationRequested) { }
            }
        }
    }
}
