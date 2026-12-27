using System.IO;
using SIPSorcery.Net;
using VirtualDesktopClient.Media;

namespace VirtualDesktopClient.Shared;

internal sealed partial class OriginalTunnelClient
{
    internal DesktopRtpReceiver? DesktopMedia { get; private set; }

    // 仅在服务端确认授权和实时媒体能力后创建。每次连接使用独立的接收器及序号状态。
    partial void PrepareDesktopRtp()
    {
        DesktopMedia = new();
        desktopRtp = (DesktopMedia.Attach, DesktopMedia.Stop);
    }
}

/// <summary>
/// 同一个已认证 Peer 的收流器。UI 只持有解码队列回调，暂停后网络迟到包不再进入上一轮播放器。
/// 在完整的 SPS 和 IDR 前不交付预测帧。时间戳和序号均按各自位数处理回绕。
/// </summary>
internal sealed class DesktopRtpReceiver
{
    private readonly object gate = new();
    private Action<EncodedVideoSample>? video;
    private Action<ReadOnlyMemory<byte>>? audio;
    private RtcVideoHealth health = new();
    private int width, height;
    private bool waiting;
    private uint? source, audioSource, previousTime;
    private ushort? lastVideo, lastAudio;
    private long time, bytes;

    internal long Bytes => Interlocked.Read(ref bytes);
    internal RtcVideoReading Quality => health.Read();

    internal void Attach(RTCPeerConnection peer)
    {
        DesktopRtpTracks.Attach(peer, MediaStreamStatusEnum.RecvOnly);
        peer.OnVideoFrameReceived += (_, stamp, frame, _) => Frame(stamp, frame);
        peer.OnRtpPacketReceived += (_, kind, packet) =>
        {
            if (kind == SDPMediaTypesEnum.video)
                Packet(packet.Header.SyncSource, packet.Header.SequenceNumber, packet.Header.Timestamp, packet.Payload.Length);
            if (kind == SDPMediaTypesEnum.audio && packet.Header.PayloadType == DesktopRtpTracks.OpusPayload)
                Sound(packet.Header.SequenceNumber, packet.Payload, packet.Header.SyncSource);
        };
        peer.OnSendReport += (kind, report) =>
        {
            if (kind != SDPMediaTypesEnum.video) return;
            var samples = report.ReceiverReport?.ReceptionReports ?? report.SenderReport?.ReceptionReports;
            if (samples == null) return;
            foreach (var sample in samples) health.Report(sample.SSRC, sample.FractionLost);
        };
    }

    internal void Start(Action<EncodedVideoSample> frame, Action<ReadOnlyMemory<byte>> pcm)
    {
        lock (gate)
        {
            if (video != null) throw new InvalidOperationException("已有实时桌面画面");
            video = frame;
            audio = pcm;
            // 保留同一源上次已播时间，迟到的旧 IDR 不能成为新播放器的首帧。
            time = width = height = 0;
            waiting = true;
            health = new();
        }
    }

    internal void Stop()
    {
        lock (gate) { video = null; audio = null; }
    }

    internal void Packet(uint ssrc, ushort sequence, uint timestamp, int payload)
    {
        lock (gate)
        {
            if (source != ssrc)
            {
                source = ssrc;
                lastVideo = null;
                previousTime = null;
                waiting = true;
            }
            if (lastVideo is ushort last)
            {
                int advance = unchecked((short)(sequence - last));
                if (advance <= 0) return;
                if (advance > 1) waiting = true;
            }
            lastVideo = sequence;
            if (video == null) return;
            health.Packet(ssrc, timestamp, payload);
            Interlocked.Add(ref bytes, payload);
        }
    }

    internal void Frame(uint timestamp, byte[] data)
    {
        lock (gate)
        {
            if (video == null || data.Length is < 4 or > 8388608) return;
            try
            {
                int delta = previousTime.HasValue ? unchecked((int)(timestamp - previousTime.Value)) : 3000;
                if (delta <= 0) return;
                if (time == 0 || delta > 900000) { waiting = true; delta = 3000; }
                bool key = AnnexB.HasIdr(data);
                if (waiting && !key) return;
                if (key)
                {
                    if (H264Dimensions.Read(data) is not { Width: >= 16 and <= 8192, Height: >= 16 and <= 8192 } size)
                    { waiting = true; return; }
                    (width, height) = size;
                }
                if (width == 0 || height == 0) return;
                long duration = delta * 10000000L / 90000;
                time += duration;
                previousTime = timestamp;
                waiting = false;
                video(new(data, time, duration, key, width, height));
            }
            catch (Exception error) when (error is ArgumentException or InvalidDataException or OverflowException or
                EndOfStreamException or IndexOutOfRangeException or ObjectDisposedException)
            {
                // 不完整的 SPS 或 NAL 只影响当前预测链，不能拖垮信令与并行的转发。
                waiting = true;
            }
        }
    }

    internal void Sound(ushort sequence, byte[] payload, uint ssrc = 0)
    {
        lock (gate)
        {
            if (audioSource != ssrc) { audioSource = ssrc; lastAudio = null; }
            if (lastAudio is ushort last && unchecked((short)(sequence - last)) <= 0) return;
            lastAudio = sequence;
            if (audio == null || payload.Length is < 1 or > 1275) return;
            Interlocked.Add(ref bytes, payload.Length);
            try { audio(payload); }
            catch (Exception error) when (error is InvalidDataException or ArgumentException or OverflowException or
                ObjectDisposedException or IndexOutOfRangeException) { }
        }
    }
}
