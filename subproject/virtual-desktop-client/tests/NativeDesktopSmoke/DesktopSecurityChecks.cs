using System.Net;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using VirtualDesktopClient.Native;

internal static partial class ProtocolChecks
{
    // 单元测试使用一次性内存凭据库。产品凭据 API 分别由独立 Windows 用户和 Android 验收包验证。
    private sealed class MemoryVault:IDesktopPasswordStore
    {
        internal readonly Dictionary<string,byte[]> Items=new();
        public byte[]? Read(string key)=>Items.GetValueOrDefault(key)?.ToArray();
        public void Write(string key,byte[] data)=>Items[key]=data.ToArray();
        public void Remove(string key)=>Items.Remove(key);
    }
    private static void DesktopSecurity()
    {
        const VncSecurity auto=VncSecurity.Auto;
        Check(new NativeProfile().Security==auto);
        Check(VncNegotiation.Scope(IPAddress.Parse("::ffff:127.0.0.1"))==VncRouteScope.Loopback);
        Check(VncNegotiation.Scope(IPAddress.Parse("192.168.1.10"))==VncRouteScope.Lan);
        Check(VncNegotiation.Scope(IPAddress.Parse("203.0.113.1"))==VncRouteScope.Remote);
        foreach(var scope in Enum.GetValues<VncRouteScope>())
        {
            Check(VncNegotiation.Select(auto,scope,true,true)==auto);
            Check(VncNegotiation.Subtype(auto,scope,true,true)==VncSecurity.Certificate);
            Throws<NotSupportedException>(()=>VncNegotiation.Subtype(VncSecurity.Certificate,scope,false,true));
            if(scope!=VncRouteScope.Loopback)
                Throws<NotSupportedException>(()=>VncNegotiation.Select(auto,scope,true,false));
            else Check(VncNegotiation.Select(auto,scope,true,false)==VncSecurity.LocalTunnel);
            if(scope!=VncRouteScope.Remote)
                Check(VncNegotiation.Subtype(auto,scope,false,true)==VncSecurity.TlsVnc);
            else Throws<NotSupportedException>(()=>VncNegotiation.Subtype(auto,scope,false,true));
        }
        Console.WriteLine("PASS VNC automatic security, certificate preference, private TLS, loopback password only");
        using var key=RSA.Create(2048);
        var req=new CertificateRequest("CN=vd.invalid",key,HashAlgorithmName.SHA256,RSASignaturePadding.Pkcs1);
        var now=DateTimeOffset.UtcNow;
        using var cert=req.CreateSelfSigned(now.AddMinutes(-5),now.AddDays(1));
        var issue=RdpCertificate.Inspect(cert,"localhost",3389,"")!;
        string pin=cert.GetCertHashString(HashAlgorithmName.SHA256);
        Check(issue.Fingerprint==pin && issue.Details.Contains("localhost:3389") && issue.Reason.Contains("名称"));
        Check(RdpCertificate.Inspect(cert,"localhost",3389,pin.ToLowerInvariant())==null);
        Throws<IOException>(()=>RdpCertificate.Inspect(cert,"localhost",3389,new string('0',64)));
        foreach(int start in new[]{-3,2})
        {
            using var stale=req.CreateSelfSigned(now.AddDays(start),now.AddDays(start+1));
            Throws<IOException>(()=>RdpCertificate.Inspect(stale,"localhost",3389,""));
            Throws<IOException>(()=>RdpCertificate.Inspect(stale,"localhost",3389,stale.GetCertHashString(HashAlgorithmName.SHA256)));
        }
        Console.WriteLine("PASS RDP prompt eligibility, pin, changed pin, expired and future certificates");
        var dir=Directory.CreateTempSubdirectory("vd-profile-");
        try
        {
            var vault=new MemoryVault();
            var profiles=new NativeProfiles(dir.FullName){Vault=vault};
            string secret=Guid.NewGuid().ToString("N")+"密码𠮷";
            foreach(string protocol in new[]{"rdp","vnc"})
            {
                var fresh=new NativeProfile{Protocol=protocol,Host="localhost",User="vd",ServerPin=protocol=="rdp"?pin:""};
                Check(!fresh.RememberPassword);
                profiles.Save(fresh,connectedPassword:secret);
                Check(vault.Items.Count==0);
                var p=fresh with{RememberPassword=true};
                profiles.Save(p);
                Check(!profiles.Load().Single().RememberPassword && vault.Items.Count==0);
                Throws<ArgumentException>(()=>profiles.Password(p,""));
                profiles.Save(p,connectedPassword:secret);
                Check(profiles.Password(profiles.Load().Single(),"")==secret);
                Check(profiles.Password(p,"失败尝试")=="失败尝试");
                Check(profiles.Password(p,"")==secret);
                Check(!File.ReadAllText(Path.Combine(dir.FullName,"native-desktops.json")).Contains(secret[..32]));
                foreach(var changed in new[]{p with{Host="other.invalid"},p with{Port=1234},p with{User="other"},
                    p with{Domain="other"},p with{Route=NativeRoute.Lan},p with{Gateway="other.invalid"},
                    p with{TargetId="other"},p with{Id=Guid.NewGuid().ToString("N")},p with{HostId="other"},
                    protocol=="rdp"?p with{ServerPin=""}:p with{Security=VncSecurity.TlsVnc}})
                    Throws<ArgumentException>(()=>profiles.Password(changed,""));
                long beforeForget=profiles.Revision(p.Id);
                profiles.Forget(p.Id);
                Check(!profiles.SaveIfCurrent(p,beforeForget,secret));
                Check(vault.Items.Count==0 && !profiles.Load().Single().RememberPassword);
                profiles.Save(p,connectedPassword:secret);
                profiles.Save(p with{Port=1234});
                Check(vault.Items.Count==0 && !profiles.Load().Single().RememberPassword);
                profiles.Save(p,connectedPassword:secret);
                long beforeDelete=profiles.Revision(p.Id);
                profiles.Save(p,true);
                Check(!profiles.SaveIfCurrent(p,beforeDelete,secret));
                Check(vault.Items.Count==0 && profiles.Load().Length==0);
            }
            Throws<ArgumentException>(()=>DesktopPasswordStore.Id(new NativeProfile{Protocol="scrcpy"}));
        }
        finally{dir.Delete(true);}
        Console.WriteLine("PASS VNC/RDP opt-in after successful connection, per-target secrets, forget, edit and remove");
        foreach(string protocol in new[]{"vnc","rdp","scrcpy"})
        {
            bool mobile=protocol=="scrcpy";
            var options=NativeChoices.Routes(protocol);
            Check(options.Select(NativeChoices.RouteName).SequenceEqual(mobile?
                new[]{"ADB 直连","公网 UDP 转发"}:new[]{"TCP 直连","公网反向网关"}));
            Check(options[0]==(mobile?NativeRoute.Adb:NativeRoute.Direct) && options[1]==(mobile?NativeRoute.AdbRelay:NativeRoute.Reverse));
            foreach(var oldRoute in Enum.GetValues<NativeRoute>())
                Check(NativeChoices.SwitchProtocol(protocol,oldRoute)==(options.Contains(oldRoute)?oldRoute:
                    mobile?NativeRoute.Adb:NativeRoute.Direct));
        }
        Check((int)NativeRoute.Lan==1 && (int)NativeRoute.Directory==2 && (int)NativeRoute.Reverse==3 &&
            (int)NativeRoute.Mobile==4 && (int)NativeRoute.MobileGateway==5 && (int)NativeRoute.Adb==6 && (int)NativeRoute.AdbRelay==7);
        Console.WriteLine("PASS protocol route menus, TCP mapping, defaults and stored route IDs");
        var ports=new NativeRoutePorts();
        Check(ports.Select(NativeRoute.Adb,"39222")=="5555");
        Check(ports.Select(NativeRoute.MobileGateway,"5888")=="39222");
        Check(ports.Select(NativeRoute.Adb,"38443")=="5888");
        static (string,int) Adb(string value,string port="")=>NativeProfile.PhoneEndpoint(NativeRoute.Adb,value,port);
        Check(Adb("192.168.1.8")==("192.168.1.8",5555) && Adb("10.0.0.2：5588","5555")==("10.0.0.2",5588));
        foreach(string invalid in new[]{"localhost","127.0.0.1","192.168.1.8:","192.168.1.8:0","10.0.0.3:65536",
            "203.0.113.1:5555","192.168.1.1:5555:1","10.1","10.0.0.2:5555\ninvalid","192.168.1.3:xx"})
            Throws<ArgumentException>(()=>Adb(invalid));
        using var identity=new AdbIdentity();
        byte[] raw=Convert.FromBase64String(System.Text.Encoding.ASCII.GetString(identity.Public).Split(' ')[0]);
        using var publicKey=RSA.Create();
        publicKey.ImportParameters(new RSAParameters{Modulus=raw[8..264].Reverse().ToArray(),Exponent=[1,0,1]});
        byte[] sample=RandomNumberGenerator.GetBytes(20);
        Check(publicKey.VerifyHash(sample,identity.Sign(sample),HashAlgorithmName.SHA1,RSASignaturePadding.Pkcs1));
        Throws<InvalidDataException>(()=>identity.Sign([]));
        Check(AdbScreenBundle.Bytes.Length>500000 && AdbScreenBundle.Command()!=AdbScreenBundle.Command());
        Console.WriteLine("PASS traditional ADB explicit address, dedicated controller identity, bundled screen helper");
    }
}
