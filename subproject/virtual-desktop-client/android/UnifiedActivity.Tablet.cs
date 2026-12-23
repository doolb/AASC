using Android.Views;
using Android.Widget;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

public sealed partial class UnifiedActivity
{
    private TabletInput? tablet;
    private Button? tabletButton;
    private int tabletEpoch;

    private bool TabletReady=>CanControl&&pluginPlayback!=null&&session!=null&&HasWindowFocus&&
        pluginSurface.IsShown&&pluginSurface.Width>0&&pluginSurface.Height>0&&
        keyMapping is {Enabled:false,IsEditing:false}&&videoPointer?.Capturing==false;

    private void BuildTablet(LinearLayout input)
    {
        tablet=new TabletInput(Send);
        tabletButton=ui.Button("开启平板多点触控",()=>{
            bool enable=!tablet.Enabled;
            Release();
            if(!enable)return;
            if(!TabletReady||!tablet.Available){
                status.Text="请先关闭映射和仅观看，在当前授权画面使用平板触控";return;
            }
            tools.Visibility=ViewStates.Gone;
            if(!tablet.Enable())return;
            tabletButton!.Text="退出平板多点触控";
            status.Text="平板模式 · 最多十指，重开控制中心退出";
        });
        tabletButton.Visibility=ViewStates.Gone;
        input.AddView(tabletButton);
        videoPointer!.TabletTouch=OnTabletTouch;
    }

    private void BindTablet(System.Text.Json.JsonElement ready)
    {
        ResetTablet(true);tablet!.Bind(ready);
        tabletButton!.Visibility=tablet.Available?ViewStates.Visible:ViewStates.Gone;
    }

    private void ResetTablet(bool detach=false)
    {
        tabletEpoch++;tablet?.Reset(detach);
        if(tabletButton==null)return;
        tabletButton.Text="开启平板多点触控";
        if(detach)tabletButton.Visibility=ViewStates.Gone;
    }

    private void KeepTablet(int epoch)
    {
        if(tabletEpoch!=epoch||tablet?.Pressed!=true)return;
        if(!TabletReady){Release();return;}
        tablet.Flush();
        pluginSurface.PostDelayed(()=>KeepTablet(epoch),400);
    }

    private bool OnTabletTouch(MotionEvent ev)
    {
        if(tablet?.Enabled!=true)return false;
        if(!TabletReady){Release();return true;}
        if((ev.Source&InputSourceType.Touchscreen)!=InputSourceType.Touchscreen)return true;
        var action=ev.ActionMasked;
        if(action==MotionEventActions.Cancel){
            tablet.Cancel();tabletEpoch++;pluginSurface.Parent?.RequestDisallowInterceptTouchEvent(false);return true;
        }
        // SurfaceView 本身已按视频比例测量，父容器的黑边不参与计算。事件坐标已经过视图逆变换。
        int index=ev.ActionIndex;
        if(ev.PointerCount<1||index<0||index>=ev.PointerCount)return true;
        double X(int i)=>ev.GetX(i)/pluginSurface.Width;
        double Y(int i)=>ev.GetY(i)/pluginSurface.Height;
        for(int i=0;i<ev.PointerCount;i++)tablet.Move(ev.GetPointerId(i),X(i),Y(i));
        int id=ev.GetPointerId(index);
        switch(action){
            case MotionEventActions.Down:
            case MotionEventActions.PointerDown:
                bool first=!tablet.Pressed;
                if(tablet.Down(id,X(index),Y(index))&&first){
                    pluginSurface.Parent?.RequestDisallowInterceptTouchEvent(true);
                    KeepTablet(++tabletEpoch);
                }
                break;
            case MotionEventActions.Move:tablet.Flush();break;
            case MotionEventActions.Up:
            case MotionEventActions.PointerUp:
                tablet.Up(id);
                if(!tablet.Pressed){tabletEpoch++;pluginSurface.Parent?.RequestDisallowInterceptTouchEvent(false);}
                break;
        }
        return true;
    }
}
