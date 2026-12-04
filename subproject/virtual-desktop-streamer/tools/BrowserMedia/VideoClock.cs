namespace Aasc.Streamer.BrowserMedia;

/// <summary>按输入采样时间推进90kHz RTP；两档带宽与两种来源共用，保留整数换算余数。</summary>
internal sealed class VideoClock
{
    private long? previous;
    private long remainder;
    public uint NextSample(long time,long firstDuration)
    {
        if(time<0||firstDuration<=0)throw new InvalidDataException("视频采样时间无效");
        if(previous is { } last&&time<last)throw new InvalidDataException("视频时间戳倒退");
        long delta=previous.HasValue?Math.Max(1,time-previous.Value):firstDuration;
        // 超长断流限制单次RTP步长；正常的低更新率和两秒保活完整保留。
        long scaled=checked(Math.Min(delta,100_000_000)*90000+remainder);
        uint duration=checked((uint)Math.Clamp(scaled/10_000_000,1,900000));
        remainder=scaled%10_000_000;previous=time;return duration;
    }
}
