using Android.Media;
using Android.Views;
using VirtualDesktopClient.Media;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

/// <summary>接收回调按序解析完整样本，解码线程独占 MediaCodec，积压时丢弃旧参考链。</summary>
internal sealed class PluginVideoPlayback : IAsyncDisposable
{
    private readonly Surface surface;
    private readonly Action<int,int> size;
    private readonly Action<string> report;
    private readonly Action<Exception> failed;
    private readonly VideoSampleQueue queue=new(48,8*1024*1024,keepPrefix:true);
    private readonly CancellationTokenSource stop=new();
    private readonly Task worker;
    private readonly FragmentedMp4Reader reader=new();
    private MediaCodec? decoder;
    private readonly CodecRenderFeedback rendering=new();
    internal RenderReading Rendered=>rendering.Read();
    private readonly MediaCodec.BufferInfo info=new();
    private readonly VideoStartup startup=new();
    private long frames,reportedDrops;
    internal long Submitted=>Interlocked.Read(ref frames);
    internal long Skipped=>queue.Dropped;
    internal long LastWaitMs=>queue.LastWaitMs;
#if VD_TEST_PROFILE
    internal string RenderDiagnosis=>rendering.Diagnosis;
    internal bool StampOutput {get;set;}
#endif
    private int notified;
    private int width,height,disposed,configuredRotation;
    private volatile int requestedRotation;
    private EncodedVideoSample? lastKeyFrame;
    private string codec="";
    internal void SetRotation(int degrees) => requestedRotation = VideoRotation.Normalize(degrees);
    public PluginVideoPlayback(Surface surface,Action<int,int> size,Action<string> report,Action<Exception> failed)
    {
        this.surface=surface;this.size=size;this.report=report;this.failed=failed;
        startup.Start();reader.SampleReady+=queue.Add;worker=Task.Run(RunAsync);
    }
    // scrcpy 已在共享层完成分帧和参数集拼接。保持独立输入，避免经过 fMP4 解析器。
    internal void FeedSample(EncodedVideoSample sample)
    {
        if(stop.IsCancellationRequested||Volatile.Read(ref notified)!=0)return;
        startup.Data();
        queue.Add(sample);
    }
    public void Feed(ReadOnlyMemory<byte> bytes)
    {
        if(stop.IsCancellationRequested||Volatile.Read(ref notified)!=0)return;
        // WebSocket 接收回调串行执行，交给解析器复制未处理的部分。不能在任意网络块边界丢字节。
        try {if(bytes.Length>0)startup.Data();reader.Feed(bytes.Span);}
        catch(Exception error){NotifyFailure(error);}
    }
    private void NotifyFailure(Exception error)
    {
        if(!stop.IsCancellationRequested&&Interlocked.Exchange(ref notified,1)==0)failed(error);
    }
    private async Task RunAsync()
    {
        try {
            while(!stop.IsCancellationRequested){
                if(startup.Expired() is {} reason)throw new TimeoutException(reason);
                if(queue.TryTake(out var sample))Decode(sample);
                else {Drain();await Task.Delay(4,stop.Token);}
                long dropped=queue.Dropped;
                if(dropped>reportedDrops&&(reportedDrops==0||dropped-reportedDrops>=60)){
                    reportedDrops=dropped;
                    report($"解码积压，已跳过 {dropped} 帧，等待关键帧恢复。可降低视频分辨率");
                }
            }
        }catch(OperationCanceledException){}
        catch(Exception error){NotifyFailure(error);}
        finally{ReleaseDecoder();info.Dispose();queue.Dispose();}
    }
    private void Decode(EncodedVideoSample sample)
    {
        stop.Token.ThrowIfCancellationRequested();
        if(sample.KeyFrame)lastKeyFrame=sample;
        int wantRotation=requestedRotation;
        if(decoder==null||width!=sample.Width||height!=sample.Height||configuredRotation!=wantRotation){
            bool reconfigOnly=decoder!=null&&width==sample.Width&&height==sample.Height&&configuredRotation!=wantRotation;
            if(!sample.KeyFrame&&!reconfigOnly)throw new IOException("新视频缺少起始关键帧");
            ReleaseDecoder();width=sample.Width;height=sample.Height;configuredRotation=wantRotation;
            decoder=MediaCodec.CreateDecoderByType("video/avc")??throw new IOException("没有可用的 H.264 解码器");
            codec=decoder.Name??"MediaCodec";
            using var format=MediaFormat.CreateVideoFormat("video/avc",width,height);
            format.SetInteger(MediaFormat.KeyMaxInputSize,Math.Max(4*1024*1024,sample.Data.Length));
            if(configuredRotation!=0)format.SetInteger(MediaFormat.KeyRotation,configuredRotation);
            decoder.Configure(format,surface,null,MediaCodecConfigFlags.None);rendering.Start(decoder);decoder.Start();size(width,height);
            report($"MediaCodec {codec} · {width}×{height}"+(configuredRotation==0?"":$" · {configuredRotation}°"));
            if(reconfigOnly&&!sample.KeyFrame&&lastKeyFrame is {} kf&&kf.Width==width&&kf.Height==height)
                SubmitBuffer(kf);
        }
        SubmitBuffer(sample);
    }
    private void SubmitBuffer(EncodedVideoSample sample)
    {
        long deadline=Environment.TickCount64+2000;
        int index;
        while((index=decoder!.DequeueInputBuffer(0))<0){stop.Token.ThrowIfCancellationRequested();Drain();if(Environment.TickCount64>deadline)throw new IOException("MediaCodec 输入等待超时");Thread.Sleep(2);}
        using var buffer=decoder.GetInputBuffer(index)??throw new IOException("MediaCodec 输入缓冲不可用");buffer.Clear();
        if(buffer.Remaining()<sample.Data.Length)throw new IOException("视频帧超过解码缓冲容量");
        buffer.Put(sample.Data);decoder.QueueInputBuffer(index,0,sample.Data.Length,sample.Time/10,MediaCodecBufferFlags.None);Drain();
    }
    private void Drain()
    {
        if(decoder==null)return;
        for(int n=0;n<32;n++){
            int index=decoder.DequeueOutputBuffer(info,0);
            if(index==(int)MediaCodecInfoState.OutputFormatChanged){// Surface 由解码器执行裁剪；视图使用容器声明的可见尺寸，避免 540 被对齐成 544 后拉伸。
                size(width,height);continue;}
            if(index<0)return;
#if VD_TEST_PROFILE
            // 仅供独立包显式启用。用当前单调时间释放，核对厂商的两种回报路径。
            if(StampOutput)decoder.ReleaseOutputBuffer(index,Java.Lang.JavaSystem.NanoTime());
            else
#endif
            decoder.ReleaseOutputBuffer(index,true);
            startup.Frame();Interlocked.Increment(ref frames);
            if(frames==1||frames%30==0){string text=$"MediaCodec {codec} · {width}×{height} · 已提交 {frames} 帧 · 跳过 {queue.Dropped} 帧 · {Rendered.Label}";report(text);global::Android.Util.Log.Info("VDPluginVideo",text);}
        }
    }
    private void ReleaseDecoder()
    {
        var current=decoder;decoder=null;
        if(current==null)return;
        rendering.Stop(current);
        try{current.Stop();}catch(Exception){}
        finally{current.Release();current.Dispose();}
    }
    public async ValueTask DisposeAsync(){if(Interlocked.Exchange(ref disposed,1)!=0)return;stop.Cancel();await worker;stop.Dispose();}
}
