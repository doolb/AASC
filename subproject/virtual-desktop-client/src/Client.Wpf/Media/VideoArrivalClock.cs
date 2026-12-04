using System.Diagnostics;

namespace VirtualDesktopClient.Media;

/// <summary>原协议可变采样使用本机单调到达时钟；不假定60FPS，不推断跨机器时差。</summary>
internal sealed class VideoArrivalClock(long frequency)
{
    private long first,previous,count,lastTimestamp;
    internal VideoArrivalClock():this(Stopwatch.Frequency) { }
    internal (long Time,long Duration) Next(long timestamp)
    {
        if(count++==0) {first=lastTimestamp=timestamp;return (0,166667);}
        lastTimestamp=Math.Max(lastTimestamp,timestamp);
        long next=Math.Max(previous+1,(long)((lastTimestamp-first)*10_000_000d/frequency));
        long duration=next-previous;previous=next;return (next,duration);
    }
    internal double ElapsedSeconds => count<2?0:(lastTimestamp-first)/(double)frequency;
}
