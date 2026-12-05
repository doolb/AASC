namespace VirtualDesktopClient.Media;

/// <summary>解码与呈现间保留少量已解码采样；队列满时释放最早的未处理采样。</summary>
internal sealed class LatestFrameQueue<T> : IDisposable where T : class, IDisposable
{
    private readonly object gate = new();
    private readonly AutoResetEvent changed = new(false);
    private readonly Queue<T> pending = new();
    private readonly int capacity;
    private bool closed;
    private long replaced;
    public long Replaced => Interlocked.Read(ref replaced);
    public bool IsFull { get { lock(gate)return pending.Count>=capacity; } }
    public LatestFrameQueue(int capacity=3) => this.capacity=capacity>0?capacity:throw new ArgumentOutOfRangeException(nameof(capacity));

    public void Put(T item)
    {
        T? old = null;
        lock (gate)
        {
            if (closed) { item.Dispose(); return; }
            if (pending.Count == capacity) { old = pending.Dequeue(); Interlocked.Increment(ref replaced); }
            pending.Enqueue(item);
            changed.Set();
        }
        old?.Dispose();
    }

    public T? Take(CancellationToken cancellation)
    {
        while (true)
        {
            lock (gate)
            {
                if (cancellation.IsCancellationRequested || closed) return null;
                if (pending.Count > 0) return pending.Dequeue();
            }
            if (WaitHandle.WaitAny(new[] { changed, cancellation.WaitHandle }) == 1) return null;
        }
    }

    public void Dispose()
    {
        T[] old;
        lock (gate) { closed = true; old = pending.ToArray(); pending.Clear(); changed.Set(); }
        foreach (var item in old) item.Dispose();
        changed.Dispose();
    }
}
