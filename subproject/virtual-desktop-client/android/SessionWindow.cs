using Android.App;
using Android.Content.PM;
using Android.Util;
using Android.Views;
using Android.Widget;

namespace VirtualDesktopClient.Android;

/// <summary>小窗复用同一 Surface。只调整从视频到内容根节点的尺寸与兄弟控件，不移动或重建播放视图。</summary>
internal sealed class SessionWindow(Activity owner,View root,AspectSurfaceView surface,Action release,Action<bool> blocked,Action<string> note)
{
    private readonly List<Action> restore=new();
    internal bool Active {get;private set;}
    internal bool Enter(bool ready)
    {
        if(Active)return false;
        if(!ready||!surface.IsShown||surface.Width<1||surface.Height<1||!owner.HasWindowFocus){
            note("请等待画面就绪并退出映射编辑后再试");return false;
        }
        if(owner.PackageManager?.HasSystemFeature(PackageManager.FeaturePictureInPicture)!=true){
            note("此设备不支持画中画");return false;
        }
        release();Active=true;blocked(true);
        try{
            int width=Math.Clamp((int)Math.Round(1000d*surface.Width/surface.Height),425,2350);
            using var builder=new PictureInPictureParams.Builder();
            using var ratio=new Rational(width,1000);
            using var options=builder.SetAspectRatio(ratio)!.Build();
            if(owner.EnterPictureInPictureMode(options!))return true;
        }catch(Exception){ /* 设备策略和多屏模式都可能拒绝进入，保留原连接和原有布局。 */ }
        Exit();note("系统未允许小窗，原视频继续播放");return false;
    }
    internal void Mode(bool small)
    {
        if(!small){Exit();return;}
        if(!Active){release();Active=true;blocked(true);}
        if(restore.Count!=0)return;
        View child=surface;
        while(child!=root&&child.Parent is ViewGroup container){
            for(int i=0;i<container.ChildCount;i++){
                var sibling=container.GetChildAt(i);
                if(sibling==null||sibling==child||sibling.Visibility!=ViewStates.Visible)continue;
                restore.Add(()=>sibling.Visibility=ViewStates.Visible);
                sibling.Visibility=ViewStates.Gone;
            }
            if(container is ScrollView scroll){
                int oldY=scroll.ScrollY;
                restore.Add(()=>scroll.Post(()=>scroll.ScrollTo(0,oldY)));scroll.ScrollTo(0,0);
            }
            if(child.LayoutParameters is {} layout){
                View resized=child;
                int originalHeight=layout.Height,originalWidth=layout.Width;
                if(layout is ViewGroup.MarginLayoutParams margins){
                    int ml=margins.LeftMargin,mt=margins.TopMargin,mr=margins.RightMargin,mb=margins.BottomMargin;
                    restore.Add(()=>{margins.SetMargins(ml,mt,mr,mb);resized.LayoutParameters=margins;});
                    margins.SetMargins(0,0,0,0);
                }
                restore.Add(()=>{layout.Width=originalWidth;layout.Height=originalHeight;resized.LayoutParameters=layout;});
                layout.Height=layout.Width=ViewGroup.LayoutParams.MatchParent;
                resized.LayoutParameters=layout;
            }
            int left=container.PaddingLeft,top=container.PaddingTop,right=container.PaddingRight,bottom=container.PaddingBottom;
            restore.Add(()=>container.SetPadding(left,top,right,bottom));
            container.SetPadding(0,0,0,0);child=container;
        }
        surface.RequestLayout();
    }
    internal void Exit()
    {
        if(!Active)return;
        release();
        for(int i=restore.Count-1;i>=0;i--)restore[i]();
        restore.Clear();Active=false;blocked(false);
    }
}
