namespace VirtualDesktopClient.Media;

// 实时流不能在解码排队时阻塞网络线程；队列按帧数和字节双重限额，溢出只从独立 IDR 恢复。
internal sealed class VideoSampleQueue : IDisposable
{
    internal const int MaximumFrames=64;
    internal const long MaximumBytes=64L*1024*1024;
    private readonly bool keepPrefix;
    private readonly int frameLimit;
    private readonly long byteLimit;
    internal VideoSampleQueue(int frameLimit=MaximumFrames,long byteLimit=MaximumBytes,bool keepPrefix=false)
    {
        if(frameLimit is <1 or >MaximumFrames||byteLimit is <1 or >MaximumBytes)throw new ArgumentOutOfRangeException();
        this.keepPrefix=keepPrefix;this.frameLimit=frameLimit;this.byteLimit=byteLimit;
    }
    private readonly Queue<EncodedVideoSample> frames=new();
    private readonly object gate=new();
    private bool needKey,closed;
    private long bytes,dropped,overflows;
    private int highWater;
    public long Dropped { get { lock(gate)return dropped; } }
    public long Overflows { get { lock(gate)return overflows; } }
    public int HighWater { get { lock(gate)return highWater; } }
    public int Count { get { lock(gate)return frames.Count; } }
    private long lastWait;
    public long LastWaitMs { get { lock(gate)return lastWait; } }
    private EncodedVideoSample TakeLocked()
    {
        var frame=frames.Dequeue();
        bytes-=frame.Data.LongLength;
        lastWait=frame.ReceivedTimestamp>0?
            Math.Max(0,(long)System.Diagnostics.Stopwatch.GetElapsedTime(frame.ReceivedTimestamp).TotalMilliseconds):0;
        return frame;
    }

    private void ClearLocked()
    {
        dropped+=frames.Count;frames.Clear();bytes=0;
    }

    public void Add(EncodedVideoSample frame)
    {
        lock(gate)
        {
            if(closed)return;
            if(needKey&&!frame.KeyFrame){dropped++;return;}
            // 有更新的关键帧时，可安全舍弃先前积压的完整参考链。
            if(frame.KeyFrame&&frames.Count>0&&(needKey||frames.Count>=2||frames.Count>=frameLimit||frame.Data.LongLength>byteLimit-bytes))ClearLocked();
            if(frames.Count>=frameLimit||frame.Data.LongLength>byteLimit-bytes)
            {
                // 已排队的前缀仍可独立解码。移动端保留这段前缀，避免在每个 GOP 中间冻结。
                if(!keepPrefix)ClearLocked();
                needKey=true;dropped++;overflows++;return;
            }
            frames.Enqueue(frame);bytes+=frame.Data.LongLength;needKey=false;
            highWater=Math.Max(highWater,frames.Count);Monitor.Pulse(gate);
        }
    }

    // Android 解码器需要在没有新输入时继续读取已完成的输出，不能无限阻塞在队列上。
    public bool TryTake(out EncodedVideoSample frame)
    {
        lock(gate){
            if(closed||frames.Count==0){frame=null!;return false;}
            frame=TakeLocked();return true;
        }
    }

    public IEnumerable<EncodedVideoSample> Read(CancellationToken token)
    {
        using var registration=token.Register(()=>{lock(gate)Monitor.PulseAll(gate);});
        while(true)
        {
            EncodedVideoSample frame;
            lock(gate)
            {
                while(frames.Count==0&&!closed&&!token.IsCancellationRequested)Monitor.Wait(gate);
                token.ThrowIfCancellationRequested();
                if(closed)yield break;
                frame=TakeLocked();
            }
            yield return frame;
        }
    }

    public void Dispose()
    {
        lock(gate){closed=true;frames.Clear();bytes=0;Monitor.PulseAll(gate);}
    }
}
