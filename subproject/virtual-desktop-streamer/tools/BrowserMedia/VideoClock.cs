namespace Aasc.Streamer.BrowserMedia;

/// <summary>宿主可按刷新率取整实际帧率；网页低带宽流以到达时钟推进RTP，避免固定30fps累计漂移。</summary>
internal sealed class VideoClock
{
    private long? previous;
    public uint Next(long ticks,long frequency)
    {
        uint duration=previous is { } last?checked((uint)Math.Clamp((ticks-last)*90000/frequency,1,900000)):3000;
        previous=ticks;return duration;
    }
}
