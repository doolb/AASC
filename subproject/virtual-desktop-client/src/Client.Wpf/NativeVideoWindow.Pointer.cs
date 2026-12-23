using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Shapes;
using VirtualDesktopClient.Media;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient;

public partial class NativeVideoWindow
{
    [DllImport("user32.dll")]private static extern bool ClientToScreen(nint window,ref NativePoint point);
    [DllImport("user32.dll")]private static extern bool SetCursorPos(int x,int y);
    [DllImport("user32.dll")]private static extern nint GetForegroundWindow();
    [DllImport("user32.dll")]private static extern nint GetAncestor(nint window,uint kind);
    [DllImport("user32.dll")]private static extern nint GetFocus();
    private readonly PointerMotion pointerMotion=new(),padMotion=new();
    private Popup? pointerDot;
    private bool immersive;
    private int PointerRate=>PointerSpeed==null?100:PointerMotion.Speed((int)PointerSpeed.Value);
    private void PointerSpeedChanged(object sender,RoutedPropertyChangedEventArgs<double> e)
    {
        if(PointerSpeedLabel!=null)PointerSpeedLabel.Text="鼠标移动速度 "+(int)e.NewValue+"%";
        pointerMotion.Reset();padMotion.Reset();
        if(windowsToolsReady)SaveWindowsPreferences();
    }
    private void PointerVisibilityClick(object sender,RoutedEventArgs e)
    {
        if(HideAfterUnlock.IsChecked!=true)mappingPanel?.MouseVisibility(false);
        if(windowsToolsReady)SaveWindowsPreferences();
    }
    private void ResetPointer()
    {
        if(pointerDot!=null)pointerDot.IsOpen=false;
        pointerMotion.Reset();padMotion.Reset();padPosition=null;
        video.HideLocalPointer(false);
        if(!immersive)return;
        immersive=false;
        if(HideAfterUnlock?.IsChecked==true)mappingPanel?.MouseVisibility(true);
        ImmersiveMode.Content="进入沉浸鼠标";
        SetStatus("已归还鼠标");
    }
    private bool FocusedVideo()=>AllowInput&&playback!=null&&enhancementView==null&&video.IsVisible&&
        video.VideoHandle!=0&&GetForegroundWindow()==GetAncestor(video.VideoHandle,2)&&GetFocus()==video.VideoHandle;
    private bool CenterPointer(VideoViewport viewport)
    {
        // 只在前台视频子窗口主动回中。离开、失焦或切换应用时停止，不调用全局 ClipCursor。
        var point=new NativePoint{X=viewport.Left+viewport.Width/2,Y=viewport.Top+viewport.Height/2};
        return viewport.Width>=32&&viewport.Height>=32&&FocusedVideo()&&ClientToScreen(video.VideoHandle,ref point)&&
            SetCursorPos(point.X,point.Y);
    }
    private void ImmersiveClick(object sender,RoutedEventArgs e)
    {
        if(immersive){ReleaseInput();return;}
        if(!AllowInput||playback==null||enhancementView!=null||!video.IsVisible){
            SetStatus("请先在原始视频窗口内播放并允许控制");return;
        }
        SetDrawer(false);UpdateLayout();
        FocusEnhancementVideo(video.VideoHandle);
        if(!CenterPointer(CurrentViewport())){SetStatus("无法在当前画面内捕获鼠标");return;}
        immersive=true;mappingPanel?.MouseVisibility(false);video.HideLocalPointer(true);
        ImmersiveMode.Content="退出沉浸鼠标";
        SetStatus("沉浸鼠标已开启，按 Esc 或 Ctrl+Alt+Enter 立即退出");
    }
    private void MoveRelative(PointerMotion source,double x,double y)
    {
        var delta=source.Delta(x,y,PointerRate);
        if(delta!=(0,0))Send(new{type="input.send",kind="MouseRelative",x=delta.X,y=delta.Y});
    }
    private bool ImmersiveMove(VideoViewport viewport,int x,int y)
    {
        if(!FocusedVideo()){ReleaseInput();return false;}
        int dx=x-viewport.Left-viewport.Width/2,dy=y-viewport.Top-viewport.Height/2;
        if(dx==0&&dy==0)return true;
        if(!CenterPointer(viewport)){ReleaseInput();return false;}
        MoveRelative(pointerMotion,dx,dy);return true;
    }
    private void VirtualPosition(VideoViewport viewport,int px,int py,out float x,out float y)
    {
        var last=relativePoint??(X:px,Y:py);
        var pos=pointerMotion.Advance(px-last.X,py-last.Y,PointerRate,viewport.Width,viewport.Height);
        relativePoint=(px,py);
        x=(float)pos.X;y=(float)pos.Y;
        var dpi=VisualTreeHelper.GetDpi(video);
        pointerDot??=new Popup{
            Placement=PlacementMode.Relative,PlacementTarget=video,StaysOpen=true,
            AllowsTransparency=true,Focusable=false,IsHitTestVisible=false,
            Child=new Ellipse{Width=16,Height=16,Stroke=Brushes.White,StrokeThickness=2,
                Fill=new SolidColorBrush(Color.FromArgb(170,30,91,205)),IsHitTestVisible=false}
        };
        pointerDot.HorizontalOffset=(viewport.Left+x*(viewport.Width-1))/dpi.DpiScaleX-8;
        pointerDot.VerticalOffset=(viewport.Top+y*(viewport.Height-1))/dpi.DpiScaleY-8;
        pointerDot.IsOpen=true;video.HideLocalPointer(true);
    }
    private void LeaveVideo()
    {
        if(immersive){ReleaseInput();return;}
        if(pointerDot!=null)pointerDot.IsOpen=false;
        video.HideLocalPointer(false);
        relativePoint=null;pointerMotion.Reset();
    }
}
