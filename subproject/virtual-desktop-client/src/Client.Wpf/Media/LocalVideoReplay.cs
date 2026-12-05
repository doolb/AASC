using System.Diagnostics;

namespace VirtualDesktopClient.Media;

/// <summary>离线诊断按 MP4 时间戳投喂原播放器；循环时保持解码时间连续，不开启网络自捕获。</summary>
internal sealed class LocalVideoReplay
{
    public long Frames;
    private long started;
    public double Fps=>started==0?0:Interlocked.Read(ref Frames)/Stopwatch.GetElapsedTime(started).TotalSeconds;
    public async Task RunAsync(NativePlayback playback,string clip,CancellationToken cancellation,int burst=1)
    {
        var samples=new List<EncodedVideoSample>();var parser=new FragmentedMp4Reader();parser.SampleReady+=samples.Add;
        using(var input=File.OpenRead(clip)){var buffer=new byte[65536];int count;while((count=await input.ReadAsync(buffer,cancellation))>0)parser.Feed(buffer.AsSpan(0,count));parser.Complete();}
        if(samples.Count<30)throw new InvalidDataException("测试片段不足30帧");
        started=Stopwatch.GetTimestamp();long duration=samples[^1].Time+samples[^1].Duration-samples[0].Time;
        if(burst<1||burst>8)throw new ArgumentOutOfRangeException(nameof(burst));
        for(long cycle=0;;cycle++)for(int index=0;index<samples.Count;index++)
        {
            var sample=samples[index];var batchStart=samples[index-index%burst];
            // 回放探针可模拟网络将多帧成批送达，同时保留原始视频时间戳。
            double wait=(cycle*duration+batchStart.Time-samples[0].Time)/10000d-Stopwatch.GetElapsedTime(started).TotalMilliseconds;
            if(wait>0)await Task.Delay(TimeSpan.FromMilliseconds(wait),cancellation);
            cancellation.ThrowIfCancellationRequested();playback.FeedSample(sample with{Time=sample.Time+cycle*duration});Interlocked.Increment(ref Frames);
        }
    }
}
