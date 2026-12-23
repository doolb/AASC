using Android.Content;
using Android.Graphics;
using Android.Views;
using Android.Widget;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

public sealed partial class UnifiedActivity
{
    private AnnotationSession? annotations;
    private void BuildAnnotations(LinearLayout parent)
    {
        var panel=ui.Column();panel.Visibility=ViewStates.Gone;parent.AddView(panel);
        panel.AddView(ui.Text("临时批注 · 仅同组可见，保留五秒",16));
        var start=ui.Column();panel.AddView(start);
        var code=ui.Field(start,"同伴分享的 12 位组码");
        code.SaveEnabled=false;
        start.AddView(ui.Button("加入批注组",()=>annotations!.Join(code.Text??"")));
        start.AddView(ui.Button("新建批注组",()=>annotations!.Join(null)));
        var actions=ui.Column();panel.AddView(actions);
        var room=ui.Text("");actions.AddView(room);
        bool Available()=>foreground&&HasWindowFocus&&pluginPlayback?.Submitted>0&&
            smallWindow?.Active!=true&&keyMapping?.IsEditing!=true&&workspace.Visibility==ViewStates.Visible;
        var draw=ui.Button("开启画笔",()=>annotations!.SetDrawing(!annotations.Drawing,Available()));
        actions.AddView(draw);actions.AddView(ui.Button("清除我的笔迹",()=>annotations!.Clear()));
        actions.AddView(ui.Button("退出批注组",()=>annotations!.Leave()));
        var hint=ui.Text("");panel.AddView(hint);
        var layer=new InkLayer(this,pluginSurface,Available);
        pluginVideoArea.AddView(layer,new FrameLayout.LayoutParams(-1,-1));
        var back=ui.Button("收起画笔",()=>annotations!.SetDrawing(false,true));
        pluginVideoArea.AddView(back,new FrameLayout.LayoutParams(-2,-2,GravityFlags.Bottom|GravityFlags.Right));
        // 入组等待最长八秒，首笔仅保留五秒。必须比较实际截止时刻，不能沿用仍在排队的入组超时。
        long queued=0;
        Java.Lang.Runnable? tick=null;
        void Schedule()
        {
            var current=annotations!;
            long due=IsDestroyed?0:current.NextTick;
            if(queued==due)return;
            if(queued!=0)layer.RemoveCallbacks(tick!);
            queued=due;
            if(due!=0&&!layer.PostDelayed(tick!,current.Delay))queued=0;
        }
        tick=new Java.Lang.Runnable(()=>{
            queued=0;
            if(IsDestroyed)return;
            annotations!.Tick();Schedule();
        });
        void Show()
        {
            if(IsDestroyed)return;
            var current=annotations!;
            panel.Visibility=current.Supported?ViewStates.Visible:ViewStates.Gone;
            start.Visibility=current.Joined||current.Waiting?ViewStates.Gone:ViewStates.Visible;
            actions.Visibility=current.Joined?ViewStates.Visible:ViewStates.Gone;
            layer.Visibility=current.Joined?ViewStates.Visible:ViewStates.Gone;
            back.Visibility=current.Drawing?ViewStates.Visible:ViewStates.Gone;
            string label="本次组码 "+current.Room+" · 仅交给要协作的人";
            if(room.Text!=label)room.Text=label;
            if(hint.Text!=current.Note)hint.Text=current.Note;
            if((current.Joined||!current.Supported)&&!string.IsNullOrEmpty(code.Text))code.Text="";
            string text=current.Drawing?"收起画笔":"开启画笔";
            if(draw.Text!=text)draw.Text=text;
            layer.Invalidate();Schedule();
        }
        layer.Session=annotations=new AnnotationSession(Send,Release,Show);
        Show();
    }

    // 画面控件已经做等比布局。按中心缩放和位移计算触点，黑边不下发，展示笔迹不拦截常规操作。
    private sealed class InkLayer(Context context,View video,Func<bool> available):View(context)
    {
        internal AnnotationSession Session=null!;
        private readonly Paint paint=new(){AntiAlias=true,StrokeCap=Paint.Cap.Round};
        private static readonly Color[] Colors=AnnotationSession.Colors.Select(s=>Color.ParseColor(s)).ToArray();
        private (float x,float y,float w,float h) Area()
        {
            float w=video.Width*video.ScaleX,h=video.Height*video.ScaleY;
            return (video.GetX()+(video.Width-w)/2,video.GetY()+(video.Height-h)/2,w,h);
        }
        protected override void OnDraw(Canvas canvas)
        {
            base.OnDraw(canvas);
            var (x,y,w,h)=Area();
            if(w<=0||h<=0)return;
            paint.StrokeWidth=3*(Resources?.DisplayMetrics?.Density??1);
            foreach(var mark in Session.Marks){
                var p=mark.Points;
                paint.Color=Colors[mark.Author%4];
                float a=x+p[0]*w/10000,b=y+p[1]*h/10000;
                canvas.DrawPoint(a,b,paint);
                for(int i=2;i<p.Length;i+=2){
                    float c=x+p[i]*w/10000,d=y+p[i+1]*h/10000;
                    canvas.DrawLine(a,b,c,d,paint);a=c;b=d;
                }
            }
        }
        public override bool OnTouchEvent(MotionEvent? e)
        {
            if(e==null||!Session.Drawing)return false;
            if(!available()||e.ActionMasked==MotionEventActions.Cancel){
                Session.CancelStroke();Parent?.RequestDisallowInterceptTouchEvent(false);return true;
            }
            var (x,y,w,h)=Area();
            bool down=e.ActionMasked==MotionEventActions.Down;
            bool up=e.ActionMasked is MotionEventActions.Up or MotionEventActions.PointerUp;
            if(down)Parent?.RequestDisallowInterceptTouchEvent(true);
            int start=down||up?e.ActionIndex:0,limit=down||up?start+1:e.PointerCount;
            for(int i=start;i<limit;i++)Session.Point(e.GetPointerId(i),(e.GetX(i)-x)/w,(e.GetY(i)-y)/h,down,up);
            if(e.ActionMasked==MotionEventActions.Up)Parent?.RequestDisallowInterceptTouchEvent(false);
            return true;
        }
    }
}
