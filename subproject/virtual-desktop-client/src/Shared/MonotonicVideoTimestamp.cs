namespace VirtualDesktopClient.Shared;

/// <summary>将本机单调时钟转为MediaCodec所需的绝对微秒；同刻回调也必须有不同的提交时间。</summary>
internal sealed class MonotonicVideoTimestamp
{
    private readonly long frequency;
    private long previous = -1;

    internal MonotonicVideoTimestamp(long frequency)
    {
        if (frequency <= 0) throw new ArgumentOutOfRangeException(nameof(frequency));
        this.frequency = frequency;
    }

    // 由解码器锁保护调用；保留绝对单调时钟基准，方便计算本机提交到呈现耗时。
    internal long Next(long ticks)
    {
        if (ticks < 0) throw new ArgumentOutOfRangeException(nameof(ticks));
        long current = checked((long)(ticks * (1_000_000d / frequency)));
        previous = Math.Max(checked(previous + 1), current);
        return previous;
    }

    internal void Reset() => previous = -1;
}
