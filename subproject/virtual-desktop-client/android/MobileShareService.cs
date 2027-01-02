using Android.App;
using Android.Content;
using Android.Content.PM;
using Android.Content.Res;
using Android.Graphics;
using Android.Hardware.Display;
using Android.Media;
using Android.Media.Projection;
using Android.OS;
using Android.Provider;
using Android.Runtime;
using Android.Views;
using Android.Widget;
using VirtualDesktopClient.Shared;
using AudioEncoding=Android.Media.Encoding;
using ScreenFormat=Android.Graphics.Format;
using ForegroundKind=Android.Content.PM.ForegroundService;

namespace VirtualDesktopClient.Android;

/// <summary>只有活动持有的当次授权可启动。服务不接受外部传入的地址、口令或屏幕授权，进程重启一律停止。</summary>
[Service(Exported=false,ForegroundServiceType=ForegroundKind.TypeMediaProjection|ForegroundKind.TypeMicrophone)]
public sealed class MobileShareService : Service
{
    private const int Notice=7321;
    private const string Channel="vd_mobile_share";
    private sealed record Request(MobileShareLink Link,Intent Consent,string Target,bool Mic,bool Overlay,Action<string> Stopped)
    {
        internal readonly string Id=Guid.NewGuid().ToString("N");
        internal MobileShareService? Owner;
    }
    private static Request? pending;
    internal static bool Active=>pending!=null;
    private Request? current;
    private MediaProjection? projection;
    private ProjectionCallback? callback;
    private MobileShareCapture? capture;
    private Button? floating;
    private readonly Handler main=new(Looper.MainLooper!);
    private readonly CancellationTokenSource ending=new();
    private AudioRecord? recorder;
    private bool stopped;

    // 所有权保存在同一进程主线程。旧通知只能终止自己那次共享。
    internal static bool Start(Activity activity,MobileShareLink link,Intent consent,string target,bool mic,bool overlay,Action<string> stopped)
    {
        if(pending!=null||!link.Active||MobileLanService.Current!=null)return false;
        var next=pending=new Request(link,consent,target,mic,overlay,stopped);
        try{
            activity.StartForegroundService(new Intent(activity,typeof(MobileShareService)).SetAction("begin-"+next.Id));
            return true;
        }catch(Exception){if(pending==next)pending=null;throw;}
    }
    internal static void End(MobileShareLink link,string reason)
    {
        if(pending?.Link!=link)return;
        var owner=pending.Owner;
        if(owner!=null)owner.Shutdown(reason);else pending=null;
    }
    public override IBinder? OnBind(Intent? intent)=>null;
    public override StartCommandResult OnStartCommand(Intent? intent,StartCommandFlags flags,int startId)
    {
        var request=pending;
        if(request==null){StopSelf();return StartCommandResult.NotSticky;}
        if(intent?.Action=="stop-"+request.Id){Shutdown("已从通知停止共享");return StartCommandResult.NotSticky;}
        if(intent?.Action!="begin-"+request.Id||request.Owner!=null)return StartCommandResult.NotSticky;
        current=request;request.Owner=this;
        try{
            SetNotification(request);
            if(!request.Link.Active||!StillAllowed(request))throw new InvalidOperationException();
            var manager=(MediaProjectionManager)GetSystemService(MediaProjectionService)!;
            projection=manager.GetMediaProjection((int)Result.Ok,request.Consent)??throw new InvalidOperationException();
            callback=new ProjectionCallback(this);
            projection.RegisterCallback(callback,main);
            capture=new MobileShareCapture(projection,request.Link,reason=>main.Post(()=>Shutdown(reason)));
            Resize();
            if(stopped)return StartCommandResult.NotSticky;
            capture.Start();
            if(request.Overlay)ShowStop();
            if(request.Mic)StartMic(request.Link);
            _=MonitorAsync(request);
        }catch(Exception){Shutdown("无法启动共享，请检查本次权限和设备录屏支持");}
        return StartCommandResult.NotSticky;
    }
    private void SetNotification(Request request)
    {
        var manager=(NotificationManager)GetSystemService(NotificationService)!;
        manager.CreateNotificationChannel(new NotificationChannel(Channel,"手机共享",NotificationImportance.Low));
        if(!manager.AreNotificationsEnabled()||manager.GetNotificationChannel(Channel)?.Importance==NotificationImportance.None)
            throw new InvalidOperationException();
        var intent=new Intent(this,typeof(MobileShareService)).SetAction("stop-"+request.Id);
        var stop=PendingIntent.GetService(this,Notice,intent,PendingIntentFlags.Immutable|PendingIntentFlags.UpdateCurrent)!;
        const int icon=global::Android.Resource.Drawable.IcMenuView;
        using var builder=new Notification.Builder(this,Channel);
        var notice=builder.SetSmallIcon(icon)!.SetOngoing(true)!.SetOnlyAlertOnce(true)!
            .SetContentTitle(request.Mic?"正在共享手机画面和麦克风":"正在共享手机画面")!
            .SetContentText(request.Target+" · 点按立即停止")!.SetContentIntent(stop)!.Build()!;
        if(OperatingSystem.IsAndroidVersionAtLeast(29)){
            var type=ForegroundKind.TypeMediaProjection;
            if(request.Mic&&OperatingSystem.IsAndroidVersionAtLeast(30))type|=ForegroundKind.TypeMicrophone;
            StartForeground(Notice,notice,type);
        }else StartForeground(Notice,notice);
    }
    private bool StillAllowed(Request request)
    {
        var manager=GetSystemService(NotificationService) as NotificationManager;
        return (GetSystemService(PowerService) as PowerManager)?.IsInteractive==true&&
            (GetSystemService(KeyguardService) as KeyguardManager)?.IsKeyguardLocked==false&&
            manager?.AreNotificationsEnabled()==true&&manager.GetNotificationChannel(Channel)?.Importance!=NotificationImportance.None&&
            (!request.Overlay||Settings.CanDrawOverlays(this))&&
            (!request.Mic||CheckSelfPermission("android.permission.RECORD_AUDIO")==Permission.Granted);
    }
    private async Task MonitorAsync(Request request)
    {
        try{
            while(!ending.IsCancellationRequested){
                await Task.Delay(500,ending.Token);
                if(!request.Link.Active||!StillAllowed(request)){Shutdown("共享权限、屏幕或接收状态变化，已停止");return;}
            }
        }catch(System.OperationCanceledException){}
        catch(Exception){Shutdown("共享状态不可用，已停止");}
    }
    private void ShowStop()
    {
        var wm=GetSystemService(WindowService)!.JavaCast<IWindowManager>();
        floating=new Button(this){Text="共享中 · 停止",TextSize=13};
        floating.SetTextColor(Color.White);floating.SetBackgroundColor(Color.ParseColor("#A82730"));
        floating.Click+=(_,_)=>Shutdown("已从悬浮按钮停止共享");
        var layout=new WindowManagerLayoutParams(-2,-2,WindowManagerTypes.ApplicationOverlay,
            WindowManagerFlags.NotFocusable,ScreenFormat.Translucent){Gravity=GravityFlags.Top|GravityFlags.End,Y=64};
        wm.AddView(floating,layout);
    }
    private void StartMic(MobileShareLink link)
    {
        int min=AudioRecord.GetMinBufferSize(16000,ChannelIn.Mono,AudioEncoding.Pcm16bit);
        if(min<=0)throw new InvalidOperationException();
        var input=recorder=new AudioRecord(AudioSource.Mic,16000,ChannelIn.Mono,AudioEncoding.Pcm16bit,Math.Max(min,8192));
        input.StartRecording();
        _=Task.Run(async()=>{
            try{
                var block=new byte[1600];
                while(!ending.IsCancellationRequested){
                    int length=input.Read(block,0,block.Length);
                    if(length<=0)throw new IOException();
                    if(ending.IsCancellationRequested)return;
                    await link.WriteAsync(2,length==block.Length?block:block[..length]);
                }
            }catch(Exception){if(!ending.IsCancellationRequested)main.Post(()=>Shutdown("麦克风采集已中断，共享已停止"));}
            finally{input.Release();input.Dispose();}
        });
    }
    private void Resize(int width=0,int height=0)
    {
        if(stopped||capture==null)return;
        var metrics=Resources!.DisplayMetrics!;
        if(width<1||height<1){width=metrics.WidthPixels;height=metrics.HeightPixels;}
        try{capture.Resize(width,height,(int)metrics.DensityDpi);}
        catch(Exception){Shutdown("共享画面尺寸变化，已停止");}
    }
    public override void OnConfigurationChanged(global::Android.Content.Res.Configuration? newConfig)
    {
        base.OnConfigurationChanged(newConfig);
        if(!OperatingSystem.IsAndroidVersionAtLeast(34))Resize();
    }
    private sealed class ProjectionCallback(MobileShareService owner) : MediaProjection.Callback
    {
        public override void OnStop()=>owner.Shutdown("系统已撤回录屏，已停止共享");
        public override void OnCapturedContentResize(int width,int height)=>owner.Resize(width,height);
    }
    private void Shutdown(string reason)
    {
        if(stopped)return;
        stopped=true;ending.Cancel();
        var request=current;current=null;
        if(pending==request)pending=null;
        if(request!=null)_=request.Link.DisposeAsync();
        try{recorder?.Stop();}catch(Exception){}
        try{capture?.Dispose();}catch(Exception){}
        try{if(callback!=null)projection?.UnregisterCallback(callback);}catch(Exception){}
        try{projection?.Stop();}catch(Exception){}
        try{if(floating!=null)GetSystemService(WindowService)!.JavaCast<IWindowManager>().RemoveView(floating);}catch(Exception){}
        floating=null;projection=null;
        StopForeground(StopForegroundFlags.Remove);StopSelf();
        request?.Stopped(reason);
    }
    public override void OnTaskRemoved(Intent? rootIntent){Shutdown("共享任务已移除");base.OnTaskRemoved(rootIntent);}
    public override void OnDestroy(){Shutdown("共享服务已结束");base.OnDestroy();}
}
