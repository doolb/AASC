using System.Diagnostics;

namespace VirtualDesktopClient.Media;

// 固定直方图避免每帧分配；统计只使用本机单调时钟，不把网络两端时钟相减。
internal sealed class FrameTiming
{
    private readonly object gate=new();
    private readonly long[] histogram=new long[60001];
    private long previous,count,over100,over250,over500;
    private double maximum,last;
    public void Tick()
    {
        long now=Stopwatch.GetTimestamp();
        lock(gate){if(previous!=0)AddLocked((now-previous)*1000d/Stopwatch.Frequency);previous=now;}
    }
    public void Add(double milliseconds){lock(gate)AddLocked(milliseconds);}
    public void Reset(){lock(gate){Array.Clear(histogram);previous=count=over100=over250=over500=0;maximum=last=0;}}
    public double MaximumMilliseconds { get { lock(gate)return maximum; } }
    public double LastMilliseconds { get { lock(gate)return last; } }
    private void AddLocked(double ms)
    {
        last=ms;
        histogram[(int)Math.Clamp(Math.Ceiling(ms),0,histogram.Length-1)]++;count++;maximum=Math.Max(maximum,ms);
        if(ms>100)over100++;if(ms>250)over250++;if(ms>500)over500++;
    }
    public object Snapshot()
    {
        lock(gate){long seen=0;int p50=0,p95=0;bool found=false;
            for(int i=0;i<histogram.Length;i++){seen+=histogram[i];if(!found&&seen>=Math.Max(1,(long)Math.Ceiling(count*.5))){p50=i;found=true;}if(seen>=Math.Max(1,(long)Math.Ceiling(count*.95))){p95=i;break;}}
            return new{count,p50Ms=p50,p95Ms=p95,maxMs=maximum,over100,over250,over500};}
    }
}
