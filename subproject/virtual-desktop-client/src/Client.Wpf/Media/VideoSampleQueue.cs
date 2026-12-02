using System.Collections.Concurrent;

namespace VirtualDesktopClient.Media;

// 实时流不能在解码排队时阻塞网络线程。积压时只从独立 IDR 恢复，绝不直接继续依赖丢失帧的 P 帧。
internal sealed class VideoSampleQueue : IDisposable
{
    private readonly BlockingCollection<EncodedVideoSample> frames=new(8);
    private readonly object gate=new();
    private bool needKey;
    public long Dropped { get; private set; }
    public int Count=>frames.Count;
    public void Add(EncodedVideoSample frame)
    {
        lock(gate){
            if(needKey&&!frame.KeyFrame){Dropped++;return;}
            if(frame.KeyFrame&&frames.Count>=2){while(frames.TryTake(out _))Dropped++;}
            if(frames.TryAdd(frame)){needKey=false;return;}
            while(frames.TryTake(out _))Dropped++;
            needKey=true;Dropped++;
        }
    }
    public IEnumerable<EncodedVideoSample> Read(CancellationToken token)=>frames.GetConsumingEnumerable(token);
    public void Dispose()=>frames.Dispose();
}
