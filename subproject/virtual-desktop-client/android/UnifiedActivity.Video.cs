using Android.Views;
using Android.Widget;
using Android.Graphics;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

public sealed partial class UnifiedActivity
{
    private AspectSurfaceView pluginSurface=null!;
    private FrameLayout pluginVideoArea=null!;
    private PluginVideoPlayback? pluginPlayback;
    private VideoOptionsPanel videoOptions=null!;
    private TextView pluginVideoStatus=null!;
    private Button pluginStart=null!,pluginStop=null!;
    private SurfaceLifetime? surfaceLifetime;
    private bool pluginVideoBusy;
    private readonly SemaphoreSlim pluginMediaGate=new(1,1);
    private void BuildPluginVideo(LinearLayout parent)
    {
        parent.AddView(ui.Text("插件视频 · H.264",21,"#FFFFFF"));
        var area=pluginVideoArea=new FrameLayout(this);area.SetBackgroundColor(Color.Black);pluginSurface=new AspectSurfaceView(this);
        area.AddView(pluginSurface,new FrameLayout.LayoutParams(-1,-1,GravityFlags.Center));parent.AddView(area,new LinearLayout.LayoutParams(-1,ui.Dp(240)));
        surfaceLifetime=new SurfaceLifetime(()=>_ = StopPluginVideoAsync());pluginSurface.Holder!.AddCallback(surfaceLifetime);
        pluginVideoStatus=ui.Text("连接插件后开始视频，无需原厂账号",12,"#A4B2C9");parent.AddView(pluginVideoStatus);
        pluginStart=ui.Button("开始插件视频",async()=>{try{await StartPluginVideoAsync();}catch(Exception error){pluginVideoStatus.Text=error.Message;}},true);parent.AddView(pluginStart);
        pluginStop=ui.Button("停止插件视频",()=>_=StopPluginVideoAsync());parent.AddView(pluginStop);pluginStop.Enabled=false;
        // Surface 已按视频比例布局，触点按实际画面归一化；取消和抬起始终释放。
        pluginSurface.Touch+=(_,args)=>{var e=args.Event;if(e==null||pluginPlayback==null)return;float x=e.GetX()/Math.Max(1,pluginSurface.Width),y=e.GetY()/Math.Max(1,pluginSurface.Height);
            switch(e.ActionMasked){case MotionEventActions.Down:pluginSurface.Parent?.RequestDisallowInterceptTouchEvent(true);Send(new{type="input.send",kind="MouseMove",x=Math.Clamp(x,0,1),y=Math.Clamp(y,0,1)});Input("MouseDown",1);break;
            case MotionEventActions.Move:Send(new{type="input.send",kind="MouseMove",x=Math.Clamp(x,0,1),y=Math.Clamp(y,0,1)});break;
            case MotionEventActions.Up:case MotionEventActions.Cancel:Input("MouseUp",1);pluginSurface.Parent?.RequestDisallowInterceptTouchEvent(false);break;}args.Handled=true;};
    }
    private async Task StartPluginVideoAsync()
    {await pluginMediaGate.WaitAsync();try{await StartPluginVideoCoreAsync();}finally{pluginMediaGate.Release();}}
    private async Task StartPluginVideoCoreAsync()
    {
        var current=session;if(current==null)throw new InvalidOperationException("请先连接插件");
        if(pluginVideoBusy||pluginPlayback!=null)return;
        if(pluginSurface.Holder?.Surface is not {IsValid:true} target)throw new InvalidOperationException("视频画面尚未准备好，请稍后重试");
        pluginVideoBusy=true;pluginStart.Enabled=false;
        try{
            PluginVideoPlayback? player=null;
            player=new PluginVideoPlayback(target,(w,h)=>RunOnUiThread(()=>{if(ReferenceEquals(pluginPlayback,player))pluginSurface.SetVideoSize(w,h);}),text=>RunOnUiThread(()=>{if(ReferenceEquals(pluginPlayback,player))pluginVideoStatus.Text=text;}),error=>RunOnUiThread(()=>{if(ReferenceEquals(pluginPlayback,player)){pluginVideoStatus.Text="播放失败："+error.Message;_=StopPluginVideoAsync();}}));
            pluginPlayback=player;await current.SendAsync(new{type="video.start"});pluginStop.Enabled=true;Window?.AddFlags(WindowManagerFlags.KeepScreenOn);
        }catch{await StopPluginVideoCoreAsync();throw;}
        finally{pluginVideoBusy=false;}
    }
    private async Task StopPluginVideoAsync(bool notify=true)
    {await pluginMediaGate.WaitAsync();try{await StopPluginVideoCoreAsync(notify);}finally{pluginMediaGate.Release();}}
    private async Task StopPluginVideoCoreAsync(bool notify=true)
    {
        keyMapping?.ReleaseAll();
        var player=pluginPlayback;pluginPlayback=null;pluginStop.Enabled=false;
        try{if(player!=null&&notify&&session!=null){await session.StopMediaAsync();if(audio.Checked)Send(new{type="audio.start"});}}
        catch(Exception error){if(!IsDestroyed)pluginVideoStatus.Text="停止视频："+error.Message;}
        finally{if(player!=null)await player.DisposeAsync();Window?.ClearFlags(WindowManagerFlags.KeepScreenOn);if(!IsDestroyed)pluginStart.Enabled=session!=null;}
    }
    private async Task RestartPluginVideoAsync(){await pluginMediaGate.WaitAsync();try{Release();await StopPluginVideoCoreAsync();await StartPluginVideoCoreAsync();}finally{pluginMediaGate.Release();}}
    private sealed class SurfaceLifetime(Action destroyed):Java.Lang.Object,ISurfaceHolderCallback
    {
        public void SurfaceCreated(ISurfaceHolder holder){}
        public void SurfaceChanged(ISurfaceHolder holder,global::Android.Graphics.Format format,int width,int height){}
        public void SurfaceDestroyed(ISurfaceHolder holder)=>destroyed();
    }
}
