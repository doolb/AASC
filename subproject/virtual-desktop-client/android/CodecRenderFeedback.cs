using Android.Media;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

// 每个解码器独享一代监听。只持有统计对象，不持有页面或 Surface，防止迟到回调延长会话生命周期。
internal sealed class CodecRenderFeedback
{
    private readonly RenderFeedback history=new();
    private sealed class Listener(RenderFeedback target,int generation):Java.Lang.Object,MediaCodec.IOnFrameRenderedListener
    {
#if VD_TEST_PROFILE
        private int seen,end,negative,zero;
        internal string Diagnosis=>$"{seen} {end} {negative} {zero}";
#endif
        public void OnFrameRendered(MediaCodec? codec,long presentationTimeUs,long nanoTime)
        {
#if VD_TEST_PROFILE
            // 独立验收版只输出首次通知的有效性。区分未回调与回调到达后被时间戳校验拒绝。
            if(presentationTimeUs==long.MaxValue)Interlocked.Increment(ref end);
            if(nanoTime<0)Interlocked.Increment(ref negative);
            if(nanoTime==0)Interlocked.Increment(ref zero);
            if(Interlocked.Increment(ref seen)==1)
                global::Android.Util.Log.Info("VDIdle","render callback "+(presentationTimeUs!=long.MaxValue&&nanoTime>0));
#endif
            if(presentationTimeUs!=long.MaxValue)target.Frame(generation,nanoTime);
        }
    }
    private Listener? current;
#if VD_TEST_PROFILE
    internal string Diagnosis=>current?.Diagnosis??"0 0 0 0";
#endif
    private global::Android.OS.Handler? mainHandler;
    internal void Start(MediaCodec codec)
    {
        var observer=new Listener(history,history.Reset());
        try{
            // 在非 Looper 解码线程注册时明确指定主线程队列，回调中只做定长计数。
            mainHandler=new global::Android.OS.Handler(global::Android.OS.Looper.MainLooper!);
            codec.SetOnFrameRenderedListener(observer,mainHandler);
            current=observer;
        }catch(Exception){
            mainHandler?.Dispose();mainHandler=null;
            history.Reset();
            global::Android.Util.Log.Warn("VDClient","当前解码器未提供渲染回报");
        }
    }
    internal void Stop(MediaCodec? codec)
    {
        if(current==null)return;
        history.Reset();current=null;
        try{codec?.SetOnFrameRenderedListener(null,null);}catch(Exception){}
        finally{mainHandler?.Dispose();mainHandler=null;}
    }
    internal RenderReading Read()=>history.Read(Java.Lang.JavaSystem.NanoTime());
}
