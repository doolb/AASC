#if VD_TEST_PROFILE
using Android.Views;
using Android.Content.PM;
using VirtualDesktopClient.Shared;
using SystemClock=Android.OS.SystemClock;
using DeviceOrientation=Android.Content.Res.Orientation;

namespace VirtualDesktopClient.Android;

// 只向本进程控件发事件。替换的映射仅在内存中，不能调用保存或覆盖用户方案。
internal sealed partial class KeyMappingController
{
    internal async Task WithProbeAsync(Func<KeyMappingView,Task> test)
    {
        var previous=view.Scheme;bool was=enabled.Checked,hidden=hiddenForMouse;
        try{
            view.SetScheme(new MappingScheme(2,[
                new MappingControl("left","button",.25f,.5f,.09f,MappingKeys.Parse("CTRL+A")),
                new MappingControl("right","button",.75f,.5f,.09f,MappingKeys.Parse("CTRL+B"))]));
            enabled.Checked=true;MouseVisibility(false);
            await test(view);
        }
        finally{
            if(view.Editing)view.FinishEdit(false);
            view.ReleaseAll();view.SetScheme(previous);enabled.Checked=was;MouseVisibility(hidden);
        }
    }
}

public sealed partial class UnifiedActivity
{
    private static void RequireTest(bool condition){if(!condition)throw new InvalidOperationException();}
    private bool MappingContacts(View view,long start,MotionEventActions action,params float[] xs)
    {
        CheckIdle();
        var properties=xs.Select((x,i)=>new MotionEvent.PointerProperties{Id=i+3,ToolType=MotionEventToolType.Finger}).ToArray();
        var coords=xs.Select(x=>new MotionEvent.PointerCoords{X=x*view.Width,Y=view.Height*.5f,Pressure=1,Size=.1f}).ToArray();
        try{
            using var input=MotionEvent.Obtain(start,SystemClock.UptimeMillis(),action,xs.Length,properties,coords,
                MetaKeyStates.None,0,1,1,0,0,InputSourceType.Touchscreen,0)!;
            return view.DispatchTouchEvent(input);
        }finally{foreach(var p in properties)p.Dispose();foreach(var c in coords)c.Dispose();}
    }
    private async Task ProbeMappingAsync(KeyMappingView view)
    {
        await WaitForTest(()=>view.IsShown&&view.Width>100&&view.Height>64);
        var scheme=view.Scheme;long start=SystemClock.UptimeMillis();
        bool Touch(MotionEventActions action,params float[] xs)=>MappingContacts(view,start,action,xs);
        RequireTest(Touch(MotionEventActions.Down,.25f));
        await Task.Delay(80);
        RequireTest(Touch((MotionEventActions)((int)MotionEventActions.PointerDown|(1<<8)),.25f,.75f));
        await Task.Delay(100);
        RequireTest(Touch(MotionEventActions.PointerUp,.25f,.75f));
        await Task.Delay(100);
        RequireTest(Touch(MotionEventActions.Cancel,.25f,.75f));
        view.BeginEdit();
        start=SystemClock.UptimeMillis();
        Touch(MotionEventActions.Down,.25f);Touch(MotionEventActions.Move,.4f);Touch(MotionEventActions.Up,.4f);
        RequireTest(Math.Abs(view.Scheme.Controls[0].X-.4f)<.02f);
        view.FinishEdit(false);
        RequireTest(ReferenceEquals(scheme,view.Scheme));
        viewOnly.PerformClick();
        RequireTest(!Touch(MotionEventActions.Down,.25f));
        viewOnly.PerformClick();Record("workflow mapping");
        // 只改变当前活动的方向请求。外接显示器策略可能忽略该请求，此时单独验证布局回收，记录实际结果。
        var original=RequestedOrientation;var before=Resources!.Configuration!.Orientation;
        int oldWidth=view.Width,oldHeight=view.Height;
        start=SystemClock.UptimeMillis();
        RequireTest(Touch(MotionEventActions.Down,.25f));await Task.Delay(100);CheckIdle();
        try{
            RequestedOrientation=before==DeviceOrientation.Landscape?ScreenOrientation.Portrait:ScreenOrientation.Landscape;
            long deadline=Environment.TickCount64+4300;
            while(Resources.Configuration!.Orientation==before&&Environment.TickCount64<deadline){await Task.Delay(120);CheckIdle();}
            await Task.Delay(430);CheckIdle();
            if(Resources.Configuration!.Orientation!=before){
                Record($"workflow rotated {oldWidth}x{oldHeight} {view.Width}x{view.Height}");
            }else{
                var layout=view.LayoutParameters!;int previous=layout.Width;
                try{
                    layout.Width=Math.Max(80,oldWidth/2);view.LayoutParameters=layout;
                    await WaitForTest(()=>view.Width<oldWidth);
                    Record($"workflow resized {oldWidth}x{oldHeight} {view.Width}x{view.Height}");
                }finally{layout.Width=previous;view.LayoutParameters=layout;}
            }
        }finally{if(!IsDestroyed)RequestedOrientation=original;}
        await WaitForTest(()=>Resources.Configuration!.Orientation==before&&view.Width==oldWidth);
        await Task.Delay(500);CheckIdle();
        RequireTest(ReferenceEquals(scheme,view.Scheme));
        if(pluginPlayback==null){await WaitForTest(()=>pluginStart.Enabled);pluginStart.PerformClick();}
        long count=pluginPlayback?.Submitted??0;
        await WaitForTest(()=>pluginPlayback?.Submitted>count+4,12000);
        Touch(MotionEventActions.Cancel,.25f);
        Record("workflow resumed");
        foreach(var kind in new[]{"stick","freeStick"}){
            view.SetScheme(new MappingScheme(2,[new MappingControl("stick",kind,.25f,.5f,.12f,MappingKeys.Parse("W+A+S+D"))]));
            start=SystemClock.UptimeMillis();
            RequireTest(Touch(MotionEventActions.Down,.25f));
            Touch(MotionEventActions.Move,.42f);await Task.Delay(45);
            Touch(MotionEventActions.Move,.25f);await Task.Delay(45);
            Touch(MotionEventActions.Move,.07f);await Task.Delay(45);
            Touch(MotionEventActions.Up,.07f);
        }
        var interruptedMacro=new MappingControl("stop","macro",.75f,.5f,.09f,[]){
            Steps=[new(MappingKeys.Parse("F"),650,0),new(MappingKeys.Parse("G"),70,0)]
        };
        view.SetScheme(new MappingScheme(2,[interruptedMacro]));
        start=SystemClock.UptimeMillis();
        RequireTest(Touch(MotionEventActions.Down,.75f));Touch(MotionEventActions.Up,.75f);
        await Task.Delay(85);CheckIdle();
        // 真正走全局释放路径，超过原计划的第二步时刻后也不应产生下一个按键。
        Release();
        await Task.Delay(780);CheckIdle();
        Record("workflow macro");
    }

    private async Task ProbeToolsAsync(int localPort,string challenge)
    {
        CheckIdle();
        address.Text="127.0.0.1";port.Text=localPort.ToString();token.Text=challenge;
        connect.PerformClick();
        await WaitForTest(()=>!connecting&&fileClient is {Write:true,Read:true}&&displayClient?.Supported==true,14000);
        var files=fileClient!;var screen=displayClient!;
        if(!tools.IsShown)CardPress(workspace,"控制中心");
        CardPress(tools,"返回设备");RequireTest(home.IsShown&&fileHome.IsShown);
        CardPress(home,"当前设备的文件");
        await WaitForTest(()=>workspace.IsShown&&panels["device"].IsShown&&fileHint.IsShown);
        RequireTest(ReferenceEquals(files,fileClient)&&files.Jobs.Length==0&&uploadFiles.Enabled&&refreshFiles.Enabled);
        Record("workflow entry");
        byte[] payload=new byte[1024*1024];
        for(int i=0;i<payload.Length;i++)payload[i]=(byte)(i%251);
        var sent=files.Upload(new TransferItem("device-test.bin",payload.Length),()=>new MemoryStream(payload,false));
        await WaitForTest(()=>sent.Offset>0||sent.Done);
        RequireTest(!sent.Done&&await files.PauseAllAsync()&&sent.Phase==TransferPhase.Paused);
        CheckIdle();Record($"workflow paused {sent.Offset}");
        RequireTest(await screen.ExecuteAsync("status")&&screen.CanAdd);
        CheckIdle();RequireTest(await screen.ExecuteAsync("add",1280,720)&&screen.Active);
        CheckIdle();RequireTest(await screen.ExecuteAsync("mode",720,1280)&&screen.Outputs.Contains("720×1280"));
        CheckIdle();RequireTest(await screen.ExecuteAsync("end")&&!screen.Active);
        Record("workflow display");
        CheckIdle();sent.Resume();await WaitForTest(()=>sent.Done,24000);
        RequireTest(sent.Phase==TransferPhase.Sent);
        var remote=(await files.ListAsync()).Single(f=>f.Name=="loopback.bin");
        CheckIdle();
        string? temp=null;
        var received=files.Download(remote,CacheDir!.AbsolutePath,async(path,cancel)=>{
            temp=path;
            var bytes=await File.ReadAllBytesAsync(path,cancel);
            RequireTest(bytes.SequenceEqual(payload));
        });
        await WaitForTest(()=>received.Completion.IsCompleted,24000);
        RequireTest(received.Phase==TransferPhase.Received&&temp!=null&&!File.Exists(temp));
        files.Clear();RequireTest(files.Jobs.Length==0);
        Record($"workflow files {payload.Length}");
        await ProbeDocumentsAsync(files,payload,localPort,challenge);
        await DisconnectAsync();CheckIdle();
        RequireTest(fileHome.Visibility==ViewStates.Gone&&transferLog.ChildCount==0&&outbox.ChildCount==0);
        Record("workflow cleared");
    }
}
#endif
