using Android.App;
using Android.Content;
using Android.Graphics;
using Android.OS;
using Android.Views;
using Android.Widget;
using VirtualDesktopClient.Native;
using VirtualDesktopClient.Shared;
using Button=Android.Widget.Button;
using View=Android.Views.View;

namespace VirtualDesktopClient.Android;

// 仅从设备页进入。与原协议共用网关身份和控件样式，不依赖插件会话。
[Activity(Exported=false,ResizeableActivity=true,ConfigurationChanges=SessionHandle.LayoutChanges)]
public sealed partial class NativeDesktopActivity : Activity
{
    private static readonly string[] Protocols=["vnc","rdp","scrcpy"];
    private readonly CancellationTokenSource closed=new();
    private NativeUi ui=null!;
    private NativeProfiles profiles=null!;
    private NativeProfile current=new();
    private ScrollView form=null!;
    private LinearLayout gatewayPanel=null!,desktopPanel=null!,rdpPanel=null!,vncPanel=null!,mobilePanel=null!,
        hostIdPanel=null!,portPanel=null!,displayPanel=null!;
    private EditText nickname=null!,host=null!,port=null!,gateway=null!,gatewayPort=null!,pin=null!,hostId=null!,
        serverPin=null!,user=null!,domain=null!,password=null!,displayNumber=null!;
    private CheckBox nla=null!,sound=null!,rememberPassword=null!;
    private bool loadingPassword;
    private NativeRoutePorts ports=new();
    private TextView hint=null!,result=null!,identity=null!,screenInfo=null!;
    private Button protocol=null!,route=null!,security=null!,size=null!,targetButton=null!,screenButton=null!,
        previewButton=null!,modeButton=null!,qualityButton=null!,start=null!;
    private NativeTarget? selectedTarget;
    private NativeScreen? selectedScreen,previewScreen;
    private int kind,securityIndex,resolution,quality=1;
    private string mode="view";
    private string? targetSource;
    private NativeNotice? topology;
    private bool loading;
    private EditText phoneToken=null!;
    private LinearLayout certificatePanel=null!,tokenPanel=null!;
    private MobileLogin? phoneLogin;
    private int phoneRevision;
    private string Protocol=>Protocols[kind];
    private NativeRoute Route {get;set;}
    private static void Visible(View view,bool on)=>view.Visibility=on?ViewStates.Visible:ViewStates.Gone;
    private void ShowOptions(string title,string[] entries,Action<int> select)
    {
        if(entries.Length==0){Notice("没有可选项目");return;}
        using var dialog=new AlertDialog.Builder(this);
        dialog.SetTitle(title);
        dialog.SetItems(entries,(_,e)=>{if(e.Which>=0 && e.Which<entries.Length)select(e.Which);});
        dialog.SetNegativeButton("取消",(_,_)=>{});
        dialog.Show();
    }
    private void Notice(string text)=>Toast.MakeText(this,text,ToastLength.Short)?.Show();
    private CheckBox Check(LinearLayout parent,string text)
    {
        var item=new CheckBox(this){Text=text};
        item.SetTextColor(Color.ParseColor(ClientUi.Ink));parent.AddView(item);return item;
    }
    private Button Add(LinearLayout parent,string title,Action action,bool primary=false)
    {
        var item=ui.Button(title,action,primary);parent.AddView(item);return item;
    }
    private LinearLayout Panel(LinearLayout parent){var child=ui.Column();parent.AddView(child);return child;}
    private static string Value(EditText field)=>field.Text?.Trim()??"";

    protected override void OnCreate(Bundle? savedInstanceState)
    {
        base.OnCreate(savedInstanceState);
        ui=new NativeUi(this);profiles=new NativeProfiles(FilesDir!.AbsolutePath);
        form=new ScrollView(this){FillViewport=true};
        form.SetBackgroundColor(Color.ParseColor("#F0F4F7"));
        var outer=ui.Column();int margin=ui.Dp(14);outer.SetPadding(margin,margin,margin,margin);form.AddView(outer);
        var card=ui.Card(outer);
        card.AddView(ui.Text("原生设备",21));
        ui.Actions(card,ui.Button("返回设备",Finish),ui.Button("收藏与最近",History),ui.Button("新增",()=>Fill(new())));
        nickname=ui.Field(card,"设备名称");
        protocol=ui.Button("",()=>ShowOptions("协议",NativeChoices.Protocols,i=>{
            if(loading || i==kind)return;
            kind=i;port.Text=i==1?"3389":"5900";securityIndex=(int)VncSecurity.Auto;nla.Checked=true;
            Route=NativeChoices.SwitchProtocol(Protocol,Route);
            serverPin.Text=user.Text=domain.Text=password.Text="";
            Change();
        }));
        route=ui.Button("",()=>{
            if(loading)return;
            var choices=NativeChoices.Routes(Protocol);
            ShowOptions("连接线路",choices.Select(NativeChoices.RouteName).ToArray(),i=>{
                if(loading || choices[i]==Route)return;
                Route=choices[i];password.Text="";
                Change();
            });
        });
        ui.Actions(card,protocol,route);
        hint=ui.Text("",13,"#52637C");card.AddView(hint);
        gatewayPanel=Panel(card);
        gateway=ui.Field(gatewayPanel,"网关或手机地址");
        gatewayPort=ui.Field(gatewayPanel,"网关或手机端口");
        tokenPanel=Panel(gatewayPanel);
        phoneToken=ui.Field(tokenPanel,"手机连接令牌","",true);
        phoneToken.ImportantForAutofill=ImportantForAutofill.No;
        certificatePanel=Panel(gatewayPanel);
        pin=ui.Field(certificatePanel,"对方证书 SHA-256 指纹");
        hostIdPanel=Panel(certificatePanel);hostId=ui.Field(hostIdPanel,"公网宿主设备 ID");
        certificatePanel.AddView(ui.Text("本机控制端指纹 · 由机主加入授权名单",12,"#52637C"));
        identity=ui.Text("",12);identity.SetTextIsSelectable(true);certificatePanel.AddView(identity);
        Add(certificatePanel,"复制本机指纹",()=>{
            if(!string.IsNullOrEmpty(identity.Text))WriteLocal(identity.Text);
        });
        targetButton=Add(certificatePanel,"读取目标",()=>Lookup(false));
        desktopPanel=Panel(card);
        host=ui.Field(desktopPanel,"目标主机名或 IP · 经网关时用于目标证书验证");
        portPanel=Panel(desktopPanel);
        port=ui.Field(portPanel,"TCP 端口");
        displayPanel=Panel(portPanel);
        displayNumber=ui.Field(displayPanel,"VNC 显示号（可选）","1");
        Add(displayPanel,"按显示号设置端口",()=>{
            try{port.Text=NativeProfile.PortFromDisplay(Value(displayNumber)).ToString();Notice("TCP "+port.Text);}
            catch(Exception e){Notice(e.Message);}
        });
        vncPanel=Panel(desktopPanel);
        security=Add(vncPanel,"",()=>ShowOptions("VNC 安全类型",NativeChoices.Security,i=>{
            securityIndex=i;security.Text=NativeChoices.Security[i];
        }));
        rdpPanel=Panel(desktopPanel);
        user=ui.Field(rdpPanel,"用户名");domain=ui.Field(rdpPanel,"域（可选）");
        size=Add(rdpPanel,"",()=>ShowOptions("连接时分辨率",NativeChoices.Resolutions,i=>{
            resolution=i;size.Text=NativeChoices.Resolutions[i];
        }));
        serverPin=ui.Field(rdpPanel,"目标证书 SHA-256（可选，留空时校验并提示确认）");
        nla=Check(rdpPanel,"要求网络级身份验证 NLA（取消后仅用 TLS）");
        password=ui.Field(desktopPanel,"目标登录密码","",true);
        password.SaveEnabled=false;
        password.ImportantForAutofill=ImportantForAutofill.No;
        rememberPassword=Check(desktopPanel,"记住密码 · 仅保存在这台设备");
        rememberPassword.SaveEnabled=false;
        rememberPassword.CheckedChange+=(_,e)=>{
            if(loadingPassword || e.IsChecked)return;
            try
            {
                profiles.Forget(current.Id);
                current=current with{RememberPassword=false};
                UpdatePasswordHint();Notice("已关闭记住密码并清除本机保存的密码");
            }
            catch(Exception){rememberPassword.Checked=true;Notice("本机密码清除失败，请检查系统密钥库");}
        };
        mobilePanel=Panel(card);
        screenButton=Add(mobilePanel,"读取主屏幕",()=>Lookup(true));
        screenInfo=ui.Text("",13,"#52637C");mobilePanel.AddView(screenInfo);
        previewButton=Add(mobilePanel,"关闭预览",SelectPreview);
        modeButton=Add(mobilePanel,"仅观看",SelectMode);
        qualityButton=Add(mobilePanel,"",()=>ShowOptions("画质",NativeChoices.Quality,i=>{
            quality=i;qualityButton.Text=NativeChoices.Quality[i];
        }));
        sound=Check(mobilePanel,"播放手机声音（主屏）");
        result=ui.Text("密码只用于本次连接",13,"#36547C");result.SetTextIsSelectable(true);card.AddView(result);
        start=ui.Button("连接",Connect,true);
        ui.Actions(card,ui.Button("收藏设备",Save),start);
        gateway.TextChanged+=(_,_)=>InvalidatePhone();
        gatewayPort.TextChanged+=(_,_)=>InvalidatePhone();
        phoneToken.TextChanged+=(_,_)=>InvalidatePhone();
        Fill(new());
        SetContentView(form);
#if VD_TEST_PROFILE
        form.Post(BeginNativeProbe);
#endif
    }
    private void UpdatePasswordHint()=>password.Hint=current.RememberPassword?"留空使用此设备已保存的密码":"输入目标登录密码";
    private void Fill(NativeProfile p)
    {
        current=p;kind=Array.IndexOf(Protocols,p.Protocol);Route=p.Route;ports=new(NativeChoices.IsAdb(p.Route));
        nickname.Text=p.Name;host.Text=p.Host;port.Text=p.Port.ToString();
        gateway.Text=p.Route==NativeRoute.AdbRelay?p.HostId:p.Gateway;gatewayPort.Text=p.GatewayPort.ToString();pin.Text=p.GatewayPin;hostId.Text=p.HostId;
        user.Text=p.User;domain.Text=p.Domain;serverPin.Text=p.ServerPin;nla.Checked=p.Nla;
        quality=1;password.Text="";securityIndex=(int)p.Security;
        loadingPassword=true;
        try{rememberPassword.Checked=p.RememberPassword;UpdatePasswordHint();}
        finally{loadingPassword=false;}
        resolution=Math.Max(0,Array.IndexOf(NativeChoices.Resolutions,$"{p.Width}×{p.Height}"));
        Change();
        if(p.Route!=NativeRoute.Direct && p.TargetId.Length!=0)
        {
            selectedTarget=new(p.TargetId,p.TargetName,p.Protocol);
            targetSource=p.RouteKey;targetButton.Text="目标 · "+p.TargetName+"  ›";
        }
        form.ScrollTo(0,0);
    }
    private void Change()
    {
        gatewayPort.Text=ports.Select(Route,Value(gatewayPort));
        bool phone=NativeChoices.IsPhone(Route);
        bool adb=NativeChoices.IsAdb(Route);
        InvalidatePhone();phoneToken.Text="";
        Visible(tokenPanel,phone && !adb);Visible(certificatePanel,!phone);
        protocol.Text=NativeChoices.Protocols[kind];route.Text=NativeChoices.RouteName(Route);
        gateway.Hint=Route switch{NativeRoute.Adb=>"ADB 地址 · 可粘贴 IP:端口",NativeRoute.AdbRelay=>"手机公网设备 ID（64 位指纹）",_=>phone?"手机地址":"网关地址"};
        gatewayPort.Hint=adb?"本机 ADB 端口（默认 5555）":"网关或手机端口";
        hint.Text=NativeChoices.Hint(Protocol,Route);
        security.Text=NativeChoices.Security[securityIndex];size.Text=NativeChoices.Resolutions[resolution];
        qualityButton.Text=NativeChoices.Quality[quality];
        Visible(gatewayPanel,Route!=NativeRoute.Direct);Visible(hostIdPanel,Route is NativeRoute.Directory or NativeRoute.Reverse);
        Visible(desktopPanel,kind!=2);Visible(mobilePanel,kind==2);Visible(portPanel,Route==NativeRoute.Direct);
        Visible(displayPanel,kind==0);Visible(vncPanel,kind==0);Visible(rdpPanel,kind==1);
        selectedTarget=null;targetSource=null;targetButton.Text=NativeChoices.IsPhone(Route)?"读取手机共享":"读取网关授权的目标";
        ResetScreens();
        try{identity.Text=profiles.Identity(Route);result.Text=Route switch{NativeRoute.Adb=>"被控手机无需打开 VD。请在系统弹窗核对指纹。",NativeRoute.AdbRelay=>"手机开启「公网 UDP 转发本机 ADB」后填设备 ID，免内网电脑直连。",_=>phone?"令牌仅用于本次连接。点连接即可观看，选屏或控制请先读取屏幕。":"勾选后，首次连接成功才会保存密码"};}
        catch(Exception e){identity.Text="";result.Text=e.Message;}
    }
    private void InvalidatePhone()
    {
        phoneRevision++;
        profiles.ReleaseAdb();
        phoneLogin?.Dispose();phoneLogin=null;
        if(!NativeChoices.IsPhone(Route))return;
        selectedTarget=null;targetSource=null;
        ResetScreens();
    }
    private void ResetScreens()
    {
        topology=null;selectedScreen=previewScreen=null;mode="view";
        screenButton.Text="读取屏幕";previewButton.Text="关闭预览";modeButton.Text="仅观看";
        sound.Enabled=sound.Checked=false;screenInfo.Text="";
    }
    private void SelectMode()
    {
        if(selectedScreen is not {} s){Notice("请先选择屏幕");return;}
        ShowOptions("输入模式",s.Modes.Select(NativeChoices.ModeName).ToArray(),i=>{
            mode=s.Modes[i];modeButton.Text=NativeChoices.ModeName(mode);
        });
    }
    private void SelectPreview()
    {
        if(topology?.Preview==null || selectedScreen==null){Notice("预览未授权或未选主屏");return;}
        var screens=topology.Screens!.Where(x=>x.Id!=selectedScreen.Id && x.Available).ToArray();
        string[] names=["关闭预览",..screens.Select(NativeChoices.DisplayName)];
        ShowOptions("预览屏幕 · 仅观看",names,i=>{
            previewScreen=i==0?null:screens[i-1];previewButton.Text=names[i];
        });
    }
}
