using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using System.Security.Cryptography;
using Aasc.Streamer.Plugin.Host;
using Aasc.Streamer.Plugin.Sdk;
using Aasc.Streamer.Plugin.RemoteGamepad;

internal static partial class MediaChecks
{
    /// <summary>只给本机子进程提供合成收发文件，原始授权不进入日志、参数或任何配置。</summary>
    internal static async Task ServeFiles(string root)
    {
        static string Token()=>Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)).TrimEnd('=').Replace('+','-').Replace('/','_');
        string ticket="vda1."+Token(),digest=Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(ticket)));
        string guard="vda1."+Token();
        var windows=new SessionSecurityChecks.Fake();
        string display="vda1."+Token(),ink="vda1."+Token(),management=Token(),assistance="vda1."+Token(),quick="vda1."+Token();
        string assistanceDigest=Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(assistance)));
        var config=new HostConfig{Enabled=true,ListenAddress="127.0.0.1",Port=38890,TokenSha256=Storage.Hash(Encoding.UTF8.GetBytes(management))};
        using var backend=new FakeBackend();
        using var hub=new HostMediaHub(backend,config,new HostAuthenticationSettings(config,Path.Combine(root,"host.json"),Path.Combine(root,"host-token")),VirtualMonitorChecks.Fixture());
        using var services=hub.CreateServices();
        if(services.GetCapabilities().ListenAddress!="127.0.0.1")throw new InvalidOperationException("回环前提不满足");
        using var reservation=new TcpListener(IPAddress.Loopback,0);reservation.Start();
        int port=((IPEndPoint)reservation.LocalEndpoint).Port;reservation.Stop();
        string area=Path.Combine(root,"transfer","user-interop-"+digest[..16]);
        string displayHash=Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(display)));
        string displayInbox=Path.Combine(root,"transfer","user-screen-"+displayHash[..16],"inbox");
        string inbox=Path.Combine(area,"inbox"),outbox=Path.Combine(area,"outbox"),staging=Path.Combine(area,"staging");
        Directory.CreateDirectory(outbox);Directory.CreateDirectory(inbox);Directory.CreateDirectory(staging);
        File.WriteAllText(Path.Combine(root,"remote-gamepad.json"),JsonSerializer.Serialize(new{port}));
        File.WriteAllText(Path.Combine(root,"remote-access.json"),JsonSerializer.Serialize(new{version=1,profiles=new[]{
            new{id="interop",tokenSha256=digest,expiresAt=DateTimeOffset.UtcNow.ToUnixTimeSeconds()+900,requireConsent=false,allow=new[]{"files.read","files.write"}},
            new{id="guard",tokenSha256=Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(guard))),expiresAt=DateTimeOffset.UtcNow.ToUnixTimeSeconds()+900,requireConsent=true,allow=new[]{"workstation.lock","audio.mute"}},
            new{id="screen",tokenSha256=displayHash,expiresAt=DateTimeOffset.UtcNow.ToUnixTimeSeconds()+900,requireConsent=false,allow=new[]{"display","files.read","files.write"}},
            new{id="ink",tokenSha256=Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(ink))),expiresAt=DateTimeOffset.UtcNow.ToUnixTimeSeconds()+900,requireConsent=false,allow=new[]{"media","annotate","input"}},
            new{id="quick",tokenSha256=Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(quick))),expiresAt=DateTimeOffset.UtcNow.ToUnixTimeSeconds()+900,requireConsent=false,allow=new[]{"apps","wake"}},
            new{id="helper",tokenSha256=assistanceDigest,expiresAt=DateTimeOffset.UtcNow.ToUnixTimeSeconds()+900,requireConsent=true,allow=new[]{"input","files.read"}}}}));
        WriteShortcuts(root);
        var plugin=new RemoteGamepadPlugin{TestSecurity=windows,TestShortcut=target=>File.AppendAllText(Path.Combine(root,"actions.txt"),target.Id+"\n")};
        try{
            plugin.Start(new PluginContext{Id="remote-gamepad",DataDirectory=root,HostMedia=services});
            Console.WriteLine("VD_FILE_FIXTURE "+JsonSerializer.Serialize(new{fixtureVersion=3,port,ticket,inbox,outbox,staging,assistance,management,quick,ink,display,displayInbox,guard,actions=Path.Combine(root,"actions.txt")}));
            await Console.Out.FlushAsync();
            await Console.In.ReadLineAsync().WaitAsync(TimeSpan.FromMinutes(15));
        }finally{plugin.Stop();}
    }
}
