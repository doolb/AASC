using Android.Graphics;
using Android.Views;
using Android.Widget;
using VirtualDesktopClient.Media;
using VirtualDesktopClient.Native;

namespace VirtualDesktopClient.Android;

// 一块显示器绑定一个 Surface 和一套解码器。协议线程串行处理格式变化，UI 只汇报实际出现的首帧。
internal sealed class NativeVideoPane : Java.Lang.Object,TextureView.ISurfaceTextureListener
{
    private readonly FrameLayout parent;
    private readonly Action<int> shown;
    private readonly Action<Exception> failure;
    private readonly Action<string> report;
    private readonly TaskCompletionSource<Surface> ready=new(TaskCreationOptions.RunContinuationsAsynchronously);
    private Surface? output;
    private volatile PluginVideoPlayback? playback;
    private volatile int generation;
    private int presented,width,height;
    private volatile bool stopped;
    internal TextureView View {get;}
    internal long Displayed {get;private set;}
    internal string QueueInfo=>playback is {} p?$" · 排队 {p.LastWaitMs} ms · 跳过 {p.Skipped}":"";
    internal Task Ready=>ready.Task;

    internal NativeVideoPane(FrameLayout parent,Action<int> shown,Action<Exception> failure,Action<string> report)
    {
        this.parent=parent;this.shown=shown;this.failure=failure;this.report=report;
        View=new TextureView(parent.Context!){SurfaceTextureListener=this};
        parent.AddView(View,new FrameLayout.LayoutParams(-1,-1,GravityFlags.Center));
        parent.LayoutChange+=(_,_)=>Fit();
    }
    internal void Fit()
    {
        if(stopped || width==0 || height==0 || parent.Width<1 || parent.Height<1)return;
        double scale=Math.Min((double)parent.Width/width,(double)parent.Height/height);
        int w=Math.Max(1,(int)Math.Round(width*scale)),h=Math.Max(1,(int)Math.Round(height*scale));
        if(View.LayoutParameters is {} old && old.Width==w && old.Height==h)return;
        View.LayoutParameters=new FrameLayout.LayoutParams(w,h,GravityFlags.Center);
    }

    internal void Format(int gen,int w,int h)
    {
        if(stopped)return;
        // 同一屏幕转向后即使尺寸未变也要丢弃先前的预测帧，等新关键帧。
        var previous=playback;playback=null;
        previous?.DisposeAsync().AsTask().GetAwaiter().GetResult();
        if(stopped || output==null)return;
        generation=gen;
        View.Post(()=>{if(!stopped && gen==generation){width=w;height=h;Fit();}});
        playback=new PluginVideoPlayback(output,(_,_)=>{},report,e=>{if(!stopped && generation==gen)failure(e);});
    }
    internal void Feed(PhoneSample sample)
    {
        if(stopped || sample.Generation!=generation)return;
        playback?.FeedSample(new EncodedVideoSample(sample.Data,checked(sample.TimeUs*10),0,
            sample.KeyFrame,sample.Width,sample.Height,System.Diagnostics.Stopwatch.GetTimestamp()));
    }
    public void OnSurfaceTextureAvailable(SurfaceTexture texture,int w,int h)
    {
        if(stopped)return;
        output=new Surface(texture);ready.TrySetResult(output);
    }
    public void OnSurfaceTextureSizeChanged(SurfaceTexture texture,int w,int h){}
    public void OnSurfaceTextureUpdated(SurfaceTexture texture)
    {
        var current=playback;
        if(stopped || current==null || current.Submitted==0)return;
        Displayed++;
        int gen=generation;
        if(presented==gen)return;
        presented=gen;
        shown(gen);
    }
    public bool OnSurfaceTextureDestroyed(SurfaceTexture texture)
    {
        if(!stopped)failure(new IOException("视频表面已关闭，请重新连接"));
        return true;
    }
    internal async Task StopAsync()
    {
        stopped=true;
        View.SurfaceTextureListener=null;
        var old=playback;playback=null;
        if(old!=null)await old.DisposeAsync();
        output?.Release();output?.Dispose();output=null;
    }
}
