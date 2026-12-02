using Android.Media;
using Android.Views;
using System.Collections.Concurrent;
using System.Diagnostics;
using VirtualDesktopClient.Media;

namespace VirtualDesktopClient.Android;

/// <summary>网络线程只投递有界 fMP4 块；解码器与解析器由同一工作线程独占，停止时等待资源释放。</summary>
internal sealed class PluginVideoPlayback : IAsyncDisposable
{
    private readonly Surface surface;
    private readonly Action<int,int> size;
    private readonly Action<string> report;
    private readonly Action<Exception> failed;
    private readonly ConcurrentQueue<byte[]> queue=new();
    private readonly CancellationTokenSource stop=new();
    private readonly Task worker;
    private readonly FragmentedMp4Reader reader=new();
    private MediaCodec? decoder;
    private readonly MediaCodec.BufferInfo info=new();
    private long queuedBytes,frames;
    private int width,height,disposed;
    private string codec="";
    public PluginVideoPlayback(Surface surface,Action<int,int> size,Action<string> report,Action<Exception> failed)
    {
        this.surface=surface;this.size=size;this.report=report;this.failed=failed;
        reader.SampleReady+=Decode;worker=Task.Run(RunAsync);
    }
    public void Feed(ReadOnlyMemory<byte> bytes)
    {
        if(stop.IsCancellationRequested)return;
        if(Interlocked.Add(ref queuedBytes,bytes.Length)>8*1024*1024){Interlocked.Add(ref queuedBytes,-bytes.Length);throw new IOException("插件视频积压超过 8 MB，请降低分辨率");}
        queue.Enqueue(bytes.ToArray());
    }
    private async Task RunAsync()
    {
        try {
            while(!stop.IsCancellationRequested){if(queue.TryDequeue(out var bytes)){Interlocked.Add(ref queuedBytes,-bytes.Length);reader.Feed(bytes);}else await Task.Delay(3,stop.Token);Drain();}
        }catch(OperationCanceledException){}
        catch(Exception error){if(!stop.IsCancellationRequested)failed(error);}
        finally{ReleaseDecoder();info.Dispose();while(queue.TryDequeue(out _)){}Interlocked.Exchange(ref queuedBytes,0);}
    }
    private void Decode(EncodedVideoSample sample)
    {
        stop.Token.ThrowIfCancellationRequested();
        if(decoder==null||width!=sample.Width||height!=sample.Height){
            if(!sample.KeyFrame)throw new IOException("新视频缺少起始关键帧");
            ReleaseDecoder();width=sample.Width;height=sample.Height;
            decoder=MediaCodec.CreateDecoderByType("video/avc")??throw new IOException("没有可用的 H.264 解码器");
            codec=decoder.Name??"MediaCodec";
            using var format=MediaFormat.CreateVideoFormat("video/avc",width,height);
            format.SetInteger(MediaFormat.KeyMaxInputSize,4*1024*1024);
            decoder.Configure(format,surface,null,MediaCodecConfigFlags.None);decoder.Start();size(width,height);
            report($"MediaCodec {codec} · {width}×{height}");
        }
        long deadline=Environment.TickCount64+2000;
        int index;
        while((index=decoder.DequeueInputBuffer(0))<0){stop.Token.ThrowIfCancellationRequested();Drain();if(Environment.TickCount64>deadline)throw new IOException("MediaCodec 输入等待超时");Thread.Sleep(2);}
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
            decoder.ReleaseOutputBuffer(index,true);frames++;
            if(frames==1||frames%30==0){string text=$"MediaCodec {codec} · {width}×{height} · 已呈现 {frames} 帧";report(text);global::Android.Util.Log.Info("VDPluginVideo",text);}
        }
    }
    private void ReleaseDecoder(){var current=decoder;decoder=null;if(current==null)return;try{current.Stop();}catch(Exception){}finally{current.Release();current.Dispose();}}
    public async ValueTask DisposeAsync(){if(Interlocked.Exchange(ref disposed,1)!=0)return;stop.Cancel();await worker;stop.Dispose();}
}
