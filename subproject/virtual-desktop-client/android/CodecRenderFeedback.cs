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
    private global::Android.OS.HandlerThread? thread;
    private global::Android.OS.Handler? handler;

    private void StopHandler()
    {
        // 先让消息队列安全退出。已被投递的消息属于旧代，只能访问已失效的统计对象。
        try { thread?.QuitSafely(); }
        finally
        {
            handler?.Dispose();
            thread?.Dispose();
            handler = null;
            thread = null;
        }
    }

    internal void Start(MediaCodec codec)
    {
        var observer=new Listener(history,history.Reset());
        try{
            // 真实解码器每秒可能回调数十次。使用对应解码器的私有 Looper，
            // 避免主线程在触控、窗口切换与 JNI 渲染统计之间来回切换。
            thread = new global::Android.OS.HandlerThread("VDRenderFeedback");
            thread.Start();
            handler = new global::Android.OS.Handler(thread.Looper ?? throw new InvalidOperationException("渲染统计线程不可用"));
            codec.SetOnFrameRenderedListener(observer, handler);
            current=observer;
        }catch(Exception){
            StopHandler();
            history.Reset();
            global::Android.Util.Log.Warn("VDClient","当前解码器未提供渲染回报");
        }
    }
    internal void Stop(MediaCodec? codec)
    {
        if(current==null)return;
        history.Reset();current=null;
        try{codec?.SetOnFrameRenderedListener(null,null);}catch(Exception){}
        finally{StopHandler();}
    }
    internal RenderReading Read()=>history.Read(Java.Lang.JavaSystem.NanoTime());
}
