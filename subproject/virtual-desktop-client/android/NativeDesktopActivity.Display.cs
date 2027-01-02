using Android.Graphics;
using Android.Views;
using Android.Widget;
using VirtualDesktopClient.Native;
using Button=Android.Widget.Button;
using View=Android.Views.View;

namespace VirtualDesktopClient.Android;

public sealed partial class NativeDesktopActivity
{
    private bool expanded,oneToOne,pan;
    private int panX,panY,offsetX,offsetY;
    private float panCenterX,panCenterY;
    private Button expand=null!,zoom=null!;
    private void ToggleBars()
    {
        expanded=!expanded;
        Visible(line,!expanded);Visible(stats,!expanded);
        expand.Text=expanded?"退出全屏":"全屏";
        if(expanded)
        {
            ActionBar?.Hide();
            if(OperatingSystem.IsAndroidVersionAtLeast(30))Window?.InsetsController?.Hide(WindowInsets.Type.SystemBars());
            else Window?.AddFlags(WindowManagerFlags.Fullscreen);
        }
        else RestoreBars();
    }
    private void RestoreBars()
    {
        expanded=false;ActionBar?.Show();
        if(OperatingSystem.IsAndroidVersionAtLeast(30))Window?.InsetsController?.Show(WindowInsets.Type.SystemBars());
        else Window?.ClearFlags(WindowManagerFlags.Fullscreen);
    }
    private void UpdateScale()
    {
        if(desktopImage is not {} view || remoteWidth<1 || remoteHeight<1 || view.Width<1 || view.Height<1)return;
        if(!oneToOne){view.SetScaleType(ImageView.ScaleType.FitCenter);return;}
        // 原图像素与 View 像素相同，小图居中、大图可平移至任意边缘。
        int dx=remoteWidth-view.Width,dy=remoteHeight-view.Height;
        offsetX=dx<=0?-dx/2:Math.Clamp(-dx/2+panX,-dx,0);
        offsetY=dy<=0?-dy/2:Math.Clamp(-dy/2+panY,-dy,0);
        panX=offsetX+dx/2;panY=offsetY+dy/2;
        using var matrix=new Matrix();
        matrix.SetTranslate(offsetX,offsetY);
        view.SetScaleType(ImageView.ScaleType.Matrix);view.ImageMatrix=matrix;
    }
    private bool MapView(View view,float u,float v,bool clamp,out int px,out int py)
    {
        if(!oneToOne)return NativeGeometry.Map(u,v,view.Width,view.Height,remoteWidth,remoteHeight,clamp,out px,out py);
        return NativeGeometry.Map(u-offsetX,v-offsetY,remoteWidth,remoteHeight,remoteWidth,remoteHeight,clamp,out px,out py);
    }
    private bool PanImage(NativeSession item,MotionEvent e)
    {
        if(e.ActionMasked is MotionEventActions.Up or MotionEventActions.Cancel && pan){pan=tracking=false;return true;}
        if(e.PointerCount<2)return pan;
        float u=(e.GetX()+e.GetX(1))/2,v=(e.GetY()+e.GetY(1))/2;
        if(!pan)
        {
            if(buttons!=0)SendPointer(item,0);
            pan=true;tracking=false;
        }
        else if(e.ActionMasked==MotionEventActions.Move)
        {
            panX+=(int)(u-panCenterX);panY+=(int)(v-panCenterY);UpdateScale();
        }
        panCenterX=u;panCenterY=v;return true;
    }
}
