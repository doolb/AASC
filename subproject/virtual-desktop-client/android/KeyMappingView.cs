using Android.Content;
using Android.Graphics;
using Android.Views;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

/// <summary>运行与编辑共用布局。计时器随按键生命周期运行，编辑过程不向宿主发送输入。</summary>
internal sealed class KeyMappingView : View
{
    private readonly Paint paint=new(){AntiAlias=true,TextAlign=Paint.Align.Center};
    private readonly MappingRuntime runtime;
    private readonly Func<bool> canInput;
    private readonly Java.Lang.Runnable timer;
    private MappingScheme scheme=MappingScheme.Empty(),backup=MappingScheme.Empty();
    private string? selected;
    private int editingPointer=-1;
    internal bool Editing {get;private set;}
    internal MappingScheme Scheme=>scheme;
    internal MappingControl SelectedControl=>scheme.Controls.FirstOrDefault(c=>c.Id==selected)??throw new InvalidOperationException("请先点选控件");
    internal bool RightMode=>runtime.RightMode;
    internal Action? SelectionChanged {get;set;}

    internal KeyMappingView(Context context,Action<MappingKey,bool> emit,Func<bool> canInput,Action<int,int> motion,Action<string,bool> local):base(context)
    {
        runtime=new MappingRuntime(emit,motion,local);
        this.canInput=canInput;
        timer=new Java.Lang.Runnable(Tick);
    }
    private void Tick()
    {
        if(Editing||!IsShown||!canInput()){ReleaseAll();return;}
        runtime.Advance();Invalidate();
        if(runtime.HasTimers)PostDelayed(timer,16);
    }
    internal void SetScheme(MappingScheme value)
    {
        runtime.SetScheme(value);RemoveCallbacks(timer);scheme=value;Invalidate();
    }
    internal void ReleaseAll(){RemoveCallbacks(timer);runtime.ReleaseAll();Invalidate();}
    internal void BeginEdit(){ReleaseAll();backup=scheme;Editing=true;selected=null;Invalidate();}
    internal void FinishEdit(bool saved)
    {
        Editing=false;editingPointer=-1;selected=null;
        SetScheme(saved?scheme with {Version=2}:backup);
    }
    internal void Add(string kind,MappingKey[] keys,MappingStep[]? steps=null)
    {
        if(!Editing)throw new InvalidOperationException("请先打开映射编辑");
        float size=kind switch {"stick" or "freeStick"=>.12f,"view"=>.20f,_=>.07f};
        var item=new MappingControl(Guid.NewGuid().ToString("N"),kind,.5f,.5f,size,keys){Steps=steps??[]};
        SetScheme(scheme with {Version=2,Controls=[..scheme.Controls,item]});
        Select(item.Id);
    }
    internal void Select(string? id){selected=id;SelectionChanged?.Invoke();Invalidate();}
    internal void ClearControls(){SetScheme(scheme with {Controls=[]});Select(null);}
    internal void DeleteSelected()
    {
        string id=SelectedControl.Id;
        var next=scheme.Controls.Where(c=>c.Id!=id).Select(c=>c.Group==id?c with {Group=""}:c).ToArray();
        SetScheme(scheme with {Controls=next});Select(null);
    }
    internal void UpdateSelected(Func<MappingControl,MappingControl> update)
    {
        var item=SelectedControl;
        SetScheme(scheme with {Version=2,Controls=scheme.Controls.Select(c=>c.Id==item.Id?update(c):c).ToArray()});
    }
    protected override void OnDraw(Canvas canvas)
    {
        base.OnDraw(canvas);
        foreach(var (a,thumb) in runtime.Display(Width,Height,Editing)){
            var c=a.Control;
            bool active=Editing?c.Id==selected:runtime.IsActive(c.Id);
            float alpha=Editing?1:scheme.Opacity*c.Opacity;
            paint.SetStyle(Paint.Style.Fill);
            paint.Color=active?Color.Argb((int)(215*alpha),26,103,202):Color.Argb((int)(145*alpha),18,28,43);
            canvas.DrawCircle(a.X,a.Y,a.Radius,paint);
            paint.SetStyle(Paint.Style.Stroke);paint.StrokeWidth=active?4:2;
            paint.Color=Color.Argb((int)(200*alpha),220,238,255);
            canvas.DrawCircle(a.X,a.Y,a.Radius,paint);
            paint.SetStyle(Paint.Style.Fill);paint.Color=Color.Argb((int)(255*alpha),255,255,255);
            paint.TextSize=Math.Clamp(a.Radius*.55f,12,40);
            string label=(Editing&&c.Group!=""?"·":"")+c.Caption;
            paint.TextSize*=Math.Min(1,a.Radius*1.8f/Math.Max(1,paint.MeasureText(label)));
            canvas.DrawText(label,a.X,a.Y+paint.TextSize*.35f,paint);
            if(thumb is {} at){
                paint.Color=Color.Argb((int)(197*alpha),160,224,255);
                canvas.DrawCircle(at.X,at.Y,a.Radius*.24f,paint);
            }
        }
    }
    public override bool OnTouchEvent(MotionEvent? touch)
    {
        if(touch==null||Width<=0||Height<=0)return false;
        if(!Editing&&(touch.Source&InputSourceType.Mouse)==InputSourceType.Mouse)return false;
        float X(int i)=>Math.Clamp(touch.GetX(i)/Width,0,1);
        float Y(int i)=>Math.Clamp(touch.GetY(i)/Height,0,1);
        int index=touch.ActionIndex,id=touch.GetPointerId(index);
        if(Editing){
            switch(touch.ActionMasked){
                case MotionEventActions.Down:
                    var hit=runtime.Layout(Width,Height,true).LastOrDefault(a=>a.Contains(touch.GetX(index),touch.GetY(index)));
                    Select(hit.Control?.Id);editingPointer=id;Parent?.RequestDisallowInterceptTouchEvent(true);break;
                case MotionEventActions.Move:
                    int active=touch.FindPointerIndex(editingPointer);
                    if(active>=0&&selected!=null)UpdateSelected(c=>c with {X=X(active),Y=Y(active)});
                    break;
                case MotionEventActions.Up:case MotionEventActions.Cancel:
                    editingPointer=-1;Parent?.RequestDisallowInterceptTouchEvent(false);break;
            }
            return true;
        }
        if(!canInput()){ReleaseAll();return false;}
        switch(touch.ActionMasked){
            case MotionEventActions.Down:case MotionEventActions.PointerDown:
                if(!runtime.Down(id,X(index),Y(index),Width,Height))return touch.ActionMasked!=MotionEventActions.Down;
                Parent?.RequestDisallowInterceptTouchEvent(true);
                if(scheme.Haptic)PerformHapticFeedback(FeedbackConstants.VirtualKey);
                if(runtime.HasTimers){RemoveCallbacks(timer);PostDelayed(timer,16);}
                break;
            case MotionEventActions.Move:
                for(int i=0;i<touch.PointerCount;i++)runtime.Move(touch.GetPointerId(i),X(i),Y(i),Width,Height);
                break;
            case MotionEventActions.PointerUp:runtime.Up(id);break;
            case MotionEventActions.Up:runtime.Up(id);Parent?.RequestDisallowInterceptTouchEvent(false);break;
            case MotionEventActions.Cancel:ReleaseAll();Parent?.RequestDisallowInterceptTouchEvent(false);break;
        }
        Invalidate();return true;
    }
    protected override void OnSizeChanged(int w,int h,int oldw,int oldh){ReleaseAll();base.OnSizeChanged(w,h,oldw,oldh);}
    protected override void OnDetachedFromWindow(){ReleaseAll();base.OnDetachedFromWindow();}
}
