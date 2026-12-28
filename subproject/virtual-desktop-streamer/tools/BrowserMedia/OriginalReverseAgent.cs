using System.Net;
using System.Net.NetworkInformation;
using System.Net.Security;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.Json;
using VirtualDesktopClient.Shared;

namespace Aasc.Streamer.BrowserMedia;

/// <summary>宿主主动连接 Relay，只为本机固定原协议网关转发端到端 TLS 字节。</summary>
internal static class OriginalReverseAgent
{
    public static async Task<int> Run(string[] args)
    {
        if((args.Length!=7 && args.Length!=9) || !Uri.TryCreate(args[1],UriKind.Absolute,out var relay) || !RelayDirectoryClient.TryExtractBasePath(relay,"/rendezvous/host",out _) ||
           !Path.IsPathFullyQualified(args[3]) || !Path.IsPathFullyQualified(args[4]) || !IPAddress.TryParse(args[5],out var gateway) || !IsAssignedPrivate(gateway) ||
           !int.TryParse(args[6],out int port) || port<1024 || port>65535)return 2;
        string? gatewayName=null,gatewayFingerprint=null;
        if(args.Length==9){
            gatewayName=args[7].Trim();
            string gwHex=args[8].Replace(":","",StringComparison.Ordinal).Trim();
            if(gatewayName.Length is <1 or >128 || gwHex.Length!=64 || !gwHex.All(Uri.IsHexDigit))return 2;
            gatewayFingerprint=gwHex.ToLowerInvariant();
        }
        string pinText;try{pinText=ParsePinText(args[2],relay);}catch(FormatException){return 2;}
        using var stop=new CancellationTokenSource();ConsoleCancelEventHandler handler=(_,e)=>{e.Cancel=true;stop.Cancel();};Console.CancelKeyPress+=handler;
        try {
            string password=ReadPassword(args[4]);var info=new FileInfo(args[3]);if(!info.Exists || info.Length<1 || info.Length>1024*1024)return 2;
            using var certificate=X509CertificateLoader.LoadPkcs12FromFile(args[3],password,VirtualDesktopClient.Shared.RelayDirectoryClient.TlsKeyStorageFlags);
            if(!certificate.HasPrivateKey || certificate.NotBefore.ToUniversalTime()>DateTime.UtcNow || certificate.NotAfter.ToUniversalTime()<DateTime.UtcNow)return 2;
            Console.WriteLine("{\"type\":\"reverse.starting\"}");
            await RunAsync(relay,pinText,certificate,gateway,port,gatewayName,gatewayFingerprint,
                online=>Console.WriteLine(JsonSerializer.Serialize(new {type=online?"reverse.connected":"reverse.disconnected"})),stop.Token);
            return 0;
        } catch(OperationCanceledException)when(stop.IsCancellationRequested){return 0;}
        catch(Exception error){Console.Error.WriteLine("反向信令启动失败："+error.GetType().Name);return 1;}
        finally {Console.CancelKeyPress-=handler;}
    }

    /// <summary>入口已固定宿主证书与本机目标。服务停止时同时取消控制连接和该连接派生的路由。</summary>
    internal static async Task RunAsync(Uri relay, string pinText, X509Certificate2 certificate,
        IPAddress gateway, int port, string? gatewayName, string? gatewayFingerprint,
        Action<bool> online, CancellationToken cancel, bool monitorControl = false)
    {
        int delay = 1000;
        while (!cancel.IsCancellationRequested)
        {
            try
            {
                await RunControl(relay, pinText, certificate, gateway, port, gatewayName,
                    gatewayFingerprint, cancel, () => { delay = 1000; online(true); }, monitorControl);
            }
            catch (OperationCanceledException) when (cancel.IsCancellationRequested) { break; }
            catch (Exception) { /* 网络不可用时由下轮重试，避免把远端响应或路径写入日志。 */ }
            finally { if (!cancel.IsCancellationRequested) online(false); }
            await Task.Delay(delay, cancel);
            delay = Math.Min(delay * 2, 30000);
        }
    }

    private static async Task RunControl(Uri relay,string pinText,X509Certificate2 certificate,IPAddress gateway,int port,string? gatewayName,string? gatewayFingerprint,CancellationToken cancel,Action connected,bool monitorControl)
    {
        using var lifetime=CancellationTokenSource.CreateLinkedTokenSource(cancel);
        using var socket=RelayDirectoryClient.CreateSocket(relay,"/rendezvous/host",pinText,certificate);
        if(monitorControl){
            // 常驻宿主没有活动路由时也需要检测静默断网。保持 ReceiveAsync 挂起，供运行时处理 PONG。
            socket.Options.KeepAliveInterval=TimeSpan.FromSeconds(20);
            socket.Options.KeepAliveTimeout=TimeSpan.FromSeconds(10);
        }
        using var handshake=CancellationTokenSource.CreateLinkedTokenSource(lifetime.Token);
        handshake.CancelAfter(TimeSpan.FromSeconds(10));
        await socket.ConnectAsync(relay,handshake.Token);
        bool wakeEnabled;
        using(var ready=await ReceiveJson(socket,handshake.Token)){
            if(ready.RootElement.GetProperty("type").GetString()!="route.host.ready")throw new IOException("reverse_host_rejected");
            wakeEnabled=ready.RootElement.TryGetProperty("wakeVersion",out var version)&&version.GetInt32()==1;
        }
        // 若宿主配置了只读网关描述（SAN 名称、端口与 SHA-256 指纹），连上后上报给 Relay 供同账号控制端一键连接。
        if(!string.IsNullOrEmpty(gatewayName)&&!string.IsNullOrEmpty(gatewayFingerprint)){
            await socket.SendAsync(JsonSerializer.SerializeToUtf8Bytes(new{type="route.host.meta",gateway=new{name=gatewayName,port,fingerprint=gatewayFingerprint}}).AsMemory(),WebSocketMessageType.Text,true,handshake.Token);
        }
        if(wakeEnabled){
            var adapters=WakeAdapter.Current().Select(a=>new{lan=a.Lan,mac=a.Mac}).ToArray();
            await socket.SendAsync(JsonSerializer.SerializeToUtf8Bytes(new{type="wake.register",adapters}).AsMemory(),WebSocketMessageType.Text,true,handshake.Token);
        }
        connected();Task? active=null;
        Uri dataEndpoint=RelayDirectoryClient.DeriveEndpoint(relay,"/rendezvous/host","/rendezvous/data");
        try {
            while(!lifetime.IsCancellationRequested){
                using var message=await ReceiveJson(socket,lifetime.Token);var root=message.RootElement;
                if(wakeEnabled&&root.GetProperty("type").GetString()=="wake.send"){
                    // 复核网卡，避免更换网络后使用过期登记。失败只反馈本次任务，不中断原有隧道。
                    string? id=root.GetProperty("id").GetString();
                    bool sent=false;
                    try{
                        string? lan=root.GetProperty("lan").GetString();
                        var adapter=WakeAdapter.Current().FirstOrDefault(a=>a.Lan==lan);
                        if(adapter!=null){
                            using var timeout=CancellationTokenSource.CreateLinkedTokenSource(lifetime.Token);
                            timeout.CancelAfter(TimeSpan.FromSeconds(3));
                            await adapter.SendAsync(root.GetProperty("mac").GetString()??"",timeout.Token);
                            sent=true;
                        }
                    }catch(Exception) when(!lifetime.IsCancellationRequested){}
                    await socket.SendAsync(JsonSerializer.SerializeToUtf8Bytes(new{type="wake.result",id,sent}).AsMemory(),WebSocketMessageType.Text,true,lifetime.Token);
                    continue;
                }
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
                active=RunRoute(dataEndpoint,pinText,certificate,gateway,port,route,lifetime.Token);
            }
        } finally {lifetime.Cancel();socket.Abort();if(active!=null)try{await active;}catch(Exception){}}
    }

    private static async Task RunRoute(Uri relay,string pinText,X509Certificate2 certificate,IPAddress gateway,int port,string route,CancellationToken cancel)
    {
        using var lifetime=CancellationTokenSource.CreateLinkedTokenSource(cancel);
        try {
            using var handshake=CancellationTokenSource.CreateLinkedTokenSource(lifetime.Token);handshake.CancelAfter(TimeSpan.FromSeconds(8));
            using var tcp=new TcpClient(gateway.AddressFamily);await tcp.ConnectAsync(gateway,port,handshake.Token);tcp.NoDelay=true;
            using var socket=RelayDirectoryClient.CreateSocket(relay,"/rendezvous/data",pinText,certificate);await socket.ConnectAsync(relay,handshake.Token);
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

    private static async Task<JsonDocument> ReceiveJson(WebSocket socket,CancellationToken cancel)
    {
        using var body=new MemoryStream();var bytes=new byte[1024];ValueWebSocketReceiveResult part;
        do {part=await socket.ReceiveAsync(bytes.AsMemory(),cancel);if(part.MessageType!=WebSocketMessageType.Text || body.Length+part.Count>2048)throw new IOException("invalid_reverse_message");body.Write(bytes,0,part.Count);}while(!part.EndOfMessage);
        return JsonDocument.Parse(body.ToArray());
    }
    private static string ParsePinText(string input,Uri relay)
    {
        string trimmed=(input??"").Trim();
        // 决策 3B：公网域名支持显式 "ca" 使用系统根 CA 校验；内网或 IP 地址仍要求 64 位 SHA-256 指纹。
        if(trimmed.Equals("ca",StringComparison.OrdinalIgnoreCase)&&relay.HostNameType==UriHostNameType.Dns&&relay.Host.Contains('.'))
            return "ca";
        string hex=trimmed.Replace(":","",StringComparison.Ordinal);
        if(hex.Length!=64||!hex.All(Uri.IsHexDigit))throw new FormatException();
        return hex.ToLowerInvariant();
    }
    private static string ReadPassword(string path)
    {
        using var file=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read);if(file.Length<1 || file.Length>4096)throw new InvalidDataException("invalid_secret");
        var bytes=new byte[(int)file.Length];file.ReadExactly(bytes);if(file.ReadByte()!=-1)throw new InvalidDataException("invalid_secret");
        try{return new UTF8Encoding(false,true).GetString(bytes);}finally{CryptographicOperations.ZeroMemory(bytes);}
    }
    private static bool IsAssignedPrivate(IPAddress address)=>Aasc.Streamer.Plugin.RemoteGamepad.OriginalNetwork.Assigned(address);
}
