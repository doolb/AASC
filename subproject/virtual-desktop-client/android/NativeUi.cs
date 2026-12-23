using Android.App;
using Android.Graphics;
using Android.Graphics.Drawables;
using Android.Views;
using Android.Widget;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

/// <summary>原生界面的间距、卡片和操作控件；与网页/WPF使用同一视觉规范。</summary>
internal sealed class NativeUi(Activity owner)
{
    public int Dp(float value)=>(int)(value*(owner.Resources?.DisplayMetrics?.Density??1)+.5f);
    public LinearLayout Column()=>new(owner){Orientation=Orientation.Vertical};
    public LinearLayout Row()=>new(owner){Orientation=Orientation.Horizontal};
    public TextView Text(string text,float size=14,string color=ClientUi.Ink)
    {
        var view=new TextView(owner){Text=text,TextSize=size};view.SetTextColor(Color.ParseColor(color));view.SetPadding(0,Dp(5),0,Dp(5));return view;
    }
    public Button Button(string text,Action action,bool primary=false)
    {
        var view=new Button(owner){Text=text,TextSize=14};view.SetAllCaps(false);view.SetTextColor(Color.ParseColor(primary?"#FFFFFF":ClientUi.Ink));
        var shape=new GradientDrawable();shape.SetColor(Color.ParseColor(primary?ClientUi.Brand:"#FFFFFF"));shape.SetCornerRadius(Dp(10));shape.SetStroke(Dp(1),Color.ParseColor(primary?ClientUi.Brand:"#DCE3EC"));view.Background=shape;
        view.SetPadding(Dp(12),Dp(8),Dp(12),Dp(8));view.SetMinimumHeight(Dp(44));
        view.LayoutParameters=new LinearLayout.LayoutParams(-1,-2){TopMargin=Dp(7),BottomMargin=Dp(3)};view.Click+=(_,_)=>action();return view;
    }
    public LinearLayout Card(LinearLayout parent)
    {
        var card=Column();card.SetPadding(Dp(18),Dp(16),Dp(18),Dp(16));var shape=new GradientDrawable();shape.SetColor(Color.White);shape.SetCornerRadius(Dp(16));card.Background=shape;
        parent.AddView(card,new LinearLayout.LayoutParams(-1,-2){BottomMargin=Dp(16)});return card;
    }
    public EditText Field(LinearLayout parent,string label,string value="",bool secret=false)
    {
        parent.AddView(Text(label,12,"#66758C"));var field=new EditText(owner){Text=value,TextSize=15,Hint=label};field.SetSingleLine(true);field.SetTextColor(Color.ParseColor(ClientUi.Ink));field.SetHintTextColor(Color.ParseColor("#8592A6"));
        if(secret){field.InputType=global::Android.Text.InputTypes.ClassText|global::Android.Text.InputTypes.TextVariationPassword;field.SaveEnabled=false;}
        parent.AddView(field,new LinearLayout.LayoutParams(-1,Dp(48)){BottomMargin=Dp(8)});return field;
    }
    public GridLayout Grid(LinearLayout parent,int columns=3)
    {
        var grid=new GridLayout(owner){ColumnCount=columns,AlignmentMode=GridAlign.Bounds};parent.AddView(grid,new LinearLayout.LayoutParams(-1,-2));return grid;
    }
    public void Cell(GridLayout grid,View child,int width=82)
    {
        grid.AddView(child,new GridLayout.LayoutParams{Width=Dp(width),Height=Dp(48),RightMargin=Dp(5),BottomMargin=Dp(6)});
    }
    public static Action Hold(View view,Action down,Action up,bool repeat=false)
    {
        bool pressed=false;
        Java.Lang.Runnable? repeater=null;
        if(repeat)
        {
            repeater=new Java.Lang.Runnable(()=>{
                if(!pressed)return;
                down();
                if(pressed)view.PostDelayed(repeater!,45);
            });
        }
        void Stop(){if(repeater!=null)view.RemoveCallbacks(repeater);if(!pressed)return;pressed=false;up();}
        view.ViewDetachedFromWindow+=(_,_)=>Stop();
        view.Touch+=(_,args)=>{
            if(args.Event==null)return;
            switch(args.Event.ActionMasked){
                case MotionEventActions.Down:
                    pressed=true;view.Parent?.RequestDisallowInterceptTouchEvent(true);down();
                    if(repeater!=null){view.RemoveCallbacks(repeater);view.PostDelayed(repeater,400);}
                    break;
                case MotionEventActions.Up:
                case MotionEventActions.Cancel:
                    Stop();view.Parent?.RequestDisallowInterceptTouchEvent(false);
                    break;
            }
            args.Handled=true;
        };
        return Stop;
    }
}
