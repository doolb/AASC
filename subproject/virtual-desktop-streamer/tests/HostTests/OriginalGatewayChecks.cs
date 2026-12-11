using Aasc.Streamer.Plugin.RemoteGamepad;

internal static class OriginalGatewayChecks
{
    public static void Run(string root,Action<bool,string> check)
    {
        string data=Path.Combine(root,"gateway-config");Directory.CreateDirectory(data);
        check(OriginalGatewayService.Start(data,"",38960)==null,"缺少网关配置时默认关闭");
        string path=Path.Combine(data,"original-gateway.json");
        File.WriteAllText(path,"{\"enabled\":false}");
        check(OriginalGatewayService.Start(data,"",38960)==null,"显式关闭网关不需要密钥文件");
        foreach(string value in new[]{"0.0.0.0","8.8.8.8","999.1.1.1"}) {
            File.WriteAllText(path,"{\"enabled\":true,\"listenAddress\":\""+value+"\",\"port\":38961}");
            bool rejected=false;try{OriginalGatewayService.Start(data,"",38960);}catch(InvalidDataException){rejected=true;}
            check(rejected,"拒绝非本机或不安全网关配置 "+value);
        }
        check(OriginalReverseService.Start(data,"",null)==null,"缺少反向信令配置时默认关闭");
        string reverse=Path.Combine(data,"original-relay.json");File.WriteAllText(reverse,"{\"enabled\":false}");
        check(OriginalReverseService.Start(data,"",null)==null,"显式关闭反向信令不需要凭据");
        File.WriteAllText(reverse,"{\"enabled\":true,\"relayUrl\":\"wss://127.0.0.1:38970/rendezvous/host\"}");
        bool noGateway=false;try{OriginalReverseService.Start(data,"",null);}catch(InvalidDataException){noGateway=true;}
        check(noGateway,"反向信令不能绕过本机授权网关");
    }
}
