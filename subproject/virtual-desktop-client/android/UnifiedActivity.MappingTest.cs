#if VD_TEST_PROFILE
using Android.Views;
using SystemClock=Android.OS.SystemClock;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

// 独立包的合成播放只连接回环。运行实际映射控件，结果由回环另一侧逐项核对，不用系统级输入。
public sealed partial class UnifiedActivity
{
    private MappingControl[]? probeBindings;
    private List<long>? probeMacroTimes;

    // 复用实际编辑器刚创建的按键，测试取消草稿后取出的内存样本。库文件不参与播放。
    private async Task ProbeSelectedBindingsAsync(KeyMappingView view)
    {
        var samples=probeBindings??throw new InvalidOperationException();
        probeBindings=null;
        void Layout(params MappingControl[] controls)=>view.SetScheme(new MappingScheme(2,controls));
        long start=0;
        void Touch(MotionEventActions action,params float[] xs){
            if(action==MotionEventActions.Down)start=SystemClock.UptimeMillis();
            RequireTest(MappingContacts(view,start,action,xs));
        }
        void Click(){
            Touch(MotionEventActions.Down,.5f);
            Touch(MotionEventActions.Up,.5f);
        }
        Layout(samples[0]);Click();
        Layout(samples[1] with {X=.25f},samples[2] with {X=.75f});
        // 先抬左侧二键组合，右侧四键仍应持有相同的 Ctrl 和左键。
        Touch(MotionEventActions.Down,.25f);
        Touch((MotionEventActions)((int)MotionEventActions.PointerDown|(1<<8)),.25f,.75f);
        Touch(MotionEventActions.PointerUp,.25f,.75f);
        Touch(MotionEventActions.Cancel,.25f,.75f);
        Record("map shared");
        Layout(samples[3]);
        var times=probeMacroTimes=new List<long>(6);
        try{
            Click();
            await WaitForTest(()=>times.Count>=6);
            RequireTest(times.Count==6);
            long hold=times[2]-times[1],pause=times[4]-times[3],last=times[5]-times[4];
            Record($"map periods {hold} {pause} {last}");
            // 界面定时回调可能稍晚，不能早于设定时刻。等待结束以实际事件为准。
            RequireTest(hold is >=260 and <=460&&pause is >=210 and <=410&&last is >=180 and <=380);
            times.Clear();
            Click();await Task.Delay(65);CheckIdle();
            RequireTest(times.Count==2);
            view.ReleaseAll();RequireTest(times.Count==4);
            await Task.Delay(710);CheckIdle();RequireTest(times.Count==4);
            times.Clear();
            Click();await WaitForTest(()=>times.Count>=4);
            RequireTest(times.Count==4);
            view.ReleaseAll();
            await Task.Delay(510);CheckIdle();RequireTest(times.Count==4);
            Record("map aborted");
        }finally{probeMacroTimes=null;}
    }

    private async Task ProbeTabletAsync()
    {
        await WaitForTest(()=>tablet?.Available==true);
        tools.Visibility=ViewStates.Visible;ShowTool("input");
        await WaitForTest(()=>tabletButton?.IsShown==true);
        tabletButton!.PerformClick();RequireTest(tablet!.Enabled&&tools.Visibility==ViewStates.Gone);
        long start=SystemClock.UptimeMillis();
        void Frame(MotionEventActions action,params float[] xs)=>RequireTest(MappingContacts(pluginSurface,start,action,xs));
        Frame(MotionEventActions.Down,.25f);
        Frame((MotionEventActions)((int)MotionEventActions.PointerDown|(1<<8)),.25f,.75f);
        Frame(MotionEventActions.Move,.125f,.875f);
        await Task.Delay(650);CheckIdle();
        Frame((MotionEventActions)((int)MotionEventActions.PointerUp|(1<<8)),.125f,.875f);
        Frame(MotionEventActions.Up,.125f);
        start=SystemClock.UptimeMillis();
        Frame(MotionEventActions.Down,.5f);
        Frame(MotionEventActions.Cancel,.5f);
        ShowTool("input");RequireTest(!tablet.Enabled&&!tablet.Pressed);
        Record("map tablet");
    }
    private async Task ProbeMappingKindsAsync(KeyMappingView view)
    {
        await WaitForTest(()=>view.IsShown&&view.Width>100&&view.Height>64);
        int w=view.Width,h=view.Height;
        long start=0;
        MappingControl Control(string id,string kind,string keys="",float x=.5f)=>
            new(id,kind,x,.5f,.16f,keys.Length==0?[]:MappingKeys.Parse(keys));
        void Layout(params MappingControl[] controls)=>view.SetScheme(new MappingScheme(2,controls));
        bool Touch(MotionEventActions action,float x,float y){
            CheckIdle();
            if(action==MotionEventActions.Down)start=SystemClock.UptimeMillis();
            using var ev=MotionEvent.Obtain(start,SystemClock.UptimeMillis(),action,x,y,MetaKeyStates.None)!;
            return view.DispatchTouchEvent(ev);
        }
        void Press(float x,float y){
            RequireTest(Touch(MotionEventActions.Down,x,y));
            RequireTest(Touch(MotionEventActions.Up,x,y));
        }
        float x=w*.5f,y=h*.5f;
        Layout(Control("start","button","F11"));Press(x,y);
        await ProbeSelectedBindingsAsync(view);
        Layout(Control("combo","button","CTRL+LMB+X1+X2"));Press(x,y);
        Layout(Control("drag","button","MMB") with {Mode="drag",SensitivityX=2,SensitivityY=.5f});
        RequireTest(Touch(MotionEventActions.Down,x,y));
        Touch(MotionEventActions.Move,x+10.25f,y+8.5f);
        Touch(MotionEventActions.Cancel,x+10.25f,y+8.5f);
        Layout(Control("up","button","WHEELUP",.25f),Control("down","button","WHEELDOWN",.75f));
        Press(w*.25f,y);Press(w*.75f,y);
        Layout(Control("wheel","wheel"));
        float distance=.16f*Math.Min(w,h)*.36f*1.25f;
        RequireTest(Touch(MotionEventActions.Down,x,y));
        Touch(MotionEventActions.Move,x,y-distance);
        Touch(MotionEventActions.Move,x,y);
        Touch(MotionEventActions.Up,x,y);
        // 同一段位移在半速下不够一步，双倍时连续两步。停留、重复坐标及抬起均不应额外滚动。
        foreach(float speed in new[]{.5f,2f}){
            Layout(Control("speed","wheel") with {SensitivityY=speed});
            foreach(int direction in new[]{-1,1}){
                float to=y+direction*distance;
                RequireTest(Touch(MotionEventActions.Down,x,y));
                RequireTest(Touch(MotionEventActions.Move,x,to));
                RequireTest(Touch(MotionEventActions.Move,x,to));
                await Task.Delay(100);CheckIdle();
                RequireTest(Touch(MotionEventActions.Up,x,to));
            }
        }
        Record("map mouse");

        view.SetScheme(new MappingScheme(2,[Control("look","view") with {SensitivityX=2,SensitivityY=.5f}]){ViewX=1.5f,ViewY=4});
        RequireTest(Touch(MotionEventActions.Down,x,y));
        Touch(MotionEventActions.Move,x+8.1f,y-6.1f);
        Touch(MotionEventActions.Move,w*.95f,y);
        Touch(MotionEventActions.Move,x,y);
        Touch(MotionEventActions.Move,x-6.25f,y+2.25f);
        Touch(MotionEventActions.Up,x,y);
        Layout(Control("right","right","",.25f),Control("left","button","LMB",.75f));
        start=SystemClock.UptimeMillis();
        RequireTest(MappingContacts(view,start,MotionEventActions.Down,.25f));
        RequireTest(MappingContacts(view,start,(MotionEventActions)((int)MotionEventActions.PointerDown|(1<<8)),.25f,.75f));
        RequireTest(view.RightMode);
        RequireTest(MappingContacts(view,start,MotionEventActions.PointerUp,.25f,.75f));
        RequireTest(!view.RightMode);
        RequireTest(MappingContacts(view,start,MotionEventActions.Cancel,.25f,.75f));
        float prior=pluginSurface.ScaleX;
        Layout(Control("zoom","zoom"));
        RequireTest(Touch(MotionEventActions.Down,x,y)&&pluginSurface.ScaleX==Math.Min(4,prior*2));
        Touch(MotionEventActions.Cancel,x,y);
        RequireTest(pluginSurface.ScaleX==prior&&pluginSurface.ScaleY==prior);
        Record("map view");

        Layout(Control("show","show","",.25f),Control("lock","button","H",.75f) with {Mode="toggle"});
        Press(w*.75f,y);Press(w*.25f,y);
        RequireTest(!Touch(MotionEventActions.Down,w*.75f,y));
        Press(w*.25f,y);Press(w*.75f,y);Press(w*.75f,y);
        foreach(var kind in new[]{"list","radial"}){
            var folder=Control("folder",kind);
            var member=Control("child","button",kind=="list"?"J":"K",.1f) with {Group=folder.Id};
            Layout(folder,member);
            RequireTest(!Touch(MotionEventActions.Down,w*.1f,y));
            Press(x,y);
            var at=MappingArea.Layout(view.Scheme,w,h,folder.Id).Single(a=>a.Control==member);
            Press(at.X,at.Y);
        }
        Layout(Control("tap","button","T") with {Mode="tap"});
        Press(x,y);await Task.Delay(240);CheckIdle();
        // 中心小幅移动不应按键。方向轮盘斜向使用上和右，取消时按相反顺序松开。
        var arrows=Control("arrows","stick","UP+LEFT+DOWN+RIGHT");
        view.SetScheme(new MappingScheme(2,[arrows]){Scale=1.25f,Opacity=.6f,PinchZoom=false,BlockOutside=true});
        float unit=Math.Min(w,h);
        RequireTest(!keyMapping!.PinchZoom);
        Press(.08f*w,y);
        RequireTest(Touch(MotionEventActions.Down,x,y));
        Touch(MotionEventActions.Move,x+.055f*unit,y);
        Touch(MotionEventActions.Move,x+.1f*unit,y-.1f*unit);
        Touch(MotionEventActions.Cancel,x,y);
        var free=Control("free","freeStick","W+A+S+D",.75f);
        Layout(free);RequireTest(keyMapping.PinchZoom);
        RequireTest(!Touch(MotionEventActions.Down,w*.75f,y));
        // 第二指抢占失败，首指可移入右半屏。再按右侧重叠按键时不受静态图标影响。
        start=SystemClock.UptimeMillis();
        RequireTest(MappingContacts(view,start,MotionEventActions.Down,.15f));
        RequireTest(MappingContacts(view,start,(MotionEventActions)((int)MotionEventActions.PointerDown|(1<<8)),.15f,.24f));
        RequireTest(MappingContacts(view,start,MotionEventActions.Move,.15f,.01f));
        RequireTest(MappingContacts(view,start,(MotionEventActions)((int)MotionEventActions.PointerUp|(1<<8)),.15f,.01f));
        RequireTest(MappingContacts(view,start,MotionEventActions.Move,.84f));
        RequireTest(MappingContacts(view,start,MotionEventActions.Up,.84f));
        Layout(Control("over","button","Q",.75f),free);Press(.75f*w,y);
        Record("map stick");
        Layout(Control("end","button","F12"));Press(x,y);
        Record("map checked");
    }
}
#endif
