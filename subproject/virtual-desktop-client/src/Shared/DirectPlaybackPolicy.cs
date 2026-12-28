namespace VirtualDesktopClient.Shared;

/// <summary>
/// 原协议逐帧携带马达状态。无变化的零振幅不应反复跨线程投递，非零时要早于 Android
/// 120ms 单次振动期限续振。每个 DirectSession 各自持有一份状态，停止不能被节流吞掉。
/// </summary>
internal sealed class DirectPlaybackPolicy
{
    private const int BytesPerMillisecond = 48 * 2 * sizeof(short);
    // 原协议每 10 ms 送包。实机冷启动后可比预填少约 40 ms，给 80 ms 的到达抖动另留两个包。
    private const int PrebufferBytes = BytesPerMillisecond * 140;
    private const int CapacityBytes = PrebufferBytes + 20 * BytesPerMillisecond;
    private (float Left, float Right) motors;
    private long sentAt;
    private int queued;

    internal static int BufferBytes(int required)
    {
        if (required <= 0) throw new InvalidOperationException("系统未提供可用的 PCM 缓冲区");
        // 48 kHz 双声道、每个采样帧 4 字节，额外保证最小缓冲按整个采样帧对齐。
        return checked((Math.Max(CapacityBytes, required) + 3) & ~3);
    }

    internal bool SendFeedback((float Left, float Right) next, long milliseconds)
    {
        if (motors == next && (next == (0f, 0f) || milliseconds - sentAt < 75)) return false;
        motors = next;
        sentAt = milliseconds;
        return true;
    }

    // 只计 AudioTrack 已接受的 PCM。部分写入和非阻塞队列忙时都不能提前启动。
    internal bool BeginAudio(int accepted)
    {
        if (accepted <= 0 || queued >= PrebufferBytes) return false;
        queued += Math.Min(accepted, PrebufferBytes - queued);
        return queued == PrebufferBytes;
    }
}
