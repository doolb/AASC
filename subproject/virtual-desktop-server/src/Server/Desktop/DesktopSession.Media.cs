using System.Text.Json;
using Aasc.Streamer.Plugin.RemoteGamepad;
using VirtualDesktop.Server.Platform;

namespace VirtualDesktop.Server.Desktop;

internal sealed partial class DesktopSession
{
    private CancellationTokenSource? videoStop, audioStop;
    private Task? videoTask, audioTask, telemetry;
    private long videoBytes, frames;
    private bool rtpPlaying;
    private bool SameScreens() => DesktopScreen.List().SequenceEqual(screens);

    private async Task WatchScreensAsync()
    {
        while (!Cancel.IsCancellationRequested)
        {
            await Task.Delay(1000, Cancel);
            lock (topologyGate)
                if (changingDisplays || SameScreens()) continue;
            try { await ErrorAsync(null, "display_changed"); }
            finally { lifetime.Cancel(); }
            return;
        }
    }

    private DesktopScreen SelectScreen(int index)
    {
        // 重新取拓扑，拔屏后不能静默切换到另一块可能含私人信息的屏幕。
        DesktopScreen[] live = DesktopScreen.List();
        if (!VideoAvailable || index < 0 || index >= screens.Length || index >= live.Length || live[index] != screens[index])
            throw new InvalidDataException("display_unavailable");
        return live[index];
    }

    private async Task StartVideoAsync(RemoteRequest request)
    {
        if (videoTask is { IsCompleted: false }) throw new InvalidDataException("video_busy");
        if (request.MediaSource is not (null or "" or "auto")) throw new InvalidDataException("unsupported_source");
        if (request.DesktopRtp && (media == null || !opus)) throw new InvalidDataException("media_not_negotiated");
        await StopVideoAsync();
        DesktopPreferences current = host.Read();
        if (temporaryChoice.HasValue) current = current with { Monitor = temporaryChoice.Value };
        DesktopScreen screen = SelectScreen(current.Monitor);
        SelectViewport(current.Monitor);
        await ReplyAsync(new { type = "video.pending", id = request.Id });
        videoStop = CancellationTokenSource.CreateLinkedTokenSource(Cancel);
        // 新版控制端将本机播放器的实际状态一起发来，避免后台采集已关闭的系统声音。
        if (request.Enabled == false || request.DesktopRtp) await StopAudioAsync();
        rtpPlaying = request.DesktopRtp;
        if (request.Enabled != false && audioEndpoint != null) await StartAudioAsync(null);
        videoTask = VideoAsync(request.Id, current, screen, videoStop.Token);
    }

    private async Task VideoAsync(string? id, DesktopPreferences settings, DesktopScreen screen, CancellationToken cancel)
    {
        (Config.DesktopOptions capture, int maxHeight) = settings.Apply(host.Options);
        (int width, int height) = DesktopCapture.Scale(screen, capture.MaxWidth, maxHeight);
        bool first = true;
        long started = Environment.TickCount64;
        DesktopMediaTracks.VideoOutput? realtime = rtpPlaying ? media!.Video(cancel) : null;
        string transport = realtime == null ? "fmp4" : "webrtc";
        long stamp = 0, lastBytes = 0, lastFrames = 0;
        try
        {
            await DesktopCapture.VideoAsync(capture, screen, maxHeight, async (backend, box, frame) =>
            {
                cancel.ThrowIfCancellationRequested();
                if (realtime == null)
                {
                    await BinaryAsync(2, box);
                    Interlocked.Add(ref videoBytes, box.Length);
                    if (!frame) return;
                }
                else
                {
                    long before = realtime.Frames, bytes = realtime.Bytes;
                    realtime.Feed(box);
                    if (realtime.Frames == before) return;
                    Interlocked.Add(ref videoBytes, realtime.Bytes - bytes);
                }
                long current = Interlocked.Increment(ref frames), now = Environment.TickCount64;
                if (first || now - stamp >= 1000)
                {
                    long sent = Interlocked.Read(ref videoBytes);
                    if (!first)
                    {
                        double actualBitrate = (sent - lastBytes) * 8000.0 / (now - stamp);
                        double fps = (current - lastFrames) * 1000.0 / (now - stamp);
                        string stats = JsonSerializer.Serialize(new { source = "desktop", backend, transport, width, height,
                            fps, actualBitrate, bitrateKbps = capture.BitrateKbps, budgetExceeded = actualBitrate > capture.BitrateKbps * 1000 });
                        await ReplyAsync(new { type = "video.stats", data = stats });
                    }
                    (stamp, lastBytes, lastFrames) = (now, sent, current);
                }
                if (!first) return;
                first = false;
                string data = JsonSerializer.Serialize(new { source = "desktop", backend, transport,
                    width, height, fps = capture.Fps, bitrateKbps = capture.BitrateKbps, monitor = capture.Monitor });
                string? stream;
                lock (inputGate)
                {
                    cancel.ThrowIfCancellationRequested();
                    stream = tablet?.Begin();
                }
                await ReplyAsync(new { type = "video.ready", id, data, tabletTouch = stream != null, tabletStream = stream });
            }, cancel);
        }
        catch (Exception) when (cancel.IsCancellationRequested) { }
        catch (Exception error)
        {
            // 编码器意外退出后不能留下无画面的按键或系统声音。
            Console.Error.WriteLine($"视频{(first ? "启动" : "传输")}中断  {capture.Encoder}  {error.GetType().Name}  {Environment.TickCount64 - started} ms");
            ReleaseInput(true);
            try { audioStop?.Cancel(); } catch (ObjectDisposedException) { }
            await ErrorAsync(id, "media_failed");
        }
    }

    private async Task SnapshotAsync(RemoteRequest request)
    {
        DesktopScreen screen = SelectScreen(selected);
        byte[] jpg = await DesktopCapture.SnapshotAsync(host.Options, screen, Cancel);
        await ReplyAsync(new { type = "desktop.ready", id = request.Id, size = jpg.Length });
        await BinaryAsync(3, jpg);
    }

    private async Task StartAudioAsync(string? id)
    {
        if (audioEndpoint == null) throw new InvalidDataException("audio_unavailable");
        if (audioTask is { IsCompleted: false }) return;
        await StopAudioAsync();
        audioStop = CancellationTokenSource.CreateLinkedTokenSource(Cancel);
        audioTask = AudioAsync(audioEndpoint, id, audioStop.Token);
    }

    private async Task AudioAsync(string endpoint, string? id, CancellationToken cancel)
    {
        try
        {
            using DesktopAudioEncoder? encoder = opus
                ? new(VirtualDesktopClient.Shared.BrowserBandwidth.Parse(host.Read().BrowserBandwidth).AudioBitrate) : null;
            DesktopMediaTracks? track = rtpPlaying ? media : null;
            await DesktopAudio.RunAsync(endpoint, pcm => encoder == null ? BinaryAsync(1, pcm)
                : encoder.WriteAsync(pcm, packet => track == null ? BinaryAsync(5, packet) : track.AudioAsync(packet, cancel)), cancel);
        }
        catch (Exception) when (cancel.IsCancellationRequested) { }
        catch (Exception) { await ErrorAsync(id, "audio_unavailable"); }
    }

    private async Task StopVideoAsync()
    {
        videoStop?.Cancel();
        if (videoTask != null) try { await videoTask; } catch (Exception) when (Cancel.IsCancellationRequested) { }
        videoStop?.Dispose();
        videoStop = null;
        videoTask = null;
        rtpPlaying = false;
    }

    private async Task StopAudioAsync()
    {
        audioStop?.Cancel();
        if (audioTask != null) try { await audioTask; } catch (Exception) when (Cancel.IsCancellationRequested) { }
        audioStop?.Dispose();
        audioStop = null;
        audioTask = null;
    }

    private void StartTelemetry()
    {
        if (telemetry != null) return;
        telemetry = TelemetryAsync();
        background.Add(telemetry);
    }

    private async Task TelemetryAsync()
    {
        using DesktopTelemetry sampler = new();
        sampler.Begin();
        long bytes = Interlocked.Read(ref videoBytes), last = Interlocked.Read(ref frames), ticks = Environment.TickCount64;
        while (!Cancel.IsCancellationRequested)
        {
            await Task.Delay(1000, Cancel);
            long now = Environment.TickCount64, sent = Interlocked.Read(ref videoBytes), count = Interlocked.Read(ref frames);
            double elapsed = Math.Max(1, now - ticks);
            DesktopTelemetry.Reading reading = await sampler.ReadAsync(
                (count - last) * 1000.0 / elapsed, (sent - bytes) * 8.0 / elapsed, Cancel);
            string data = JsonSerializer.Serialize(reading, Json);
            await ReplyAsync(new { type = "telemetry.sample", data });
            (ticks, last, bytes) = (now, count, sent);
        }
    }
}
