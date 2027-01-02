using System.IO;
using System.Net;
using System.Text.Json;
using System.Text.Json.Serialization;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Native;

internal enum NativeRoute { Direct, Lan, Directory, Reverse, Mobile, MobileGateway, Adb, AdbRelay }

// 本地设置只保存非秘密的参数。密码、剪贴板、输入权和本轮屏幕 ID 不属于收藏数据。
internal sealed record NativeProfile
{
    public string Id {get;init;}=Guid.NewGuid().ToString("N");
    public string Name {get;init;}="";
    public string Protocol {get;init;}="vnc";
    public NativeRoute Route {get;init;}
    public string Host {get;init;}="";
    public int Port {get;init;}=5900;
    public string Gateway {get;init;}="";
    public int GatewayPort {get;init;}=38443;
    public string GatewayPin {get;init;}="";
    // 只交给本轮会话。序列化、路径标识和设备历史一律排除本次认证对象。
    [JsonIgnore] internal MobileLogin? PhoneLogin {get;init;}
    public string HostId {get;init;}="";
    public string TargetId {get;init;}="";
    public string TargetName {get;init;}="";
    public VncSecurity Security {get;init;}=VncSecurity.Auto;
    public string User {get;init;}="";
    public string Domain {get;init;}="";
    public string ServerPin {get;init;}="";
    public bool Nla {get;init;}=true;
    public int Width {get;init;}=1920;
    public int Height {get;init;}=1080;
    public bool Favorite {get;init;}
    public bool RememberPassword {get;init;}
    public DateTime Updated {get;init;}=DateTime.UtcNow;

    [JsonIgnore] internal string ProtocolLabel=>Protocol=="scrcpy"?Route switch{
        NativeRoute.Mobile=>"手机共享",NativeRoute.MobileGateway=>"手机网关",NativeRoute.Adb=>"ADB 直连",NativeRoute.AdbRelay=>"公网 UDP 转发",_=>"scrcpy"}:Protocol.ToUpperInvariant();
    [JsonIgnore] internal string Label=>(Name.Length!=0?Name:Route==NativeRoute.Direct?Host:Route==NativeRoute.AdbRelay?(HostId.Length>=8?"手机 "+HostId[..8]:"公网手机"):TargetName.Length==0?Gateway:TargetName)+" · "+ProtocolLabel;
    [JsonIgnore] internal string RouteKey=>$"{Route}|{Gateway}|{GatewayPort}|{GatewayPin}|{HostId}|{Protocol}";
    public override string ToString()=>(Favorite?"★ ":"")+Label+" · "+
        (Route==NativeRoute.Direct?Host+":"+Port:Route==NativeRoute.AdbRelay?(HostId.Length>=8?HostId[..8]:HostId)+":"+GatewayPort:NativeChoices.IsPhone(Route)?Gateway+":"+GatewayPort:Gateway+" / "+TargetId);
    internal static int ParsePort(string text)
    {
        if(!int.TryParse(text,out int port) || port is <1 or >65535)throw new ArgumentException("端口应为 1–65535");
        return port;
    }
    internal static int PortFromDisplay(string value)
    {
        if(!int.TryParse(value,out int n) || n is <0 or >59635)throw new ArgumentException("VNC 显示号应为 0–59635");
        return n+5900;
    }
    internal static (string Address,int Port) PhoneEndpoint(NativeRoute route,string host,string port)
    {
        if(route==NativeRoute.AdbRelay)
        {
            string pText=(port??"").Trim();
            int adbPort=pText.Length==0?5555:ParsePort(pText);
            return (string.IsNullOrWhiteSpace(host)?"phone-adb":host.Trim(),adbPort);
        }
        if(route!=NativeRoute.Adb)return (host,ParsePort(port));
        string[] parts=host.Trim().Replace('：',':').Split(':');
        if(parts.Length>2 || !IPAddress.TryParse(parts[0].Trim(),out var ip) ||
            ip.ToString()!=parts[0].Trim() || !MobileLanTransport.Private(ip))
            throw new ArgumentException("请输入局域网 ADB 地址，例如 192.168.1.8:5555");
        string text=(parts.Length==2?parts[1]:port).Trim();
        if(text.Length==0 && parts.Length==1)return (ip.ToString(),5555);
        if(!text.All(char.IsAsciiDigit))throw new ArgumentException("ADB 端口应为数字");
        return (ip.ToString(),ParsePort(text));
    }
    internal IPEndPoint MobileAddress()
    {
        if(Protocol!="scrcpy" || !IPAddress.TryParse(Gateway,out var ip) || !MobileLanTransport.Private(ip)
            || GatewayPort is <1 or >65535)throw new ArgumentException("请输入手机显示的局域网 IPv4 地址及端口");
        return new(ip,GatewayPort);
    }
    internal void Validate(bool connection=true)
    {
        if(Protocol is not ("vnc" or "rdp" or "scrcpy") || !Enum.IsDefined(Route) || !Enum.IsDefined(Security) ||
            !Guid.TryParseExact(Id,"N",out _) || Name.Length>80 || Name.Any(char.IsControl))throw new ArgumentException("设备信息无效");
        if(Protocol=="scrcpy" && RememberPassword)throw new ArgumentException("手机连接不保存密码或令牌");
        if(Route==NativeRoute.Direct && Protocol=="scrcpy")throw new ArgumentException("手机原流需要已授权网关");
        if(Route!=NativeRoute.Direct && (connection || !NativeChoices.IsPhone(Route)) && string.IsNullOrWhiteSpace(TargetId))throw new ArgumentException("请读取网关目标并选择已授权的设备");
        if(NativeChoices.IsPhone(Route))
        {
            if(Route==NativeRoute.AdbRelay)
            {
                string id=HostId.Replace(":","",StringComparison.Ordinal).Trim();
                if(id.Length!=64 || !id.All(Uri.IsHexDigit))throw new ArgumentException("请输入手机公网转发页显示的 64 位设备 ID");
                if(GatewayPort is <1 or >65535)throw new ArgumentException("本机 ADB 端口应为 1–65535");
                if(PhoneLogin!=null)throw new ArgumentException("公网 UDP 转发使用公网账号双向证书，无需手动令牌");
            }
            else
            {
                MobileAddress();
                if(Route==NativeRoute.Adb && (PhoneLogin!=null || GatewayPin.Length!=0 || HostId.Length!=0))
                    throw new ArgumentException("ADB 直连只使用系统调试授权");
                if(connection && Route!=NativeRoute.Adb && PhoneLogin?.Bound!=true)throw new ArgumentException("请输入令牌并读取手机屏幕");
            }
        }
        if(Protocol=="scrcpy")return;
        if(Port is <1 or >65535)throw new ArgumentException("端口不正确");
        bool needName=Protocol=="rdp" || Security==VncSecurity.Certificate || Route==NativeRoute.Direct;
        if(needName && (Host.Length>253 || Uri.CheckHostName(Host)==UriHostNameType.Unknown))
            throw new ArgumentException(Route==NativeRoute.Direct?"请输入主机名或 IP，端口单独填写":"请填写用于证书验证的目标服务器名称");
        if(Protocol=="rdp")
        {
            if(connection && string.IsNullOrWhiteSpace(User))throw new ArgumentException("请输入 RDP 用户名");
            if(Width is <640 or >4096 || Height is <480 or >4096)throw new ArgumentException("RDP 桌面尺寸超出范围");
            RdpClient.NormalizeHash(ServerPin);
        }
        if(Protocol=="vnc" && Security==VncSecurity.LocalTunnel && Route==NativeRoute.Direct &&
           (!IPAddress.TryParse(Host,out var ip) || !IPAddress.IsLoopback(ip)))
            throw new ArgumentException("传统 VncAuth 仅允许本机回环或已验证网关上的回环目标");
    }
    internal NativeTarget Select(NativeGatewaySession session)
    {
        var found=session.Targets.SingleOrDefault(x=>x.Id==TargetId && x.Protocol==Protocol);
        if(found==null || found.Name!=TargetName)throw new UnauthorizedAccessException("网关目标已变化，请重新读取");
        if(Protocol=="vnc" && Security==VncSecurity.LocalTunnel && !found.Loopback)
            throw new UnauthorizedAccessException("此网关目标不是回环地址，不能使用传统 VncAuth");
        return found;
    }
}

internal sealed class NativeProfiles(string root)
{
    private readonly string file=Path.Combine(root,"native-desktops.json");
    internal IDesktopPasswordStore Vault {get;init;}=new DesktopPasswordStore();
    // 窗口可能保留正在握手的旧连接。只允许与当前设备编辑版本一致的首帧落盘，
    // 避免用户已取消勾选、修改目标或删除设备后，较慢的认证回调又把旧凭据写回。
    private readonly Dictionary<string,long> edits=new();
    internal long Revision(string id){lock(edits)return edits.GetValueOrDefault(id);}
    internal bool SaveIfCurrent(NativeProfile item,long revision,string? password)
    {
        lock(edits)
        {
            if(revision!=Revision(item.Id))return false;
            Save(item,connectedPassword:password);
            return true;
        }
    }
    private readonly AdbScreenPool adb=new();
    internal void ReleaseAdb()=>adb.Reset();
    private readonly RelayAccountStore offline=new(Path.Combine(root,"lan-forward-identity"));
    private readonly RelayAccountStore directory=new(Path.Combine(root,"relay-identity"));
    internal NativeProfile[] Load()
    {
        if(!File.Exists(file))return [];
        if(new FileInfo(file).Length>1024*1024)throw new InvalidDataException("原生设备列表过大");
        var profiles=JsonSerializer.Deserialize<NativeProfile[]>(File.ReadAllText(file))??[];
        foreach(var profile in profiles)profile.Validate(false);
        return profiles;
    }
    internal string Password(NativeProfile profile,string typed)
    {
        if(typed.Length>0 || !profile.RememberPassword || profile.Protocol=="scrcpy")return typed;
        string key=DesktopPasswordStore.Id(profile);
        var old=Load().SingleOrDefault(p=>p.Id==profile.Id && p.RememberPassword);
        if(old==null || DesktopPasswordStore.Id(old)!=key)
            throw new ArgumentException("请输入此设备的登录密码，原密码不能用于新地址、账号或安全设置");
        byte[]? secret=Vault.Read(key);
        if(secret==null || secret.Length==0)throw new IOException("未找到本机密码，请重新输入");
        try{return DesktopPasswordStore.Utf8.GetString(secret);}
        finally{System.Security.Cryptography.CryptographicOperations.ZeroMemory(secret);}
    }
    internal void Forget(string id)
    {
        lock(edits)
        {
            var old=Load().SingleOrDefault(p=>p.Id==id && p.RememberPassword);
            if(old!=null)Save(old with{RememberPassword=false});
            else edits[id]=Revision(id)+1;
        }
    }
    internal void Save(NativeProfile item,bool remove=false,string? connectedPassword=null)
    {
        lock(edits)
        {
            SaveFile(item,remove,connectedPassword);
            edits[item.Id]=Revision(item.Id)+1;
        }
    }
    private void SaveFile(NativeProfile item,bool remove,string? connectedPassword)
    {
        Directory.CreateDirectory(root);
        var previous=Load();
        var entries=previous.Where(x=>x.Id!=item.Id).ToList();
        string? newKey=null;
        if(!remove)
        {
            item.Validate(false);
            if(item.Protocol=="scrcpy")item=item with{RememberPassword=false};
            if(item.RememberPassword)
            {
                string key=DesktopPasswordStore.Id(item);
                if(!string.IsNullOrEmpty(connectedPassword))newKey=key;
                else item=item with{RememberPassword=previous.Any(x=>x.Id==item.Id && x.RememberPassword && DesktopPasswordStore.Id(x)==key)};
            }
            entries.Add(item with{Updated=DateTime.UtcNow,PhoneLogin=null,
                GatewayPin=NativeChoices.IsPhone(item.Route)?"":item.GatewayPin});
        }
        var sorted=entries.OrderByDescending(x=>x.Favorite).ThenByDescending(x=>x.Updated).ToList();
        if(sorted.Count(x=>x.Favorite)>64)throw new InvalidOperationException("最多收藏 64 个设备");
        var kept=sorted.Take(80).ToArray();
        string[] keepKeys=kept.Where(x=>x.RememberPassword).Select(DesktopPasswordStore.Id).ToArray();
        string[] oldKeys=previous.Where(x=>x.RememberPassword).Select(DesktopPasswordStore.Id).ToArray();
        string tmp=file+"."+Guid.NewGuid().ToString("N")+".tmp";
        bool added=false;
        try
        {
            File.WriteAllText(tmp,JsonSerializer.Serialize(kept));
            // 只有会话收到首帧后才传入非空密码。收藏、读取屏幕、认证失败都不能写入凭据。
            if(newKey!=null && keepKeys.Contains(newKey))
            {
                byte[] secret=DesktopPasswordStore.Utf8.GetBytes(connectedPassword!);
                try
                {
                    if(secret.Length is 0 or >2048)throw new IOException("密码长度超出本机存储限制");
                    Vault.Write(newKey,secret);
                    added=!oldKeys.Contains(newKey);
                }
                finally{System.Security.Cryptography.CryptographicOperations.ZeroMemory(secret);}
            }
            foreach(string key in oldKeys.Except(keepKeys))Vault.Remove(key);
            File.Move(tmp,file,true);
            added=false;
            foreach(var row in previous.Where(row=>row.Id!=item.Id && !kept.Any(x=>x.Id==row.Id)))
                edits[row.Id]=Revision(row.Id)+1;
        }
        finally
        {
            if(File.Exists(tmp))File.Delete(tmp);
            if(added && newKey!=null)Vault.Remove(newKey);
        }
    }
    internal string Identity(NativeRoute route)=>route switch{
        NativeRoute.Direct or NativeRoute.Mobile or NativeRoute.MobileGateway or NativeRoute.Adb=>"",
        NativeRoute.Lan=>ForwardOnlyRequest.OfflineFingerprint(offline),
        _=>directory.LoadProfile()?.DeviceId??throw new InvalidOperationException("请先在公网账号中绑定本机")};
    private ForwardOnlyRequest Request(NativeProfile p)
    {
        if(p.Route==NativeRoute.Reverse)
        {
            var bound=directory.LoadProfile()??throw new InvalidOperationException("请先绑定公网账号");
            var settings=TunnelSettings.Parse(IPAddress.Loopback,true,p.Gateway,p.GatewayPort.ToString(),
                p.GatewayPin,bound.RelayUrl,bound.RelayPin,p.HostId,bound.StunUrl);
            if(bound.PinnedGateways!=null && bound.PinnedGateways.TryGetValue(settings.HostId,out var expected) &&
               !string.Equals(expected,settings.GatewayPin,StringComparison.OrdinalIgnoreCase))
                throw new UnauthorizedAccessException("与公网账号中已确认的网关指纹不一致");
            return new(settings,directory,bound.DeviceId,bound.AllowTurnFallback);
        }
        return ForwardOnlyRequest.Lan(p.Gateway,p.GatewayPort.ToString(),p.GatewayPin,offline,directory,
            p.Route==NativeRoute.Directory,p.HostId);
    }
#if !ANDROID
    // 仅存在于本次设备窗口的内存中。查询、播放与切屏共用，不发送独立网关的长期身份。
    private readonly DesktopMobileTls desktop=new();
#endif
    internal Task<NativeGatewaySession> Open(NativeProfile p,Action<string> report,Action<Exception> error,CancellationToken token)
    {
        if(p.Route is NativeRoute.Adb or NativeRoute.AdbRelay)
        {
            p.Validate(false);
            return NativeGatewaySession.DirectAdb(adb,p,report,token,p.Route==NativeRoute.AdbRelay?directory:null);
        }
        if(!NativeChoices.IsPhone(p.Route))return NativeGatewaySession.ConnectAsync(Request(p),report,error,token);
        var login=p.PhoneLogin??throw new ArgumentException("请输入手机连接令牌");
        bool gateway=p.Route==NativeRoute.MobileGateway;
#if !ANDROID
        return desktop.Connect(p.MobileAddress(),login,gateway,report,token);
#else
        return NativeGatewaySession.ConnectMobile(p.MobileAddress(),login,offline.EnsureCertificate("aasc-vd-lan").Certificate,
            report,token,gateway);
#endif
    }
    // 手机只暴露一个目标。用一次登录完成目标和显示枚举，省去额外点击和重复 TLS 连接。
    internal async Task<(NativeTarget Target,NativeNotice Topology)> DiscoverPhone(NativeProfile p,
        Action<string> report,CancellationToken token)
    {
        if(!NativeChoices.IsPhone(p.Route))throw new ArgumentException("请选择手机共享线路");
        await using var gateway=await Open(p,report,_=>{},token).ConfigureAwait(false);
        var target=gateway.Targets.Single();
        using var phone=new ScrcpyClient(gateway,target,report);
        var result=await phone.InspectAsync(token).ConfigureAwait(false);
        await gateway.Link.SendAsync(new("stop"),token).ConfigureAwait(false);
        gateway.CompletedListing();
        return (target,result);
    }
    internal async Task<NativeTarget[]> Targets(NativeProfile p,Action<string> report,CancellationToken token)
    {
        await using var gateway=await Open(p,report,_=>{},token).ConfigureAwait(false);
        return gateway.Targets.Where(x=>x.Protocol==p.Protocol).ToArray();
    }
    internal async Task<NativeNotice> Screens(NativeProfile p,Action<string> report,CancellationToken token)
    {
        await using var gateway=await Open(p,report,_=>{},token).ConfigureAwait(false);
        using var phone=new ScrcpyClient(gateway,p.Select(gateway),report);
        var result=await phone.InspectAsync(token).ConfigureAwait(false);
        await gateway.Link.SendAsync(new("stop"),token).ConfigureAwait(false);
        return result;
    }
}

// 一个编辑窗口内保留两类端口的临时输入。切换线路不能把自定义 VD 端口当成 ADB 调试端口。
internal sealed class NativeRoutePorts(bool adb=false)
{
    private string other=adb?"38443":"5555";
    internal string Select(NativeRoute route,string current)
    {
        bool selected=route is NativeRoute.Adb or NativeRoute.AdbRelay;
        if(adb==selected)return current;
        adb=selected;
        (current,other)=(other,current);
        return current;
    }
}

internal static class NativeChoices
{
    internal static readonly string[] Protocols=["VNC","RDP","Android 手机 · scrcpy"];
    // 菜单按协议筛选。收藏、凭据与连接仍使用原 NativeRoute 值，不能持久化菜单下标。
    internal static NativeRoute[] Routes(string protocol)=>protocol=="scrcpy"
        ? [NativeRoute.Adb,NativeRoute.AdbRelay]
        : [NativeRoute.Direct,NativeRoute.Reverse];
    internal static NativeRoute SwitchProtocol(string protocol,NativeRoute previous)=>
        Routes(protocol).Contains(previous)?previous:
        protocol=="scrcpy"?NativeRoute.Adb:NativeRoute.Direct;
    internal static string RouteName(NativeRoute route)=>route switch{
        NativeRoute.Direct=>"TCP 直连",
        NativeRoute.Adb=>"ADB 直连",
        NativeRoute.AdbRelay=>"公网 UDP 转发",
        NativeRoute.Reverse=>"公网反向网关",
        NativeRoute.MobileGateway=>"手机自带网关（旧记录）",
        // 旧线路只用于回显原收藏，不再出现在候选菜单。
        NativeRoute.Lan=>"局域网网关（旧记录）",
        NativeRoute.Directory=>"局域网网关 + 公网授权（旧记录）",
        NativeRoute.Mobile=>"手机主动共享（旧记录）",
        _=>throw new ArgumentOutOfRangeException(nameof(route))};
    internal static bool IsPhone(NativeRoute route)=>route is NativeRoute.Mobile or NativeRoute.MobileGateway or NativeRoute.Adb or NativeRoute.AdbRelay;
    internal static bool IsAdb(NativeRoute route)=>route is NativeRoute.Adb or NativeRoute.AdbRelay;
    internal static string Hint(string protocol,NativeRoute route)=>route switch{
        NativeRoute.Mobile=>MobileHelp,
        NativeRoute.Adb=>"输入手机 ADB 地址（如 192.168.1.8:5555），手机无需打开 VD。仅在可信局域网使用，首次连接请核对系统调试指纹。",
        NativeRoute.AdbRelay=>"手机端开启「公网 UDP 转发本机 ADB」后，填写手机设备 ID 即可经公网 UDP 直连（免内网电脑，支持内屏与 DeX 切屏）。",
        NativeRoute.MobileGateway=>"手机开启网关后，点「连接」即可观看。选 DeX、控制或预览请先读取屏幕。",
        _=>Help(protocol)};
    internal const string MobileHelp="在手机打开「主动共享给 VD」，选择系统录屏或电脑启动 Shell。填手机地址和连接令牌即可观看。";
    internal static readonly string[] Security=["X509Vnc · 验证证书","TLSVnc · 加密但不验证身份","VncAuth · 仅可信回环","自动识别 · 优先验证证书"];
    internal static readonly string[] Resolutions=["1920×1080","1600×900","1366×768","1280×720","2560×1440","3840×2160"];
    internal static readonly string[] Quality=["流畅 · 1024 / 30 帧 / 3 Mbps","均衡 · 1600 / 60 帧 / 8 Mbps","清晰 · 2560 / 60 帧 / 16 Mbps"];
    private static readonly string[] ControlOrder=["sdk","dex-keys","dex","uhid-dex","uhid-keyboard","uhid"];
    // ADB 直连与公网 UDP 转发默认选中首选控制模式（不再停留在仅观看）；其他线路沿用列表首项。
    internal static string DefaultMode(NativeScreen screen,NativeRoute route)
    {
        if(IsAdb(route) && screen.Modes is {Length:>0})
            foreach(string candidate in ControlOrder)
                if(screen.Modes.Contains(candidate))return candidate;
        return screen.Modes is {Length:>0}?screen.Modes[0]:"view";
    }
    internal static int DefaultModeIndex(NativeScreen screen,NativeRoute route)
    {
        if(screen.Modes is not {Length:>0})return -1;
        int idx=Array.IndexOf(screen.Modes,DefaultMode(screen,route));
        return idx>=0?idx:0;
    }
    internal static string ModeName(string mode)=>mode switch{
        "sdk"=>"SDK 触控","uhid"=>"系统鼠标 · 需校准",
        "uhid-keyboard"=>"系统键鼠 · 需校准 · 按键跟随焦点",
        "uhid-dex"=>"系统鼠标 + DeX 键盘 · 需校准","dex-keys"=>"定位 + DeX 键盘",
        "dex"=>"DeX 定位 · 移动和点击",_=>"仅观看"};
    internal static string DisplayName(NativeScreen s)=>$"{s.Name} · {s.Width}×{s.Height}";
    internal static string Help(string protocol)=>protocol switch{
        "vnc"=>"自动识别优先验证证书，可信私网可用 TLSVnc。显示号 1 对应 TCP 5901。请用 VNC 密码。",
        "rdp"=>"连接可能锁定或切换目标机的本地会话。默认要求 NLA。断开连接保留远端登录。",
        _=>"需要已配对的网关。输入默认关闭，系统鼠标可能跨屏，确认光标位置后才能点击。"};
    internal static PhoneRequest Phone(NativeScreen screen,NativeScreen? preview,string mode,bool audio,int quality)
    {
        (int size,int fps,int rate)=quality switch{0=>(1024,30,3000000),2=>(2560,60,16000000),_=>(1600,60,8000000)};
        return new(screen.Id,preview?.Id,mode,audio,size,fps,rate);
    }
}
