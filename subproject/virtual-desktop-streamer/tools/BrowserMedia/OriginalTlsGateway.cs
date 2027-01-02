using System.Net;
using System.Runtime.InteropServices;
using System.Net.Security;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.Json;

using static Aasc.Streamer.BrowserMedia.OriginalWebSocket;

namespace Aasc.Streamer.BrowserMedia;

/// <summary>只转发原协议协商的内网双向 TLS 入口；客户端和宿主媒体通过 WebRTC 直连。</summary>
public static class OriginalTlsGateway
{
    private static readonly UTF8Encoding Utf8=new(false,true);
    public static async Task<int> Run(string[] args, CancellationToken serverStop = default, Action? ready = null, Action<Exception>? failure = null)
    {
        bool nativeOnly=args.Length>0 && args[0]=="--native-gateway";
        // 独立模式只给出主机证书、访问策略和目标配置，不读取原有插件密钥。
        if(nativeOnly) {
            if(args.Length is not (7 or 10))return 2;
            args=[..args[..3],args[2],..args[3..7],"-",..args[7..]];
        }
        string? nativeConfig=nativeOnly?args[7]:Environment.GetEnvironmentVariable("VD_NATIVE_TARGETS");
        if(!string.IsNullOrWhiteSpace(nativeConfig) && !Path.IsPathFullyQualified(nativeConfig))return 2;
        if(args.Length is not (9 or 11 or 12) || !IPAddress.TryParse(args[1],out var address) || !IsLocal(address) || !int.TryParse(args[2],out int port) || port<1024 || port>65535 || !int.TryParse(args[3],out int pluginPort) || pluginPort<1024 || pluginPort>65535)return 2;
        if(!Path.IsPathFullyQualified(args[4]) || !Path.IsPathFullyQualified(args[5]) || !Path.IsPathFullyQualified(args[7]))return 2;
        bool allowRelayAuthorized=string.Equals(args[6].Trim(),"relay",StringComparison.OrdinalIgnoreCase);
        byte[][] pins;
        if(allowRelayAuthorized){
            // 动态信任模式必须同时开启短期授权公钥验签（args[9..10]）与实时撤权监听（args[11]）。
            if(args.Length!=12)return 2;
            pins=[];
        } else {
            try {pins=args[6].Split(',').Select(ParsePin).ToArray();if(pins.Length==0 || pins.Length>64)return 2;}
            catch(FormatException){return 2;}
        }
        string allowedOrigin=args[8];
        if(allowedOrigin!="-" && (!Uri.TryCreate(allowedOrigin,UriKind.Absolute,out var origin) || origin.Scheme!="https" || origin.GetLeftPart(UriPartial.Authority)!=allowedOrigin))return 2;
        using var stop=CancellationTokenSource.CreateLinkedTokenSource(serverStop);
        // 被 WPF 直接托管时沿用进程的取消令牌，控制台处理器仅供独立命令行使用。
        ConsoleCancelEventHandler handler=(_,eventArgs)=>{eventArgs.Cancel=true;stop.Cancel();};
        if(!serverStop.CanBeCanceled)Console.CancelKeyPress+=handler;
        using var terminate=!serverStop.CanBeCanceled && !OperatingSystem.IsWindows()?
            PosixSignalRegistration.Create(PosixSignal.SIGTERM,ctx=>{ctx.Cancel=true;stop.Cancel();}):null;
        try {
            using var grants=args.Length>=11?OriginalConnectionGrant.Load(args[9],args[10]):null;
            string password=ReadSecret(args[5],4096);string token=nativeOnly?"":ReadSecret(args[7],65536);
            if(nativeOnly)NativeConfig.Load(nativeConfig!);
            var certificateFile=new FileInfo(args[4]);if(!certificateFile.Exists || certificateFile.Length<1 || certificateFile.Length>1024*1024)return 2;
            using var serverCert=X509CertificateLoader.LoadPkcs12FromFile(args[4],password,VirtualDesktopClient.Shared.RelayDirectoryClient.TlsKeyStorageFlags);
            if(!serverCert.HasPrivateKey || serverCert.NotBefore.ToUniversalTime()>DateTime.UtcNow || serverCert.NotAfter.ToUniversalTime()<DateTime.UtcNow)return 2;
            var listener=new TcpListener(address,port);listener.Start(4);
            if(ready==null)Console.WriteLine("{\"type\":\"gateway.listening\"}");
            else ready();
            // 允许至多 2 路并发网关会话（例如 1 路常规原协议音画会话 + 1 路独立轻量仅端口转发会话）；媒体租约仍由插件严格单会话独占。
            using var sessionSlots=new SemaphoreSlim(2,2);
            var activeTasks=new List<Task>();
            object activeGate=new();
            try {
                while(!stop.IsCancellationRequested) {
                    var client=await listener.AcceptTcpClientAsync(stop.Token);
                    if(client.Client.RemoteEndPoint is not IPEndPoint remoteEndpoint || !IsLocal(remoteEndpoint.Address)){client.Dispose();continue;}
                    if(!sessionSlots.Wait(0)){client.Dispose();continue;}
                    var task=Task.Run(async()=>{try{await Serve(client,address,port,pluginPort,serverCert,pins,allowRelayAuthorized,token,allowedOrigin,grants,args.Length==12?args[11]:null,args.Length>=11?args[10]:"",stop.Token,nativeConfig,nativeOnly);}catch(Exception error)when(!stop.IsCancellationRequested){failure?.Invoke(error);}catch(Exception)when(stop.IsCancellationRequested){}finally{client.Dispose();sessionSlots.Release();}});
                    lock(activeGate){activeTasks.RemoveAll(t=>t.IsCompleted);activeTasks.Add(task);}
                }
            } finally {stop.Cancel();listener.Stop();Task[] pending;lock(activeGate)pending=activeTasks.ToArray();if(pending.Length>0)try{await Task.WhenAll(pending);}catch(Exception){}}
            return 0;
        } catch(OperationCanceledException)when(stop.IsCancellationRequested){return 0;}
        catch(Exception error){Console.Error.WriteLine("原协议信令网关启动失败："+error.GetType().Name);return 1;}
        finally {if(!serverStop.CanBeCanceled)Console.CancelKeyPress-=handler;}
    }

    private static async Task Serve(TcpClient client,IPAddress address,int port,int pluginPort,X509Certificate2 serverCert,byte[][] pins,bool allowRelayAuthorized,string token,string allowedOrigin,OriginalConnectionGrant? grants,string? watchFile,string host,CancellationToken serverStop,string? nativeConfig,bool nativeOnly)
    {
        using var lifetime=CancellationTokenSource.CreateLinkedTokenSource(serverStop);
        using var handshake=CancellationTokenSource.CreateLinkedTokenSource(lifetime.Token);handshake.CancelAfter(TimeSpan.FromSeconds(10));
        using var ssl=new SslStream(client.GetStream(),false,(_,certificate,_,_)=>CertificateAllowed(certificate,pins,allowRelayAuthorized));
        await ssl.AuthenticateAsServerAsync(new SslServerAuthenticationOptions{
            ServerCertificate=serverCert,ClientCertificateRequired=true,EnabledSslProtocols=SslProtocols.Tls12|SslProtocols.Tls13,CertificateRevocationCheckMode=X509RevocationMode.NoCheck
        },handshake.Token);
        bool native=false;
        await Upgrade(ssl,address,port,serverCert,allowedOrigin,handshake.Token,native:
            string.IsNullOrWhiteSpace(nativeConfig)?null:()=>native=true);
        if(nativeOnly && !native)throw new InvalidDataException("native_only");
        using var remote=WebSocket.CreateFromStream(ssl,true,null,TimeSpan.FromSeconds(20));
        using var remoteIdentity=X509CertificateLoader.LoadCertificate(ssl.RemoteCertificate!.GetRawCertData());
        string controller=Convert.ToHexString(SHA256.HashData(remoteIdentity.RawData)).ToLowerInvariant();
        long expiresAt=0;
        bool forwardAuthorized=grants==null;
        string? officeMode=null;
        if(grants!=null){
            string challenge=OriginalConnectionGrant.Encode(RandomNumberGenerator.GetBytes(32));
            string forwardChallenge=OriginalConnectionGrant.Encode(RandomNumberGenerator.GetBytes(32));
            // 原客户端仍读取原有挑战字段。办公要求双向身份、实时撤权和配套传输进程同时可用；officeExtended 表示已放行单窗口与远程分辨率匹配命令。
            int officeVersion=watchFile!=null && VirtualDesktopClient.Shared.OfficePeer.Installed ? 1 : 0;
            bool officeExtended=officeVersion==1;
            await Send(remote,new{type="gateway.challenge",protocol=1,challenge,forwardChallenge,officeVersion,officeExtended},null,handshake.Token);
            using var request=JsonDocument.Parse(await Receive(remote,handshake.Token));var auth=request.RootElement;
            if(auth.ValueKind!=JsonValueKind.Object || !auth.TryGetProperty("type",out var kind) || kind.GetString()!="gateway.authenticate" || !auth.TryGetProperty("token",out var grant) || grant.ValueKind!=JsonValueKind.String || !grants.Verify(grant.GetString()??"",controller,challenge,out expiresAt))throw new InvalidDataException("grant_rejected");
            if(auth.TryGetProperty("office",out var requested)){
                officeMode=requested.GetString();
                if(officeVersion!=1 || officeMode is not ("direct" or "turn-udp" or "turn-tcp"))throw new InvalidDataException("unsupported_office");
            }
            if(auth.TryGetProperty("forwardToken",out var fwdTok) && fwdTok.ValueKind==JsonValueKind.String && !string.IsNullOrEmpty(fwdTok.GetString()))
                forwardAuthorized=grants.VerifyPluginScope(fwdTok.GetString()!,controller,forwardChallenge,"port.forward");
        }
        using var authorization=grants==null?null:new OriginalAuthorization(grants,controller,expiresAt);
        if(watchFile!=null)await authorization!.StartWatchAsync(watchFile,host,handshake.Token);
        if(native) {
            if(officeMode!=null || (grants!=null && watchFile==null))throw new UnauthorizedAccessException();
            await NativeGateway.ServeAsync(remote,address,nativeConfig!,controller,authorization,watchFile,
                remoteIdentity.NotAfter.ToUniversalTime(),serverCert.NotAfter.ToUniversalTime(),lifetime.Token);
            return;
        }
        if(officeMode!=null){
            // 只使用逐项授权的本机业务会话。此分支不创建下方的管理连接、协议代理或端口转发。
            await OfficeGateway.ServeAsync(remote,pluginPort,authorization!,grants!,watchFile!,controller,
                officeMode,remoteIdentity.NotAfter.ToUniversalTime(),serverCert.NotAfter.ToUniversalTime(),lifetime.Token);
            return;
        }
        using var remoteSend=new SemaphoreSlim(1,1);
        using var plugin=new ClientWebSocket();plugin.Options.Proxy=null;
        await plugin.ConnectAsync(new Uri("ws://127.0.0.1:"+pluginPort+"/session"),handshake.Token);
        using var pluginSend=new SemaphoreSlim(1,1);
        await Send(plugin,new{type="session.authenticate",protocol=2,token},pluginSend,handshake.Token);
        string? originalAccount=null;
        bool pluginChannel=false,pluginForwardSupported=false,pluginQuicSupported=false;
        using(var hello=JsonDocument.Parse(await Receive(plugin,handshake.Token))) {
            if(hello.RootElement.GetProperty("type").GetString()!="session.ready" || !hello.RootElement.TryGetProperty("originalTunnel",out var allowed) || !allowed.GetBoolean())throw new InvalidDataException("original_not_available");
            pluginChannel=hello.RootElement.TryGetProperty("originalTunnelPlugin",out var plug) && plug.ValueKind==JsonValueKind.True;
            pluginForwardSupported=hello.RootElement.TryGetProperty("originalTunnelForward",out var fwd) && fwd.ValueKind==JsonValueKind.True;
            pluginQuicSupported=hello.RootElement.TryGetProperty("originalTunnelQuic",out var quic) && quic.ValueKind==JsonValueKind.True;
            if(hello.RootElement.TryGetProperty("originalAccount",out var acct) && acct.ValueKind==JsonValueKind.String){
                string text=(acct.GetString()??"").Trim();
                if(text.Length is >=1 and <=128 && !text.Any(char.IsControl))originalAccount=text;
            }
        }
        // 通用转发由独立插件进程处理，无法看到本轮 ADB 端点。共用入口存在手机时关闭这项能力。
        bool portForward=forwardAuthorized && pluginForwardSupported &&
            (string.IsNullOrWhiteSpace(nativeConfig) || !NativeConfig.Load(nativeConfig).HasPhones);
        bool quicTunnel=pluginQuicSupported && VirtualDesktopClient.Shared.OfficePeer.Installed;
        // 仅在远端完成 mTLS 与 Relay 短期授权验签后，在端到端 TLS 通道内安全下发宿主原厂账号（不经 Relay 目录暴露），并声明支持 RTT 探针、Opus、1 MiB 测速限流、受控插件通道、受控端口转发及双栈 QUIC 隧道。
        if(originalAccount!=null)await Send(remote,new{type="gateway.ready",protocol=2,account=originalAccount,rttProbe=true,audioOpus=true,inputBitrateCap=true,pluginChannel,portForward,forwardOnly=portForward,quicTunnel},null,handshake.Token);
        else await Send(remote,new{type="gateway.ready",protocol=2,rttProbe=true,audioOpus=true,inputBitrateCap=true,pluginChannel,portForward,forwardOnly=portForward,quicTunnel},null,handshake.Token);
        var session=new GatewaySessionState();int messages=0;bool ending=false;
        var incoming=Task.Run(async()=>{
            while(!lifetime.IsCancellationRequested) {
                using var receiveDeadline=CancellationTokenSource.CreateLinkedTokenSource(lifetime.Token);
                if(session.ActiveId==null)receiveDeadline.CancelAfter(TimeSpan.FromSeconds(15));
                using var doc=JsonDocument.Parse(await Receive(remote,receiveDeadline.Token));var root=doc.RootElement;
                if(root.ValueKind!=JsonValueKind.Object || !root.TryGetProperty("type",out var t) || t.ValueKind!=JsonValueKind.String || !root.TryGetProperty("id",out var i) || i.ValueKind!=JsonValueKind.String)throw new InvalidDataException("invalid_gateway_message");
                string type=t.GetString()??"",id=i.GetString()??"";
                if(ending || id.Length<1 || id.Length>128)throw new InvalidDataException("invalid_gateway_message");
                if(type=="gateway.renewed"){
                    if(authorization==null||id!=session.ActiveId)throw new InvalidDataException("invalid_renewal");
                    authorization.Respond(root.GetProperty("token").GetString()??"");continue;
                }
                if(++messages>512)throw new InvalidDataException("gateway_message_limit");
                switch(type) {
                    case "rtc.original.offer":
                        if(session.ActiveId!=null || !root.TryGetProperty("data",out var offer) || offer.ValueKind!=JsonValueKind.String || string.IsNullOrEmpty(offer.GetString()) || offer.GetString()!.Length>65536)throw new InvalidDataException("invalid_gateway_offer");
                        // 身份只取自已通过网关认证的客户端证书，远端只能请求启用中转。
                        string? turnController=root.TryGetProperty("allowTurn",out var allowTurn)&&allowTurn.ValueKind==JsonValueKind.True
                            ?controller:null;
                        // 反向 Relay 模式下网关监听在回环地址，但 WebRTC 媒体进程需要绑定真实出站网卡 IP 才能发送局域网/公网 STUN 与 TURN 包。
                        IPAddress mediaBind=address;
                        if(IPAddress.IsLoopback(mediaBind) && authorization?.RelayUrl!=null){
                            try {
                                var chosen=await VirtualDesktopClient.Shared.MediaSourceAddress.ChooseAsync(authorization.RelayUrl.DnsSafeHost,authorization.RelayUrl.Port,lifetime.Token);
                                if(IsLocal(chosen))mediaBind=chosen;
                            } catch { /* 解析失败时退回原地址 */ }
                        }
                        bool enablePlugin=pluginChannel && root.TryGetProperty("enablePlugin",out var ep) && ep.ValueKind==JsonValueKind.True;
                        bool wantForwardOnly=root.TryGetProperty("forwardOnly",out var fo) && fo.ValueKind==JsonValueKind.True;
                        bool enableForward=portForward && (wantForwardOnly || (root.TryGetProperty("enableForward",out var ef) && ef.ValueKind==JsonValueKind.True));
                        string? transport=quicTunnel && root.TryGetProperty("transport",out var tr) && tr.ValueKind==JsonValueKind.String && string.Equals(tr.GetString(),"quic",StringComparison.OrdinalIgnoreCase)?"quic":null;
                        bool turnTcp=turnController!=null && root.TryGetProperty("turnTcp",out var tt) && tt.ValueKind==JsonValueKind.True;
                        if(wantForwardOnly && !portForward){await Send(remote,new{type="operation.error",id,error="forward_not_authorized"},remoteSend,lifetime.Token);return;}
                        session.ActiveId=id;await Send(plugin,new{type,id,data=offer.GetString(),originalBind=mediaBind.ToString(),turnController,turnTcp,transport,enablePlugin=!wantForwardOnly && enablePlugin,enableForward,forwardOnly=wantForwardOnly},pluginSend,lifetime.Token);break;
                    case "rtc.original.ice":
                        if(session.ActiveId!=id || !root.TryGetProperty("data",out var ice) || ice.ValueKind!=JsonValueKind.String || string.IsNullOrEmpty(ice.GetString()) || ice.GetString()!.Length>65536)throw new InvalidDataException("invalid_gateway_ice");
                        await Send(plugin,new{type,id,data=ice.GetString()},pluginSend,lifetime.Token);break;
                    case "rtc.original.stop":
                        if(session.ActiveId!=id)throw new InvalidDataException("invalid_gateway_stop");
                        ending=true;await Send(plugin,new{type,id},pluginSend,lifetime.Token);break;
                    default:throw new InvalidDataException("invalid_gateway_command");
                }
            }
        });
        var outgoing=Task.Run(async()=>{
            while(!lifetime.IsCancellationRequested) {
                string text=await Receive(plugin,lifetime.Token);using var doc=JsonDocument.Parse(text);var root=doc.RootElement;
                if(!root.TryGetProperty("type",out var t) || t.ValueKind!=JsonValueKind.String)throw new InvalidDataException("invalid_plugin_message");
                string type=t.GetString()??"";
                if(type is "config.current" or "session.pong")continue;
                if(type is not ("rtc.answer" or "rtc.ice" or "rtc.state" or "rtc.error" or "operation.error" or "original.stopped"))throw new InvalidDataException("invalid_plugin_message");
                if(session.ActiveId==null || !root.TryGetProperty("id",out var id) || id.GetString()!=session.ActiveId)throw new InvalidDataException("invalid_plugin_session");
                await SendText(remote,text,remoteSend,lifetime.Token);
                if(type=="original.stopped" || type=="rtc.error" || type=="operation.error")return;
            }
        });
        var ping=Task.Run(async()=>{
            while(!lifetime.IsCancellationRequested){
                await Task.Delay(5000,lifetime.Token);
                if(DateTime.UtcNow>=remoteIdentity.NotAfter.ToUniversalTime()||DateTime.UtcNow>=serverCert.NotAfter.ToUniversalTime())return;
                await Send(plugin,new{type="session.ping"},pluginSend,lifetime.Token);
            }
        });
        Task renew=authorization?.MaintainAsync(()=>session.ActiveId,
            (id,challenge,cancel)=>Send(remote,new{type="gateway.renew",id,challenge},remoteSend,cancel),lifetime.Token)
            ?? Task.Delay(Timeout.Infinite,lifetime.Token);
        Task[] running=[incoming,outgoing,ping,renew];
        try {await Task.WhenAny(running);}
        finally {lifetime.Cancel();remote.Abort();plugin.Abort();try{await Task.WhenAll(running);}catch(Exception){}}
    }

    private static bool CertificateAllowed(X509Certificate? certificate,byte[][] pins,bool allowRelayAuthorized)
    {
        if(certificate==null)return false;
        using var parsed=X509CertificateLoader.LoadCertificate(certificate.GetRawCertData());if(parsed.NotBefore.ToUniversalTime()>DateTime.UtcNow || parsed.NotAfter.ToUniversalTime()<DateTime.UtcNow)return false;
        if(allowRelayAuthorized)return true;
        byte[] hash=SHA256.HashData(parsed.RawData);bool matches=false;foreach(var pin in pins)matches|=CryptographicOperations.FixedTimeEquals(hash,pin);return matches;
    }
    private static byte[] ParsePin(string value)
    {
        string hex=value.Replace(":","").Trim();if(hex.Length!=64)throw new FormatException();return Convert.FromHexString(hex);
    }
    private static string ReadSecret(string path,int maximum)
    {
        using var file=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read);
        if(file.Length<1 || file.Length>maximum)throw new InvalidDataException("invalid_secret");
        var bytes=new byte[(int)file.Length];file.ReadExactly(bytes);if(file.ReadByte()!=-1)throw new InvalidDataException("invalid_secret");return Utf8.GetString(bytes);
    }
    private static bool IsLocal(IPAddress address)=>Aasc.Streamer.Plugin.RemoteGamepad.OriginalNetwork.Local(address);
    private sealed class GatewaySessionState {internal volatile string? ActiveId;}
}
