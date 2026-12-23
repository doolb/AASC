using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using Aasc.Streamer.Plugin.RemoteGamepad;
using Aasc.Streamer.Plugin.Sdk;

internal static partial class OriginalGatewayInterop
{
    // 外部只透传 TLS 和已经协商的 UDP 数据。固定的原厂端口和插件控制端全部留在一次性网络空间内。
    internal static async Task RunPhoneHost(string worker,string dir)
    {
        if(Environment.ProcessId<=1||Environment.GetEnvironmentVariable("AASC_PHONE_LAB")!="isolated"||
            !System.Net.NetworkInformation.NetworkInterface.GetAllNetworkInterfaces().Any(n=>n.Name=="vdphone"))
            throw new InvalidOperationException("必须使用专用的真机隔离脚本");
        const string address="192.168.1.39";
        int[] ports=File.ReadAllText(Path.Combine(dir,"ports")).Split(' ').Select(int.Parse).ToArray();
        if(ports.Length!=3||ports.Any(port=>port<1024||port>65535)||ports.Distinct().Count()!=3)throw new InvalidDataException();
        using var deadline=new CancellationTokenSource(TimeSpan.FromSeconds(145));
        var cancel=deadline.Token;
        string Pin(string name){
            using var cert=X509CertificateLoader.LoadCertificateFromFile(Path.Combine(dir,name+".crt"));
            return Convert.ToHexString(SHA256.HashData(cert.RawData)).ToLowerInvariant();
        }
        string data=Path.Combine(dir,"plugin");
        Directory.CreateDirectory(data);
        void Config(string file,object value)=>File.WriteAllText(Path.Combine(data,file+".json"),JsonSerializer.Serialize(value));
        Config("remote-gamepad",new{port=38960,browserMediaPath=worker});
        Config("remote-options",new{mediaUdpPort=ports[2]});
        Config("original-gateway",new{
            enabled=true,listenAddress=address,port=ports[0],certificatePath=Path.Combine(dir,"server.pfx"),
            certificatePasswordFile=Path.Combine(dir,"password"),controllerFingerprints=Pin("allowed"),pluginTokenFile=Path.Combine(dir,"token"),
            allowedOrigin=Origin,relayGrantPublicKeyFile=Path.Combine(dir,"grant.pub"),hostDeviceId=Pin("host")
        });
        string mode=File.Exists(Path.Combine(dir,"turn-mode"))?File.ReadAllText(Path.Combine(dir,"turn-mode")):"";
        int rounds=mode switch{"udp"=>3,"tcp"=>1,_=>2};
        Config("original-relay",new{
            enabled=true,allowTurn=mode!="",relayUrl=$"wss://{address}:{ports[1]}/rendezvous/host",relayFingerprint=Pin("server"),
            certificatePath=Path.Combine(dir,"host.pfx"),certificatePasswordFile=Path.Combine(dir,"password")
        });
        using var udp=new UdpClient(new IPEndPoint(IPAddress.Loopback,38850));
        var plugin=new RemoteGamepadPlugin();
        plugin.Start(new PluginContext{Id="remote-gamepad",DataDirectory=data,HostMedia=new FakeHost()});
        try{
            while(true){
                using var status=new ClientWebSocket();status.Options.Proxy=null;
                await status.ConnectAsync(new Uri("ws://127.0.0.1:38960/session"),cancel);
                await Send(status,new{type="session.authenticate",protocol=2,token=Token},cancel);
                using var hello=await Receive(status,cancel);
                status.Abort();
                if(hello.RootElement.TryGetProperty("originalRelayConnected",out var state)&&state.GetBoolean()&&
                    hello.RootElement.GetProperty("originalGatewayRunning").GetBoolean())break;
                await Task.Delay(250,cancel);
            }
            File.WriteAllText(Path.Combine(dir,"ready"),"ok");
            for(int round=1;round<=rounds;round++){
                foreach(int size in new[]{97,211}){
                    var packet=await udp.ReceiveAsync(cancel);
                    if(packet.Buffer.Length!=size||!IPAddress.IsLoopback(packet.RemoteEndPoint.Address))throw new InvalidDataException();
                    await udp.SendAsync(packet.Buffer,packet.RemoteEndPoint,cancel);
                }
                // 仅在收到 hello 后开启服务，四路分别检查字节总数、EOF 和半关闭。
                await Task.WhenAll(Channels.Values.Select(async port=>{
                    using var server=new TcpListener(IPAddress.Loopback,port);
                    server.Start(1);
                    using var tcp=await server.AcceptTcpClientAsync(cancel);
                    var stream=tcp.GetStream();
                    byte[] bytes=new byte[32769];
                    await stream.ReadExactlyAsync(bytes,cancel);
                    if(await stream.ReadAsync(new byte[1],cancel)!=0)throw new InvalidDataException();
                    await stream.WriteAsync(bytes,cancel);
                    tcp.Client.Shutdown(SocketShutdown.Send);
                }));
                File.WriteAllText(Path.Combine(dir,"echo"+round),"ok");
            }
            while(!File.Exists(Path.Combine(dir,"complete")))await Task.Delay(100,cancel);
        }finally{plugin.Stop();}
    }
}
