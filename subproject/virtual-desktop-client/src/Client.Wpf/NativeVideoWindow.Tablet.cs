using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;
using VirtualDesktopClient.Media;
using VirtualDesktopClient.Sessions;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient;

public partial class NativeVideoWindow
{
    private TabletInput? tablet;
    private Button? tabletButton;
    private Popup? tabletLayer;
    private DispatcherTimer? tabletTimer;
    private bool TabletReady=>AllowInput&&session is PluginRemoteSession&&IsActive&&playback is {Frames:>0}&&
        enhancementView==null&&!immersive&&VideoContainer.IsVisible&&mappingPanel?.Enabled!=true;

    private void BindTablet(JsonElement ready)
    {
        CloseTablet(true);
        tablet!.Bind(ready);
        tabletButton!.Visibility=tablet.Available?Visibility.Visible:Visibility.Collapsed;
    }
    private void CloseTablet(bool detach=false)
    {
        tabletTimer?.Stop();
        tablet?.Reset(detach);
        if(tabletLayer!=null){
            tabletLayer.Child?.ReleaseAllTouchCaptures();
            tabletLayer.IsOpen=false;
        }
        if(tabletButton==null)return;
        tabletButton.Content="开启平板多点触控";
        if(detach)tabletButton.Visibility=Visibility.Collapsed;
    }

    private void InitializeTablet()
    {
        // 视频子 HWND 位于普通 WPF 控件之上。沿用批注图层的定位方法，只在平板模式拦截画面内输入。
        tablet=new TabletInput(Send);
        tabletButton=new Button{Content="开启平板多点触控",Visibility=Visibility.Collapsed};
        InputTools.Children.Add(tabletButton);
        var layer=new Grid{Background=Brushes.Transparent,Focusable=false};
        tabletLayer=new Popup{Child=layer,AllowsTransparency=true,Placement=PlacementMode.Relative,
            PlacementTarget=VideoContainer,StaysOpen=true,Focusable=false};
        tabletTimer=new DispatcherTimer{Interval=TimeSpan.FromMilliseconds(400)};
        tabletTimer.Tick+=(_,_)=>{
            if(!TabletReady){ReleaseInput();return;}
            tablet.Flush();
        };
        tabletButton.Click+=(_,_)=>{
            bool enable=!tablet.Enabled;
            ReleaseInput();
            if(!enable)return;
            if(!TabletReady||!tablet.Available){
                Status.Text="请在插件画面中关闭按键映射、画笔和仅观看后重试";return;
            }
            SetDrawer(false);UpdateLayout();
            if(!TabletReady||!tablet.Enable())return;
            layer.Width=VideoContainer.ActualWidth;layer.Height=VideoContainer.ActualHeight;
            tabletLayer.IsOpen=true;tabletTimer.Start();
            tabletButton.Content="退出平板多点触控";
            Status.Text="平板模式 · 最多十指，Esc 或重开控制中心退出";
        };

        void Handle(TouchEventArgs e,bool down,bool up)
        {
            e.Handled=true;
            var player=playback;
            if(!tablet.Enabled||!TabletReady||player==null){CloseTablet();return;}
            var dpi=VisualTreeHelper.GetDpi(layer);
            var view=VideoViewport.Fit((int)Math.Round(layer.ActualWidth*dpi.DpiScaleX),
                (int)Math.Round(layer.ActualHeight*dpi.DpiScaleY),player.Width,player.Height);
            if(view.Width<1||view.Height<1){CloseTablet();return;}
            var point=e.GetTouchPoint(layer).Position;
            double u=(point.X*dpi.DpiScaleX-view.Left)/view.Width;
            double v=(point.Y*dpi.DpiScaleY-view.Top)/view.Height;
            if(down&&(u<0||u>1||v<0||v>1))return;
            float x=VideoFrameLayout.MapZoom((float)Math.Clamp(u,0,1),player.Width,player.Zoom);
            float y=VideoFrameLayout.MapZoom((float)Math.Clamp(v,0,1),player.Height,player.Zoom);
            int id=e.TouchDevice.Id;
            if(down){
                if(layer.CaptureTouch(e.TouchDevice)&&!tablet.Down(id,x,y))layer.ReleaseTouchCapture(e.TouchDevice);
                return;
            }
            if(!tablet.Holds(id))return;
            tablet.Move(id,x,y);
            if(up){tablet.Up(id);layer.ReleaseTouchCapture(e.TouchDevice);}
            else tablet.Flush();
        }
        layer.TouchDown+=(_,e)=>Handle(e,true,false);
        layer.TouchMove+=(_,e)=>Handle(e,false,false);
        layer.TouchUp+=(_,e)=>Handle(e,false,true);
        layer.LostTouchCapture+=(_,e)=>{if(tablet.Holds(e.TouchDevice.Id))CloseTablet();};
        VideoContainer.SizeChanged+=(_,_)=>{if(tablet.Enabled)CloseTablet();};
        VideoContainer.IsVisibleChanged+=(_,_)=>{if(!VideoContainer.IsVisible)CloseTablet();};
        LocationChanged+=(_,_)=>{if(tablet.Enabled)CloseTablet();};
        Deactivated+=(_,_)=>CloseTablet();
        Closed+=(_,_)=>CloseTablet(true);
    }
}
