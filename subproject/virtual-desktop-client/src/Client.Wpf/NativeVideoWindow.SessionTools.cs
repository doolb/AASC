using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient;

public partial class NativeVideoWindow
{
    private Action? syncSessionHandle;
    private bool floatingEntry;
    private void InitializeSessionHandle()
    {
        // 原生视频是独立 HWND。只在入口范围创建可命中弹窗，不用整面透明层挡住视频。
        var button=new Button{Width=56,Height=46,Padding=new Thickness(0),Margin=new Thickness(0),ToolTip="拖动吸边，点按打开控制中心"};
        var popup=new Popup{AllowsTransparency=true,StaysOpen=true,Placement=PlacementMode.Relative,
            PlacementTarget=VideoContainer,Child=button,Focusable=false};
        string path=Path.Combine(Path.GetDirectoryName(preferences)!,"session-tools.json");
        var settings=new SessionTools();
        try{
            if(File.Exists(path)&&new FileInfo(path).Length<=4096)
                settings=JsonSerializer.Deserialize<SessionTools>(File.ReadAllBytes(path))?.Validated()??settings;
        }catch(Exception){SetStatus("浮动入口配置读取失败，已使用默认位置");}
        var choice=new ComboBox{ItemsSource=SessionTools.Modes,SelectedIndex=settings.Visibility,Margin=new Thickness(0,6,0,8)};
        MediaTools.Children.Add(new TextBlock{Text="浮动入口 · 隐藏后显示固定控制中心",Margin=new Thickness(0,10,0,0)});
        MediaTools.Children.Add(choice);
        var help=new Button{Content="查看操作引导"};MediaTools.Children.Add(help);
        var scale=new Slider{Minimum=1,Maximum=4,Value=1,TickFrequency=.25,Margin=new Thickness(0,8,0,8)};
        var label=new TextBlock{Text="本地画面缩放 1×"};
        MediaTools.Children.Add(label);MediaTools.Children.Add(scale);
        var reset=new Button{Content="还原画面"};MediaTools.Children.Add(reset);
        scale.ValueChanged+=(_,_)=>{
            if(playback!=null)playback.ViewScale=(float)scale.Value;
            refreshInk?.Invoke();
            label.Text=$"本地画面缩放 {scale.Value:0.##}×";
        };
        reset.Click+=(_,_)=>{ReleaseInput();scale.Value=1;};
        uint span=0;double previous=1;
        VideoContainer.IsVisibleChanged+=(_,_)=>{if(!VideoContainer.IsVisible){span=0;scale.Value=1;scale.IsEnabled=false;}else scale.IsEnabled=true;};
        scale.IsEnabled=VideoContainer.IsVisible;
        video.ZoomGesture=(flags,distance)=>{
            if(annotations?.Drawing==true||movingSmallWindow||!IsActive||playback==null||mappingPanel?.IsEditing==true||mappingPanel?.PinchZoom==false)return false;
            if((flags&1)!=0){
                ReleaseInput();span=Math.Max(1U,distance);previous=scale.Value;
            }
            if(span!=0&&distance!=0)scale.Value=Math.Clamp(previous*distance/span,1,4);
            if((flags&4)!=0)span=0;
            return true;
        };
        bool pressed=false,dragged=false;
        Point start=default;
        double x=0,y=0;
        double MaxX()=>Math.Max(0,VideoContainer.ActualWidth-button.Width);
        double MaxY()=>Math.Max(0,VideoContainer.ActualHeight-button.Height);
        void Sync()
        {
            pressed=false;
            if(button.IsMouseCaptured)button.ReleaseMouseCapture();
            // 失焦时只收起弹窗，不移动视频。设置隐藏或画面放不下时才让固定按钮占位。
            bool available = !SmallWindow && sessionReady && VideoContainer.IsVisible &&
                VideoContainer.ActualWidth >= button.Width && VideoContainer.ActualHeight >= button.Height &&
                settings.Show(mappingPanel?.Enabled==true,mappingPanel?.IsEditing==true);
            if (floatingEntry != available) {
                floatingEntry = available;
                LayoutWorkspace();
            }
            if(!available||closing||!IsActive||WindowState==WindowState.Minimized){
                popup.IsOpen=false;return;
            }
            button.Content=settings.GuideDone?"☰":"引导";
            (x,y)=settings.Place(MaxX(),MaxY());
            popup.HorizontalOffset=x+.01;popup.HorizontalOffset=x;popup.VerticalOffset=y;
            popup.IsOpen=true;
        }
        syncSessionHandle=Sync;
        void Save(SessionTools next)
        {
            settings=next.Validated();
            string temp=path+"."+Guid.NewGuid().ToString("N")+".tmp";
            try{
                Directory.CreateDirectory(Path.GetDirectoryName(path)!);
                File.WriteAllBytes(temp,JsonSerializer.SerializeToUtf8Bytes(settings));
                File.Move(temp,path,true);
            }catch(Exception){SetStatus("本次会话有效，未能保存浮动入口设置");}
            finally{try{File.Delete(temp);}catch(IOException){}catch(UnauthorizedAccessException){}}
            Sync();
        }
        void Guide()
        {
            ReleaseInput();
            MessageBoxResult result=MessageBox.Show(this,SessionTools.Guide+"\n\n在控制中心勾选「融合模式 · 本机任务栏」，可在本机切换远程应用。视频和办公画面均可用。\n\n确定后打开控制中心，取消可跳过引导。","操作引导",MessageBoxButton.OKCancel,MessageBoxImage.Information);
            Save(settings with {GuideDone=true});
            if(result==MessageBoxResult.OK)SetDrawer(true);
        }
        void Open(){if(settings.GuideDone)SetDrawer(true);else Guide();}
        help.Click+=(_,_)=>Guide();
        choice.SelectionChanged+=(_,_)=>{ReleaseInput();Save(settings with {Visibility=choice.SelectedIndex});};
        button.Click+=(_,_)=>Open();
        button.PreviewMouseLeftButtonDown+=(_,e)=>{
            e.Handled=true;ReleaseInput();start=e.GetPosition(VideoContainer);dragged=false;
            pressed=button.CaptureMouse();
        };
        void Drag(MouseEventArgs e)
        {
            if(!pressed)return;
            var delta=e.GetPosition(VideoContainer)-start;
            dragged|=Math.Abs(delta.X)>=SystemParameters.MinimumHorizontalDragDistance||Math.Abs(delta.Y)>=SystemParameters.MinimumVerticalDragDistance;
            if(!dragged)return;
            popup.HorizontalOffset=Math.Clamp(x+delta.X,0,MaxX());
            popup.VerticalOffset=Math.Clamp(y+delta.Y,0,MaxY());
        }
        button.PreviewMouseMove+=(_,e)=>Drag(e);
        button.PreviewMouseLeftButtonUp+=(_,e)=>{
            if(!pressed)return;
            e.Handled=true;Drag(e);pressed=false;button.ReleaseMouseCapture();
            if(dragged)Save(settings.Snap(popup.HorizontalOffset,popup.VerticalOffset,MaxX(),MaxY()));
            else Open();
        };
        button.LostMouseCapture+=(_,_)=>{if(pressed)Sync();};
        VideoContainer.IsVisibleChanged+=(_,_)=>Sync();VideoContainer.SizeChanged+=(_,_)=>Sync();
        if(mappingPanel!=null)mappingPanel.StateChanged=Sync;
        Activated+=(_,_)=>Sync();Deactivated+=(_,_)=>Sync();
        StateChanged+=(_,_)=>Sync();LocationChanged+=(_,_)=>Sync();DpiChanged+=(_,_)=>Sync();
        Closed+=(_,_)=>{popup.IsOpen=false;syncSessionHandle=null;};
    }
}
