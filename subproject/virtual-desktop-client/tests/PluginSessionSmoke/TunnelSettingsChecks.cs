using System.Net;
using VirtualDesktopClient.Shared;

internal static class TunnelSettingsChecks
{
    internal static void Run()
    {
        static void Check(bool condition,string label){if(!condition)throw new Exception(label);}
        static void Reject(Action parse){
            try{parse();}catch(ArgumentException){return;}
            throw new Exception("无效的聚合连接参数未被拒绝");
        }
        const string directory="wss://relay.invalid:38970/devices";
        string pin=new string('A',64);
        Check(TunnelSettings.TryAddress("",true,out var local)&&IPAddress.IsLoopback(local),"反向不依赖宿主地址");
        Check(!TunnelSettings.TryAddress("",false,out _)&&!TunnelSettings.TryAddress("::1",false,out _),"原厂直连必须有 IPv4");
        Check(TunnelSettings.TryAddress("fd42:1::2",false,out _,true)&&
            !TunnelSettings.TryAddress("fe80::1%3",false,out _,true)&&!TunnelSettings.TryAddress("2001:db8::1",false,out _,true),"聚合网关仅接受无作用域的 ULA");
        Check(TunnelSettings.TryAddress("192.168.1.61",false,out var ip),"直接聚合地址");
        var direct=TunnelSettings.Parse(ip,false,"ignored","1024",pin,null,null,null,"");
        Check(!direct.Reverse&&direct.Directory==null&&direct.Gateway.Host==ip.ToString(),"直接聚合不可误用反向地址");
        TunnelSettings Reverse(string? url=directory,string name="gateway.invalid",string port="65535",string? id=null)=>
            TunnelSettings.Parse(local,true,name,port,pin,url,pin,id??pin,"");
        var valid=Reverse(id:string.Join(":",Enumerable.Repeat("Aa",32)));
        Check(valid.Reverse&&valid.Directory?.AbsoluteUri==directory&&valid.HostId==pin.ToLowerInvariant()&&
            valid.Gateway.AbsoluteUri=="wss://gateway.invalid:65535/original","反向网关名称和设备身份");
        foreach(var url in new[]{null,"","ws://relay.invalid/devices",directory+"?token=x",directory+"#ref","wss://user@host/devices","wss://host/"})Reject(()=>Reverse(url));
        foreach(var name in new[]{"","bad name","gateway.invalid/path","gateway.invalid:38961"})Reject(()=>Reverse(name:name));
        foreach(var port in new[]{"1023","65536","x"})Reject(()=>Reverse(port:port));
        Reject(()=>Reverse(id:""));
        Reject(()=>TunnelSettings.Parse(ip,false,null,"38961",pin,null,pin,null,""));
        Reject(()=>TunnelSettings.Parse(ip,true,"host","38961","abc",directory,pin,pin,""));
        Reject(()=>TunnelSettings.Parse(ip,true,"host","38961",pin,directory,"",pin,""));
        var caRelay=TunnelSettings.Parse(local,true,"gateway.invalid","38961",pin,"wss://c.aasc.us:38970/devices","ca",pin,"");
        Check(caRelay.DirectoryPin=="ca"&&caRelay.Directory?.Host=="c.aasc.us","公网域名目录支持显式 ca 系统根证书校验");
        var prefixedRelay=TunnelSettings.Parse(local,true,"gateway.invalid","38961",pin,"wss://c.aasc.us/vd-relay/devices","ca",pin,"");
        Check(prefixedRelay.DirectoryPin=="ca"&&prefixedRelay.Directory?.AbsoluteUri=="wss://c.aasc.us/vd-relay/devices","同域名 443 反代前缀 /vd-relay 校验通过");
        var derivedController=RelayDirectoryClient.DeriveEndpoint(prefixedRelay.Directory!,"/devices","/rendezvous/controller");
        var derivedIce=RelayDirectoryClient.DeriveEndpoint(prefixedRelay.Directory!,"/devices","/rendezvous/ice");
        var derivedEnroll=RelayDirectoryClient.DeriveEndpoint(prefixedRelay.Directory!,"/devices","/enroll");
        Check(derivedController.AbsoluteUri=="wss://c.aasc.us/vd-relay/rendezvous/controller"&&
            derivedIce.AbsoluteUri=="wss://c.aasc.us/vd-relay/rendezvous/ice"&&
            derivedEnroll.AbsoluteUri=="wss://c.aasc.us/vd-relay/enroll","同域名反代端点派生保留前缀且不冗余拼接 443");
        foreach(var badPrefix in new[]{"wss://c.aasc.us/a/b/devices","wss://c.aasc.us/../devices","wss://c.aasc.us/VD/devices","wss://c.aasc.us/-bad/devices"})
            Reject(()=>TunnelSettings.Parse(local,true,"gateway.invalid","38961",pin,badPrefix,"ca",pin,""));
        Reject(()=>TunnelSettings.Parse(local,true,"gateway.invalid","38961",pin,"wss://10.254.0.1:38970/devices","ca",pin,""));

        // 校验一次性扫码绑定码解析与本机证书自动生成 / TOFU 保护
        string sampleToken=new string('a',43);
        var parsedBind=RelayBindUri.Parse($"aasc-bind://v1?relay={Uri.EscapeDataString("wss://c.aasc.us/vd-relay/devices")}&pin=ca&stun={Uri.EscapeDataString("stun:c.aasc.us:443")}&token={sampleToken}");
        Check(parsedBind.Relay.AbsoluteUri=="wss://c.aasc.us/vd-relay/devices"&&parsedBind.Pin=="ca"&&parsedBind.Stun=="stun:c.aasc.us:443"&&parsedBind.Token==sampleToken&&parsedBind.Role=="controller","一次性绑定码解析通过");
        Reject(()=>RelayBindUri.Parse("https://c.aasc.us/bad"));
        Reject(()=>RelayBindUri.Parse("aasc-bind://v1?relay=wss%3A%2F%2Fc.aasc.us%2Fvd-relay%2Fdevices&pin=ca&token=short"));
        Reject(()=>RelayBindUri.Parse($"aasc-bind://v1?relay=wss%3A%2F%2F10.0.0.1%3A38970%2Fdevices&pin=ca&token={sampleToken}"));
        string tempDir=Path.Combine(Path.GetTempPath(),"vd-relay-store-"+Guid.NewGuid().ToString("N"));
        try {
            var store=new RelayAccountStore(tempDir);
            var (c1,fp1)=store.EnsureCertificate("TestPhone");
            using(c1){Check(c1.HasPrivateKey&&fp1.Length==64,"本机自动生成 ECDSA 设备证书");}
            var (c2,fp2)=store.EnsureCertificate("TestPhone");
            using(c2){Check(fp1==fp2,"重复读取保持同一本机证书指纹");}
            Check(store.CheckGatewayTofu(pin,pin)==GatewayTofuStatus.FirstUse,"首次网关指纹 TOFU 状态");
            // 验证旧版 profile.json（无 AllowTurnFallback 字段）加载后默认 false，且 SetAllowTurnFallback 可正确持久化
            File.WriteAllText(Path.Combine(tempDir,"profile.json"),
                $$"""{"Version":1,"RelayUrl":"wss://c.aasc.us/vd-relay/devices","RelayPin":"ca","StunUrl":"stun:c.aasc.us:443","Account":"alice","DeviceId":"{{fp1}}","DeviceName":"TestPhone"}""");
            var legacyLoaded=store.LoadProfile();
            Check(legacyLoaded!=null&&legacyLoaded.AllowTurnFallback==false,"旧版配置加载后默认不回退 Relay 中转");
            store.SetAllowTurnFallback(true);
            Check(store.LoadProfile()?.AllowTurnFallback==true,"开启回退中转持久化生效");
            store.SetAllowTurnFallback(false);
            Check(store.LoadProfile()?.AllowTurnFallback==false,"关闭回退中转持久化生效");
            store.Unbind();
            Check(!File.Exists(store.CertificatePath),"解绑后清除本机私有证书");
        } finally {if(Directory.Exists(tempDir))Directory.Delete(tempDir,true);}

        // 校验新设备扫码入网审批 URI（aasc-approve://v1?...）与 HTTPS /join 端点派生
        var httpJoinCreate=RelayDirectoryClient.DeriveHttpEndpoint(prefixedRelay.Directory!,"/join/create");
        var httpJoinStatus=RelayDirectoryClient.DeriveHttpEndpoint(new Uri("wss://relay.invalid:38970/devices"),"/join/status");
        Check(httpJoinCreate.AbsoluteUri=="https://c.aasc.us/vd-relay/join/create"&&
            httpJoinStatus.AbsoluteUri=="https://relay.invalid:38970/join/status","HTTPS /join 端点派生保留前缀与端口");
        string reqHex=new string('b',32);
        var parsedApprove=RelayApproveUri.Parse($"aasc-approve://v1?relay={Uri.EscapeDataString("wss://c.aasc.us/vd-relay/devices")}&req={reqHex}&name=OfficeWPF");
        Check(parsedApprove.Relay.AbsoluteUri=="wss://c.aasc.us/vd-relay/devices"&&parsedApprove.RequestId==reqHex&&parsedApprove.Role=="controller"&&parsedApprove.Name=="OfficeWPF"&&parsedApprove.Code==null,"入网审批码解析（新版无 code、默认 controller）通过");
        var parsedHostApprove=RelayApproveUri.Parse($"aasc-approve://v1?relay={Uri.EscapeDataString("wss://c.aasc.us/vd-relay/devices")}&req={reqHex.ToUpperInvariant()}&role=host&name=HomePC&code=0192");
        Check(parsedHostApprove.Role=="host"&&parsedHostApprove.RequestId==reqHex&&parsedHostApprove.Code=="0192"&&RelayApproveUri.SameRelayEndpoint(parsedApprove.Relay,parsedHostApprove.Relay),"入网审批码解析（host 兼容可选 code）与同源 Relay 校验通过");
        Check(!RelayApproveUri.SameRelayEndpoint(parsedApprove.Relay,new Uri("wss://other.invalid/vd-relay/devices")),"跨 Relay 审批码比对返回不匹配");
        Reject(()=>RelayApproveUri.Parse("aasc-bind://v1?relay=wss%3A%2F%2Fc.aasc.us%2Fvd-relay%2Fdevices&pin=ca&token="+sampleToken));
        Reject(()=>RelayApproveUri.Parse($"aasc-approve://v1?relay={Uri.EscapeDataString("wss://c.aasc.us/vd-relay/devices")}&req=short&code=1234"));
        Reject(()=>RelayApproveUri.Parse($"aasc-approve://v1?relay={Uri.EscapeDataString("wss://c.aasc.us/vd-relay/devices")}&req={reqHex}&code=12a4"));
        Reject(()=>RelayApproveUri.Parse($"aasc-approve://v1?relay={Uri.EscapeDataString("wss://c.aasc.us/vd-relay/devices")}&req={reqHex}&role=admin&code=1234"));

        Console.WriteLine("反向 Relay、目录三元组、证书指纹、同域前缀、扫码绑定码、审批码与默认不回退中转校验通过");
    }
}
