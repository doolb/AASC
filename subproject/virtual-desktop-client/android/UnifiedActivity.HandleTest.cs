#if VD_TEST_PROFILE
using Android.App;
using Android.Content;
using Android.Content.PM;
using Android.Views;
using Android.Widget;
using SystemClock=Android.OS.SystemClock;
using Orientation=Android.Content.Res.Orientation;

namespace VirtualDesktopClient.Android;

// 试验偏好只存在于本轮独立包，不在原偏好上先修改后回写。唯有当前探针能取到自身弹出的窗口。
internal sealed partial class SessionHandle
{
    private bool probing;
    private AlertDialog? probeDialog;
    internal Button ProbeButton=>button;
    internal Button ProbeMode=>mode;
    internal void ProbeFirstGuide(){
        if(!probing)throw new InvalidOperationException();
        prefs.Edit()!.Remove("guide")!.Apply();
        Reload();
    }
    internal AlertDialog ProbeDialog=>probeDialog??throw new InvalidOperationException();
    internal bool ProbePlaced(bool right,double height)=>settings.Right==right&&
        Math.Abs(settings.Height-height)<.015&&Math.Abs(button.TranslationX-(right?Width:0))<1&&
        Math.Abs(button.TranslationY-settings.Height*Height)<1;

    internal async Task WithProbeAsync(Func<Task> run)
    {
        string name="vd-handle-test-"+Guid.NewGuid().ToString("N");
        var saved=prefs;
        try{
            probing=true;
            prefs=owner.GetSharedPreferences(name,FileCreationMode.Private)!;
            Reload();
            await run();
        }finally{
            if(probeDialog?.IsShowing==true)probeDialog.Dismiss();
            probeDialog=null;probing=false;prefs=saved;
            owner.DeleteSharedPreferences(name);
            if(!owner.IsDestroyed)Reload();
        }
    }
}

public sealed partial class UnifiedActivity
{
    private async Task ProbeHandleAsync()
    {
        RequireTest(networkNotice?.Probe()==true);
        Record("handle network");
        var local=handle!;
        var button=local.ProbeButton;
        bool Shown()=>button.Visibility==ViewStates.Visible&&button.IsShown;
        int Width()=>pluginVideoArea.Width-button.Width;
        int Height()=>pluginVideoArea.Height-button.Height;
        long down=0;
        void Touch(MotionEventActions action,float x,float y){
            CheckIdle();
            if(action==MotionEventActions.Down)down=SystemClock.UptimeMillis();
            using var ev=MotionEvent.Obtain(down,SystemClock.UptimeMillis(),action,x,y,MetaKeyStates.None)!;
            RequireTest(button.DispatchTouchEvent(ev));
        }
        void Tap(){Touch(MotionEventActions.Down,5,5);Touch(MotionEventActions.Up,5,5);}
        async Task Choose(int index,bool pendingDrag=false)
        {
            CheckIdle();waitingFocus=true;
            try{
                if(index<0)Tap();else local.ProbeMode.PerformClick();
                var picker=local.ProbeDialog;
                long deadline=Environment.TickCount64+3000;
                while(picker.Window?.DecorView?.HasWindowFocus!=true){
                    if(interrupted||!picker.IsShowing||!foreground||Environment.TickCount64>deadline)throw new OperationCanceledException();
                    await Task.Delay(30);
                }
                // 直接选择自己保存的对话框控件。绝不向系统窗口发送触摸或按键。
                RequireTest(!interrupted&&foreground&&picker.IsShowing);
                if(pendingDrag)RequireTest(local.ProbePlaced(false,.36));
                if(index<0){
                    string text=picker.FindViewById<TextView>(global::Android.Resource.Id.Message)?.Text??"";
                    foreach(string part in new[]{"拖动","双指","右键","映射"})RequireTest(text.Contains(part));
                    var choice=picker.GetButton(index==-1?-2:-1);
                    RequireTest(choice?.Text==(index==-1?"跳过":"完成并打开控制中心")&&choice.PerformClick());
                }else{
                    var list=picker.ListView!;
                    RequireTest(list.Count==3&&list.PerformItemClick(list.GetChildAt(index),index,list.GetItemIdAtPosition(index)));
                }
                await WaitForTest(()=>!picker.IsShowing&&HasWindowFocus,4000);
            }finally{waitingFocus=false;}
            CheckIdle();local.Reload();
        }
        await WaitForTest(()=>Shown()&&Width()>100&&Height()>20);
        RequireTest(button.Text=="引导"&&local.ProbePlaced(true,.36));
        Touch(MotionEventActions.Down,5,5);
        Touch(MotionEventActions.Move,-2*Width(),5);
        Touch(MotionEventActions.Up,-2*Width(),5);
        local.Reload();RequireTest(local.ProbePlaced(false,.36));
        Touch(MotionEventActions.Down,5,5);
        Touch(MotionEventActions.Move,2*Width(),2*Height());
        Touch(MotionEventActions.Cancel,2*Width(),2*Height());
        RequireTest(local.ProbePlaced(false,.36));
        Record("handle drag");
        await Choose(-1);
        RequireTest(button.Text=="☰"&&tools.Visibility!=ViewStates.Visible);
        Tap();await WaitForTest(()=>tools.Visibility==ViewStates.Visible);
        tools.Visibility=ViewStates.Gone;
        local.ProbeFirstGuide();
        RequireTest(button.Text=="引导");
        await Choose(-2);
        RequireTest(button.Text=="☰"&&tools.Visibility==ViewStates.Visible);
        tools.Visibility=ViewStates.Gone;
        Tap();await WaitForTest(()=>tools.Visibility==ViewStates.Visible);
        Record("handle guide");
        await Choose(1);
        await keyMapping!.WithProbeAsync(_=>{RequireTest(!Shown());return Task.CompletedTask;});
        await WaitForTest(Shown);
        await Choose(2);RequireTest(!Shown()&&local.ProbeMode.IsShown);
        await Choose(0);await WaitForTest(Shown);
        Record("handle modes");
        // 让真实模式窗口占有焦点，验证返回后迟到的抬指不会保存旧拖动。
        Touch(MotionEventActions.Down,5,5);
        Touch(MotionEventActions.Move,2*Width(),2*Height());
        await Choose(0,true);
        Touch(MotionEventActions.Up,2*Width(),2*Height());
        RequireTest(local.ProbePlaced(false,.36));
        Touch(MotionEventActions.Down,5,5);
        Touch(MotionEventActions.Move,2*Width(),2*Height());
        Touch(MotionEventActions.Up,2*Width(),2*Height());
        RequireTest(local.ProbePlaced(true,1));
        var orientation=RequestedOrientation;var before=Resources!.Configuration!.Orientation;
        int oldWidth=Width();var original=session;
        try{
            RequestedOrientation=before==Orientation.Landscape?ScreenOrientation.Portrait:ScreenOrientation.Landscape;
            await WaitForTest(()=>Resources.Configuration!.Orientation!=before&&Width()!=oldWidth&&local.ProbePlaced(true,1));
            Record("handle rotated "+oldWidth+" "+Width());
        }finally{if(!IsDestroyed)RequestedOrientation=orientation;}
        await WaitForTest(()=>Resources.Configuration!.Orientation==before&&Width()==oldWidth&&local.ProbePlaced(true,1));
        RequireTest(ReferenceEquals(original,session));
        long count=pluginPlayback!.Submitted;
        await WaitForTest(()=>pluginPlayback?.Submitted>count+4);
        Record("handle checked");
    }
}
#endif
