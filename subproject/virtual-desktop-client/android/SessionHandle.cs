using Android.App;
using Android.Content;
using Android.Content.PM;
using Android.Views;
using Android.Widget;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

/// <summary>悬浮入口只在 Activity 内部绘制，无需系统悬浮窗权限。与视频和映射层分开接收手势。</summary>
internal sealed partial class SessionHandle
{
    // Surface 所在活动处理旋转，不销毁现有媒体会话。系统全局旋转策略始终保持原样。
    internal const ConfigChanges LayoutChanges=ConfigChanges.Orientation|ConfigChanges.ScreenSize|
        ConfigChanges.SmallestScreenSize|ConfigChanges.ScreenLayout|ConfigChanges.KeyboardHidden|ConfigChanges.Keyboard;
    private readonly Button direction;
    private readonly Activity owner;
    private readonly FrameLayout area;
    private readonly Button button,mode;
    private readonly Action toggle,release;
    private readonly KeyMappingController mapping;
    private ISharedPreferences prefs;
    private SessionTools settings=new();
    private int pointer=-1;
    private bool moved,active;
    private float startX,startY,fromX,fromY;
    private readonly int slop;
    private int Width=>Math.Max(0,area.Width-button.Width);
    private int Height=>Math.Max(0,area.Height-button.Height);

    internal SessionHandle(Activity owner,NativeUi ui,FrameLayout area,LinearLayout panel,KeyMappingController mapping,Action toggle,Action release)
    {
        this.owner=owner;this.area=area;this.mapping=mapping;this.toggle=toggle;this.release=release;
        prefs=owner.GetSharedPreferences("vd-session-tools",FileCreationMode.Private)!;
        slop=ViewConfiguration.Get(owner)?.ScaledTouchSlop??ui.Dp(8);
        button=ui.Button("☰",Open,true);button.SetPadding(0,0,0,0);button.TextSize=14;
        button.Visibility=ViewStates.Gone;button.Alpha=.9f;
        area.AddView(button,new FrameLayout.LayoutParams(ui.Dp(54),ui.Dp(46),GravityFlags.Left|GravityFlags.Top));
        button.Touch+=Touch;
        area.LayoutChange+=(_,e)=>{if(e.Right-e.Left!=e.OldRight-e.OldLeft||e.Bottom-e.Top!=e.OldBottom-e.OldTop)Position();};
        button.LayoutChange+=(_,_)=>Position();
        direction=ui.Button("本次方向 · 跟随系统",ChooseOrientation);panel.AddView(direction);
        mode=ui.Button("",ChooseMode);panel.AddView(mode);
        panel.AddView(ui.Button("查看操作引导",Guide));
        mapping.Changed+=_=>Refresh();Reload();
    }
    internal void Reload()
    {
        settings=new SessionTools(prefs.GetBoolean("right",true),prefs.GetFloat("height",.36f),
            prefs.GetInt("visibility",0),prefs.GetBoolean("guide",false)).Validated();
        Refresh();
    }
    private void Save(SessionTools value)
    {
        settings=value.Validated();
        prefs.Edit()!.PutBoolean("right",settings.Right)!.PutFloat("height",(float)settings.Height)!
            .PutInt("visibility",settings.Visibility)!.PutBoolean("guide",settings.GuideDone)!.Apply();
        Refresh();
    }
    private void ChooseOrientation()
    {
        release();
        string[] labels=["跟随系统","横屏","竖屏"];
        using var dialog=new AlertDialog.Builder(owner);
        dialog.SetTitle("本次会话方向");
        dialog.SetItems(labels,(_,e)=>{
            owner.RequestedOrientation=e.Which switch {
                1=>ScreenOrientation.SensorLandscape,2=>ScreenOrientation.SensorPortrait,_=>ScreenOrientation.Unspecified
            };
            direction.Text="本次方向 · "+labels[e.Which];
        });
        ShowPicker(dialog);
    }
    internal void RestoreOrientation()
    {
        if(owner.IsDestroyed||owner.IsFinishing||owner.RequestedOrientation==ScreenOrientation.Unspecified)return;
        owner.RequestedOrientation=ScreenOrientation.Unspecified;direction.Text="本次方向 · 跟随系统";
    }
    private void ChooseMode()
    {
        release();
        using var dialog=new AlertDialog.Builder(owner);
        dialog.SetTitle("浮动入口 · 可用固定控制中心恢复");
        dialog.SetItems(SessionTools.Modes,(_,e)=>Save(settings with {Visibility=e.Which}));
        ShowPicker(dialog);
    }
    private void Open()
    {
        if(!settings.GuideDone){Guide();return;}
        toggle();
    }
    private void Guide()
    {
        release();
        using var dialog=new AlertDialog.Builder(owner);
        dialog.SetTitle("会话操作引导");dialog.SetMessage(SessionTools.Guide);
        dialog.SetPositiveButton("完成并打开控制中心",(_,_)=>{Save(settings with {GuideDone=true});toggle();});
        dialog.SetNegativeButton("跳过",(_,_)=>Save(settings with {GuideDone=true}));
        ShowPicker(dialog);
    }
    private void ShowPicker(AlertDialog.Builder builder)
    {
        var dialog=builder.Show();
#if VD_TEST_PROFILE
        if(probing)probeDialog=dialog;
#endif
    }
    // 对话框能在 Activity 未进入暂停时夺取焦点，不应把返回后的抬指当成先前的拖动或点击。
    internal void CancelDrag(){if(pointer>=0)Position();}
    internal void SetActive(bool value){active=value;Refresh();}
    private void Refresh()
    {
        mode.Text="浮动入口 · "+SessionTools.Modes[settings.Visibility];
        button.Text=settings.GuideDone?"☰":"引导";
        button.ContentDescription=settings.GuideDone?"浮动控制中心，可拖动吸边":"首次操作引导，可拖动吸边";
        button.Visibility=active&&settings.Show(mapping.Enabled,mapping.IsEditing)?ViewStates.Visible:ViewStates.Gone;
        Position();
    }
    private void Position()
    {
        pointer=-1;
        button.Parent?.RequestDisallowInterceptTouchEvent(false);
        if(button.Visibility!=ViewStates.Visible)return;
        var (x,y)=settings.Place(Width,Height);
        button.TranslationX=(float)x;button.TranslationY=(float)y;
    }
    private void Touch(object? sender,View.TouchEventArgs args)
    {
        if(args.Event is not {} e)return;
        args.Handled=true;
        if(e.ActionMasked==MotionEventActions.Down){
            release();pointer=e.GetPointerId(0);moved=false;
            startX=e.RawX;startY=e.RawY;fromX=button.TranslationX;fromY=button.TranslationY;
            button.Parent?.RequestDisallowInterceptTouchEvent(true);return;
        }
        if(pointer<0)return;
        // Android 9 的 RawX/RawY 仅针对第一个触点。多指切入立即取消本次拖动。
        if(e.ActionMasked==MotionEventActions.Cancel||e.PointerCount!=1||e.GetPointerId(0)!=pointer){Position();return;}
        float dx=e.RawX-startX,dy=e.RawY-startY;
        moved|=dx*dx+dy*dy>=slop*slop;
        if(moved){
            button.TranslationX=Math.Clamp(fromX+dx,0,Width);
            button.TranslationY=Math.Clamp(fromY+dy,0,Height);
        }
        if(e.ActionMasked!=MotionEventActions.Up)return;
        if(moved){Save(settings.Snap(button.TranslationX,button.TranslationY,Width,Height));return;}
        Position();button.PerformClick();
    }
}
