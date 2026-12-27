using System.Diagnostics;
using System.Text;
using System.Text.Json;
using VirtualDesktop.Server.Platform;
using VirtualDesktopClient.Media;
using VirtualDesktopClient.Shared;

namespace ServerTests;

internal static partial class Suite
{
    private static async Task DesktopRtpAsync(DesktopProbe probe, bool audio, CancellationToken cancel)
    {
        PluginSessionClient session = probe.Session;
        Check(ClientUi.Capability(session.Capabilities, "webrtc") &&
            session.DesktopTunnel?.DesktopMedia != null, "独立实时媒体已协商");
        await session.StopMediaAsync();
        int mutedAt = Volatile.Read(ref probe.AudioPackets);
        long fragments = probe.Reader.SampleCount;
        Stopwatch elapsed = Stopwatch.StartNew();
        await session.StartDesktopVideoAsync(true, audio, "real");
        JsonElement ready = await probe.ExpectAsync("video.ready", "real", cancel);
        using JsonDocument info = JsonDocument.Parse(ready.GetProperty("data").GetString()!);
        Check(info.RootElement.GetProperty("transport").GetString() == "webrtc", "切换到媒体轨");
        await UntilAsync(() => !probe.Realtime.IsEmpty, cancel, 12);
        long first = elapsed.ElapsedMilliseconds;
        if (audio) await UntilAsync(() => Volatile.Read(ref probe.AudioPackets) > mutedAt, cancel, 10);
        await UntilAsync(() => probe.Realtime.Count >= 6, cancel, 10);
        await session.SendAsync(new { type = "input.send", kind = "MouseMove", x = 0.5, y = 0.5, id = "live" });
        await probe.ExpectAsync("input.accepted", "live", cancel);
        Check(Pointer() is (400, 300, _), "实时视频期间的控制");
        await session.StopMediaAsync();
        EncodedVideoSample[] live = probe.Realtime.ToArray();
        Check(live[0] is { KeyFrame:true, Width:480, Height:360 } &&
            live.Zip(live.Skip(1)).All(pair => pair.First.Time < pair.Second.Time && pair.Second.Duration > 0),
            "Annex B 首帧、分辨率和时间轴");
        Check(probe.Reader.SampleCount == fragments && session.DesktopTunnel!.DesktopMedia!.Bytes > 1024,
            "没有重复走有序通道发送媒体");
        byte[] h264 = live.Take(6).SelectMany(sample => sample.Data).ToArray();
        byte[] hash = await LocalProcess.ReadAsync("/usr/bin/ffmpeg",
            ["-hide_banner", "-loglevel", "error", "-f", "h264", "-i", "pipe:0", "-frames:v", "5", "-f", "framemd5", "pipe:1"],
            8192, cancel, 12, h264);
        Check(Encoding.UTF8.GetString(hash).Split('\n').Count(line => line.StartsWith("0,")) == 5, "实际解码 5 帧实时媒体");
        await session.StartDesktopVideoAsync(true, false, "again");
        await probe.ExpectAsync("video.ready", "again", cancel);
        await UntilAsync(() => probe.Realtime.Count > live.Length, cancel, 12);
        Check(probe.Realtime.ElementAt(live.Length).KeyFrame, "重新播放从关键帧起步");
        await session.StopMediaAsync();
        VerifyRtpTiming(live[0]);
        Console.WriteLine($"通过  D18 单连接 fMP4 转实时视频、实际解码、键鼠、音频、停止重播和丢包恢复，首帧 {first} ms");
    }

    private static void VerifyRtpTiming(EncodedVideoSample key)
    {
        DesktopRtpReceiver receiver = new();
        List<EncodedVideoSample> samples = [];
        int audio = 0;
        receiver.Start(samples.Add, _ => audio++);
        byte[] predictive = [0, 0, 0, 1, 0x41, 0x80];
        receiver.Packet(77, 65535, uint.MaxValue - 1999, 300);
        receiver.Frame(uint.MaxValue - 1999, key.Data);
        receiver.Packet(77, 0, 1000, 300);
        receiver.Frame(1000, predictive);
        Check(samples.Count == 2 && samples[1].Duration == 333333, "90 kHz 时间戳与 16 位序号同时回绕");
        receiver.Packet(77, 2, 7000, 300);
        receiver.Frame(7000, predictive);
        receiver.Packet(77, 1, 4000, 300);
        receiver.Frame(4000, predictive);
        Check(samples.Count == 2, "参考帧已丢失，丢弃后续预测帧与迟到包");
        receiver.Packet(77, 3, 10000, 300);
        receiver.Frame(10000, key.Data);
        receiver.Sound(65535, [1]);
        receiver.Sound(0, [2]);
        receiver.Sound(65535, [3]);
        receiver.Stop();
        receiver.Frame(13000, key.Data);
        receiver.Sound(1, [4]);
        Check(audio == 2 && samples.Count == 3 && samples[2].KeyFrame, "新关键帧恢复并阻止停止后的交付");
        receiver.Start(samples.Add, _ => audio++);
        receiver.Frame(10000, key.Data);
        receiver.Frame(13000, predictive);
        Check(samples.Count == 3, "重开时拒绝旧的关键帧和无参考的预测帧");
        receiver.Packet(77, 4, 16000, 300);
        receiver.Frame(16000, key.Data);
        receiver.Packet(78, 1, 10, 300);
        receiver.Frame(10, key.Data);
        receiver.Sound(1, [1], 9);
        receiver.Sound(1, [1], 9);
        Check(samples.Count == 5 && samples[3].Time == 333333 && audio == 3, "重开重置播放起点和换源丢弃重复音频");
        receiver.Stop();
    }
}
