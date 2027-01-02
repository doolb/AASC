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
    private Button pluginStart=null!,pluginStop=null!,pluginRotate=null!;
    private int pluginRotation;
    private SurfaceLifetime? surfaceLifetime;
    private bool pluginVideoBusy;
    private string? pluginVideoId;
    private readonly SemaphoreSlim pluginMediaGate=new(1,1);
    private void BuildPluginVideo(LinearLayout parent)
    {
        pluginHeading=ui.Text("插件视频 · H.264",17);parent.AddView(pluginHeading);
        FrameLayout area=pluginVideoArea=pluginPane.Picture;area.SetBackgroundColor(Color.Black);pluginSurface=new AspectSurfaceView(this);
        // Android 9 部分机型的 SurfaceView 默认分配 RGB_565。办公走 Canvas 绘制，需要明确请求
        // 与不透明 ARGB 位图匹配的 32 位表面，保留文字色阶。原协议解码窗口独立。
        pluginSurface.Holder!.SetFormat(Format.Rgba8888);
        area.AddView(pluginSurface,new FrameLayout.LayoutParams(-1,-1,GravityFlags.Center));
        surfaceLifetime=new SurfaceLifetime(()=>_ = StopPluginVideoAsync(),()=>officePlayback?.Repaint());pluginSurface.Holder!.AddCallback(surfaceLifetime);
        pluginVideoStatus=ui.Text("连接插件后开始视频，无需原厂账号",12,"#52637C");parent.AddView(pluginVideoStatus);
        BuildOfficeControls(parent);
        pluginStart=ui.Button("开始插件视频",async()=>{try{await StartPluginVideoAsync();}catch(Exception error){pluginVideoStatus.Text=error.Message;}},true);
        pluginStop=ui.Button("停止插件视频",()=>_=StopPluginVideoAsync());pluginStop.Enabled=false;
        pluginRotate=ui.Button("旋转 90°",RotatePluginVideo);
        ui.Actions(parent,pluginStart,pluginStop,pluginRotate);
    }
    private void RotatePluginVideo()
    {
        pluginRotation=(pluginRotation+90)%360;
        pluginRotate.Text=pluginRotation==0?"旋转 90°":$"旋转 {pluginRotation}°";
        pluginSurface.SetRotationDegrees(pluginRotation);
        pluginPlayback?.SetRotation(pluginRotation);
        if(videoPointer!=null)videoPointer.RotationDegrees=pluginRotation;
    }
    private async Task StartPluginVideoAsync()
    {await pluginMediaGate.WaitAsync();try{await StartPluginVideoCoreAsync();}finally{pluginMediaGate.Release();}}
    private async Task StartPluginVideoCoreAsync()
    {
        var current=session;if(current==null)throw new InvalidOperationException("请先连接插件");
        if(pluginVideoBusy||HasPlayback)return;
        if(!await PauseTransfersForVideoAsync()||current!=session)return;
        if(pluginSurface.Holder?.Surface is not {IsValid:true} target)throw new InvalidOperationException("视频画面尚未准备好，请稍后重试");
        pluginVideoBusy=true;pluginStart.Enabled=false;
        try{
            if(officeActive){await StartOfficeAsync(current,target);return;}
            PluginVideoPlayback? player=null;
            player=new PluginVideoPlayback(target,(w,h)=>RunOnUiThread(()=>{if(ReferenceEquals(pluginPlayback,player))pluginSurface.SetVideoSize(w,h);}),text=>RunOnUiThread(()=>{if(ReferenceEquals(pluginPlayback,player))pluginVideoStatus.Text=text;}),error=>RunOnUiThread(()=>{if(ReferenceEquals(pluginPlayback,player))_=ReportVideoFailureAsync(current,player!,error);}));
            player.SetRotation(pluginRotation);
#if VD_TEST_PROFILE
            player.StampOutput=idleTest&&stampOutput;
#endif
            pluginPlayback=player;handle?.SetActive(true);pluginVideoId=Guid.NewGuid().ToString("N");
            await current.SendAsync(new{type="video.start",id=pluginVideoId});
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
        annotations?.SetDrawing(false,true);Release();ResetTablet(true);videoPointer?.Reset(true);pluginRotation=0;pluginRotate.Text="旋转 90°";pluginSurface.SetRotationDegrees(0);if(videoPointer!=null)videoPointer.RotationDegrees=0;pluginSurface.ScaleX=pluginSurface.ScaleY=1;pluginSurface.TranslationX=pluginSurface.TranslationY=0;
        IAsyncDisposable? player=(IAsyncDisposable?)pluginPlayback??officePlayback;
        pluginPlayback=null;officePlayback=null;handle?.SetActive(false);pluginVideoId=null;pluginStop.Enabled=false;
        if(officeActive&&!IsDestroyed){pluginStart.Visibility=ViewStates.Visible;pluginStop.Visibility=ViewStates.Gone;}
        try{if(player!=null&&notify&&session!=null){
            var connection=session;await connection.StopMediaAsync();
            if(ReferenceEquals(connection,session)){pluginVideoStatus.Text="视频已停止";status.Text="已连接，可重新开始视频";if(audio.Checked)Send(new{type="audio.start"});}
        }}
        catch(Exception error){if(!IsDestroyed)pluginVideoStatus.Text="停止视频："+error.Message;}
        finally{if(player!=null)await player.DisposeAsync();Window?.ClearFlags(WindowManagerFlags.KeepScreenOn);if(!IsDestroyed){pluginStart.Enabled=session!=null;if(session!=null&&player!=null)ShowPluginTools(true);}}
    }
    private async Task RestartPluginVideoAsync(){await pluginMediaGate.WaitAsync();try{Release();await StopPluginVideoCoreAsync();await StartPluginVideoCoreAsync();}finally{pluginMediaGate.Release();}}
    private sealed class SurfaceLifetime(Action destroyed,Action changed):Java.Lang.Object,ISurfaceHolderCallback
    {
        public void SurfaceCreated(ISurfaceHolder holder){}
        public void SurfaceChanged(ISurfaceHolder holder,global::Android.Graphics.Format format,int width,int height)=>changed();
        public void SurfaceDestroyed(ISurfaceHolder holder)=>destroyed();
    }
}
