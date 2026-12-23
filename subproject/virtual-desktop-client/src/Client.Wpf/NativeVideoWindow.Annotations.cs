using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;
using VirtualDesktopClient.Media;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient;

public partial class NativeVideoWindow
{
    private AnnotationSession? annotations;
    private Action? refreshInk;

    private void InitializeAnnotations()
    {
        var tools=new StackPanel{Visibility=Visibility.Collapsed,Margin=new Thickness(0,12,0,6)};
        MediaTools.Children.Add(tools);
        tools.Children.Add(new TextBlock{Text="临时批注 · 仅同组可见，保留五秒",FontWeight=FontWeights.SemiBold});
        var start=new StackPanel();tools.Children.Add(start);
        start.Children.Add(new TextBlock{Text="同伴分享的 12 位组码"});
        var code=new TextBox{MaxLength=12,CharacterCasing=CharacterCasing.Upper,IsUndoEnabled=false};
        start.Children.Add(code);
        Button Add(StackPanel panel,string text,Action act)
        {
            var b=new Button{Content=text};b.Click+=(_,_)=>act();panel.Children.Add(b);return b;
        }
        Add(start,"加入批注组",()=>annotations!.Join(code.Text));
        Add(start,"新建批注组",()=>annotations!.Join(null));
        var actions=new StackPanel();tools.Children.Add(actions);
        var room=new TextBlock{TextWrapping=TextWrapping.Wrap};actions.Children.Add(room);
        var draw=Add(actions,"开启画笔",()=>annotations!.SetDrawing(!annotations.Drawing,
            IsActive&&!SmallWindow&&enhancementView==null&&mappingPanel?.IsEditing!=true&&
            playback!=null&&Interlocked.Read(ref playback.Frames)>0));
        Add(actions,"清除我的笔迹",()=>annotations!.Clear());
        Add(actions,"退出批注组",()=>annotations!.Leave());
        var hint=new TextBlock{TextWrapping=TextWrapping.Wrap};tools.Children.Add(hint);

        // D3D 使用子窗口，独立、透明的 WPF Popup 允许叠加。非画笔状态禁止拦截鼠标。
        var ink=new InkSurface(this){ClipToBounds=true,Focusable=false};
        var popup=new Popup{Child=ink,AllowsTransparency=true,Placement=PlacementMode.Relative,
            PlacementTarget=VideoContainer,StaysOpen=true,Focusable=false};
        var timer=new DispatcherTimer();
        timer.Tick+=(_,_)=>{timer.Stop();annotations!.Tick();Schedule();};
        void Schedule()
        {
            timer.Stop();
            if(annotations!.NextTick==0||closing||closed)return;
            timer.Interval=TimeSpan.FromMilliseconds(annotations.Delay);
            timer.Start();
        }
        void Display()
        {
            var state=annotations!;
            if(!state.Drawing){ink.ReleaseMouseCapture();ink.ReleaseAllTouchCaptures();}
            bool show=state.Joined&&VideoContainer.IsVisible&&IsActive&&!SmallWindow&&enhancementView==null&&
                (state.Drawing||state.Marks.Count>0)&&VideoContainer.ActualWidth>0&&VideoContainer.ActualHeight>0&&
                WindowState!=WindowState.Minimized&&!closing&&!closed;
            if(!show){popup.IsOpen=false;return;}
            if(popup.IsHitTestVisible!=state.Drawing){popup.IsOpen=false;popup.IsHitTestVisible=state.Drawing;}
            ink.IsHitTestVisible=state.Drawing;
            ink.Width=VideoContainer.ActualWidth;ink.Height=VideoContainer.ActualHeight;
            popup.IsOpen=true;ink.InvalidateVisual();
        }
        void Update()
        {
            var state=annotations!;
            tools.Visibility=state.Supported?Visibility.Visible:Visibility.Collapsed;
            start.Visibility=state.Waiting||state.Joined?Visibility.Collapsed:Visibility.Visible;
            actions.Visibility=state.Joined?Visibility.Visible:Visibility.Collapsed;
            if(!state.Supported||state.Joined)code.Clear();
            room.Text="本次组码 "+state.Room+" · 仅交给要协作的人";
            draw.Content=state.Drawing?"收起画笔（Esc）":"开启画笔";
            hint.Text=state.Note;
            Display();Schedule();
        }
        annotations=new AnnotationSession(Send,ReleaseInput,Update);
        refreshInk=Display;
        LocationChanged+=(_,_)=>{
            if(!popup.IsOpen)return;
            popup.HorizontalOffset=.01;popup.HorizontalOffset=0;
        };
        Activated+=(_,_)=>Display();
        Deactivated+=(_,_)=>{annotations.SetDrawing(false,true);popup.IsOpen=false;};
        Closed+=(_,_)=>{timer.Stop();popup.IsOpen=false;};
        VideoContainer.SizeChanged+=(_,_)=>{annotations.CancelStroke();Display();};
        VideoContainer.IsVisibleChanged+=(_,_)=>Display();
    }

    private sealed class InkSurface:FrameworkElement
    {
        private readonly NativeVideoWindow owner;
        private AnnotationSession Ink=>owner.annotations!;
        private static readonly Pen[] Pens=AnnotationSession.Colors.Select(value=>{
            var pen=new Pen(new SolidColorBrush((Color)ColorConverter.ConvertFromString(value)),3.5){
                StartLineCap=PenLineCap.Round,EndLineCap=PenLineCap.Round};
            pen.Freeze();return pen;
        }).ToArray();

        internal InkSurface(NativeVideoWindow owner)
        {
            this.owner=owner;
            MouseLeftButtonDown+=(_,e)=>{
                if(e.StylusDevice!=null)return;
                e.Handled=true;CaptureMouse();Move(0,e.GetPosition(this),true,false);
            };
            MouseMove+=(_,e)=>{if(IsMouseCaptured&&e.StylusDevice==null)Move(0,e.GetPosition(this),false,false);};
            MouseLeftButtonUp+=(_,e)=>{
                if(!IsMouseCaptured)return;
                e.Handled=true;Move(0,e.GetPosition(this),false,true);ReleaseMouseCapture();
            };
            LostMouseCapture+=(_,_)=>Ink.CancelStroke();
            TouchDown+=(_,e)=>{e.Handled=true;CaptureTouch(e.TouchDevice);Move(e.TouchDevice.Id+1,e.GetTouchPoint(this).Position,true,false);};
            TouchMove+=(_,e)=>{e.Handled=true;Move(e.TouchDevice.Id+1,e.GetTouchPoint(this).Position,false,false);};
            TouchUp+=(_,e)=>{e.Handled=true;Move(e.TouchDevice.Id+1,e.GetTouchPoint(this).Position,false,true);ReleaseTouchCapture(e.TouchDevice);};
            LostTouchCapture+=(_,e)=>Ink.CancelStroke(e.TouchDevice.Id+1);
        }

        private Rect View()
        {
            var p=owner.playback;
            if(p==null||p.Width<1||p.Height<1)return Rect.Empty;
            var dpi=VisualTreeHelper.GetDpi(this);
            var v=VideoViewport.Fit((int)Math.Round(ActualWidth*dpi.DpiScaleX),(int)Math.Round(ActualHeight*dpi.DpiScaleY),p.Width,p.Height);
            return new Rect(v.Left/dpi.DpiScaleX,v.Top/dpi.DpiScaleY,v.Width/dpi.DpiScaleX,v.Height/dpi.DpiScaleY);
        }
        private void Move(int contact,Point point,bool start,bool end)
        {
            var p=owner.playback;var v=View();
            if(p==null||!v.Contains(point)||v.Width<=0||v.Height<=0||owner.mappingPanel?.IsEditing==true){
                Ink.CancelStroke(contact);return;
            }
            Ink.Point(contact,VideoFrameLayout.MapZoom((float)((point.X-v.Left)/v.Width),p.Width,p.Zoom),
                VideoFrameLayout.MapZoom((float)((point.Y-v.Top)/v.Height),p.Height,p.Zoom),start,end);
        }
        protected override void OnRender(DrawingContext dc)
        {
            var p=owner.playback;var v=View();
            if(Ink.Drawing)dc.DrawRectangle(Brushes.Transparent,null,new Rect(RenderSize));
            if(p==null||v.IsEmpty||v.Width<=0||v.Height<=0)return;
            // 输入和绘制都沿用播放器的像素裁剪，考虑缩放到偶数像素边界时的取整。
            int mx=VideoFrameLayout.ZoomMargin(p.Width,p.Zoom),my=VideoFrameLayout.ZoomMargin(p.Height,p.Zoom);
            Point Translate(int x,int y)=>new(v.Left+(x*p.Width/10000d-mx)*v.Width/(p.Width-2*mx),
                v.Top+(y*p.Height/10000d-my)*v.Height/(p.Height-2*my));
            dc.PushClip(new RectangleGeometry(v));
            foreach(var line in Ink.Marks){
                var pen=Pens[line.Author%4];var points=line.Points;
                var a=Translate(points[0],points[1]);dc.DrawEllipse(pen.Brush,null,a,1.75,1.75);
                for(int i=2;i<points.Length;i+=2){
                    var b=Translate(points[i],points[i+1]);dc.DrawLine(pen,a,b);a=b;
                }
            }
            dc.Pop();
        }
    }
}
