#if VD_TEST_PROFILE
using System.Reflection;
using Android.Views;

namespace VirtualDesktopClient.Android;

internal sealed partial class DirectSession
{
    private bool silentLoopback;

    // 只在独立验收包走本进程回环。使用正式接收回调和播放器，禁止调用原厂发现及四路建连。
    internal async Task<(long Received,long Written,int Head,long? Tcp,long? Silence,long Valid,string Output)> TestAudioAsync(bool encrypted,Action check)
    {
        if(runStarted!=0||disposed||channels.Count!=0||audio!=null)throw new InvalidOperationException();
        LanTest=silentLoopback=true;
        var net=Assembly.Load("VirtualDesktop.Net");
        var args=net.GetType("VirtualDesktop.Net.AudioSampleEventArgs",true)!;
        var invalid=Activator.CreateInstance(args)!;
        foreach(int length in new[]{0,-1,3,1024*1024+4,4}){
            args.GetField("DataSize")!.SetValue(invalid,length);
            OnAudio(invalid);
        }
        if(audio!=null||pcmReceived!=0||pcmWritten!=0||pcmCallbacks!=5||pcmRejected!=5||PlaybackOutput()!="na")
            throw new InvalidDataException("非法样本处理出错");
        var result=await AudioLoopback.RunAsync(net,encrypted,140,check,Listen,OnAudio);
        int received=result.Payload;
        check();
        lock(gate)
        lock(audioGate){
            int head=audio?.PlaybackHeadPosition??0;
            if(!pcmNotSilent||pcmReceived!=received||pcmWritten<=0||pcmWritten>received||head<=0||head*4L>pcmWritten)
                throw new InvalidDataException("原协议回环未确认播放");
            if(pcmCallbacks!=145||pcmRejected!=5)throw new InvalidDataException("音频回调计数错误");
            return (pcmReceived,pcmWritten,head,result.Transport,result.Silence,pcmCallbacks-pcmRejected,PlaybackOutput());
        }
    }
}

public sealed partial class UnifiedActivity
{
    private async Task ProbeOriginalAudioAsync(Surface surface)
    {
        // 统一入口通常只需插件。独立音频测试先复用原协议页的私有程序集加载流程。
        CheckIdle();
        await Task.Run(()=>VendorLoader.Initialize(Assets!,CacheDir!.AbsolutePath,FilesDir!.AbsolutePath));
        CheckIdle();
        Record("pcm ready");
        foreach(bool encrypted in new[]{false,true}){
            CheckIdle();
            int payload=0;
            var session=new DirectSession(surface,_=>{},(_,_,_)=>{},_=>{},n=>Interlocked.Add(ref payload,n));
            long start=Environment.TickCount64;
            try{
                var result=await session.TestAudioAsync(encrypted,CheckIdle);
                RequireTest(payload==result.Received);
                Record($"pcm {(encrypted?1:0)} {payload} {result.Written} {result.Head} {Environment.TickCount64-start} {result.Tcp??-1} {result.Silence??-1} {result.Valid} route {result.Output}");
            }
            finally{
                session.Dispose();await session.Released.WaitAsync(TimeSpan.FromSeconds(4));
            }
            // 全程没有视频首帧，关闭时仍应获得音频快照，且不会打印真实直连的提前断开标记。
            var closed=session.ClosedPcm??throw new InvalidDataException("未收到本轮关闭快照");
            RequireTest(closed is {Count:145,Rejected:5}&&closed.Received==payload&&
                closed.Written>0&&closed.Written<=payload);
            Record($"pcm closed {(encrypted?1:0)} route {closed.Output}");
        }
    }
}
#endif
