using Android.App;
using Android.Content;
using Android.Graphics;
using Android.Graphics.Drawables;
using Android.Views;
using Android.Widget;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

/// <summary>插件和原厂播放器共用同一套手势。只接收画面 View 自己的触点，防止工具栏操作流入远端。</summary>
internal sealed class VideoPointerController
{
    private enum Mode { Direct,Relative,Virtual }
    private readonly AspectSurfaceView view;
    private readonly FrameLayout area;
    private readonly View cursor;
    private readonly Button style,capture;
    private readonly KeyMappingController mapping;
    private readonly Func<bool> active,allowed;
    private readonly Action release;
    private readonly Action<string> note;
    private readonly Action<float,float,int> absolute;
    private readonly Action<int,int,int,int> relative;
    private readonly Action<float> applyZoom;
    private readonly PointerMotion motion=new(),pad=new();
    private readonly PadGesture gesture=new();
    private readonly float density;
    private int rate,epoch,button,flags;
    private bool hide,requested,locked,second,excess;
    private Mode mode;
    private float startScale,lastCenterX,lastCenterY,pointX,pointY;
    private (float X,float Y)? physical;
    private long downAt;
    private string? swallowed;
    internal Func<MotionEvent,bool>? TabletTouch {get;set;}
    internal int RotationDegrees {get;set;}
    internal bool Capturing=>locked||requested;
    private void SendAbsolute(float x,float y,int state)
    {
        if(RotationDegrees!=0)VideoRotation.InverseMap(x,y,RotationDegrees,out x,out y);
        absolute(x,y,state);
    }

    internal VideoPointerController(Activity owner,NativeUi ui,AspectSurfaceView view,FrameLayout area,LinearLayout parent,
        KeyMappingController mapping,Func<bool> active,Func<bool> allowed,Action release,Action<string> note,
        Action<float,float,int> absolute,Action<int,int,int,int> relative,Action<float> applyZoom)
    {
        this.view=view;this.area=area;this.mapping=mapping;this.active=active;this.allowed=allowed;
        this.release=release;this.note=note;this.absolute=absolute;this.relative=relative;this.applyZoom=applyZoom;
        density=owner.Resources?.DisplayMetrics?.Density??1;
        var store=owner.GetSharedPreferences("video-pointer",FileCreationMode.Private)!;
        rate=PointerMotion.Speed(store.GetInt("speed",100));hide=store.GetBoolean("hide",false);
        var dot=new GradientDrawable();dot.SetShape(ShapeType.Oval);dot.SetColor(Color.ParseColor("#A0265FAA"));dot.SetStroke(ui.Dp(2),Color.White);
        cursor=new View(owner){Visibility=ViewStates.Gone};cursor.Background=dot;
        area.AddView(cursor,new FrameLayout.LayoutParams(ui.Dp(18),ui.Dp(18)));
        style=ui.Button("画面指针 · 直接点击",Cycle);
        parent.AddView(style);
        var label=ui.Text("鼠标移动速度 "+rate+"%");parent.AddView(label);
        var speed=new SeekBar(owner){Max=55,Progress=(rate-25)/5,ContentDescription="鼠标移动速度"};
        parent.AddView(speed,new LinearLayout.LayoutParams(-1,ui.Dp(44)));
        speed.ProgressChanged+=(_,e)=>{
            if(!e.FromUser)return;
            rate=25+e.Progress*5;label.Text="鼠标移动速度 "+rate+"%";
            motion.Reset();pad.Reset();
            store.Edit()!.PutInt("speed",rate)!.Apply();
        };
        var hidden=new Switch(owner){Checked=hide,Text="退出沉浸时隐藏映射"};
        hidden.SetTextColor(Color.ParseColor(ClientUi.Ink));parent.AddView(hidden);
        hidden.CheckedChange+=(_,e)=>{hide=e.IsChecked;store.Edit()!.PutBoolean("hide",hide)!.Apply();if(!hide)mapping.MouseVisibility(false);};
        capture=ui.Button("进入沉浸鼠标",Toggle);
        parent.AddView(capture);
        parent.AddView(ui.Text("相对和虚拟鼠标可轻点、长按拖动、双指滚动或缩放。Ctrl+Alt+Enter 切换沉浸，Esc 或返回立即归还。",12,"#66758C"));
        view.Touch+=(_,e)=>{
            var ev=e.Event;
            if(ev==null||!active()||mapping.IsEditing)return;
            if(TabletTouch?.Invoke(ev)==true){e.Handled=true;return;}
            e.Handled=IsMouse(ev)?Hardware(ev,false):Touch(ev);
        };
        view.GenericMotion+=(_,e)=>{
            var ev=e.Event;
            if(ev!=null&&IsMouse(ev)&&active()&&!mapping.IsEditing)e.Handled=Hardware(ev,false);
        };
        view.CaptureState=CaptureChanged;
        view.CapturedMouse=e=>Hardware(e,true);
        view.ViewDetachedFromWindow+=(_,_)=>{if(Capturing)release();};
    }

    private static bool IsMouse(MotionEvent e)=>(e.Source&InputSourceType.Mouse)==InputSourceType.Mouse;
    private bool Ready=>allowed()&&active()&&view.HasWindowFocus&&view.IsShown&&view.Width>0&&view.Height>0;
#if VD_TEST_PROFILE
    internal void PressMode()=>style.PerformClick();
#endif
    private void Cycle()
    {
        release();mapping.MouseVisibility(false);
        mode=(Mode)(((int)mode+1)%3);
        style.Text="画面指针 · "+(mode switch{Mode.Relative=>"相对鼠标",Mode.Virtual=>"虚拟鼠标",_=>"直接点击"});
        if(mode==Mode.Virtual&&Ready)Virtual(0,0,false);
    }
    private void Toggle()
    {
        if(Capturing){release();return;}
        if(!Ready){note("请先在前台开始视频并允许控制");return;}
        release();
        try{
            if(!view.RequestFocus()){note("请点按画面后重试");return;}
            requested=true;int id=epoch;
            view.RequestPointerCapture();
            view.PostDelayed(()=>{
                if(epoch!=id||!requested||locked)return;
                Reset();note("系统未授予鼠标捕获，可继续使用普通指针");
            },1500);
        }catch(Exception){Reset();note("系统无法捕获鼠标，可继续使用普通指针");}
    }
    private void CaptureChanged(bool enabled)
    {
        if(enabled&&(!requested||!Ready)){
            try{view.ReleasePointerCapture();}catch(Exception){}
            return;
        }
        if(!enabled&&!locked&&!requested)return;
        requested=false;locked=enabled;
        capture.Text=enabled?"退出沉浸鼠标":"进入沉浸鼠标";
        mapping.MouseVisibility(!enabled&&hide);
        if(!enabled)release();
        note(enabled?"已捕获鼠标，Esc 或返回立即退出":"已归还鼠标");
    }
    internal bool Key(KeyEvent? e)
    {
        if(e==null)return false;
        if(e.Action==KeyEventActions.Up&&swallowed==e.KeyCode.ToString()){swallowed=null;return true;}
        if(e.Action!=KeyEventActions.Down)return false;
        bool leave=Capturing&&e.KeyCode is Keycode.Escape or Keycode.Back;
        bool toggle=e.KeyCode==Keycode.Enter&&e.IsAltPressed&&e.IsCtrlPressed&&Ready;
        if(!leave&&!toggle)return false;
        if(e.RepeatCount==0){swallowed=e.KeyCode.ToString();Toggle();}
        return true;
    }
    internal void Reset(bool center=false)
    {
        epoch++;second=excess=false;gesture.Cancel();physical=null;flags=0;
        motion.Reset(center);pad.Reset();cursor.Visibility=ViewStates.Gone;
        view.Parent?.RequestDisallowInterceptTouchEvent(false);
        if(center)mapping.MouseVisibility(false);
        if(!Capturing&&!view.HasPointerCapture)return;
        bool hidden=locked&&hide&&!center;
        locked=requested=false;capture.Text="进入沉浸鼠标";
        try{view.ReleasePointerCapture();}catch(Exception){}
        if(hidden)mapping.MouseVisibility(true);
    }

    private void Virtual(double dx,double dy,bool send=true)
    {
        var pos=motion.Advance(dx,dy,rate,view.Width*view.ScaleX,view.Height*view.ScaleY);
        // 缩放由 Surface 处理，先换算到父容器，再按可见边界夹紧，最后回算实际发送坐标。
        float w=Math.Max(1,view.Width*view.ScaleX),h=Math.Max(1,view.Height*view.ScaleY);
        float left=view.GetX()+(view.Width-w)/2,top=view.GetY()+(view.Height-h)/2;
        float px=Math.Clamp(left+(float)pos.X*w,0,area.Width),py=Math.Clamp(top+(float)pos.Y*h,0,area.Height);
        pointX=Math.Clamp((px-left)/w,0,1);pointY=Math.Clamp((py-top)/h,0,1);
        cursor.SetX(px-cursor.LayoutParameters!.Width/2f);cursor.SetY(py-cursor.LayoutParameters!.Height/2f);
        cursor.Visibility=ViewStates.Visible;
        if(send&&Ready)SendAbsolute(pointX,pointY,flags);
    }
    private void Move(double dx,double dy,int wheel=0)
    {
        if(!Ready)return;
        if(!locked&&mode==Mode.Virtual){
            Virtual(dx,dy);
            if(wheel!=0)relative(0,0,flags,wheel);
            return;
        }
        var delta=motion.Delta(dx,dy,rate);
        relative(delta.X,delta.Y,flags,wheel);
    }
    internal void Pad(float dx,float dy)
    {
        if(!allowed())return;
        var delta=pad.Delta(dx,dy,rate);
        if(delta!=(0,0))relative(delta.X,delta.Y,0,0);
    }
    private bool Hardware(MotionEvent e,bool captured)
    {
        if(captured!=locked||!Ready||gesture.Active)return true;
        var action=e.ActionMasked;
        if(action==MotionEventActions.HoverExit&&!captured){physical=null;return true;}
        flags=action is MotionEventActions.Cancel or MotionEventActions.Up?0:(int)e.ButtonState;
        int wheel=action==MotionEventActions.Scroll?15*Math.Sign(e.GetAxisValue(Axis.Vscroll)):0;
        float x=e.GetX(),y=e.GetY();
        if(captured){
            float dx=e.GetAxisValue(Axis.RelativeX),dy=e.GetAxisValue(Axis.RelativeY);
            if(dx==0&&dy==0&&action==MotionEventActions.Move){dx=x;dy=y;}
            Move(dx,dy,wheel);return true;
        }
        if(mode==Mode.Direct){
            pointX=Math.Clamp(x/Math.Max(1,view.Width),0,1);
            pointY=Math.Clamp(y/Math.Max(1,view.Height),0,1);
            SendAbsolute(pointX,pointY,flags);
            if(wheel!=0)relative(0,0,flags,wheel);
            return true;
        }
        var previous=physical??(X:x,Y:y);
        Move((x-previous.X)*view.ScaleX,(y-previous.Y)*view.ScaleY,wheel);
        physical=(x,y);
        return true;
    }
    private void Change(int next)
    {
        flags=next;
        if(!Ready)return;
        if(mode==Mode.Direct){SendAbsolute(pointX,pointY,flags);return;}
        Move(0,0);
    }
    private async void Lift(int id)
    {
        // 原厂输入在短促点按时可能合并两次状态。只在同一轮按下中补足最小持续时间。
        int delay=(int)(55-(Environment.TickCount64-downAt));
        if(delay>0)await Task.Delay(delay);
        if(id==epoch&&flags!=0)Change(0);
    }
    private void SetLocalZoom(double value)
    {
        float scale=(float)Math.Clamp(value,1,4);
        applyZoom(scale);
        float x=view.Width*(scale-1)/2,y=view.Height*(scale-1)/2;
        view.TranslationX=Math.Clamp(view.TranslationX,-x,x);view.TranslationY=Math.Clamp(view.TranslationY,-y,y);
        if(mode==Mode.Virtual&&Ready)Virtual(0,0,false);
    }

    private bool Touch(MotionEvent e)
    {
        if(Capturing||e.PointerCount<1)return true;
        float x=e.GetX(),y=e.GetY();
        void DirectPoint(){
            pointX=Math.Clamp(x/Math.Max(1,view.Width),0,1);pointY=Math.Clamp(y/Math.Max(1,view.Height),0,1);
        }
        float width=view.ScaleX,height=view.ScaleY;
        double Distance()=>Math.Sqrt(Math.Pow((x-e.GetX(1))*width,2)+Math.Pow((y-e.GetY(1))*height,2));
        // 计算双指中心时包括视图变换，避免缩放反馈给下一次手势导致瞬移。
        float CenterX()=>((x+e.GetX(1))-view.Width)*width/2+view.TranslationX;
        float CenterY()=>((y+e.GetY(1))-view.Height)*height/2+view.TranslationY;
        switch(e.ActionMasked){
            case MotionEventActions.Down:
                if(flags!=0)Change(0);
                epoch++;physical=null;motion.Reset();second=excess=false;
                view.Parent?.RequestDisallowInterceptTouchEvent(true);
                button=mapping.RightMode?2:1;downAt=Environment.TickCount64;
                int id=gesture.Begin(x*width,y*height,density);
                if(mode==Mode.Direct){DirectPoint();Change(button);break;}
                view.PostDelayed(()=>{
                    if(Ready&&gesture.Hold(id)==PadResult.StartDrag)Change(button);
                },380);break;
            case MotionEventActions.PointerDown:
                if(!gesture.Active)break;
                if(e.PointerCount!=2||second){excess=true;gesture.Cancel();Change(0);break;}
                second=true;startScale=view.ScaleX;lastCenterX=CenterX();lastCenterY=CenterY();
                gesture.Second(lastCenterY,Distance());if(flags!=0)Change(0);
                break;
            case MotionEventActions.Move:
                if(excess||!gesture.Active)break;
                if(second){
                    if(e.PointerCount!=2)break;
                    float cx=CenterX(),cy=CenterY();
                    var pair=gesture.Pair(cy,Distance(),mapping.PinchZoom);
                    if(pair.Kind==PadResult.Zoom){
                        view.TranslationX+=cx-lastCenterX;view.TranslationY+=cy-lastCenterY;
                        SetLocalZoom(startScale*pair.Value);
                    }
                    if(pair.Kind==PadResult.Scroll&&Ready)relative(0,0,0,(int)pair.Value);
                    lastCenterX=cx;lastCenterY=cy;break;
                }
                if(mode==Mode.Direct){DirectPoint();Change(button);break;}
                var step=gesture.Single(x*width,y*height);
                if(step.Kind==PadResult.Point)Move(step.X,step.Y);
                break;
            case MotionEventActions.Up:
                var end=gesture.Finish();
                if(mode==Mode.Direct&&!second&&flags!=0)DirectPoint();
                if(mode!=Mode.Direct&&end==PadResult.Tap&&Ready){downAt=Environment.TickCount64;Change(button);}
                if(flags!=0)Lift(epoch);
                view.Parent?.RequestDisallowInterceptTouchEvent(false);break;
            case MotionEventActions.Cancel:
                gesture.Cancel();epoch++;if(flags!=0)Change(0);
                view.Parent?.RequestDisallowInterceptTouchEvent(false);break;
        }
        return true;
    }
}
