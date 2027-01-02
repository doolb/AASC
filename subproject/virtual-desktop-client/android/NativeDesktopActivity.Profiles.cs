using Android.App;
using Android.Content;
using Android.Widget;
using VirtualDesktopClient.Native;

namespace VirtualDesktopClient.Android;

public sealed partial class NativeDesktopActivity
{
    private NativeProfile ReadProfile(bool lookup=false)
    {
        bool direct=Route==NativeRoute.Direct,rdp=Protocol=="rdp";
        var pair=NativeChoices.Resolutions[resolution].Split('×');
        var (address,endpointPort)=direct?("",38443):Route==NativeRoute.AdbRelay
            ? NativeProfile.PhoneEndpoint(Route,"phone-adb",Value(gatewayPort))
            : NativeProfile.PhoneEndpoint(Route,Value(gateway),Value(gatewayPort));
        var p=new NativeProfile{
            Id=current.Id,Favorite=current.Favorite,Name=Value(nickname),Protocol=Protocol,Route=Route,
            Host=kind==2?"":Value(host),Port=!direct || lookup?(rdp?3389:5900):NativeProfile.ParsePort(Value(port)),
            Gateway=address,GatewayPort=endpointPort,
            GatewayPin=direct || NativeChoices.IsPhone(Route)?"":Value(pin),
            HostId=Route==NativeRoute.AdbRelay?Value(gateway):Route is NativeRoute.Directory or NativeRoute.Reverse?Value(hostId):"",
            TargetId=selectedTarget?.Id??"",TargetName=selectedTarget?.Name??"",
            RememberPassword=kind!=2 && rememberPassword.Checked,
            Security=kind==0?(VncSecurity)securityIndex:VncSecurity.Certificate,User=rdp?Value(user):"",
            Domain=rdp?Value(domain):"",ServerPin=rdp?Value(serverPin):"",Nla=!rdp || nla.Checked,
            Width=int.Parse(pair[0]),Height=int.Parse(pair[1])};
        if(!lookup && !direct && p.RouteKey!=targetSource)throw new InvalidOperationException("请重新读取网关目标");
        return p;
    }
    private void History()
    {
        if(loading)return;
        try
        {
            var list=profiles.Load();
            ShowOptions("收藏与最近连接",list.Select(x=>x.ToString()).ToArray(),i=>{
                var item=list[i];
                ShowOptions(item.Label,["使用此设备","移除记录"],j=>{
                    if(j==0){Fill(item);return;}
                    try{profiles.Save(item,true);if(current.Id==item.Id)Fill(new());Notice("已移除");}
                    catch(Exception e){Notice(e.Message);}
                });
            });
        }
        catch(Exception e){Notice(e.Message);}
    }

    private void Save()
    {
        if(loading)return;
        try
        {
            var p=ReadProfile(NativeChoices.IsPhone(Route)) with{Favorite=true};
            p.Validate(false);profiles.Save(p);current=p;Notice(Route==NativeRoute.Adb?"已收藏 ADB 地址":Route==NativeRoute.AdbRelay?"已收藏公网 UDP 转发":NativeChoices.IsPhone(Route)?"设备已收藏，未保存令牌":"设备已收藏");
        }
        catch(Exception e){Notice(e.Message);}
    }
    // 移动端只有一个共享目标。连接可直接打开首屏，有多屏时也可提前读取再选。
    private async Task ReadPhone(bool choose)
    {
        if(loading || session!=null)return;
        loading=true;start.Enabled=false;
        MobileLogin? login=null;
        try
        {
            bool adb=NativeChoices.IsAdb(Route);
            if(topology==null || (!adb && phoneLogin==null))
            {
                var p=ReadProfile(true);
                if(Route==NativeRoute.AdbRelay)p.Validate(false);
                else p.MobileAddress();
                if(!adb)login=MobileLogin.Viewer(phoneToken.Text??"");
                phoneToken.Text="";
                int revision=phoneRevision;
                void Progress(string text)=>RunOnUiThread(()=>{
                    if(!closed.IsCancellationRequested && revision==phoneRevision){result.Text=text;hint.Text=text;}
                });
                var (target,snapshot)=await profiles.DiscoverPhone(p with{PhoneLogin=login},Progress,closed.Token);
                if(closed.IsCancellationRequested || revision!=phoneRevision || !resumed){profiles.ReleaseAdb();return;}
                hint.Text=NativeChoices.Hint(Protocol,Route);
                targetSource=p.RouteKey;selectedTarget=target;
                phoneLogin=login;login=null;topology=snapshot;
            }
            var screens=topology!.Screens!.Where(x=>x.Available).ToArray();
            if(screens.Length==0)throw new InvalidOperationException("没有可用的共享屏幕");
            void Select(int i)
            {
                NativeNotice? snapshot=topology;
                if(snapshot==null || (Route!=NativeRoute.Adb && phoneLogin==null))return;
                ResetScreens();topology=snapshot;selectedScreen=screens[i];
                mode=NativeChoices.DefaultMode(selectedScreen,Route);
                modeButton.Text=NativeChoices.ModeName(mode);
                screenButton.Text=NativeChoices.DisplayName(selectedScreen);
                screenInfo.Text=selectedScreen.Detail;sound.Enabled=snapshot.Audio;
            }
            if(selectedScreen==null)Select(0);
            result.Text="手机已验证 · 可选 "+screens.Length+" 块屏幕";
            if(choose)ShowOptions("选择主屏幕",screens.Select(NativeChoices.DisplayName).ToArray(),Select);
        }
        finally{login?.Dispose();loading=false;if(!closed.IsCancellationRequested)start.Enabled=true;}
    }
    private async void Lookup(bool displays)
    {
        if(loading)return;
        if(NativeChoices.IsPhone(Route))
        {
            try{await ReadPhone(true);}
            catch(Exception e){if(!closed.IsCancellationRequested){result.Text=e.Message;Notice(e.Message);}}
            return;
        }
        loading=true;start.Enabled=false;
        try
        {
            var p=ReadProfile(!displays);
            bool SameRoute()=>!closed.IsCancellationRequested && ReadProfile(true).RouteKey==p.RouteKey;
            void Progress(string text)=>RunOnUiThread(()=>{if(!closed.IsCancellationRequested)result.Text=text;});
            if(!displays)
            {
                var list=await profiles.Targets(p,Progress,closed.Token);
                if(!SameRoute())return;
                result.Text=$"网关已验证 · {list.Length} 个授权目标";
                ShowOptions("选择网关目标",list.Select(x=>x.Name).ToArray(),i=>{
                    targetSource=p.RouteKey;selectedTarget=list[i];targetButton.Text="目标 · "+list[i].Name+"  ›";
                    password.Text="";ResetScreens();
                });
                return;
            }
            p.Validate();
            var snapshot=await profiles.Screens(p,Progress,closed.Token);
            if(!SameRoute() || selectedTarget?.Id!=p.TargetId)return;
            var screens=snapshot.Screens!.Where(x=>x.Available).ToArray();
            result.Text=$"可选 {screens.Length} 块屏幕";
            ShowOptions("选择主屏幕",screens.Select(NativeChoices.DisplayName).ToArray(),i=>{
                ResetScreens();topology=snapshot;
                selectedScreen=screens[i];screenButton.Text=NativeChoices.DisplayName(selectedScreen);
                screenInfo.Text=selectedScreen.Detail;sound.Enabled=snapshot.Audio;
            });
        }
        catch(Exception e){if(!closed.IsCancellationRequested){result.Text=e.Message;Notice(e.Message);}}
        finally{loading=false;start.Enabled=true;}
    }

    private async void Connect()
    {
        if(loading || session!=null)return;
        try
        {
            bool mobile=NativeChoices.IsPhone(Route);
            bool adb=NativeChoices.IsAdb(Route);
            if(mobile && ((!adb && phoneLogin==null) || selectedScreen==null))
            {
                await ReadPhone(false);
                if((!adb && phoneLogin==null) || !resumed || closed.IsCancellationRequested || selectedScreen==null)return;
            }
            var p=ReadProfile() with{PhoneLogin=mobile?phoneLogin:null};p.Validate();
            PhoneRequest? selection=null;
            if(kind==2)
            {
                var s=selectedScreen??throw new InvalidOperationException("请读取并选择屏幕");
                selection=NativeChoices.Phone(s,previewScreen,mode,sound.Checked,quality);
            }
            if(kind==0 && string.IsNullOrEmpty(password.Text) && !p.RememberPassword)throw new InvalidOperationException("请输入 VNC 服务密码");
            string secret=password.Text??"";
            password.Text="";
            if(mobile)phoneLogin=null;
            StartViewer(p,secret,selection);
        }
        catch(Exception e){Notice(e.Message);result.Text=e.Message;}
    }

    private void WriteLocal(string text)
    {
        try
        {
            var manager=(ClipboardManager?)GetSystemService(ClipboardService)??throw new InvalidOperationException("剪贴板不可用");
            manager.PrimaryClip=ClipData.NewPlainText("Virtual Desktop",text);
            Notice("已复制本机指纹");
        }
        catch(Exception){Notice("当前无法写入剪贴板");}
    }
}
