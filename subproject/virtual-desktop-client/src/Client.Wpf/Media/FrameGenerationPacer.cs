namespace VirtualDesktopClient.Media;

/// <summary>按用户目标与显示刷新率分配呈现周期，不改变帧生成倍率。</summary>
internal sealed class FrameGenerationPacer
{
    private double fraction;
    private double lastRefresh, lastTarget;

    public (int SyncInterval, double ExtraDelayMilliseconds) Next(double refreshRate, int targetFps)
    {
        if (refreshRate < 24 || refreshRate > 360) refreshRate = 60;
        double target = targetFps <= 0 ? refreshRate : Math.Min(targetFps, refreshRate);
        if (target < 1) target = refreshRate;
        if (lastRefresh != refreshRate || lastTarget != target) { fraction = 0; lastRefresh = refreshRate; lastTarget = target; }
        double periods = refreshRate / target;
        // DXGI 单次同步最多四个刷新周期，更高比值由呈现线程补充等待。
        double dxgiPeriods = Math.Min(4, periods);
        int syncInterval = (int)Math.Floor(dxgiPeriods);
        fraction += dxgiPeriods - syncInterval;
        if (fraction >= 1 - 1e-9) { syncInterval++; fraction -= 1; }
        return (Math.Clamp(syncInterval, 1, 4), Math.Max(0, periods - 4) * 1000 / refreshRate);
    }
}
