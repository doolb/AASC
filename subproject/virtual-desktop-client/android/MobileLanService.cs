using Android.App;
using Android.Content;
using Android.Media.Projection;
using Android.Net;
using Android.OS;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using VirtualDesktopClient.Native;
using VirtualDesktopClient.Shared;
using Kind=Android.Content.PM.ForegroundService;
using Path=System.IO.Path;
using OperationCanceledException=System.OperationCanceledException;

namespace VirtualDesktopClient.Android;

[Service(Name="com.aasc.vd.MobileLanService",Exported=false,ForegroundServiceType=Kind.TypeMediaProjection|Kind.TypeSpecialUse)]
public sealed class MobileLanService : Service
{
    private const int Notice=7322;
    private const string Channel="vd_lan_share";
    internal sealed record Request(IPAddress Address,int Port,MobileLogin Login,string Pin,Intent? Consent)
    {
        internal string Id {get;}=Guid.NewGuid().ToString("N");
        internal string Code {get;}=Convert.ToHexString(RandomNumberGenerator.GetBytes(5)).ToLowerInvariant();
        internal bool Shell=>Consent==null;
        internal PhoneGrant? Gateway {get;init;}
        // 只在本机受保护的状态栏展示，不能放到通知、启动 Intent 或给接收端的握手中。
        internal string? DebugFingerprint {get;init;}
        internal MobileLanService? Owner;
    }
    // Android 页面和服务的启动、停止都在主线程串行处理。Intent 不携带采集凭据。
    internal static Request? Current {get;private set;}
    internal static string Status {get;private set;}="";
    internal static event Action? Changed;
    private static void Update(string message){Status=message;Changed?.Invoke();}
    private readonly Handler main=new(Looper.MainLooper!);
    private readonly CancellationTokenSource done=new();
    private readonly object geometryGate=new();
    private (int W,int H,int Dpi) geometry;
    private Request? active;
    private MediaProjection? projection;
    private Callback? callback;
    private bool stopped;

    internal static RelayAccountStore Store(Context context)=>new(Path.Combine(context.FilesDir!.AbsolutePath,"mobile-share-identity"));
    internal static IPAddress[] Addresses(Context context)
    {
        var manager=context.GetSystemService(ConnectivityService) as ConnectivityManager;
        var network=manager?.ActiveNetwork;
        if(network==null)return [];
        var capabilities=manager!.GetNetworkCapabilities(network);
        if(capabilities==null || !(capabilities.HasTransport(TransportType.Wifi) ||
           capabilities.HasTransport(TransportType.Ethernet)) || capabilities.HasTransport(TransportType.Vpn))return [];
        var props=manager.GetLinkProperties(network);
        if(props?.LinkAddresses==null)return [];
        var result=new List<IPAddress>();
        foreach(var address in props.LinkAddresses)
            if(IPAddress.TryParse(address.Address?.HostAddress,out var ip) && MobileLanTransport.Private(ip))result.Add(ip);
        return result.Distinct().ToArray();
    }
    internal static void Begin(Activity owner,Request request)
    {
        request.Gateway?.Check();
        if(request.Gateway!=null && !request.Shell)throw new InvalidOperationException("共享方式冲突");
        if(Current!=null || MobileShareService.Active || PhoneAdbRelayService.Active)throw new InvalidOperationException("请先结束当前共享");
        if(!Addresses(owner).Contains(request.Address) || request.Port is <1024 or >65535)
            throw new InvalidOperationException("请选择本机 Wi-Fi 或以太网地址和 1024–65535 端口");
        ArgumentNullException.ThrowIfNull(request.Login);
        Current=request;
        try
        {
            Update("正在准备共享");
            owner.StartForegroundService(new Intent(owner,typeof(MobileLanService)).SetAction("begin-"+request.Id));
        }
        catch{Current=null;request.Login.Dispose();Update("启动失败");throw;}
    }
    internal static void End(string reason)
    {
        if(Current?.Owner is {} owner){owner.FinishShare(reason);return;}
        Current?.Login.Dispose();Current=null;
        Update(reason);
    }
    public override IBinder? OnBind(Intent? intent)=>null;
    public override StartCommandResult OnStartCommand(Intent? intent,StartCommandFlags flags,int startId)
    {
        const StartCommandResult result=StartCommandResult.NotSticky;
        var request=Current;
        if(request==null){StopSelf();return result;}
        if(intent?.Action=="stop-"+request.Id){End("已从通知停止共享");return result;}
        if(intent?.Action!="begin-"+request.Id || request.Owner!=null)return result;
        active=request;request.Owner=this;
        try
        {
            SetNotice(request);
            if(!Allowed())throw new InvalidOperationException();
            Resize();
            if(!request.Shell)
            {
                var manager=(MediaProjectionManager)GetSystemService(MediaProjectionService)!;
                projection=manager.GetMediaProjection((int)Result.Ok,request.Consent!)??throw new InvalidOperationException();
                callback=new Callback(this);
                projection.RegisterCallback(callback,main);
            }
            _=Monitor();
            _=Run(request,projection,Store(this));
        }
        catch(Exception){FinishShare("无法共享，请检查录屏授权、网络、锁屏和通知权限");}
        return result;
    }
    private void SetNotice(Request request)
    {
        var manager=(NotificationManager)GetSystemService(NotificationService)!;
        manager.CreateNotificationChannel(new NotificationChannel(Channel,"手机主动共享给 VD",NotificationImportance.Low));
        if(!Visible(manager))throw new InvalidOperationException("需要显示停止通知");
        var stop=new Intent(this,typeof(MobileLanService)).SetAction("stop-"+request.Id);
        var action=PendingIntent.GetService(this,Notice,stop,PendingIntentFlags.Immutable|PendingIntentFlags.UpdateCurrent)!;
        using var builder=new Notification.Builder(this,Channel);
        if(OperatingSystem.IsAndroidVersionAtLeast(31))
            builder.SetForegroundServiceBehavior((int)NotificationForegroundService.Immediate);
        builder.SetDeleteIntent(action);
        var notification=builder.SetSmallIcon(global::Android.Resource.Drawable.IcMenuView)!.SetOngoing(true)!
            .SetContentTitle(request.Gateway!=null?"VD 手机自带网关正在运行":request.Shell?"VD 已开启 Shell 屏幕共享":"VD 已开启系统录屏共享")!
            .SetContentText((request.Gateway?.Control==true?"允许控制":"仅查看")+" · 不限时 · 点按停止")!.SetContentIntent(action)!.Build()!;
        if(OperatingSystem.IsAndroidVersionAtLeast(29))
        {
            Kind type=!request.Shell?Kind.TypeMediaProjection:
                OperatingSystem.IsAndroidVersionAtLeast(34)?Kind.TypeSpecialUse:(Kind)0;
            StartForeground(Notice,notification,type);
        }
        else StartForeground(Notice,notification);
    }
    private static bool Visible(NotificationManager manager)=>manager.AreNotificationsEnabled() &&
        manager.GetNotificationChannel(Channel)?.Importance is {} level && level!=NotificationImportance.None;
    private bool Allowed()=>active!=null && Addresses(this).Contains(active.Address) &&
        (GetSystemService(PowerService) as PowerManager)?.IsInteractive==true &&
        (GetSystemService(KeyguardService) as KeyguardManager)?.IsKeyguardLocked==false &&
        GetSystemService(NotificationService) is NotificationManager manager && Visible(manager);
    private async Task Monitor()
    {
        try
        {
            while(!done.IsCancellationRequested)
            {
                await Task.Delay(500,done.Token);
                if(!Allowed()){FinishShare("网络、屏幕或通知状态改变，已停止共享");return;}
            }
        }
        catch(OperationCanceledException){}
        catch(Exception){FinishShare("共享状态不可用，已停止");}
    }
    private void Resize(int width=0,int height=0)
    {
        var metrics=Resources!.DisplayMetrics!;
        if(width<=0 || height<=0){width=metrics.WidthPixels;height=metrics.HeightPixels;}
        lock(geometryGate)geometry=(width,height,(int)metrics.DensityDpi);
    }
    private (int W,int H,int Dpi) Size(){lock(geometryGate)return geometry;}
    public override void OnConfigurationChanged(global::Android.Content.Res.Configuration? newConfig)
    {
        base.OnConfigurationChanged(newConfig);
        if(!OperatingSystem.IsAndroidVersionAtLeast(34))Resize();
    }
    private sealed class Callback(MobileLanService owner):MediaProjection.Callback
    {
        public override void OnStop()=>owner.FinishShare("系统已撤回录屏");
        public override void OnCapturedContentResize(int width,int height)=>owner.Resize(width,height);
    }
    // 只有双方令牌和证书核对无误并实际打开视频后，才创建虚拟显示或通知本机 Shell 开始采集。
    private async Task Run(Request request,MediaProjection? consent,RelayAccountStore store)
    {
        void Report(string text)=>main.Post(()=>{if(active==request)Update(text);});
        var token=done.Token;
        try
        {
            await Task.Run(async ()=>{
                using var own=store.EnsureCertificate("vd-mobile").Certificate;
                if(!string.Equals(own.GetCertHashString(HashAlgorithmName.SHA256),request.Pin,StringComparison.OrdinalIgnoreCase))
                    throw new UnauthorizedAccessException();
                if(request.Gateway!=null)
                {
                    await PhoneLocalGateway.Run(this,request,own,Report,token);
                    return;
                }
                await using var source=request.Shell?await MobileLanShell.Wait(request.Code,own,()=>{
                    Report("请在已授权电脑运行启动器，共享码 "+request.Code+"，等待不限时");
                    return Task.CompletedTask;
                },token,()=>main.Post(()=>{if(active==request)FinishShare("本机采集助手已退出，持续共享请使用新版启动器");})):null;
                token.ThrowIfCancellationRequested();
                using var listener=new TcpListener(request.Address,request.Port);
                listener.Start(2);
                Report("等待 VD 使用连接令牌登录 · 不限时");
                using var capture=consent==null?null:new MobileLanCapture.Projection(consent);
                async Task Video(Stream output,NativeNotice offer,CancellationToken cancel)
                {
                    Report("VD 已通过令牌认证 · 正在共享画面 · 仅观看");
                    if(source!=null)await source.Video(output,offer,cancel);
                    else await capture!.Project(output,offer,Size,cancel);
                }
                var session=new MobileLanHost(own,request.Login,request.Shell?"本机 Shell · 内屏":"系统录屏",()=>{
                    var s=Size();return (s.W,s.H);
                },Video,Report);
                await session.Run(listener,token);
            },token);
            FinishShare("已停止共享");
        }
        catch(OperationCanceledException){FinishShare("已结束共享");}
        catch(PhoneGatewayProblem error){FinishShare(error.Message);}
        catch(SocketException){FinishShare("无法监听所选地址或端口，或网络已断开");}
        catch(UnauthorizedAccessException){FinishShare("本机或查看者身份验证失败");}
        catch(Exception){FinishShare("共享已断开，请检查本机采集源及所选画质");}
    }
    private void FinishShare(string message)
    {
        if(stopped)return;
        stopped=true;
        var request=active;active=null;
        done.Cancel();
        try{if(callback!=null)projection?.UnregisterCallback(callback);}catch(Exception){}
        try{projection?.Stop();}catch(Exception){}
        projection=null;
        StopForeground(StopForegroundFlags.Remove);
        StopSelf();
        request?.Login.Dispose();
        if(Current==request){Current=null;Update(message);}
    }
    public override void OnTaskRemoved(Intent? rootIntent){FinishShare("已移除共享任务");base.OnTaskRemoved(rootIntent);}
    public override void OnDestroy(){FinishShare("已结束共享");base.OnDestroy();}
}
