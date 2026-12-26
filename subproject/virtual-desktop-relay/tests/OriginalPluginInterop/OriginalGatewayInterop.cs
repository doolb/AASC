using System.Collections.Concurrent;
using System.Diagnostics;
using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.Json;
using Aasc.Streamer.Plugin.RemoteGamepad;
using Aasc.Streamer.Plugin.Sdk;
using SIPSorcery.Net;
using VirtualDesktopClient.Shared;

internal static partial class OriginalGatewayInterop
{
    private const string Token="original-test-token", Url="wss://10.254.0.1:38961/original", Origin="https://10.254.0.1:4443";
    private static string HostId="";
    public static async Task Run(string worker,string certDir,string allowedFingerprint)
    {
        using var deadline=new CancellationTokenSource(TimeSpan.FromSeconds(150));
        bool ipv6=File.Exists(Path.Combine(certDir,"ipv6"));
        string data=Path.Combine(certDir,"plugin");Directory.CreateDirectory(data);
        File.WriteAllText(Path.Combine(data,"remote-gamepad.json"),JsonSerializer.Serialize(new{port=38960,browserMediaPath=worker}));
        File.WriteAllText(Path.Combine(data,"remote-options.json"),"{\"mediaUdpPort\":38960}");
        File.WriteAllText(Path.Combine(data,"original-gateway.json"),JsonSerializer.Serialize(new{
            enabled=true,listenAddress=ipv6?"fd42:254::2":"10.254.0.1",port=38961,certificatePath=Path.Combine(certDir,"server.pfx"),
            certificatePasswordFile=Path.Combine(certDir,"password"),controllerFingerprints=allowedFingerprint,pluginTokenFile=Path.Combine(certDir,"token"),allowedOrigin=Origin
        }));
        var listeners=new Dictionary<string,TcpListener>();
        foreach(var pair in new[]{("Messaging",38810),("Input",38820),("Video",38830),("Audio",38840)}){var listener=new TcpListener(IPAddress.Loopback,pair.Item2);listener.Start();listeners.Add(pair.Item1,listener);}
        using var udp=new UdpClient(new IPEndPoint(IPAddress.Loopback,38850));
        var plugin=new RemoteGamepadPlugin();plugin.Start(new PluginContext{Id="remote-gamepad",DataDirectory=data,HostMedia=new FakeHost()});
        using var serverCert=X509CertificateLoader.LoadCertificateFromFile(Path.Combine(certDir,"server.crt"));
        using var allowed=X509CertificateLoader.LoadPkcs12FromFile(Path.Combine(certDir,"allowed.pfx"),"temporary-password",X509KeyStorageFlags.EphemeralKeySet);
        using var denied=X509CertificateLoader.LoadPkcs12FromFile(Path.Combine(certDir,"denied.pfx"),"temporary-password",X509KeyStorageFlags.EphemeralKeySet);
        using var hostCertificate=X509CertificateLoader.LoadPkcs12FromFile(Path.Combine(certDir,"host.pfx"),"temporary-password",X509KeyStorageFlags.EphemeralKeySet);
        HostId=Convert.ToHexString(SHA256.HashData(hostCertificate.RawData)).ToLowerInvariant();
        byte[] pin=SHA256.HashData(serverCert.RawData);
        Process? relay=null;
        try {
            using(var status=new ClientWebSocket()) {
                status.Options.Proxy=null;await status.ConnectAsync(new Uri("ws://127.0.0.1:38960/session"),deadline.Token);
                await Send(status,new{type="session.authenticate",protocol=2,token=Token},deadline.Token);
                using var hello=await Receive(status,deadline.Token);
                if(!hello.RootElement.TryGetProperty("originalGatewayRunning",out var running)||!running.GetBoolean())throw new IOException("插件未托管 TLS 网关，请检查测试地址和工作组件");
                status.Abort();
            }
            if(ipv6){
                // 首个 ULA 无路由，另一张测试网卡有可达的 ULA 地址。不能把 IPv4 地址或回环误报为选中候选。
                var v6=IPAddress.Parse("fd42:254::2");
                if(!MediaSourceAddress.Choose([IPAddress.Parse("fd42:253::1"),v6],38961).Equals(v6))throw new IOException("IPv6 选路失败");
                try{MediaSourceAddress.Choose([IPAddress.Parse("fd42:253::1")],38961);throw new IOException("不存在的路由未拒绝");}
                catch(InvalidOperationException){}
                if(!MediaSourceAddress.Choose([IPAddress.Parse("10.254.0.1")],38961).Equals(IPAddress.Parse("10.254.0.1")))throw new IOException("IPv4 回退失败");
                await RunTunnelAdapter(allowed,pin,listeners,udp,deadline.Token,false,ipv6:true);
                Console.WriteLine("双网卡 IPv6 ULA、无路由候选排除、错误指纹、实际 ICE 和五通道传输通过");
                return;
            }
            await MustReject(denied,pin,null,"未登记证书",deadline.Token);
            await MustReject(null,pin,null,"缺少证书",deadline.Token);
            await MustReject(allowed,pin,"https://evil.example","非法 Origin",deadline.Token);
            await MustRejectWrongServer(allowed,deadline.Token);
            foreach(string bad in new[]{
                "GET /original?x=1 HTTP/1.1\r\nHost: 10.254.0.1:38961\r\n",
                "GET /original HTTP/1.1\r\nHost: wrong.invalid:38961\r\n",
                "GET /original HTTP/1.1\r\nHost: gateway.invalid:38962\r\n",
                "GET /original HTTP/1.1\r\nHost: 10.254.0.1:38961\r\nHost: 10.254.0.1:38961\r\n",
                "GET /original HTTP/1.1\r\nHost: 10.254.0.1:38961\nX: a\r\n",
                "GET /original HTTP/1.1\r\nHost: 10.254.0.1:38961\r\nContent-Length: 1\r\n"
            })await RejectBadUpgrade(allowed,pin,bad,deadline.Token);
            await RejectCommand(allowed,pin,deadline.Token);
            await RunSession(allowed,pin,listeners,udp,deadline.Token,false);
            await RunSession(allowed,pin,listeners,udp,deadline.Token,true);
            await RunTunnelAdapter(allowed,pin,listeners,udp,deadline.Token,false);
            plugin.Stop();using(var probe=new TcpClient()){
                bool stopped=false;try{await probe.ConnectAsync(IPAddress.Parse("10.254.0.1"),38961,deadline.Token);}catch(SocketException){stopped=true;}
                if(!stopped)throw new IOException("插件停止后信令网关仍在监听");
            }
            File.WriteAllText(Path.Combine(data,"original-gateway.json"),JsonSerializer.Serialize(new{
                enabled=true,listenAddress="10.254.0.1",port=38961,certificatePath=Path.Combine(certDir,"server.pfx"),
                certificatePasswordFile=Path.Combine(certDir,"password"),controllerFingerprints=allowedFingerprint,pluginTokenFile=Path.Combine(certDir,"token"),allowedOrigin=Origin,
                relayGrantPublicKeyFile=Path.Combine(certDir,"grant.pub"),hostDeviceId=HostId,relayWatchFile=Path.Combine(data,"original-relay.json")
            }));
            File.WriteAllText(Path.Combine(data,"original-relay.json"),JsonSerializer.Serialize(new{
                enabled=true,relayUrl="wss://10.254.0.1:38970/rendezvous/host",relayFingerprint=Convert.ToHexString(pin),certificatePath=Path.Combine(certDir,"host.pfx"),certificatePasswordFile=Path.Combine(certDir,"password")
            }));
            plugin=new RemoteGamepadPlugin();plugin.Start(new PluginContext{Id="remote-gamepad",DataDirectory=data,HostMedia=new FakeHost()});
            string adminId=Convert.ToHexString(SHA256.HashData(denied.RawData)).ToLowerInvariant();
            var start=new ProcessStartInfo("node"){UseShellExecute=false,RedirectStandardOutput=true,RedirectStandardError=true};
            foreach(string arg in new[]{Path.Combine(Directory.GetCurrentDirectory(),"src/server.cjs"),"--listen","10.254.0.1","--port","38970","--cert",Path.Combine(certDir,"server.crt"),"--key",Path.Combine(certDir,"server.key"),"--admin",adminId,"--data",Path.Combine(certDir,"relay-state.json"),"--grant-key",Path.Combine(certDir,"grant.key"),"--rendezvous","enabled"})start.ArgumentList.Add(arg);
            relay=Process.Start(start)??throw new IOException("Relay 未启动");
            string? ready=await relay.StandardOutput.ReadLineAsync(deadline.Token);if(ready==null || !ready.Contains("设备目录已启动"))throw new IOException("Relay 启动失败");
            using var manager=Socket(denied,pin,null);await manager.ConnectAsync(new Uri("wss://10.254.0.1:38970/devices"),deadline.Token);
            string controllerId=Convert.ToHexString(SHA256.HashData(allowed.RawData)).ToLowerInvariant();
            await RelayRequest(manager,new{type="device.register",id="r1",deviceId=HostId,name="host",role="host"},deadline.Token);
            await RelayRequest(manager,new{type="device.register",id="r2",deviceId=controllerId,name="controller",role="controller"},deadline.Token);
            await RelayRequest(manager,new{type="device.permission.set",id="r3",controller=controllerId,host=HostId,allowed=true},deadline.Token);
            using var controller=Socket(allowed,pin,null);await controller.ConnectAsync(new Uri("wss://10.254.0.1:38970/devices"),deadline.Token);
            bool reverseReady=false;
            for(int i=0;i<60;i++){
                using var status=new ClientWebSocket();status.Options.Proxy=null;await status.ConnectAsync(new Uri("ws://127.0.0.1:38960/session"),deadline.Token);
                await Send(status,new{type="session.authenticate",protocol=2,token=Token},deadline.Token);using var hello=await Receive(status,deadline.Token);
                reverseReady=hello.RootElement.TryGetProperty("originalRelayConnected",out var state)&&state.GetBoolean();status.Abort();if(reverseReady)break;await Task.Delay(250,deadline.Token);
            }
            if(!reverseReady)throw new IOException("插件反向信令代理未连接 Relay");
            foreach(string variant in new[]{"unsigned","wrong-challenge","wrong-host","wrong-controller","expired","offer-before-auth"})await MustRejectGrant(allowed,pin,certDir,variant,deadline.Token);
            await RejectReplay(allowed,pin,certDir,deadline.Token);
            await RotationChecks(allowed,pin,certDir,controller,deadline.Token);
            await RunSession(allowed,pin,listeners,udp,deadline.Token,false,certDir,controller);
            await RunSession(allowed,pin,listeners,udp,deadline.Token,true,certDir,controller);
            controller.Abort();await RunTunnelAdapter(allowed,pin,listeners,udp,deadline.Token,true);
            await RunTunnelAdapter(allowed,pin,listeners,udp,deadline.Token,true,true);
            await RunTunnelRevocation(allowed,pin,manager,controllerId,true,false,deadline.Token);
            await RunTunnelRevocation(allowed,pin,manager,controllerId,false,false,deadline.Token);
            await RunTunnelRevocation(allowed,pin,manager,controllerId,false,false,deadline.Token,10);
            await RunTunnelDisconnect(allowed,pin,plugin,deadline.Token);
            // 切换一次性测试目录中的网关配置，单独验证没有宿主监听的兼容签名模式。
            string gatewayFile=Path.Combine(data,"original-gateway.json");
            var legacy=System.Text.Json.Nodes.JsonNode.Parse(File.ReadAllText(gatewayFile))!.AsObject();
            legacy.Remove("relayWatchFile");
            File.WriteAllText(gatewayFile,legacy.ToJsonString());
            File.WriteAllText(Path.Combine(data,"original-relay.json"),"{\"enabled\":false}");
            plugin=new RemoteGamepadPlugin();plugin.Start(new PluginContext{Id="remote-gamepad",DataDirectory=data,HostMedia=new FakeHost()});
            await Task.WhenAll(RunTunnelRevocation(allowed,pin,manager,controllerId,false,true,deadline.Token),
                CheckGatewayDeadline(allowed,pin,deadline.Token));
            await RunTunnelRevocation(allowed,pin,manager,controllerId,false,true,deadline.Token,15);
            Console.WriteLine("隔离网络：真实 Relay 签发、客户端本地端口适配、五通道、续验、直接和反向授权降级及断线回收通过");
        } finally {
            plugin.Stop();if(relay!=null){try{if(!relay.HasExited)relay.Kill();await relay.WaitForExitAsync();}catch(Exception){}relay.Dispose();}foreach(var listener in listeners.Values)listener.Stop();
        }
    }
    private static async Task CheckGatewayDeadline(X509Certificate2 allowed,byte[] pin,CancellationToken cancel)
    {
        // 该监听器不会接受真实设备的流量，也不完成 TLS 握手。不能把握手超时误判为 ICE 故障后切到 TURN。
        using var listener=new TcpListener(IPAddress.Loopback,0);
        listener.Start(2);
        var stages=new List<string>();
        var gateway=new Uri($"wss://127.0.0.1:{((IPEndPoint)listener.LocalEndpoint).Port}/original");
        var options=new OriginalTunnelOptions(gateway,Convert.ToHexString(pin),allowed,null,"","",""){Progress=stages.Add};
        using(var abort=CancellationTokenSource.CreateLinkedTokenSource(cancel)){
            var pending=OriginalTunnelClient.ConnectAsync(options,_=>{},abort.Token);
            using var tcp=await listener.AcceptTcpClientAsync(cancel);
            abort.Cancel();
            try{await using var ignored=await pending;throw new IOException("主动取消网关无效");}
            catch(OperationCanceledException)when(abort.IsCancellationRequested){}
        }
        var timer=Stopwatch.StartNew();
        var stalled=OriginalTunnelClient.ConnectAsync(options,_=>{},cancel);
        using var connected=await listener.AcceptTcpClientAsync(cancel);
        try{await using var ignored=await stalled.WaitAsync(TimeSpan.FromSeconds(28),cancel);throw new IOException("无响应网关返回成功");}
        catch(TimeoutException error)when(error.Message=="原协议聚合连接网关超时"&&timer.ElapsedMilliseconds>=19500){}
        if(stages.Count!=2||stages.Any(stage=>stage!="原协议聚合 · 连接网关"))throw new IOException("网关握手错误进入其他阶段");
        Console.WriteLine($"聚合网关握手主动取消、阶段超时与无降级通过，{timer.ElapsedMilliseconds} ms");
    }

    private static ClientWebSocket Socket(X509Certificate2? certificate,byte[] pin,string? origin)
    {
        var ws=new ClientWebSocket();ws.Options.Proxy=null;
        if(certificate!=null)ws.Options.ClientCertificates.Add(certificate);
        if(origin!=null)ws.Options.SetRequestHeader("Origin",origin);
        ws.Options.RemoteCertificateValidationCallback=(_,cert,_,errors)=>cert!=null && (errors&SslPolicyErrors.RemoteCertificateNameMismatch)==0 && CryptographicOperations.FixedTimeEquals(SHA256.HashData(cert.GetRawCertData()),pin);
        return ws;
    }
    private static async Task MustReject(X509Certificate2? certificate,byte[] pin,string? origin,string label,CancellationToken cancel)
    {
        await Task.Delay(200,cancel);using var ws=Socket(certificate,pin,origin);bool rejected=false;
        try{await ws.ConnectAsync(new Uri(Url),cancel);using var _=await Receive(ws,cancel);}catch(WebSocketException){rejected=true;}catch(IOException){rejected=true;}catch(AuthenticationException){rejected=true;}
        if(!rejected)throw new IOException(label+" 未被拒绝");
    }
    private static async Task RejectCommand(X509Certificate2 certificate,byte[] pin,CancellationToken cancel)
    {
        await Task.Delay(200,cancel);using var ws=Socket(certificate,pin,Origin);await ws.ConnectAsync(new Uri(Url),cancel);
        using(var ready=await Receive(ws,cancel))if(ready.RootElement.GetProperty("type").GetString()!="gateway.ready")throw new IOException("网关未就绪");
        await Send(ws,new{type="power.sleep",id="forbidden"},cancel);
        bool rejected=false;try{using var _=await Receive(ws,cancel);}catch(WebSocketException){rejected=true;}catch(IOException){rejected=true;}
        if(!rejected)throw new IOException("网关未拒绝无关命令");
    }
    private static async Task MustRejectWrongServer(X509Certificate2 certificate,CancellationToken cancel)
    {
        await Task.Delay(200,cancel);using var ws=Socket(certificate,new byte[32],null);bool rejected=false;
        try{await ws.ConnectAsync(new Uri(Url),cancel);}catch(WebSocketException){rejected=true;}
        if(!rejected)throw new IOException("错误服务端证书指纹未拒绝");
    }
    private static async Task RejectBadUpgrade(X509Certificate2 certificate,byte[] pin,string prefix,CancellationToken cancel)
    {
        await Task.Delay(200,cancel);using var tcp=new TcpClient();await tcp.ConnectAsync(IPAddress.Parse("10.254.0.1"),38961,cancel);
        using var tls=new SslStream(tcp.GetStream(),false,(_,cert,_,errors)=>cert!=null && (errors&SslPolicyErrors.RemoteCertificateNameMismatch)==0 && CryptographicOperations.FixedTimeEquals(SHA256.HashData(cert.GetRawCertData()),pin));
        await tls.AuthenticateAsClientAsync(new SslClientAuthenticationOptions{TargetHost="10.254.0.1",ClientCertificates=new X509CertificateCollection{certificate}},cancel);
        string request=prefix+"Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: AAECAwQFBgcICQoLDA0ODw==\r\n\r\n";
        await tls.WriteAsync(Encoding.ASCII.GetBytes(request),cancel);
        var response=new byte[128];int count;
        try{count=await tls.ReadAsync(response,cancel);}catch(IOException){return;}
        if(count>0 && Encoding.ASCII.GetString(response,0,count).StartsWith("HTTP/1.1 101",StringComparison.Ordinal))throw new IOException("非法 WebSocket 升级被接受");
    }
    private static string SignGrant(X509Certificate2 certificate,string dir,string challenge,string variant="valid")
    {
        long now=DateTimeOffset.UtcNow.ToUnixTimeSeconds();long issued=variant=="expired"?now-40:now;
        string controller=Convert.ToHexString(SHA256.HashData(certificate.RawData)).ToLowerInvariant();
        var body=new{typ="aasc-original-grant-v1",sub=variant=="wrong-controller"?new string('b',64):controller,aud=variant=="wrong-host"?new string('c',64):HostId,challenge=variant=="wrong-challenge"?new string('x',43):challenge,scope="original.control",iat=issued,exp=issued+30};
        static string Encode(byte[] bytes)=>Convert.ToBase64String(bytes).TrimEnd('=').Replace('+','-').Replace('/','_');
        string payload=Encode(JsonSerializer.SerializeToUtf8Bytes(body));using var rsa=RSA.Create();rsa.ImportFromPem(File.ReadAllText(Path.Combine(dir,"grant.key")));
        byte[] signature=rsa.SignData(Encoding.ASCII.GetBytes(payload),HashAlgorithmName.SHA256,RSASignaturePadding.Pkcs1);if(variant=="unsigned")signature[0]^=1;
        return payload+"."+Encode(signature);
    }
    private static async Task<string> Challenge(ClientWebSocket ws,CancellationToken cancel)
    {using var message=await Receive(ws,cancel);if(message.RootElement.GetProperty("type").GetString()!="gateway.challenge")throw new IOException("缺少授权挑战");return message.RootElement.GetProperty("challenge").GetString()!;}
    private static async Task<JsonElement> RelayRequest(ClientWebSocket socket,object request,CancellationToken cancel)
    {
        await Send(socket,request,cancel);using var result=await Receive(socket,cancel);
        if(result.RootElement.GetProperty("type").GetString()!="device.result")throw new IOException("Relay 请求被拒绝："+result.RootElement.GetProperty("error").GetString());
        return result.RootElement.GetProperty("data").Clone();
    }
    private static async Task MustRejectGrant(X509Certificate2 certificate,byte[] pin,string dir,string variant,CancellationToken cancel)
    {
        await Task.Delay(200,cancel);using var ws=Socket(certificate,pin,null);await ws.ConnectAsync(new Uri(Url),cancel);string challenge=await Challenge(ws,cancel);
        if(variant=="offer-before-auth")await Send(ws,new{type="rtc.original.offer",id="forbidden",data="x"},cancel);
        else await Send(ws,new{type="gateway.authenticate",token=SignGrant(certificate,dir,challenge,variant)},cancel);
        bool rejected=false;try{using var _=await Receive(ws,cancel);}catch(WebSocketException){rejected=true;}catch(IOException){rejected=true;}
        if(!rejected)throw new IOException("无效授权未拒绝："+variant);
    }
    private static async Task RejectReplay(X509Certificate2 certificate,byte[] pin,string dir,CancellationToken cancel)
    {
        await Task.Delay(200,cancel);string token;
        using(var first=Socket(certificate,pin,null)){await first.ConnectAsync(new Uri(Url),cancel);token=SignGrant(certificate,dir,await Challenge(first,cancel));first.Abort();}
        await Task.Delay(200,cancel);using var second=Socket(certificate,pin,null);await second.ConnectAsync(new Uri(Url),cancel);await Challenge(second,cancel);
        await Send(second,new{type="gateway.authenticate",token},cancel);bool rejected=false;
        try{using var _=await Receive(second,cancel);}catch(WebSocketException){rejected=true;}catch(IOException){rejected=true;}
        if(!rejected)throw new IOException("跨连接挑战重放未拒绝");
    }
    private static async Task RunTunnelAdapter(X509Certificate2 certificate,byte[] pin,Dictionary<string,TcpListener> listeners,UdpClient udp,CancellationToken cancel,bool withRelay,bool reverse=false,bool ipv6=false)
    {
        await Task.Delay(200,cancel);
        string fingerprint=Convert.ToHexString(pin).ToLowerInvariant();
        // 反向路径中的名称仅用于 TLS 校验；不存在的 DNS 确保测试不依赖宿主地址。
        var gateway=reverse?new Uri("wss://gateway.invalid:38961/original"):new Uri(ipv6?"wss://[fd42:254::2]:38961/original":Url);
        // 反向入口开启与公网设备卡相同的重试策略。错误身份必须在第一轮内结束，
        // 不能因设备在线而再次配对，更不能进入媒体协商。
        int routes=0;
        var options=new OriginalTunnelOptions(gateway,fingerprint,certificate,withRelay?new Uri("wss://10.254.0.1:38970/devices"):null,fingerprint,HostId,"",reverse)
        {
            RetryDirect=reverse,
            Progress=message=>{
                if(message=="原协议聚合 · 反向路由配对")routes++;
                if(message.StartsWith("原协议聚合 · 准备"))throw new InvalidOperationException("错误身份进入了媒体阶段");
            }
        };
        bool rejected=false;
        try{await using var wrong=await OriginalTunnelClient.ConnectAsync(options with {GatewayFingerprint=new string('0',64)},_=>{},cancel);}
        catch(Exception error)when(error is WebSocketException or HttpRequestException or IOException){rejected=true;}
        if(!rejected||routes!=(reverse?1:0))throw new IOException("错误网关指纹未拒绝或被重试");
        if(reverse){
            await Task.Delay(200,cancel);rejected=false;
            try{await using var wrong=await OriginalTunnelClient.ConnectAsync(options with {Gateway=new Uri("wss://wrong.invalid:38961/original")},_=>{},cancel);}
            catch(Exception error)when(error is WebSocketException or HttpRequestException or IOException){rejected=true;}
            if(!rejected||routes!=2)throw new IOException("错误网关证书名称未拒绝或被重试");
            Console.WriteLine("错误指纹与证书名称分别只配对一次，均未进入 ICE 协商");
        }
        await Task.Delay(200,cancel);
        var failed=new TaskCompletionSource<Exception>(TaskCreationOptions.RunContinuationsAsynchronously);
        var stages=new List<string>();
        await using var tunnel=await OriginalTunnelClient.ConnectAsync(options with {Progress=stages.Add},error=>failed.TrySetResult(error),cancel);
        var expected=new List<string>();
        if(reverse)expected.AddRange(["反向路由配对","验证网关"]);else expected.Add("连接网关");
        expected.Add("等待网关挑战");
        if(withRelay)expected.AddRange(["向目录请求短期授权","验证网关授权"]);
        expected.AddRange(["准备直达媒体","生成信令","等待信令应答","ICE 候选协商","等待发现通道"]);
        if(!stages.SequenceEqual(expected.Select(name=>"原协议聚合 · "+name)))throw new IOException("聚合阶段反馈不完整");
        if(ipv6&&tunnel.SelectedRemote?.Address.Equals(IPAddress.Parse("fd42:254::2"))!=true)throw new IOException("未选中预期的 IPv6 ULA");
        int discoveryPort=tunnel.DiscoveryPort;
        var localPorts=listeners.Keys.ToDictionary(name=>name,name=>tunnel.Port(name));
        var remoteUdp=Task.Run(async()=>{
            var packet=await udp.ReceiveAsync(cancel);if(Encoding.UTF8.GetString(packet.Buffer)!="adapter-discovery")throw new IOException("发现报文内容错误");
            await udp.SendAsync(packet.Buffer,packet.RemoteEndPoint,cancel);
            var hello=await udp.ReceiveAsync(cancel);if(hello.Buffer.Length!=17)throw new IOException("hello 报文边界错误");
        });
        using(var discovery=new UdpClient(new IPEndPoint(IPAddress.Loopback,0))){
            byte[] payload=Encoding.UTF8.GetBytes("adapter-discovery");await discovery.SendAsync(payload,new IPEndPoint(IPAddress.Loopback,discoveryPort),cancel);
            var response=await discovery.ReceiveAsync(cancel);if(Encoding.UTF8.GetString(response.Buffer)!="adapter-discovery")throw new IOException("发现响应不匹配");
        }
        var remoteTcp=Task.WhenAll(listeners.Select(async entry=>{
            using var client=await entry.Value.AcceptTcpClientAsync(cancel);var stream=client.GetStream();var data=new byte[1024];int count=await stream.ReadAsync(data,cancel);
            await stream.WriteAsync(data.AsMemory(0,count),cancel);client.Client.Shutdown(SocketShutdown.Send);
            if(await stream.ReadAsync(data,cancel)!=0)throw new IOException("本机适配 TCP FIN 未到达");
        }));
        var clients=localPorts.Select(async entry=>{
            using var client=new TcpClient();await client.ConnectAsync(IPAddress.Loopback,entry.Value,cancel);var stream=client.GetStream();byte[] payload=Encoding.UTF8.GetBytes("adapter-"+entry.Key);
            await stream.WriteAsync(payload,cancel);client.Client.Shutdown(SocketShutdown.Send);
            byte[] result=new byte[payload.Length];await stream.ReadExactlyAsync(result,cancel);if(!result.SequenceEqual(payload))throw new IOException("本机适配 TCP 数据不匹配");
            if(await stream.ReadAsync(new byte[1],cancel)!=0)throw new IOException("本机适配 TCP 未结束");
        }).ToArray();
        using(var hello=new UdpClient(new IPEndPoint(IPAddress.Loopback,0)))await hello.SendAsync(new byte[17],new IPEndPoint(IPAddress.Loopback,discoveryPort),cancel);
        var all=Task.WhenAll(clients.Append(remoteUdp).Append(remoteTcp));
        var first=await Task.WhenAny(all,failed.Task,Task.Delay(Timeout.Infinite,cancel));
        if(first==failed.Task)throw new IOException("UDP 聚合适配失败",await failed.Task);
        if(first!=all)throw new IOException("UDP 聚合适配超时");await all;
        await tunnel.DisposeAsync();
        using var udpProbe=new UdpClient(new IPEndPoint(IPAddress.Loopback,discoveryPort));
        foreach(var port in localPorts.Values){var probe=new TcpListener(IPAddress.Loopback,port);probe.Start();probe.Stop();}
    }
    private static async Task RunTunnelRevocation(X509Certificate2 certificate,byte[] pin,ClientWebSocket manager,string controllerId,bool reverse,bool renewal,CancellationToken cancel,int validSeconds=0)
    {
        await Task.Delay(300,cancel);string fingerprint=Convert.ToHexString(pin).ToLowerInvariant();
        var renewed=new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var options=new OriginalTunnelOptions(new Uri(Url),fingerprint,certificate,new Uri("wss://10.254.0.1:38970/devices"),fingerprint,HostId,"",reverse){
            Diagnostic=detail=>{if(detail=="已响应网关续验")renewed.TrySetResult();}
        };
        long until=0;
        if(validSeconds>0){
            until=DateTimeOffset.UtcNow.ToUnixTimeSeconds()+validSeconds;
            await RelayRequest(manager,new{type="device.permission.set",id="temp",controller=controllerId,host=HostId,allowed=true,expiresAt=until},cancel);
        }
        var failed=new TaskCompletionSource<long>(TaskCreationOptions.RunContinuationsAsynchronously);
        await using var tunnel=await OriginalTunnelClient.ConnectAsync(options,_=>failed.TrySetResult(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()),cancel);
        int discoveryPort=tunnel.DiscoveryPort;
        int[] ports=new[]{"Messaging","Input","Video","Audio"}.Select(tunnel.Port).ToArray();
        var clients=ports.Select(_=>new TcpClient()).ToArray();
        try {
            for(int i=0;i<ports.Length;i++)await clients[i].ConnectAsync(IPAddress.Loopback,ports[i],cancel);
            await tunnel.WaitForTcpAsync(cancel);
            if(renewal){
                await renewed.Task.WaitAsync(TimeSpan.FromSeconds(22),cancel);
                await Task.Delay(500,cancel);
                if(failed.Task.IsCompleted)throw new IOException("合法续验被中止");
            }
            var elapsed=Stopwatch.StartNew();
            if(until==0)
                await RelayRequest(manager,new{type="device.permission.set",id="revoke",controller=controllerId,host=HostId,allowed=true,access="directory"},cancel);
            long closed=await failed.Task.WaitAsync(TimeSpan.FromSeconds(validSeconds>0?validSeconds+5:renewal?32:8),cancel);
            if(until>0&&(closed<until*1000-50||closed>until*1000+3000))
                throw new IOException("限时配对未在截止附近回收 "+(closed-until*1000)+" ms");
            foreach(var client in clients){
                int count=0;
                try{count=await client.GetStream().ReadAsync(new byte[1],cancel).AsTask().WaitAsync(TimeSpan.FromSeconds(3),cancel);}
                catch(IOException){}catch(SocketException){}
                if(count!=0)throw new IOException("授权降级仍能读取原协议数据");
            }
            using(var probe=new UdpClient(new IPEndPoint(IPAddress.Loopback,discoveryPort))){}
            foreach(int port in ports){var test=new TcpListener(IPAddress.Loopback,port);test.Start();test.Stop();}
            string mode=reverse?"反向":renewal?"签名续验":"宿主监听直接信令";
            Console.WriteLine(until==0?mode+"降级后五通道回收 "+elapsed.ElapsedMilliseconds+" ms":
                mode+"配对到期五通道回收，截止偏差 "+(closed-until*1000)+" ms");
            await Task.Delay(300,cancel);
            bool denied=false;
            try {await using var unexpected=await OriginalTunnelClient.ConnectAsync(options,_=>{},cancel);}
            catch(Exception e)when(e is IOException or WebSocketException or HttpRequestException){denied=true;}
            if(!denied)throw new IOException("已到期或只读设备仍能重新连接原协议隧道");
        } finally {
            foreach(var client in clients)client.Dispose();
            if(until>0)await RelayRequest(manager,new{type="device.permission.set",id="remove",controller=controllerId,host=HostId,allowed=false},cancel);
            await RelayRequest(manager,new{type="device.permission.set",id="restore",controller=controllerId,host=HostId,allowed=true,access="original.control"},cancel);
        }
    }
    private static async Task RunTunnelDisconnect(X509Certificate2 certificate,byte[] pin,RemoteGamepadPlugin plugin,CancellationToken cancel)
    {
        await Task.Delay(200,cancel);string fingerprint=Convert.ToHexString(pin).ToLowerInvariant();
        var options=new OriginalTunnelOptions(new Uri(Url),fingerprint,certificate,new Uri("wss://10.254.0.1:38970/devices"),fingerprint,HostId,"");
        var failed=new TaskCompletionSource<Exception>(TaskCreationOptions.RunContinuationsAsynchronously);
        await using var tunnel=await OriginalTunnelClient.ConnectAsync(options,error=>failed.TrySetResult(error),cancel);
        int discoveryPort=tunnel.DiscoveryPort;int[] ports=new[]{"Messaging","Input","Video","Audio"}.Select(tunnel.Port).ToArray();
        var active=new List<TcpClient>();
        try {
            foreach(int port in ports){var client=new TcpClient();active.Add(client);await client.ConnectAsync(IPAddress.Loopback,port,cancel);}
            await tunnel.WaitForTcpAsync(cancel);plugin.Stop();await failed.Task.WaitAsync(TimeSpan.FromSeconds(10),cancel);
            foreach(var client in active){
                bool closed;try{closed=await client.GetStream().ReadAsync(new byte[1],cancel)==0;}
                catch(IOException){closed=true;}catch(SocketException){closed=true;}
                if(!closed)throw new IOException("异常断线后本地连接仍可读数据");
            }
            using var udpProbe=new UdpClient(new IPEndPoint(IPAddress.Loopback,discoveryPort));
            foreach(int port in ports){using var probe=new TcpClient();bool closed=false;try{await probe.ConnectAsync(IPAddress.Loopback,port,cancel);}catch(SocketException){closed=true;}if(!closed)throw new IOException("异常断线后本地监听未关闭");}
        } finally {foreach(var client in active)client.Dispose();}
    }
    private static async Task RunSession(X509Certificate2 certificate,byte[] pin,Dictionary<string,TcpListener> listeners,UdpClient udp,CancellationToken cancel,bool abort,string? grantDir=null,ClientWebSocket? relay=null)
    {
        await Task.Delay(200,cancel);using var ws=Socket(certificate,pin,null);await ws.ConnectAsync(new Uri(Url),cancel);
        if(grantDir!=null){
            string challenge=await Challenge(ws,cancel);if(relay==null)throw new IOException("Relay 未连接");
            var grant=await RelayRequest(relay,new{type="device.connection.grant",id="grant",host=HostId,challenge},cancel);
            await Send(ws,new{type="gateway.authenticate",token=grant.GetProperty("token").GetString()},cancel);
        }
        using(var gatewayReady=await Receive(ws,cancel))if(gatewayReady.RootElement.GetProperty("type").GetString()!="gateway.ready")throw new IOException("网关未准备好");
        using var client=new RTCPeerConnection(new RTCConfiguration{X_BindAddress=IPAddress.Parse("10.254.0.1")});
        var hostIce=new ConcurrentQueue<string>();var clientIce=new ConcurrentQueue<string>();var answer=new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);var stopped=new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);var failed=new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
        var json=new JsonSerializerOptions{IncludeFields=true};var channels=new ConcurrentDictionary<string,RTCDataChannel>();var ready=new Dictionary<string,TaskCompletionSource>();var received=new Dictionary<string,TaskCompletionSource<string>>();var fins=new Dictionary<string,TaskCompletionSource>();
        foreach(string label in listeners.Keys.Append("Discovery")){ready[label]=new(TaskCreationOptions.RunContinuationsAsynchronously);received[label]=new(TaskCreationOptions.RunContinuationsAsynchronously);fins[label]=new(TaskCreationOptions.RunContinuationsAsynchronously);}
        client.ondatachannel+=dc=>{string label=dc.label;if(!ready.ContainsKey(label)||!channels.TryAdd(label,dc)){failed.TrySetResult("invalid_channel");return;}dc.onmessage+=(_,_,bytes)=>{
            if(bytes.Length==1&&bytes[0]==2)ready[label].TrySetResult();else if(bytes.Length==1&&bytes[0]==1)fins[label].TrySetResult();else if(bytes.Length>1&&bytes[0]==0)received[label].TrySetResult(Encoding.UTF8.GetString(bytes,1,bytes.Length-1));
        };if(label!="Discovery"){int opened=0;void Open(){if(Interlocked.Exchange(ref opened,1)==0)dc.send(new byte[]{3},0,1);}dc.onopen+=Open;if(dc.readyState==RTCDataChannelState.open)Open();}};
        client.onicecandidate+=candidate=>{if(candidate!=null)clientIce.Enqueue(candidate.toJSON());};
        await client.createDataChannel("Bootstrap",new RTCDataChannelInit{ordered=true});
        using var signalStop=CancellationTokenSource.CreateLinkedTokenSource(cancel);using var sendGate=new SemaphoreSlim(1,1);
        var read=Task.Run(async()=>{
            try{while(!signalStop.IsCancellationRequested){using var msg=await Receive(ws,signalStop.Token);var root=msg.RootElement;string type=root.GetProperty("type").GetString()??"";
                if(type=="rtc.answer")answer.TrySetResult(root.GetProperty("data").GetString()!);
                if(type=="rtc.ice")hostIce.Enqueue(root.GetProperty("data").GetString()!);
                if(type=="original.stopped")stopped.TrySetResult();
                if(type=="rtc.error"||type=="operation.error")failed.TrySetResult(root.GetProperty("error").GetString()??type);
            }}catch(Exception)when(signalStop.IsCancellationRequested || stopped.Task.IsCompleted){}
        });
        async Task SafeSend(object value){await sendGate.WaitAsync(cancel);try{await Send(ws,value,cancel);}finally{sendGate.Release();}}
        try {
            var offer=client.createOffer();await client.setLocalDescription(offer);
            // 测试外部调用者传入的绑定地址会被网关覆盖为管理员配置的内网地址。
            await SafeSend(new{type="rtc.original.offer",id="gateway-test",data=offer.toJSON(),originalBind="8.8.8.8"});
            var first=await Task.WhenAny(answer.Task,failed.Task,Task.Delay(Timeout.Infinite,cancel));
            if(first==failed.Task)throw new IOException("网关协商失败："+await failed.Task);if(first!=answer.Task)throw new IOException("网关 answer 超时");
            if(!RTCSessionDescriptionInit.TryParse(await answer.Task,out var remote)||client.setRemoteDescription(remote)!=SetDescriptionResultEnum.OK)throw new IOException("网关 answer 无效");
            var exchange=Task.Run(async()=>{try{while(!signalStop.IsCancellationRequested){
                while(clientIce.TryDequeue(out string? value))await SafeSend(new{type="rtc.original.ice",id="gateway-test",data=value});
                while(hostIce.TryDequeue(out string? value)){var ice=JsonSerializer.Deserialize<RTCIceCandidateInit>(value,json);if(ice!=null)client.addIceCandidate(ice);}
                await Task.Delay(20,signalStop.Token);
            }}catch(OperationCanceledException)when(signalStop.IsCancellationRequested){} });
            var echo=Task.Run(async()=>await Task.WhenAll(listeners.Select(async entry=>{
                using var incoming=await entry.Value.AcceptTcpClientAsync(cancel);var stream=incoming.GetStream();var bytes=new byte[1024];int count=await stream.ReadAsync(bytes,cancel);
                if(abort){if(count!=0)throw new IOException("断线测试收到意外数据");return;}
                await stream.WriteAsync(bytes.AsMemory(0,count),cancel);incoming.Client.Shutdown(SocketShutdown.Send);if(await stream.ReadAsync(bytes,cancel)!=0)throw new IOException("网关 TCP FIN 未到达");
            })));
            var udpEcho=abort?Task.CompletedTask:Task.Run(async()=>{var packet=await udp.ReceiveAsync(cancel);await udp.SendAsync(packet.Buffer,packet.RemoteEndPoint,cancel);});
            var allReady=Task.WhenAll(ready.Values.Select(t=>t.Task));first=await Task.WhenAny(allReady,failed.Task,Task.Delay(Timeout.Infinite,cancel));
            if(first==failed.Task)throw new IOException("网关通道失败："+await failed.Task);if(first!=allReady)throw new IOException("网关通道未就绪");
            if(abort){
                signalStop.Cancel();ws.Abort();await exchange;await read;await echo.WaitAsync(cancel);
                bool returned=false;
                for(int i=0;i<100;i++){if(MediaLease.Gate.Wait(0)){MediaLease.Gate.Release();returned=true;break;}await Task.Delay(50,cancel);}
                if(!returned)throw new IOException("异常断线未归还宿主租约");
                using var probe=new UdpClient(new IPEndPoint(IPAddress.Parse("10.254.0.1"),38960));
                return;
            }
            foreach(var item in channels){byte[] body=Encoding.UTF8.GetBytes("gateway-"+item.Key);var frame=new byte[body.Length+1];Buffer.BlockCopy(body,0,frame,1,body.Length);item.Value.send(frame,0,frame.Length);}
            await Task.WhenAll(received.Values.Select(t=>t.Task)).WaitAsync(cancel);foreach(var item in received)if(item.Value.Task.Result!="gateway-"+item.Key)throw new IOException("网关数据串路");
            await Task.WhenAll(fins.Where(p=>p.Key!="Discovery").Select(p=>p.Value.Task)).WaitAsync(cancel);
            foreach(var item in channels.Where(p=>p.Key!="Discovery"))item.Value.send(new byte[]{1},0,1);
            await Task.WhenAll(echo,udpEcho).WaitAsync(cancel);await SafeSend(new{type="rtc.original.stop",id="gateway-test"});await stopped.Task.WaitAsync(cancel);
            if(!MediaLease.Gate.Wait(0))throw new IOException("网关会话未归还宿主租约");MediaLease.Gate.Release();
            signalStop.Cancel();await exchange;ws.Abort();await read;client.Close("test");
        } finally {signalStop.Cancel();ws.Abort();client.Close("test");}
    }
    private static async Task Send(WebSocket socket,object value,CancellationToken cancel)=>await socket.SendAsync(JsonSerializer.SerializeToUtf8Bytes(value),WebSocketMessageType.Text,true,cancel);
    private static async Task<JsonDocument> Receive(WebSocket socket,CancellationToken cancel)
    {
        using var stream=new MemoryStream();var bytes=new byte[8192];ValueWebSocketReceiveResult part;
        do{part=await socket.ReceiveAsync(bytes.AsMemory(),cancel);if(part.MessageType!=WebSocketMessageType.Text)throw new IOException("连接关闭");stream.Write(bytes,0,part.Count);if(stream.Length>131072)throw new IOException("消息超限");}while(!part.EndOfMessage);
        return JsonDocument.Parse(stream.ToArray());
    }
    private sealed class FakeHost:IHostMediaServices
    {
        public HostMediaCapabilities GetCapabilities()=>new(){ListenAddress="0.0.0.0",Input=true};public bool Authenticate(string authorization)=>authorization=="Bearer "+Token;public IHostMediaSession OpenSession()=>new FakeSession();
    }
    private sealed class FakeSession:IHostMediaSession
    {
        public HostAudioFormat StartAudio()=>new();public byte[]? ReadAudio(int timeoutMilliseconds)=>null;public void StopAudio(){}public void SendInput(HostInputCommand command){}public void ReleaseInput(){}public void Close(){}
    }
}
