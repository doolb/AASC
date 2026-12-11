using Android.Content;
using Android.Graphics;
using Android.Views;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

/// <summary>画面上的可编辑映射层；未命中控件的首个触点继续交给下层视频。</summary>
internal sealed class KeyMappingView : View
{
    private readonly Paint paint=new(){AntiAlias=true,TextAlign=Paint.Align.Center};
    private readonly MappingRuntime runtime;
    private readonly Func<bool> canInput;
    private MappingScheme scheme=MappingScheme.Empty(),backup=MappingScheme.Empty();
    private string? selected;
    private int editingPointer=-1;
    internal bool Editing { get; private set; }

    internal KeyMappingView(Context context,Action<MappingKey,bool> emit,Func<bool> canInput):base(context)
    {runtime=new MappingRuntime(emit);this.canInput=canInput;}
    internal void SetScheme(MappingScheme value){MappingStore.Validate(value);runtime.SetScheme(value);scheme=Copy(value);Invalidate();}
    internal void ReleaseAll()=>runtime.ReleaseAll();
    internal void BeginEdit(){ReleaseAll();backup=Copy(scheme);Editing=true;selected=null;Invalidate();}
    internal void CancelEdit(){Editing=false;editingPointer=-1;selected=null;SetScheme(backup);}
    internal void Save(string path){MappingStore.Save(path,scheme);Editing=false;editingPointer=-1;selected=null;Invalidate();}
    internal void AddButton(string text)=>Add("button",MappingKeys.Parse(text));
    internal void AddStick()=>Add("stick",MappingKeys.Parse("W+A+S+D"));
    private void Add(string kind,MappingKey[] keys)
    {
        if(!Editing)throw new InvalidOperationException("请先打开映射编辑");
        if(scheme.Controls.Length>=64)throw new InvalidOperationException("映射控件不能超过 64 个");
        var control=new MappingControl(Guid.NewGuid().ToString("N"),kind,.5f,.5f,kind=="stick"?.12f:.07f,keys);
        selected=control.Id;SetScheme(new MappingScheme(1,scheme.Controls.Append(control).ToArray()));
    }
    internal void DeleteSelected()
    {
        if(!Editing || selected==null)throw new InvalidOperationException("请先点选一个映射控件");
        SetScheme(new MappingScheme(1,scheme.Controls.Where(control=>control.Id!=selected).ToArray()));selected=null;Invalidate();
    }
    internal void ResizeSelected(float delta)
    {
        if(!Editing || selected==null)throw new InvalidOperationException("请先点选一个映射控件");
        UpdateSelected(control=>control with {Radius=Math.Clamp(control.Radius+delta,.025f,.25f)});
    }
    private void UpdateSelected(Func<MappingControl,MappingControl> update)
    {SetScheme(new MappingScheme(1,scheme.Controls.Select(control=>control.Id==selected?update(control):control).ToArray()));}
    private static MappingScheme Copy(MappingScheme source)=>new(source.Version,source.Controls.Select(control=>control with {Keys=control.Keys.ToArray()}).ToArray());

    protected override void OnDraw(Canvas canvas)
    {
        base.OnDraw(canvas);float shortest=Math.Min(Width,Height);
        foreach(var control in scheme.Controls){
            float x=control.X*Width,y=control.Y*Height,radius=control.Radius*shortest;
            paint.SetStyle(Paint.Style.Fill);paint.Color=Color.Argb(135,25,25,25);canvas.DrawCircle(x,y,radius,paint);
            paint.SetStyle(Paint.Style.Stroke);paint.StrokeWidth=control.Id==selected?4:2;paint.Color=control.Id==selected?Color.Rgb(70,150,255):Color.Argb(180,255,255,255);canvas.DrawCircle(x,y,radius,paint);
            paint.SetStyle(Paint.Style.Fill);paint.Color=Color.White;paint.TextSize=Math.Clamp(radius*.36f,13,30);
            string label=control.Kind=="stick"?"WASD":string.Join("+",control.Keys.Select(key=>key.Label));
            canvas.DrawText(label,x,y+paint.TextSize*.35f,paint);
        }
    }

    public override bool OnTouchEvent(MotionEvent? touch)
    {
        if(touch==null || Width<=0 || Height<=0)return false;
        float X(int index)=>Math.Clamp(touch.GetX(index)/Width,0,1);
        float Y(int index)=>Math.Clamp(touch.GetY(index)/Height,0,1);
        int index=touch.ActionIndex,id=touch.GetPointerId(index);
        if(Editing){
            switch(touch.ActionMasked){
                case MotionEventActions.Down:
                    selected=Hit(X(index),Y(index))?.Id;editingPointer=id;Parent?.RequestDisallowInterceptTouchEvent(true);Invalidate();return true;
                case MotionEventActions.Move:
                    int active=touch.FindPointerIndex(editingPointer);if(active>=0 && selected!=null){float x=X(active),y=Y(active);UpdateSelected(control=>control with {X=x,Y=y});}return true;
                case MotionEventActions.Up:case MotionEventActions.Cancel:editingPointer=-1;Parent?.RequestDisallowInterceptTouchEvent(false);return true;
                default:return true;
            }
        }
        switch(touch.ActionMasked){
            case MotionEventActions.Down:
                if(!canInput() || !runtime.Down(id,X(index),Y(index),Width,Height))return false;
                Parent?.RequestDisallowInterceptTouchEvent(true);return true;
            case MotionEventActions.PointerDown:if(canInput())runtime.Down(id,X(index),Y(index),Width,Height);return true;
            case MotionEventActions.Move:
                for(int i=0;i<touch.PointerCount;i++)runtime.Move(touch.GetPointerId(i),X(i),Y(i),Width,Height);return true;
            case MotionEventActions.PointerUp:runtime.Up(id);return true;
            case MotionEventActions.Up:runtime.Up(id);Parent?.RequestDisallowInterceptTouchEvent(false);return true;
            case MotionEventActions.Cancel:runtime.ReleaseAll();Parent?.RequestDisallowInterceptTouchEvent(false);return true;
            default:return true;
        }
    }
    private MappingControl? Hit(float x,float y)
    {
        float shortest=Math.Min(Width,Height);
        for(int i=scheme.Controls.Length-1;i>=0;i--){var control=scheme.Controls[i];float dx=(x-control.X)*Width,dy=(y-control.Y)*Height,r=control.Radius*shortest;if(dx*dx+dy*dy<=r*r)return control;}
        return null;
    }
    protected override void OnDetachedFromWindow(){runtime.ReleaseAll();base.OnDetachedFromWindow();}
}
