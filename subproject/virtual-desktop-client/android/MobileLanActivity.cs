using Android.App;
using Android.Content;
using Android.Content.PM;
using Android.Graphics;
using Android.Media.Projection;
using Android.OS;
using Android.Views;
using Android.Widget;
using System.Net;
using VirtualDesktopClient.Native;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

// 不从外部 Intent 读取地址、权限或接收方。每次由机主明确共享范围，首个通过令牌认证的接收方独占本轮共享。
[Activity(Label="主动共享给 VD",ConfigurationChanges=SessionHandle.LayoutChanges,Exported=false)]
public sealed partial class MobileLanActivity : Activity
{
    private const int PermissionId=861,ConsentId=862;
    private const string NotificationPermission="android.permission.POST_NOTIFICATIONS";
    private NativeUi ui=null!;
    private TextView status=null!,tokenState=null!;
    private ScrollView scroll=null!;
    private EditText loginToken=null!,port=null!;
    private Button saveToken=null!,clearToken=null!;
    private bool configured,tokenBusy;
    private Button network=null!,record=null!,shell=null!,stop=null!;
    private IPAddress? ip;
    private string pin="";
    private bool loading,destroyed;
    private MobileLanService.Request? pending;
    private bool usingShell;
    protected override void OnCreate(Bundle? state)
    {
        base.OnCreate(state);
        ActionBar?.Hide();
        Window?.AddFlags(WindowManagerFlags.Secure);
        ui=new NativeUi(this);
        scroll=new ScrollView(this);
        var body=ui.Column();
        scroll.AddView(body);
        SetContentView(scroll);
        body.SetPadding(ui.Dp(14),ui.Dp(14),ui.Dp(14),ui.Dp(28));
        body.SetBackgroundColor(Color.ParseColor(ClientUi.Background));
        body.AddView(ui.Text("主动共享给 VD",23,ClientUi.Brand));
        body.AddView(ui.Text("仅限可信局域网。等待和共享不限时，断开后继续等待令牌重连。默认只读，锁屏即停止。可随时在本页或通知中停止共享。",14));
        status=ui.Text("",16,ClientUi.Brand);
        status.SetTextIsSelectable(true);
        body.AddView(status);
        stop=ui.Button("停止共享",()=>MobileLanService.End("已停止共享"));
        body.AddView(stop);
        var setup=ui.Card(body);
        setup.AddView(ui.Text("1   手机地址与连接令牌",16));
        network=ui.Button("",SelectNetwork);
        setup.AddView(network);
        port=ui.Field(setup,"本机端口","38443");
        port.InputType=global::Android.Text.InputTypes.ClassNumber;
        tokenState=ui.Text("正在读取令牌设置…",14,ClientUi.Brand);
        setup.AddView(tokenState);
        loginToken=ui.Field(setup,"连接令牌","",true);
        loginToken.ImportantForAutofill=ImportantForAutofill.No;
        saveToken=ui.Button("保存令牌",()=>UpdateToken(false));
        clearToken=ui.Button("清除令牌",()=>new AlertDialog.Builder(this)!.SetTitle("清除手机连接令牌？")!
            .SetMessage("清除后须重新设置才能共享。")!.SetNegativeButton("取消",(_,_)=>{})!
            .SetPositiveButton("清除",(_,_)=>UpdateToken(true))!.Show());
        ui.Actions(setup,saveToken,clearToken);
        setup.AddView(ui.Text("可使用中文，首尾空格也算在内。建议使用独立的长令牌。连接时填手机地址、端口和相同令牌。",13));
        var source=ui.Card(body);
        source.AddView(ui.Text("2   选择本次共享范围",16));
        GatewayPanel(source);
        source.AddView(ui.Text("手机主动共享 · 局域网 · 仅观看",16,ClientUi.Brand));
        source.AddView(ui.Text("此模式供已有「手机主动共享」记录的接收端使用。新建连接可用上方的手机自带网关。",13));
        record=ui.Button("系统录屏 · 申请本次授权",()=>Prepare(false),true);
        source.AddView(record);
        source.AddView(ui.Text("系统确认后才可共享。先关闭敏感信息。本页受保护，连接后请切换到你希望共享的内容。",13));
        shell=ui.Button("电脑启动 Shell · 仅共享内屏",()=>Prepare(true));
        source.AddView(shell);
        source.AddView(ui.Text("高级选项。仅适用于已信任的 ADB 主机。单次启动器使用 scrcpy-server 4.1 获取整个内屏，可能包含通知。无需开放网络 ADB。",13));
        MobileLanService.Changed+=Refresh;
        Refresh();
        _=Load();
    }
    private async Task Load()
    {
        loading=true;
        try
        {
            var store=MobileLanService.Store(this);
            string value=await Task.Run(()=>ForwardOnlyRequest.OfflineFingerprint(store));
            if(destroyed)return;
            pin=value.ToUpperInvariant();
            ip=MobileLanService.Current?.Address??MobileLanService.Addresses(this).FirstOrDefault();
            configured=await System.Threading.Tasks.Task.Run(()=>{
                using var value=MobileTokenStore.Load(this);
                return value!=null;
            });
        }
        catch(Exception){if(!destroyed)tokenState.Text="无法读取身份或令牌，请检查网络或重新设置令牌";}
        finally{loading=false;if(!destroyed)Refresh();}
    }
    private void SelectNetwork()
    {
        try
        {
            var available=MobileLanService.Addresses(this);
            if(available.Length==0){status.Text="请连接可信 Wi-Fi 或以太网后重试";return;}
            new AlertDialog.Builder(this)!.SetTitle("选择本机私网地址")!
                .SetItems(available.Select(x=>x.ToString()).ToArray(),(_,args)=>{ip=available[args.Which];Refresh();})!.Show();
        }
        catch(Exception){status.Text="无法读取本机网络";}
    }
    private void Refresh()
    {
        var session=MobileLanService.Current;
        bool busy=session!=null || pending!=null || readingKey || loading || tokenBusy;
        if(session!=null){ip=session.Address;port.Text=session.Port.ToString();}
        network.Text=ip==null?"选择 Wi-Fi 或以太网地址":ip+"   ·   选择地址";
        network.Enabled=loginToken.Enabled=port.Enabled=saveToken.Enabled=clearToken.Enabled=!busy;
        if(!loading && !tokenBusy && tokenState.Text?.StartsWith("无法")!=true)
            tokenState.Text=configured?"已设置 · 下次共享沿用，留空不修改":"请设置一个连接令牌，接收端每次连接时输入";
        loginToken.Hint=configured?"需要更换时输入新令牌":"设置手机连接令牌";
        saveToken.Text=configured?"更换令牌":"保存令牌";
        record.Enabled=shell.Enabled=!busy && ip!=null && pin.Length==64 && !loading;
        EnableGateway(record.Enabled);
        stop.Visibility=session==null?ViewStates.Gone:ViewStates.Visible;
        status.Text=session!=null?session.Address+":"+session.Port+"\n"+MobileLanService.Status:
            ip==null?"请连接 Wi-Fi 或以太网并选择地址":MobileLanService.Status;
    }
    private void Prepare(bool enhanced,PhoneGrant? grant=null,string? adbFingerprint=null)
    {
        if(pending!=null || ip==null || pin.Length!=64 || tokenBusy)return;
        try
        {
            bool replace=!string.IsNullOrEmpty(loginToken.Text);
            if(!configured && !replace){tokenState.Text="请先设置连接令牌";loginToken.RequestFocus();return;}
            int sharePort=NativeProfile.ParsePort(port.Text??"");
            if(sharePort<1024)throw new ArgumentException("共享端口应为 1024–65535");
            string scope=grant!=null?Describe(grant):enhanced?"整个内屏，包括可能出现的通知。请在自己信任的电脑上按次启动。":"本次在系统弹窗中选择的内容。";
            new AlertDialog.Builder(this)!.SetTitle(grant?.Control==true?"允许此接收方观看并操作手机？":"允许此接收方查看画面？")!
                .SetMessage((replace?"将保存当前输入的连接令牌。\n":"")+"首台通过令牌认证的设备将获得本轮权限。\n\n"+scope+"\n对方能够保存看到的内容。"+
                    (adbFingerprint==null?"":"\n\n本应用的 ADB 调试公钥指纹\n"+adbFingerprint+
                    "\n请在 90 秒内核对系统调试弹窗，仅允许本次指纹匹配的请求。"))!
                .SetNegativeButton("取消",(_,_)=>{})!
                .SetPositiveButton("同意本次共享",(_,_)=>Authorize(sharePort,enhanced,grant,adbFingerprint))!.Show();
        }
        catch(Exception e){status.Text=e.Message;}
    }
    private async void UpdateToken(bool clear)
    {
        if(tokenBusy || pending!=null || MobileLanService.Current!=null || loading || readingKey)return;
        string? value=clear?null:loginToken.Text??"";
        tokenBusy=true;Refresh();
        string message;
        try
        {
            await System.Threading.Tasks.Task.Run(()=>MobileTokenStore.Save(this,value));
            configured=!clear;
            message=clear?"已清除，需要重新设置才能共享":"已保存 · 下次共享沿用，留空不修改";
            if(!destroyed)loginToken.Text="";
        }
        catch(ArgumentException e){message=e.Message;}
        catch(Exception){message="无法更改令牌，请检查系统密钥库和存储";}
        finally{tokenBusy=false;}
        if(!destroyed){Refresh();tokenState.Text=message;}
    }
    private async void Authorize(int sharePort,bool enhanced,PhoneGrant? grant,string? adbFingerprint)
    {
        if(destroyed || tokenBusy || pending!=null || ip==null || MobileLanService.Current!=null)return;
        tokenBusy=true;Refresh();
        string value=loginToken.Text??"";
        MobileLogin? auth=null;
        try
        {
            auth=await System.Threading.Tasks.Task.Run(()=>{
                if(value.Length>0)MobileTokenStore.Save(this,value);
                return MobileTokenStore.Load(this)??throw new ArgumentException("请先设置连接令牌");
            });
            if(destroyed || IsFinishing)return;
            configured=true;loginToken.Text="";tokenState.Text="";
            pending=new MobileLanService.Request(ip,sharePort,auth,pin,null)
                {Gateway=grant,DebugFingerprint=adbFingerprint};
            auth=null;
            usingShell=enhanced;
            if(OperatingSystem.IsAndroidVersionAtLeast(33) && CheckSelfPermission(NotificationPermission)!=Permission.Granted)
                RequestPermissions([NotificationPermission],PermissionId);
            else Ask();
        }
        catch(Exception error)
        {
            if(!destroyed)Cancel(error is ArgumentException?error.Message:"无法读取手机令牌，请清除后重新设置");
        }
        finally
        {
            auth?.Dispose();tokenBusy=false;
            if(!destroyed)Refresh();
        }
    }
    private void Cancel(string message){pending?.Login.Dispose();pending=null;Refresh();status.Text=message;}
    public override void OnRequestPermissionsResult(int requestCode,string[] permissions,Permission[] results)
    {
        base.OnRequestPermissionsResult(requestCode,permissions,results);
        if(requestCode!=PermissionId || pending==null)return;
        if(CheckSelfPermission(NotificationPermission)!=Permission.Granted){Cancel("需要通知权限才能随时停止共享");return;}
        Ask();
    }
    private void Ask()
    {
        try
        {
            if(usingShell){Begin(null);return;}
            var manager=(MediaProjectionManager)GetSystemService(MediaProjectionService)!;
            StartActivityForResult(manager.CreateScreenCaptureIntent(),ConsentId);
        }
        catch(Exception){Cancel("无法申请系统录屏");}
    }
    protected override void OnActivityResult(int requestCode,Result resultCode,Intent? data)
    {
        base.OnActivityResult(requestCode,resultCode,data);
        if(requestCode!=ConsentId || pending==null || usingShell)return;
        if(resultCode!=Result.Ok || data==null){Cancel("已取消本次系统录屏");return;}
        Begin(data);
    }
    private void Begin(Intent? consent)
    {
        var next=pending;
        pending=null;
        if(next==null || usingShell!=(consent==null))return;
        try
        {
            MobileLanService.Begin(this,next with{Consent=consent});
            // 权限按钮在长页面的底部。把本次指纹、停止按钮和服务状态带回视野。
            CurrentFocus?.ClearFocus();
            scroll.Post(()=>{if(!destroyed)scroll.ScrollTo(0,0);});
        }
        catch(Exception e){next.Login.Dispose();Cancel(e.Message);}
    }
    protected override void OnDestroy()
    {
        destroyed=true;
        pending?.Login.Dispose();loginToken.Text="";
        MobileLanService.Changed-=Refresh;
        base.OnDestroy();
    }
}
