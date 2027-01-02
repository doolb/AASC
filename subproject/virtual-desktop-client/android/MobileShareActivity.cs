using Android.App;
using Android.Content;
using Android.Content.PM;
using Android.Graphics;
using Android.Media.Projection;
using Android.OS;
using Android.Provider;
using Android.Views;
using Android.Views.Accessibility;
using Android.Widget;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

/// <summary>邀请、前台同意和系统录屏确认分开，连接成功本身不能开始共享。</summary>
[Activity(Label="共享本机",ConfigurationChanges=SessionHandle.LayoutChanges,Exported=false)]
public sealed partial class MobileShareActivity : Activity
{
    private const int ScreenRequest=801,PermissionRequest=802;
    private const string Mic="android.permission.RECORD_AUDIO",NoticePermission="android.permission.POST_NOTIFICATIONS";
    private NativeUi ui=null!;
    private TextView status=null!,permissions=null!,summary=null!;
    private EditText host=null!,port=null!,invite=null!;
    private Button join=null!,stop=null!,approve=null!,manage=null!,assist=null!;
    private CheckBox mic=null!,overlay=null!;
    private MobileShareLink? link;
    private bool started,asking,active,destroyed;
    private string target="";
    private MediaProjectionManager Projection=>(MediaProjectionManager)GetSystemService(MediaProjectionService)!;
    private bool Granted(string permission)=>CheckSelfPermission(permission)==Permission.Granted;
    protected override void OnCreate(Bundle? state)
    {
        base.OnCreate(state);ActionBar?.Hide();ui=new NativeUi(this);
        Window?.AddFlags(WindowManagerFlags.Secure);
        var scroll=new ScrollView(this);
        var body=ui.Column();scroll.AddView(body);SetContentView(scroll);
        body.SetPadding(ui.Dp(14),ui.Dp(14),ui.Dp(14),ui.Dp(22));body.SetBackgroundColor(Color.ParseColor(ClientUi.Background));
        body.AddView(ui.Text("共享本机",23,ClientUi.Brand));
        body.AddView(ui.Button("公网 UDP 转发本机 ADB（推荐 · 免内网电脑）",()=>{
            if(link!=null){status.Text="请先结束浏览器共享";return;}
            StartActivity(new Intent(this,typeof(PhoneAdbRelayActivity)));
        },true));
        body.AddView(ui.Button("主动共享给 VD · 旧局域网网关",()=>{
            if(link!=null){status.Text="请先结束浏览器共享";return;}
            StartActivity(new Intent(this,typeof(MobileLanActivity)));
        }));
        body.AddView(ui.Text("或通过浏览器邀请共享",16));
        status=ui.Text("等待邀请。请在接收电脑的本机管理页创建邀请。",15,ClientUi.Brand);
        status.AccessibilityLiveRegion=AccessibilityLiveRegion.Polite;body.AddView(status);
        stop=ui.Button("停止共享",()=>FinishSession("已停止共享"));body.AddView(stop);
        summary=ui.Text("",14);body.AddView(summary);
        approve=ui.Button("确认对象，申请系统录屏",RequestScreen,true);body.AddView(approve);
        var fields=ui.Card(body);
        host=ui.Field(fields,"接收电脑局域网地址",Intent?.GetStringExtra("address")??"");
        port=ui.Field(fields,"接收端口",Intent?.GetStringExtra("port")??"38960");port.InputType=global::Android.Text.InputTypes.ClassNumber;
        invite=ui.Field(fields,"本机接收页一次性邀请",secret:true);invite.ImportantForAutofill=ImportantForAutofill.No;
        join=ui.Button("核对接收者",()=>_ = ConnectAsync(),true);fields.AddView(join);
        var options=ui.Card(body);
        options.AddView(ui.Text("本次共享选项",17));
        CheckBox Option(string text){
            var option=new CheckBox(this){Text=text,Checked=false,SaveEnabled=false};
            option.SetTextColor(Color.ParseColor(ClientUi.Ink));options.AddView(option);return option;
        }
        mic=Option("同时分享麦克风声音");
        overlay=Option("使用悬浮停止按钮");
        permissions=ui.Text("",13);options.AddView(permissions);
        manage=ui.Button("管理悬浮窗权限",()=>OpenSettings(Settings.ActionManageOverlayPermission,true));options.AddView(manage);
        assist=ui.Button("查看系统辅助功能",()=>OpenSettings(Settings.ActionAccessibilitySettings,false));options.AddView(assist);
        options.AddView(ui.Text("只共享系统授权的画面和可选麦克风。接收者可能看到通知或敏感内容，请先关闭私人信息。可以随时从此页或常驻通知停止。无需授予辅助控制权限。",13));
        ChangeState();
#if VD_TEST_PROFILE
        BeginShareProbe();
#endif
    }
    private void OpenSettings(string action,bool own)
    {
        if(link!=null)return;
        try{
            var intent=new Intent(action);
            if(own)intent.SetData(global::Android.Net.Uri.Parse("package:"+PackageName));
            StartActivity(intent);
        }catch(Exception){status.Text="系统没有可用的权限管理页";}
    }
    private void ChangeState()
    {
        bool free=link==null;
        foreach(View view in new View[]{host,port,invite,join,manage,assist,mic,overlay})view.Enabled=free;
        stop.Visibility=free?ViewStates.Gone:ViewStates.Visible;
        stop.Text=started?"停止共享":"取消本次共享";
        approve.Visibility=!started&&!asking&&link?.Active==true?ViewStates.Visible:ViewStates.Gone;
        summary.Visibility=free?ViewStates.Gone:ViewStates.Visible;
        var accessibility=GetSystemService(AccessibilityService) as AccessibilityManager;
        string screen=started?"正在共享":asking?"等待系统确认":"按次授权";
        string microphone=Granted(Mic)?"已授权":"未授权";
        string floating=Settings.CanDrawOverlays(this)?"已授权":"未授权";
        string read=accessibility?.IsTouchExplorationEnabled==true?"触摸浏览已开启":accessibility?.IsEnabled==true?"已开启":"未开启";
        permissions.Text=$"录屏 {screen} · 麦克风 {microphone}\n悬浮窗 {floating} · 系统辅助 {read}";
    }
    private async Task ConnectAsync()
    {
        if(link!=null||!active)return;
        if(overlay.Checked&&!Settings.CanDrawOverlays(this)){status.Text="请先允许悬浮窗，或取消悬浮停止按钮后再试";return;}
        if(!int.TryParse(port.Text,out int number)){status.Text="端口无效";return;}
        target=host.Text?.Trim()??"";
        var connecting=link=new MobileShareLink();
        string code=invite.Text?.Trim()??"";invite.Text="";
        summary.Text="目标 "+target;status.Text="正在核对邀请";ChangeState();
        ((global::Android.Views.InputMethods.InputMethodManager?)GetSystemService(InputMethodService))?.HideSoftInputFromWindow(invite.WindowToken,0);
        connecting.Waiting=value=>RunOnUiThread(()=>{
            if(link==connecting)status.Text="双方核对码 "+value+" · 等待对方确认";
        });
        connecting.Ended=reason=>RunOnUiThread(()=>{if(link==connecting)FinishSession(reason);});
        try{
            await connecting.ConnectAsync(target,number,code);
            if(link!=connecting||destroyed||!active)return;
            status.Text="接收者已确认 · 核对码 "+connecting.Code;
            summary.Text="即将共享给 "+target+"。仅当双方数字一致才继续。对方可看到系统授权的内容"+
                (mic.Checked?"，并听到麦克风声音。":"。本次不采集麦克风。");
            ChangeState();
        }catch(Exception ex){
            if(link==connecting)FinishSession(ex switch{
                ArgumentException or InvalidDataException or NotSupportedException=>ex.Message,
                System.OperationCanceledException=>"等待接收方超时，邀请已失效",
                _=>"接收者未同意或连接中断，请重新创建邀请"
            });
        }
    }
    private void RequestScreen()
    {
        if(!active||asking||started||link?.Active!=true)return;
        asking=true;ChangeState();
        var needed=new List<string>();
        if(mic.Checked&&!Granted(Mic))needed.Add(Mic);
        if(OperatingSystem.IsAndroidVersionAtLeast(33)&&!Granted(NoticePermission))needed.Add(NoticePermission);
        if(needed.Count!=0){RequestPermissions(needed.ToArray(),PermissionRequest);return;}
        SystemConsent();
    }
    public override void OnRequestPermissionsResult(int requestCode,string[] requested,Permission[] results)
    {
        base.OnRequestPermissionsResult(requestCode,requested,results);
        if(requestCode!=PermissionRequest||!asking||link==null)return;
        if(results.Length==0||results.Any(result=>result!=Permission.Granted)){
            FinishSession("未授予本次所选权限，已取消。可取消麦克风选项后重新申请。");return;
        }
        SystemConsent();
    }
    private void SystemConsent()
    {
        if(link?.Active!=true)return;
        if((GetSystemService(NotificationService) as NotificationManager)?.AreNotificationsEnabled()!=true){
            FinishSession("请先允许共享停止通知，再创建新邀请");return;
        }
        try{StartActivityForResult(Projection.CreateScreenCaptureIntent(),ScreenRequest);}
        catch(Exception){FinishSession("当前系统无法启动录屏授权");}
    }
    protected override void OnActivityResult(int requestCode,Result resultCode,Intent? data)
    {
        base.OnActivityResult(requestCode,resultCode,data);
        if(requestCode!=ScreenRequest||!asking||link?.Active!=true)return;
        asking=false;
        if(resultCode!=Result.Ok||data==null){FinishSession("已拒绝录屏，未共享手机内容");return;}
        try{
            var current=link;
#if VD_TEST_PROFILE
            if(current.ValidationPattern){
                if(mic.Checked||overlay.Checked){FinishSession("验收选项不符");return;}
                ShowValidationPattern();
            }
#endif
            if(!MobileShareService.Start(this,current,data,target,mic.Checked,overlay.Checked,reason=>{
                if(link==current&&!destroyed)FinishSession(reason);
            })){FinishSession("已有手机共享正在运行");return;}
            started=true;Window?.ClearFlags(WindowManagerFlags.Secure);
            status.Text="正在共享给 "+target;
            summary.Text=mic.Checked?"画面和麦克风 · 可随时停止":"仅画面 · 可随时停止";
            ChangeState();
        }catch(Exception){FinishSession("前台服务启动失败，共享已取消");}
    }
    private void FinishSession(string reason)
    {
        var current=link;link=null;started=asking=false;
        if(current!=null){
            current.Ended=null;current.Waiting=null;
            MobileShareService.End(current,reason);_ = current.DisposeAsync();
        }
        if(destroyed)return;
        Window?.AddFlags(WindowManagerFlags.Secure);
        status.Text=reason;summary.Text="";ChangeState();
    }
    protected override void OnResume(){base.OnResume();active=true;ChangeState();}
    protected override void OnPause()
    {
        active=false;
#if VD_TEST_PROFILE
        if(started&&link?.ValidationPattern==true)FinishSession("验收页离开前台");
#endif
        if(!asking&&!started&&link!=null)FinishSession("核对页已离开前台，本次邀请失效");
        base.OnPause();
    }
    protected override void OnDestroy()
    {
        destroyed=true;
        FinishSession("共享页已退出");base.OnDestroy();
    }
}
