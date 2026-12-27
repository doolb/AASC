#if VD_TEST_PROFILE
using Android.Views;
using SystemClock=Android.OS.SystemClock;

namespace VirtualDesktopClient.Android;

// 仅独立调试包由已授权 ADB 在私有目录投递一次性本机端口。禁止通过 Intent 启动自测、指定远端或传递任意脚本。
public sealed partial class UnifiedActivity
{
    private bool idleTest,interrupted;
    private bool waitingFocus,stampOutput;
    private static void Record(string value)=>global::Android.Util.Log.Info("VDIdle",value);
    public override bool DispatchTouchEvent(MotionEvent? ev)
    {
        if(!idleTest)return base.DispatchTouchEvent(ev);
        interrupted=true;
        return true;
    }
    public override bool DispatchTrackballEvent(MotionEvent? ev)
    {
        if(!idleTest)return base.DispatchTrackballEvent(ev);
        interrupted=true;
        return true;
    }
    private void CheckIdle()
    {
        if(!idleTest||interrupted||!foreground||!HasWindowFocus||IsDestroyed||IsFinishing)
            throw new OperationCanceledException();
    }
    private async Task WaitForTest(Func<bool> ok,int timeout=8000)
    {
        long deadline=Environment.TickCount64+timeout;
        while(!ok()){
            if(!waitingFocus||interrupted)CheckIdle();
            if(Environment.TickCount64>deadline)throw new TimeoutException();
            await Task.Delay(40);
        }
        CheckIdle();
    }
    private async Task TouchTest(bool drag)
    {
        long start=SystemClock.UptimeMillis();
        void Emit(MotionEventActions action,float x){
            CheckIdle();
            using var input=MotionEvent.Obtain(start,SystemClock.UptimeMillis(),action,
                pluginSurface.Width*x,pluginSurface.Height*.55f,MetaKeyStates.None)!;
            // 直接投递给本包的视频控件，不能触及任何其他窗口或系统手势。
            if(!pluginSurface.DispatchTouchEvent(input))throw new InvalidOperationException();
        }
        Emit(MotionEventActions.Down,.4f);
        if(drag){await Task.Delay(460);Emit(MotionEventActions.Move,.55f);}
        await Task.Delay(85);Emit(MotionEventActions.Up,drag?.55f:.4f);
        await Task.Delay(145);CheckIdle();
    }
    private async void BeginIdleTest()
    {
        if(PackageName!="com.aasc.virtualdesktopclient.validation")return;
        string filename=System.IO.Path.Combine(FilesDir!.AbsolutePath,"vd-idle-port");
        if(!File.Exists(filename))return;
        string phase="start";
        try{
            string value=File.ReadAllText(filename).Trim();
            File.Delete(filename);
            if(value=="desktop")
            {
                phase="desktop";
                await ProbeStandaloneAsync();
                Record("desktop passed");
                return;
            }
            if(cardProbe!=null){
                phase="cards";
                try{await ProbeCardsAsync(value);}
                finally{if(File.Exists(cardProbe))File.Delete(cardProbe);}
                Record("cards passed");return;
            }
            if(value=="form"){phase="form";await OpenValidationFormAsync();return;}
            var fields=value.Split(' ');int other=0;
            if(fields.Length==3&&fields[0]=="private-clipboard"){
                phase="clipboard";await ProbeClipboardAsync(fields[1],fields[2]);Record("clip passed");return;
            }
            if(fields.Length==3&&fields[0]=="assist"){
                phase="assist";await ProbeAssistanceAsync(fields[1],fields[2]);Record("assist passed");return;
            }
            if(fields.Length==3&&fields[1] is "tunnel" or "turnudp" or "turntcp"){
                if(!int.TryParse(fields[0],out int setup)||setup is <1024 or >65535||
                    fields[2].Length!=32||!fields[2].All(char.IsAsciiHexDigitLower))return;
                phase="tunnel";idleTest=waitingFocus=true;
                await WaitForTest(()=>foreground&&HasWindowFocus);
                waitingFocus=false;
                await ProbeTunnelAsync(setup,fields[2],fields[1]);CheckIdle();
                Record("tunnel passed");return;
            }
            bool ink=fields.Length==4&&fields[1]=="ink";
            if(ink){
                if(fields[2].Length!=32||!fields[2].All(char.IsAsciiHexDigitLower)||
                    fields[3].Length!=12||!fields[3].All(char.IsAsciiHexDigitUpper))return;
                value=fields[0];
            }
            bool retry=fields.Length==4&&fields[1]=="recovery";
            bool workflow=fields.Length==4&&fields[1] is "workflow" or "recovery" or "typing";
            if(workflow){
                if(!int.TryParse(fields[2],out other)||other is <1024 or >65535||fields[3].Length!=32||
                    !fields[3].All(char.IsAsciiHexDigitLower))return;
                value=fields[0];
            }
            bool directAudio=value.EndsWith(" pcm",StringComparison.Ordinal);
            if(directAudio)value=value[..^4];
            bool testMapping=value.EndsWith(" mapping",StringComparison.Ordinal);
            if(testMapping)value=value[..^8];
            bool testHandle=value.EndsWith(" tools",StringComparison.Ordinal);
            if(testHandle)value=value[..^6];
            stampOutput=value.EndsWith(" stamp",StringComparison.Ordinal);
            if(stampOutput)value=value[..^6];
            bool pip=value.EndsWith(" pip",StringComparison.Ordinal);
            if(pip)value=value[..^4];
            if(!int.TryParse(value,out int number)||number is <1024 or >65535)return;
            idleTest=waitingFocus=true;
            await WaitForTest(()=>foreground&&HasWindowFocus);
            waitingFocus=false;
            phase="connect";
            address.Text="127.0.0.1";port.Text=number.ToString();token.Text=ink?fields[2]:"";
            connect.PerformClick();
            await WaitForTest(()=>!connecting&&pluginStart.Enabled&&pluginSurface.Holder?.Surface?.IsValid==true);
            if(!CanControl||!audio.Enabled)throw new InvalidOperationException();
            if(retry){
                phase="startup";
                var original=session;
                foreach(var item in new[]{(title:"未收到视频数据",limit:55000,min:39500),(title:"未输出首帧",limit:27000,min:14500)}){
                    long attempt=Environment.TickCount64;
                    pluginStart.PerformClick();
                    await WaitForTest(()=>pluginPlayback==null&&pluginStart.Enabled&&
                        (pluginVideoStatus.Text??"").Contains(item.title),item.limit);
                    long cost=Environment.TickCount64-attempt;
                    RequireTest(cost>=item.min&&session==original);
                    Record("workflow timeout "+cost);
                }
            }
            phase="video";
            long started=Environment.TickCount64;
            pluginStart.PerformClick();
            await WaitForTest(()=>pluginPlayback?.Submitted>0,15000);
            long first=Environment.TickCount64-started;
            Record("video first="+first);
            phase="audio";
            if(!audio.Checked)audio.PerformClick();
            await WaitForTest(()=>reportedPcm&&output?.PlaybackHeadPosition>0);
            int initial=output!.PlaybackHeadPosition;
            long begin=Environment.TickCount64;
            phase="touch";
            await TouchTest(false);
            videoPointer!.PressMode();await TouchTest(true);
            videoPointer.PressMode();await TouchTest(true);
            videoPointer.PressMode();
            Record("view on");viewOnly.PerformClick();
            await TouchTest(false);await Task.Delay(350);CheckIdle();
            viewOnly.PerformClick();Record("view off");
            phase="steady";
            await WaitForTest(()=>Environment.TickCount64-begin>=8500);
            long elapsed=Environment.TickCount64-begin;
            int played=output.PlaybackHeadPosition-initial;
            long frames=pluginPlayback!.Submitted;
            var visible=pluginPlayback.Rendered;
            Record("callback counts "+pluginPlayback.RenderDiagnosis+" "+pluginPlayback.StampOutput);
            Record($"render {visible.Total} {visible.Count} {visible.FirstNs} {visible.LastNs} {Java.Lang.JavaSystem.NanoTime()}");
            Record($"steady ms={elapsed} samples={played} frames={frames} dropped={pluginPlayback.Skipped}");
            if(played<=0||frames<30)throw new InvalidOperationException();
            if(testMapping){
                phase="tablet";await ProbeTabletAsync();
                phase="library";await keyMapping!.ProbeLibraryAsync(DragLibraryControlAsync,ProbeMappingDocumentsAsync);Record("map library");
                phase="mapping";await keyMapping.WithProbeAsync(ProbeMappingKindsAsync);
            }
            if(testHandle){phase="handle";await handle!.WithProbeAsync(ProbeHandleAsync);}
            if(ink){phase="ink";await ProbeInkAsync(fields[3]);}
            if(workflow){
                phase="mapping";
                await keyMapping!.WithProbeAsync(ProbeMappingAsync);
                if(fields[1]=="typing"){phase="ime";await ProbeImeAsync();}
            }
            if(pip){
                phase="pip";
                var player=pluginPlayback;
                var original=session;
                long before=player.Submitted;
                waitingFocus=true;
                if(smallWindow?.Enter(true)!=true)throw new InvalidOperationException();
                await Task.Delay(2400);
                if(interrupted||!IsInPictureInPictureMode||CanControl||session!=original||pluginPlayback!=player||player.Submitted<=before)
                    throw new InvalidOperationException();
                Record("pip frames="+(player.Submitted-before));
                // 恢复必须由外部验收确认当前是桌面后显式前置同一个任务，不能抢占其他应用。
                long end=Environment.TickCount64+22000;
                while((!HasWindowFocus||!foreground||IsInPictureInPictureMode||smallWindow.Active)&&!interrupted&&Environment.TickCount64<end)
                    await Task.Delay(120);
                waitingFocus=false;CheckIdle();
                if(!CanControl||session!=original||pluginPlayback!=player)throw new InvalidOperationException();
                Record("pip restored");
            }
            phase="end";audio.PerformClick();
            // 只借用构造时的 Surface 引用。音频回环在原插件会话完全断开之后进行，不会启动视频解码。
            var preview=directAudio?pluginSurface.Holder?.Surface:null;
            pluginStop.PerformClick();await WaitForTest(()=>pluginPlayback==null&&pluginStart.Enabled);
            disconnect.PerformClick();await WaitForTest(()=>session==null&&!disconnecting);
            if(directAudio){phase="pcm";await ProbeOriginalAudioAsync(preview??throw new InvalidOperationException());}
            if(workflow){phase="files";await ProbeToolsAsync(other,fields[3]);}
            Record("passed");
        }catch(Exception error){
            Record("failed "+phase+" "+error.GetType().Name);
            if(idleTest&&session!=null)try{await DisconnectAsync();}catch(Exception){}
        }finally{stampOutput=idleTest=false;}
    }
}
#endif
