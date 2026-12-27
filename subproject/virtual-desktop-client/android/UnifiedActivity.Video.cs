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
    private string? pluginVideoId;
    private readonly SemaphoreSlim pluginMediaGate=new(1,1);
    private void BuildPluginVideo(LinearLayout parent)
    {
        desktopVideoTitle=ui.Text("插件视频 · H.264",17);parent.AddView(desktopVideoTitle);
        FrameLayout area=pluginVideoArea=pluginPane.Picture;area.SetBackgroundColor(Color.Black);pluginSurface=new AspectSurfaceView(this);
        area.AddView(pluginSurface,new FrameLayout.LayoutParams(-1,-1,GravityFlags.Center));
        surfaceLifetime=new SurfaceLifetime(()=>_ = StopPluginVideoAsync());pluginSurface.Holder!.AddCallback(surfaceLifetime);
        pluginVideoStatus=ui.Text("连接插件后开始视频，无需原厂账号",12,"#52637C");parent.AddView(pluginVideoStatus);
        pluginStart=ui.Button("开始插件视频",async()=>{try{await StartPluginVideoAsync();}catch(Exception error){pluginVideoStatus.Text=error.Message;}},true);
        pluginStop=ui.Button("停止插件视频",()=>_=StopPluginVideoAsync());pluginStop.Enabled=false;
        ui.Actions(parent,pluginStart,pluginStop);
        BuildDesktopDisplays(parent);
    }
    // 从目录切换到工作台后，SurfaceView 会异步创建 Surface。切走或取消后不能迟到开流。
    private async Task StartDesktopVideoAsync(PluginSessionClient current,string name)
    {
        if(!ClientUi.Capability(current.Capabilities,"video"))
        {
            status.Text="已连接，宿主未提供可用画面，请检查显示器和 FFmpeg";
            return;
        }
        status.Text="独立桌面 · "+name+" · "+current.DesktopTunnel?.PathLabel+(hostInput?"":" · 仅观看");
        for(int i=0;i<60&&pluginSurface.Holder?.Surface?.IsValid!=true;i++)
        {
            if(current!=session||IsDestroyed||pages.Current!=ClientPage.Workspace)return;
            await Task.Delay(40);
        }
        if(current!=session||IsDestroyed||pages.Current!=ClientPage.Workspace)return;
        try{await StartPluginVideoAsync();}
        catch(Exception ex){if(current==session&&!IsDestroyed)pluginVideoStatus.Text=status.Text=ex.Message;}
    }

    private async Task StartPluginVideoAsync()
    {await pluginMediaGate.WaitAsync();try{await StartPluginVideoCoreAsync();}finally{pluginMediaGate.Release();}}
    private async Task StartPluginVideoCoreAsync()
    {
        var current=session;if(current==null)throw new InvalidOperationException("请先连接插件");
        if(pluginVideoBusy||pluginPlayback!=null)return;
        if(!await PauseTransfersForVideoAsync()||current!=session)return;
        if(pluginSurface.Holder?.Surface is not {IsValid:true} target)throw new InvalidOperationException("视频画面尚未准备好，请稍后重试");
        pluginVideoBusy=true;pluginStart.Enabled=false;
        try{
            PluginVideoPlayback? player=null;
            player=new PluginVideoPlayback(target,(w,h)=>RunOnUiThread(()=>{if(ReferenceEquals(pluginPlayback,player))pluginSurface.SetVideoSize(w,h);}),text=>RunOnUiThread(()=>{if(ReferenceEquals(pluginPlayback,player))pluginVideoStatus.Text=text;}),error=>RunOnUiThread(()=>{if(ReferenceEquals(pluginPlayback,player))_=ReportVideoFailureAsync(current,player!,error);}));
#if VD_TEST_PROFILE
            player.StampOutput=idleTest&&stampOutput;
#endif
            pluginPlayback=player;handle?.SetActive(true);pluginVideoId=Guid.NewGuid().ToString("N");
            if(current.DesktopTunnel!=null){
                bool realtime=ClientUi.Capability(current.Capabilities,"webrtc")&&desktopTransport.SelectedItemPosition==0;
                await current.StartDesktopVideoAsync(realtime,output!=null,pluginVideoId);
            }
            else await current.SendAsync(new{type="video.start",id=pluginVideoId});
            pluginStop.Enabled=true;if(pluginPane.Landscape)ShowPluginTools(false);Window?.AddFlags(WindowManagerFlags.KeepScreenOn);
        }catch{await StopPluginVideoCoreAsync();throw;}
        finally{pluginVideoBusy=false;}
    }
    private async Task ReportVideoFailureAsync(PluginSessionClient current,PluginVideoPlayback player,Exception error)
    {
        await pluginMediaGate.WaitAsync();
        try{
            if(pluginPlayback!=player||session!=current)return;
            await StopPluginVideoCoreAsync();
            if(session==current&&!IsDestroyed)pluginVideoStatus.Text=status.Text="播放失败。"+error.Message;
        }finally{pluginMediaGate.Release();}
    }
    private async Task StopPluginVideoAsync(bool notify=true)
    {await pluginMediaGate.WaitAsync();try{await StopPluginVideoCoreAsync(notify);}finally{pluginMediaGate.Release();}}
    private async Task StopPluginVideoCoreAsync(bool notify=true)
    {
        if(smallWindow?.Active==true){smallWindow.Exit();if(IsInPictureInPictureMode)Finish();}
        annotations?.SetDrawing(false,true);Release();ResetTablet(true);videoPointer?.Reset(true);pluginSurface.ScaleX=pluginSurface.ScaleY=1;pluginSurface.TranslationX=pluginSurface.TranslationY=0;
        var player=pluginPlayback;pluginPlayback=null;handle?.SetActive(false);pluginVideoId=null;pluginStop.Enabled=false;
        try{if(player!=null&&notify&&session!=null){
            var connection=session;await connection.StopMediaAsync();
            if(ReferenceEquals(connection,session)){pluginVideoStatus.Text="视频已停止";status.Text="已连接，可重新开始视频";if(audio.Checked)Send(new{type="audio.start"});}
        }}
        catch(Exception error){if(!IsDestroyed)pluginVideoStatus.Text="停止视频："+error.Message;}
        finally{if(player!=null)await player.DisposeAsync();Window?.ClearFlags(WindowManagerFlags.KeepScreenOn);if(!IsDestroyed){pluginStart.Enabled=session!=null;if(session!=null&&player!=null)ShowPluginTools(true);}}
    }
    private async Task RestartPluginVideoAsync(){await pluginMediaGate.WaitAsync();try{Release();await StopPluginVideoCoreAsync();await StartPluginVideoCoreAsync();}finally{pluginMediaGate.Release();}}
    private sealed class SurfaceLifetime(Action destroyed):Java.Lang.Object,ISurfaceHolderCallback
    {
        public void SurfaceCreated(ISurfaceHolder holder){}
        public void SurfaceChanged(ISurfaceHolder holder,global::Android.Graphics.Format format,int width,int height){}
        public void SurfaceDestroyed(ISurfaceHolder holder)=>destroyed();
    }
}
