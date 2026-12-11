using System.Net;
using System.Net.NetworkInformation;
using System.Net.Security;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.Json;

namespace Aasc.Streamer.BrowserMedia;

/// <summary>宿主主动连接 Relay，只为本机固定原协议网关转发端到端 TLS 字节。</summary>
internal static class OriginalReverseAgent
{
    public static async Task<int> Run(string[] args)
    {
        if(args.Length!=7 || !Uri.TryCreate(args[1],UriKind.Absolute,out var relay) || relay.Scheme!="wss" || relay.AbsolutePath!="/rendezvous/host" || relay.Query.Length!=0 || relay.Fragment.Length!=0 || relay.UserInfo.Length!=0 ||
           !Path.IsPathFullyQualified(args[3]) || !Path.IsPathFullyQualified(args[4]) || !IPAddress.TryParse(args[5],out var gateway) || !IsAssignedPrivate(gateway) ||
           !int.TryParse(args[6],out int port) || port<1024 || port>65535)return 2;
        byte[] pin;try{pin=ParsePin(args[2]);}catch(FormatException){return 2;}
        using var stop=new CancellationTokenSource();ConsoleCancelEventHandler handler=(_,e)=>{e.Cancel=true;stop.Cancel();};Console.CancelKeyPress+=handler;
        try {
            string password=ReadPassword(args[4]);var info=new FileInfo(args[3]);if(!info.Exists || info.Length<1 || info.Length>1024*1024)return 2;
            using var certificate=X509CertificateLoader.LoadPkcs12FromFile(args[3],password,X509KeyStorageFlags.EphemeralKeySet);
            if(!certificate.HasPrivateKey || certificate.NotBefore.ToUniversalTime()>DateTime.UtcNow || certificate.NotAfter.ToUniversalTime()<DateTime.UtcNow)return 2;
            Console.WriteLine("{\"type\":\"reverse.starting\"}");
            int delay=1000;
            while(!stop.IsCancellationRequested){
                try {await RunControl(relay,pin,certificate,gateway,port,stop.Token,()=>delay=1000);}
                catch(OperationCanceledException)when(stop.IsCancellationRequested){break;}
                catch(Exception){Console.WriteLine("{\"type\":\"reverse.disconnected\"}");}
                await Task.Delay(delay,stop.Token);delay=Math.Min(delay*2,30000);
            }
            return 0;
        } catch(OperationCanceledException)when(stop.IsCancellationRequested){return 0;}
        catch(Exception error){Console.Error.WriteLine("反向信令启动失败："+error.GetType().Name);return 1;}
        finally {Console.CancelKeyPress-=handler;}
    }

    private static async Task RunControl(Uri relay,byte[] pin,X509Certificate2 certificate,IPAddress gateway,int port,CancellationToken cancel,Action connected)
    {
        using var lifetime=CancellationTokenSource.CreateLinkedTokenSource(cancel);
        using var socket=CreateSocket(pin,certificate);using var handshake=CancellationTokenSource.CreateLinkedTokenSource(lifetime.Token);handshake.CancelAfter(TimeSpan.FromSeconds(10));
        await socket.ConnectAsync(relay,handshake.Token);
        using(var ready=await ReceiveJson(socket,handshake.Token))if(ready.RootElement.GetProperty("type").GetString()!="route.host.ready")throw new IOException("reverse_host_rejected");
        connected();Console.WriteLine("{\"type\":\"reverse.connected\"}");Task? active=null;
        try {
            while(!lifetime.IsCancellationRequested){
                using var message=await ReceiveJson(socket,lifetime.Token);var root=message.RootElement;
                if(root.GetProperty("type").GetString()!="route.offer" || !root.TryGetProperty("route",out var value) || value.ValueKind!=JsonValueKind.String)throw new IOException("invalid_reverse_offer");
                string route=value.GetString()??"";
                if(route.Length!=64 || route.Any(c=>!(c is >= '0' and <= '9' or >= 'a' and <= 'f')))throw new IOException("invalid_reverse_offer");
                if(active!=null&&!active.IsCompleted){
                    // 快速重连时旧路由可能仍在短暂收尾；仅等待 500ms 让其自然退出。若仍活跃则视为重复邀请直接忽略，不打断当前健康会话与控制连接。
                    try{await active.WaitAsync(TimeSpan.FromMilliseconds(500),lifetime.Token);}
                    catch(TimeoutException){continue;}
                    catch(OperationCanceledException) when(lifetime.IsCancellationRequested){throw;}
                    catch(Exception){}
                    if(!active.IsCompleted)continue;
                }
                active=RunRoute(new UriBuilder(relay){Path="/rendezvous/data"}.Uri,pin,certificate,gateway,port,route,lifetime.Token);
            }
        } finally {lifetime.Cancel();socket.Abort();if(active!=null)try{await active;}catch(Exception){}}
    }

    private static async Task RunRoute(Uri relay,byte[] pin,X509Certificate2 certificate,IPAddress gateway,int port,string route,CancellationToken cancel)
    {
        using var lifetime=CancellationTokenSource.CreateLinkedTokenSource(cancel);
        try {
            using var handshake=CancellationTokenSource.CreateLinkedTokenSource(lifetime.Token);handshake.CancelAfter(TimeSpan.FromSeconds(8));
            using var tcp=new TcpClient(AddressFamily.InterNetwork);await tcp.ConnectAsync(gateway,port,handshake.Token);tcp.NoDelay=true;
            using var socket=CreateSocket(pin,certificate);await socket.ConnectAsync(relay,handshake.Token);
            await socket.SendAsync(JsonSerializer.SerializeToUtf8Bytes(new{type="route.attach",route}).AsMemory(),WebSocketMessageType.Text,true,handshake.Token);
            using(var ready=await ReceiveJson(socket,handshake.Token))if(ready.RootElement.GetProperty("type").GetString()!="route.ready")throw new IOException("reverse_route_rejected");
            using var stream=tcp.GetStream();
            async Task ToRelay(){var bytes=new byte[16384];while(!lifetime.IsCancellationRequested){int count=await stream.ReadAsync(bytes,lifetime.Token);if(count==0)return;await socket.SendAsync(bytes.AsMemory(0,count),WebSocketMessageType.Binary,true,lifetime.Token);}}
            async Task ToGateway(){var bytes=new byte[16384];while(!lifetime.IsCancellationRequested){var part=await socket.ReceiveAsync(bytes.AsMemory(),lifetime.Token);if(part.MessageType==WebSocketMessageType.Close)return;if(part.MessageType!=WebSocketMessageType.Binary)throw new IOException("invalid_reverse_frame");await stream.WriteAsync(bytes.AsMemory(0,part.Count),lifetime.Token);}}
            var outgoing=ToRelay();var incoming=ToGateway();
            try{await Task.WhenAny(outgoing,incoming);}finally{lifetime.Cancel();socket.Abort();tcp.Close();try{await Task.WhenAll(outgoing,incoming);}catch(Exception){}}
        } catch(OperationCanceledException)when(cancel.IsCancellationRequested){}
        catch(Exception){ /* 路由失败只关闭本次连接；控制连接继续等待新请求。 */ }
    }

    private static ClientWebSocket CreateSocket(byte[] pin,X509Certificate2 certificate)
    {
        var socket=new ClientWebSocket();socket.Options.Proxy=null;socket.Options.ClientCertificates.Add(certificate);
        socket.Options.RemoteCertificateValidationCallback=(_,remote,_,errors)=>{
            if(remote==null || (errors&(SslPolicyErrors.RemoteCertificateNotAvailable|SslPolicyErrors.RemoteCertificateNameMismatch))!=0)return false;
            using var cert=X509CertificateLoader.LoadCertificate(remote.GetRawCertData());byte[] hash=SHA256.HashData(cert.RawData);
            return DateTime.UtcNow>=cert.NotBefore.ToUniversalTime() && DateTime.UtcNow<=cert.NotAfter.ToUniversalTime() && CryptographicOperations.FixedTimeEquals(pin,hash);
        };
        return socket;
    }
    private static async Task<JsonDocument> ReceiveJson(WebSocket socket,CancellationToken cancel)
    {
        using var body=new MemoryStream();var bytes=new byte[1024];ValueWebSocketReceiveResult part;
        do {part=await socket.ReceiveAsync(bytes.AsMemory(),cancel);if(part.MessageType!=WebSocketMessageType.Text || body.Length+part.Count>2048)throw new IOException("invalid_reverse_message");body.Write(bytes,0,part.Count);}while(!part.EndOfMessage);
        return JsonDocument.Parse(body.ToArray());
    }
    private static byte[] ParsePin(string input){string hex=input.Replace(":","").Trim();if(hex.Length!=64)throw new FormatException();return Convert.FromHexString(hex);}
    private static string ReadPassword(string path)
    {
        using var file=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read);if(file.Length<1 || file.Length>4096)throw new InvalidDataException("invalid_secret");
        var bytes=new byte[(int)file.Length];file.ReadExactly(bytes);if(file.ReadByte()!=-1)throw new InvalidDataException("invalid_secret");
        try{return new UTF8Encoding(false,true).GetString(bytes);}finally{CryptographicOperations.ZeroMemory(bytes);}
    }
    private static bool IsAssignedPrivate(IPAddress address)
    {
        if(address.AddressFamily!=AddressFamily.InterNetwork)return false;byte[] b=address.GetAddressBytes();
        bool local=b[0]==127 || b[0]==10 || (b[0]==172 && b[1] is >=16 and <=31) || (b[0]==192 && b[1]==168) || (b[0]==169 && b[1]==254);
        return local && (IPAddress.IsLoopback(address) || NetworkInterface.GetAllNetworkInterfaces().SelectMany(n=>n.GetIPProperties().UnicastAddresses).Any(a=>a.Address.Equals(address)));
    }
}
