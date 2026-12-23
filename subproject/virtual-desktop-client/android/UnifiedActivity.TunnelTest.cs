#if VD_TEST_PROFILE
using System.Buffers.Binary;
using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

public sealed partial class UnifiedActivity
{
    // 此分支只随专用验收包编译。临时目录和网关只能是本轮隔离实验机，不接受 Intent 指定的目标。
    private const string LabAddress="192.168.1.39";
    private async Task ProbeTunnelAsync(int port,string challenge,string mode)
    {
        using var limit=new CancellationTokenSource(TimeSpan.FromSeconds(86));
        var work=Task.Run(()=>RunTunnelLabAsync(port,challenge,mode,limit.Token));
        try{
            while(!work.IsCompleted){CheckIdle();await Task.WhenAny(work,Task.Delay(130));}
            await work;
        }finally{
            limit.Cancel();
            if(!work.IsCompleted)try{await work.WaitAsync(TimeSpan.FromSeconds(3));}catch(Exception){}
        }
    }

    private static async Task RunTunnelLabAsync(int port,string challenge,string mode,CancellationToken cancel)
    {
        // 内存内接收本轮证书，私有文件只有回环端口和一次性挑战。测试密码仅对应脚本临时生成的 PFX。
        var header=new byte[74];
        X509Certificate2 identity;
        using(var seed=new TcpClient()){
            await seed.ConnectAsync(IPAddress.Loopback,port,cancel);
            var connection=seed.GetStream();
            await connection.WriteAsync(Encoding.ASCII.GetBytes(challenge),cancel);
            await connection.ReadExactlyAsync(header,cancel);
            int length=BinaryPrimitives.ReadInt32LittleEndian(header.AsSpan(70));
            if(length is <128 or >65536)throw new InvalidDataException();
            var bytes=new byte[length];
            try{
                await connection.ReadExactlyAsync(bytes,cancel);
                Record("tunnel certificate");
                identity=X509CertificateLoader.LoadPkcs12(bytes,"temporary-password",X509KeyStorageFlags.EphemeralKeySet);
            }finally{CryptographicOperations.ZeroMemory(bytes);}
        }
        using var certificate=identity;
        if(!certificate.HasPrivateKey)throw new CryptographicException();
        int PortAt(int i){
            int value=BinaryPrimitives.ReadUInt16LittleEndian(header.AsSpan(i));
            return value>=1024?value:throw new InvalidDataException();
        }
        int gateway=PortAt(0),relay=PortAt(2),media=PortAt(4);
        string pin=Convert.ToHexString(header.AsSpan(6,32)),host=Convert.ToHexString(header.AsSpan(38,32));
        OriginalTunnelOptions Options(bool reverse){
            if(!TunnelSettings.TryAddress(reverse?"":LabAddress,reverse,out var ip,true))throw new InvalidOperationException();
            var settings=TunnelSettings.Parse(ip,reverse,"gateway.invalid",gateway.ToString(),pin,
                $"wss://{LabAddress}:{relay}/devices",pin,host,"");
            return new OriginalTunnelOptions(settings.Gateway,settings.GatewayPin,certificate,settings.Directory,settings.DirectoryPin,
                settings.HostId,settings.Stun,settings.Reverse){Progress=stage=>Record("tunnel stage "+stage)};
        }

        try{
            var invalid=Options(false) with{GatewayFingerprint=new string('0',64)};
            await using var unexpected=await OriginalTunnelClient.ConnectAsync(invalid,_=>{},cancel);
            throw new InvalidOperationException("错误指纹仍可建链");
        }catch(Exception error)when(!cancel.IsCancellationRequested&&error is AuthenticationException or WebSocketException){
            Record("tunnel rejected");
        }
        // 手动切换使用生产端的一次性重连对象。受限模式必须先尝试直达和 UDP 中转，再进入 TCP。
        string[] routes=mode switch{
            "turnudp"=>["reverse","relay","restored"],
            "turntcp"=>["fallback"],
            _=>["direct","reverse"]
        };
        OriginalTunnelOptions previous=Options(true);
        using var credentials=new LabIdentities();
        foreach(string route in routes){
            bool relayed=route is "relay" or "fallback";
            OriginalTunnelOptions current=route switch{
                "direct"=>Options(false),"reverse"=>Options(true),
                "fallback"=>Options(true) with{AllowTurn=true},
                _=>credentials.Next(previous,relayed)
            };
            previous=current;
            var progress=new System.Collections.Concurrent.ConcurrentQueue<string>();
            current=current with{Progress=stage=>{progress.Enqueue(stage);Record("tunnel stage "+stage);}};
            long started=Environment.TickCount64;
            Record("tunnel begin "+route);
            using var lifetime=CancellationTokenSource.CreateLinkedTokenSource(cancel);
            lifetime.CancelAfter(56000);
            try{
                await using(var tunnel=await OriginalTunnelClient.ConnectAsync(current,error=>{
                    Record("tunnel lost "+error.GetType().Name);
                    try{lifetime.Cancel();}catch(ObjectDisposedException){}
                },lifetime.Token)){
                    var remote=tunnel.SelectedRemote;
                    string expected=route switch{"relay"=>"TURN 中转 (UDP)","fallback"=>"TURN 中转 (TCP)",_=>"UDP 直达"};
                    if(tunnel.Relayed!=relayed||remote==null||!remote.Address.MapToIPv4().Equals(IPAddress.Parse(LabAddress))||
                        !tunnel.PathLabel.Contains(expected))throw new InvalidDataException();
                    if(relayed?(remote.Port is <50000 or >50100):remote.Port!=media)throw new InvalidDataException();
                    bool fallback=route=="fallback";
                    if(fallback!=progress.Any(s=>s.StartsWith("直达超时"))||
                        fallback!=progress.Any(s=>s.StartsWith("UDP 中转超时")))throw new InvalidDataException();
                    long connected=Environment.TickCount64-started;
                    await EchoTunnelAsync(tunnel,lifetime.Token);
                    Record($"tunnel {route} {connected} {Environment.TickCount64-started} 131076");
                }
            }catch(Exception error){
                // 仅留类型用于分辨 TLS、Socket 和运行时差异，不打印异常正文或原始信令。
                for(Exception? cause=error;cause!=null;cause=cause.InnerException)Record("tunnel cause "+cause.GetType().Name);
                throw;
            }
            await Task.Delay(1200,cancel);
        }
    }

    // 按真实会话的生命周期释放旧证书，不让内存中的测试私钥跨出本次活动。
    private sealed class LabIdentities : IDisposable
    {
        private X509Certificate2? current;
        internal OriginalTunnelOptions Next(OriginalTunnelOptions previous,bool relay)
        {
            using var transfer=new TunnelReconnect(previous,"test",relay);
            var value=transfer.Take();
            current?.Dispose();current=value.Certificate;
            return value;
        }
        public void Dispose()=>current?.Dispose();
    }

    private static async Task EchoTunnelAsync(OriginalTunnelClient tunnel,CancellationToken cancel)
    {
        using var sender=new UdpClient(new IPEndPoint(IPAddress.Loopback,0));
        var target=new IPEndPoint(IPAddress.Loopback,tunnel.DiscoveryPort);
        // 两个独立数据报模拟发现和 hello。收到第二个包后，隔离宿主才开始监听四个 TCP 端口。
        foreach(int size in new[]{97,211}){
            byte[] data=RandomNumberGenerator.GetBytes(size);
            await sender.SendAsync(data,target,cancel);
            var echo=await sender.ReceiveAsync(cancel);
            if(!echo.RemoteEndPoint.Equals(target)||!data.SequenceEqual(echo.Buffer))throw new InvalidDataException();
        }
        await Task.WhenAll(new[]{"Messaging","Input","Video","Audio"}.Select(async name=>{
            using var tcp=new TcpClient{NoDelay=true};
            await tcp.ConnectAsync(IPAddress.Loopback,tunnel.Port(name),cancel);
            var stream=tcp.GetStream();
            byte[] data=RandomNumberGenerator.GetBytes(32769),reply=new byte[data.Length];
            await stream.WriteAsync(data,cancel);
            tcp.Client.Shutdown(SocketShutdown.Send);
            await stream.ReadExactlyAsync(reply,cancel);
            if(!data.SequenceEqual(reply)||await stream.ReadAsync(new byte[1],cancel)!=0)throw new InvalidDataException();
        }));
    }
}
#endif
