using SIPSorcery.Net;
using SIPSorceryMedia.Abstractions;

namespace VirtualDesktopClient.Shared;

/// <summary>独立桌面的单向媒体轨。双方直接链接本文件，防止编解码参数和 RTP 时钟漂移。</summary>
internal static class DesktopRtpTracks
{
    internal const int OpusPayload = 111;
    internal static void Attach(RTCPeerConnection peer, MediaStreamStatusEnum direction)
    {
        if (direction is not (MediaStreamStatusEnum.SendOnly or MediaStreamStatusEnum.RecvOnly))
            throw new ArgumentOutOfRangeException(nameof(direction));
        List<VideoFormat> formats = [
            new(VideoCodecsEnum.H264, 96, 90000, "packetization-mode=1;profile-level-id=42e02a;level-asymmetry-allowed=1"),
            new(VideoCodecsEnum.H264, 97, 90000, "packetization-mode=1;profile-level-id=4d002a;level-asymmetry-allowed=1"),
            new(VideoCodecsEnum.H264, 98, 90000, "packetization-mode=1;profile-level-id=64002a;level-asymmetry-allowed=1")
        ];
        peer.addTrack(new MediaStreamTrack(formats, direction));
        peer.addTrack(new MediaStreamTrack(
            new AudioFormat(AudioCodecsEnum.OPUS, OpusPayload, 48000, 2, "minptime=10;useinbandfec=1;stereo=1"), direction));
    }
}
