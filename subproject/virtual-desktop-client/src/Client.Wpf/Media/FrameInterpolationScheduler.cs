namespace VirtualDesktopClient.Media;

/// <summary>按相邻源帧时间间隔计算总输出槽位；固定 ×2 与目标补帧互不自动切换。</summary>
internal sealed class FrameInterpolationScheduler
{
    private bool hasPrevious, previousFixed;
    private long previous;
    private double remainder, previousTarget;

    public int Next(long timestamp100ns, double targetFps, bool fixedX2)
    {
        if (!hasPrevious) { hasPrevious=true;previous=timestamp100ns;previousFixed=fixedX2;previousTarget=targetFps;return 1; }
        double elapsed=(double)timestamp100ns-previous;previous=timestamp100ns;
        if (elapsed<=0 || !double.IsFinite(targetFps) || targetFps<=0) { remainder=0;return 1; }
        if (previousFixed!=fixedX2 || previousTarget!=targetFps) { remainder=0;previousFixed=fixedX2;previousTarget=targetFps; }
        if (fixedX2) return 2;
        double exact=elapsed*targetFps/10_000_000d+remainder;
        if (!double.IsFinite(exact) || exact>=int.MaxValue) { remainder=0;return int.MaxValue; }
        int slots=(int)Math.Floor(exact+1e-9);
        if (slots<1) { remainder=0;return 1; }
        remainder=exact-slots;
        return slots;
    }

    public void Reset() { hasPrevious=false;remainder=0; }
}
