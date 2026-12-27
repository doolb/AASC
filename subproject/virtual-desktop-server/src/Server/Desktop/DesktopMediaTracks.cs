using Aasc.Streamer.BrowserMedia;
using SIPSorcery.Net;
using VirtualDesktopClient.Media;
using VirtualDesktopClient.Shared;

namespace VirtualDesktop.Server.Desktop;

/// <summary>只负责向已绑定的连接发包。不能自行创建 Peer、发起 ICE、申请 TURN 或开启采集器。</summary>
internal sealed class DesktopMediaTracks
{
    private RTCPeerConnection? peer;
    internal void Attach(RTCPeerConnection connection)
    {
        if (Interlocked.CompareExchange(ref peer, connection, null) != null) throw new InvalidDataException("duplicate_media");
        DesktopRtpTracks.Attach(connection, MediaStreamStatusEnum.SendOnly);
    }

    internal VideoOutput Video(CancellationToken cancel) =>
        new(peer ?? throw new InvalidOperationException("media_not_ready"), cancel);

    internal Task AudioAsync(byte[] packet, CancellationToken cancel)
    {
        cancel.ThrowIfCancellationRequested();
        if (peer?.connectionState == RTCPeerConnectionState.connected) peer.SendAudio(960, packet);
        return Task.CompletedTask;
    }

    internal sealed class VideoOutput
    {
        private readonly FragmentedMp4Reader reader = new();
        private readonly VideoClock clock = new();
        private bool waiting = true;
        internal long Frames { get; private set; }
        internal long Bytes { get; private set; }

        internal VideoOutput(RTCPeerConnection target, CancellationToken cancel)
        {
            // 每次开流创建新的解析器，送出的首个样本必须同时含有参数集和 IDR。
            reader.SampleReady += frame =>
            {
                cancel.ThrowIfCancellationRequested();
                if (target.connectionState != RTCPeerConnectionState.connected) { waiting = true; return; }
                if (waiting && !frame.KeyFrame) return;
                waiting = false;
                target.SendVideo(clock.NextSample(frame.Time, frame.Duration), frame.Data);
                Frames++;
                Bytes += frame.Data.Length;
            };
        }

        internal void Feed(byte[] box) => reader.Feed(box);
    }
}
