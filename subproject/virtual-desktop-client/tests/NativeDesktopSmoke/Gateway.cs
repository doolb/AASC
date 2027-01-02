using System.Security.Cryptography.X509Certificates;
using VirtualDesktopClient.Native;
using VirtualDesktopClient.Shared;

internal static class Gateway
{
    private static string Env(string key)=>Environment.GetEnvironmentVariable("VD_TEST_"+key)
        ??throw new InvalidOperationException(key);
    internal static bool Enabled=>!string.IsNullOrEmpty(Environment.GetEnvironmentVariable("VD_TEST_GW"));
    internal static async Task<NativeGatewaySession> Connect(CancellationToken token)
    {
        var cert=X509CertificateLoader.LoadPkcs12FromFile(Env("CERT"),Env("PASSPHRASE"),X509KeyStorageFlags.EphemeralKeySet);
        static string? Optional(string key)=>Environment.GetEnvironmentVariable("VD_TEST_"+key);
        var settings=TunnelSettings.Parse(System.Net.IPAddress.Parse(Optional("IP")??"127.0.0.1"),
            Optional("REVERSE")=="1","gateway.invalid",Env("GW"),Env("PIN"),Optional("DIR"),
            Optional("DIR_PIN"),Optional("HOST"),Optional("STUN"));
        return await NativeGatewaySession.ConnectAsync(settings,cert,Optional("TURN")=="1",Console.WriteLine,
            e=>Console.WriteLine("gateway ended "+e.GetType().Name),token);
    }
    internal static async Task Run(string command)
    {
        using var timeout=new CancellationTokenSource(TimeSpan.FromSeconds(command=="phone-switch"?900:command=="roundtrip"?150:75));
        var token=timeout.Token;
        try
        {
            if(command=="phone-switch")
            {
                if(Environment.GetEnvironmentVariable("VD_SC_CASE")!=command)throw new InvalidOperationException();
                for(int i=0;i<20;i++)
                {
                    await using var round=await Connect(token);
                    await Phone.Run(round,round.Targets.Single(),i%2==0?"sdk":"view",token);
                }
                Console.WriteLine("PASS gateway 20 switches");
                return;
            }
            await using var gateway=await Connect(token);
            var link=gateway.Link;
            if(gateway.Targets.Length!=1 || gateway.Targets[0].Name!="已授权")throw new Exception("unexpected target list");
            var target=gateway.Targets[0];
            switch(command)
            {
                case "roundtrip":
                    await gateway.OpenDesktopAsync(target,token);
                    byte[] challenge=System.Security.Cryptography.RandomNumberGenerator.GetBytes(65539);
                    byte[] echoed=new byte[challenge.Length];
                    await link.Desktop.WriteAsync(challenge,token);
                    await link.Desktop.ReadExactlyAsync(echoed,token);
                    if(!challenge.SequenceEqual(echoed))throw new IOException("数据不一致");
                    Console.WriteLine($"path={gateway.IcePathCode} {gateway.PathLabel} bytes={echoed.Length}");
                    if(gateway.IcePathCode!=Env("PATH_KIND"))throw new IOException("选路错误");
                    break;
                case "deny":
                    await link.SendAsync(new("open","hidden","vnc"),token);
                    if((await link.ReadAsync(token)).Code!="permission")throw new Exception("denied endpoint accepted");
                    break;
                case "revoke":
                    await gateway.OpenDesktopAsync(target,token);
                    await link.Desktop.WriteAsync(new byte[]{1,7,3},token);
                    byte[] bytes=new byte[3];
                    await link.Desktop.ReadExactlyAsync(bytes,token);
                    if(!bytes.SequenceEqual(new byte[]{1,7,3}))throw new Exception("tcp");
                    Console.WriteLine("authorized duplex");
                    await Task.Delay(Timeout.Infinite,link.Token).WaitAsync(TimeSpan.FromSeconds(9),token);
                    throw new Exception("still active");
                case "phone-sdk" or "phone-view" or "phone-uhid" or "phone-uhid-keyboard" or "phone-dex" or "phone-dex-keys" or "phone-uhid-dex":
                    await Phone.Run(gateway,target,command[6..],token);
                    break;
                case "phone-rotate" or "phone-lost-focus" or "phone-preview-off" or "phone-route":
                    if(Environment.GetEnvironmentVariable("VD_SC_CASE")!=command)throw new InvalidOperationException();
                    await Phone.Run(gateway,target,command switch{
                        "phone-rotate"=>"sdk","phone-lost-focus"=>"uhid-keyboard",_=>"view"},token);
                    break;
                case "screens":
                    await link.SendAsync(new("displays",target.Id,"scrcpy"),token);
                    var result=await gateway.ExpectAsync("displays",token);
                    foreach(var screen in result.Screens!)
                        Console.WriteLine($"display {screen.Role} {screen.Width}x{screen.Height} {string.Join(',',screen.Modes)}");
                    if(!result.Screens.Any(x=>x.Role=="phone") || !result.Screens.Any(x=>x.Role=="dex" && x.Name.Contains("HDMI"))
                        || result.Screens.Length!=2)throw new Exception("wrong topology");
                    await link.SendAsync(new("stop"),token);
                    break;
                default:throw new Exception("unhandled case");
            }
        }
        catch(OperationCanceledException)when(command=="revoke" && !token.IsCancellationRequested){}
        catch(UnauthorizedAccessException)when(command=="unauthorized"){}
        Console.WriteLine("PASS gateway "+command);
    }
}
