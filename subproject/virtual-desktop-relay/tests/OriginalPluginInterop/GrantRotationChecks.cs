using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.Json;

internal static partial class OriginalGatewayInterop
{
    // 测试脚本用独占目录、临时证书与隔离网络启动完整插件，不读写设备或部署目录。
    private static async Task RotationChecks(X509Certificate2 client,byte[] pin,string directory,ClientWebSocket relay,CancellationToken cancel)
    {
        string verification=Path.Combine(directory,"grant.pub"),signing=Path.Combine(directory,"grant.key");
        string original=File.ReadAllText(verification),secret=File.ReadAllText(signing);
        using var replacement=RSA.Create(2048);
        string added=replacement.ExportSubjectPublicKeyInfoPem();
        static void Replace(string path,string text){
            string temp=path+".next";
            var options=new FileStreamOptions{Mode=FileMode.CreateNew,Access=FileAccess.Write,Share=FileShare.None};
            if(!OperatingSystem.IsWindows())options.UnixCreateMode=UnixFileMode.UserRead|UnixFileMode.UserWrite;
            using(var stream=new FileStream(temp,options))stream.Write(Encoding.ASCII.GetBytes(text));
            File.Move(temp,path,true);
        }
        async Task Verify(bool expected){
            await Task.Delay(350,cancel);
            using var ws=Socket(client,pin,null);
            await ws.ConnectAsync(new Uri(Url),cancel);
            var nonce=await Challenge(ws,cancel);
            var result=await RelayRequest(relay,new{type="device.connection.grant",id="rotation",host=HostId,challenge=nonce},cancel);
            await Send(ws,new{type="gateway.authenticate",token=result.GetProperty("token").GetString()},cancel);
            bool accepted=false;
            try{
                using var answer=await Receive(ws,cancel);
                accepted=answer.RootElement.GetProperty("type").GetString()=="gateway.ready";
            }catch(Exception error)when(error is WebSocketException or IOException){}
            if(accepted!=expected)throw new IOException("轮换期间网关验签结果不符");
        }
        try{
            Replace(verification,original+"\n"+added);await Verify(true);
            Replace(signing,replacement.ExportPkcs8PrivateKeyPem());await Verify(true);
            Replace(verification,added);await Verify(true);
            Replace(signing,secret);await Verify(false);
            Replace(verification,original+"\n"+original);await Verify(false);
            Replace(verification,original+"\ninvalid");await Verify(false);
            Replace(verification,original);await Verify(true);
            Console.WriteLine("签发与网关公钥轮换、旧密钥撤除、重复和损坏配置拒绝、恢复通过");
        }finally{Replace(signing,secret);Replace(verification,original);}
    }
}
