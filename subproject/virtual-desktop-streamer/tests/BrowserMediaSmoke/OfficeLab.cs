using System.Buffers.Binary;
using System.Diagnostics;
using System.Net;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using Aasc.Streamer.BrowserMedia;
using VirtualDesktopClient.Shared;
using static VirtualDesktopClient.Shared.OfficePeer;
using static VirtualDesktopClient.Shared.OfficeRecord;

internal static partial class OfficeLab
{
    private static readonly Uri DirectoryUri = new("wss://10.254.0.1:38970/devices");
    private const string LabStun = "stun:10.254.0.1:3478";
    private static void Assert(bool condition, string label)
    {
        if (!condition) throw new InvalidDataException(label);
    }
    internal static void Boundaries(Action<bool, string> check)
    {
        static byte[] Bytes(object value) => JsonSerializer.SerializeToUtf8Bytes(value);
        static bool Rejected(byte kind, byte[] data)
        {
            try { OfficeMessages.Check(new(kind, data)); return false; }
            catch (InvalidDataException) { return true; }
        }

        byte[] move = Bytes(new { type="input.send", kind="MouseMove", x=1, y=2 });
        byte[] key = Bytes(new { type="input.send", kind="KeyDown", code=30 });
        byte[] click = Bytes(new { type="input.send", kind="MouseDown", code=1 });
        check(OfficeClientSocket.SelectLane(move)==Motion && OfficeClientSocket.SelectLane(click)==PointerFence &&
            OfficeClientSocket.SelectLane(key)==Control && Rejected(Motion, key), "办公位置数据报与可靠按键隔离");
        check(Rejected(Control, Bytes(new { type="session.authenticate" })) && Rejected(Control, Bytes(new { type="video.start" })) &&
            Rejected(Control, Bytes(new { type="rtc.original.offer" })) &&
            Rejected(Control, Bytes(new { type="config.set", scope="host.auth" })), "办公网关拒绝切换媒体、管理和重复认证");
        check(!Rejected(Control, Bytes(new { type="display.resolution.status", id="r1" })) &&
            !Rejected(Control, Bytes(new { type="display.resolution.match", id="r2", width=1920, height=1080 })) &&
            !Rejected(Control, Bytes(new { type="display.resolution.restore", id="r3" })) &&
            !Rejected(Control, Bytes(new { type="window.crop", id="w1" })) &&
            !Rejected(Control, Bytes(new { type="window.resize", id="w2", target="t1", width=800, height=600 })),
            "办公网关放行远程分辨率匹配与单窗口裁剪/缩放命令");
        byte[] files = Bytes(new { type="file.list" });
        check(OfficeClientSocket.SelectLane(files)==BulkText && Rejected(Control, files) &&
            Rejected(BulkBinary, [5,1]) && !Rejected(BulkBinary,[4,1]), "批量数据保持可靠且不可伪装画面");
        using var enc = new OpusAudio(96000);
        using var dec = new OfficeAudioDecoder();
        var packets = new List<byte[]>();
        enc.Feed(new byte[3840], packets.Add);
        byte[] packet = [0,0,0,1,..packets.Single()];
        check(dec.Decode(packet).Length == 3841 && dec.Decode(packet).Length == 0, "办公声音忽略重复数据报");
        packet[3] = 3;
        check(dec.Decode(packet).Length == 7681, "单个声音包丢失时补偿 20 毫秒");
        packet[3] = 250;
        check(dec.Decode(packet).Length == 3841, "长停顿清空解码历史，避免声音积压");
    }

    // 只接受仓库双 NAT 实验脚本的独立网络和临时证书，绝不向生产目录发送改权消息。
    internal static async Task RunAsync(string[] args)
    {
        string dir = args[2];
        string FileAt(string name) => Path.Combine(dir, name);
        string mode = File.ReadAllText(FileAt("office-mode"));
        bool host = args[0] == "--nat-host";
        string address = host ? "10.1.0.2" : "10.2.0.2";
        Assert(OperatingSystem.IsLinux() && Path.IsPathFullyQualified(dir) &&
            Path.GetFileName(dir).StartsWith("aasc-office-lab-", StringComparison.Ordinal) &&
            System.Net.NetworkInformation.NetworkInterface.GetAllNetworkInterfaces().Any(n =>
                n.GetIPProperties().UnicastAddresses.Any(a => a.Address.ToString() == address)), "需要隔离双 NAT 实验网络");
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(89));
        CancellationToken cancel = timeout.Token;
        string password = File.ReadAllText(FileAt("password"));
        X509Certificate2 Cert(string name) => X509CertificateLoader.LoadPkcs12FromFile(FileAt(name + ".pfx"), password,
            X509KeyStorageFlags.EphemeralKeySet);
        string Pin(string name)
        {
            using var cert = X509Certificate2.CreateFromPemFile(FileAt(name+".crt"), FileAt(name+".key"));
            return cert.GetCertHashString(HashAlgorithmName.SHA256).ToLowerInvariant();
        }
        string hostId = Pin("host"), pin = Pin("server"), controller = Pin("allowed");
        if (host)
        {
            using var identity = Cert("host");
            var source = new Uri("wss://10.254.0.1:38970/rendezvous/host");
            string config = FileAt("watch.json");
            await File.WriteAllTextAsync(config, JsonSerializer.Serialize(new { enabled=true, relayUrl=source.AbsoluteUri,
                allowTurn=mode is "udp" or "tcp", relayFingerprint=pin, certificatePath=FileAt("host.pfx"),
                certificatePasswordFile=FileAt("password"), stunServer=LabStun }), cancel);
            using var fixture = new HttpListener();
            fixture.Prefixes.Add("http://127.0.0.1:39960/");
            fixture.Start();
            var listening = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var ready = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            Task gateway = OriginalTlsGateway.Run(["--original-gateway","127.0.0.1","39961","39960",FileAt("server.pfx"),
                FileAt("password"),"relay",FileAt("token"),"-", FileAt("grant.pub"),hostId,config],
                cancel, () => listening.TrySetResult(), e => Console.WriteLine("gateway: " + e.GetType().Name));
            await listening.Task.WaitAsync(TimeSpan.FromSeconds(5),cancel);
            Task reverse = OriginalReverseAgent.RunAsync(source,pin,identity,IPAddress.Loopback,39961,"gateway.invalid",pin,
                enabled=>{if(enabled)ready.TrySetResult();},cancel);
            Task server = Task.Run(async () => {
                while (!cancel.IsCancellationRequested)
                {
                    HttpListenerContext request = await fixture.GetContextAsync().WaitAsync(cancel);
                    _ = PluginFixtureAsync(request, dir, controller, hostId, cancel);
                }
            },cancel);
            await ready.Task.WaitAsync(TimeSpan.FromSeconds(12),cancel);
            await File.WriteAllTextAsync(FileAt("ready"),"1",cancel);
            while(!File.Exists(FileAt("finished")))await Task.Delay(80,cancel);
            timeout.Cancel();
            fixture.Close();
            try { await Task.WhenAll(server,reverse,gateway).WaitAsync(TimeSpan.FromSeconds(5)); }
            catch(Exception e) when(e is OperationCanceledException or HttpListenerException or ObjectDisposedException) { }
            return;
        }
        using var cert = Cert("allowed");
        var options = new PublicOfficeOptions(new Uri("wss://gateway.invalid:39961/original"), pin, cert,
            DirectoryUri, pin, hostId, LabStun, mode is "udp" or "tcp", "lab");
        if (mode == "blocked")
        {
            try { using var bad = await PublicOfficeConnection.OpenAsync(options,Console.WriteLine,cancel); throw new Exception("仅直达错误地回退"); }
            catch (OfficeIceException) { Console.WriteLine("仅直达受阻，未申请中转"); }
            await File.WriteAllTextAsync(FileAt("retry-ready"),"1",cancel);
        }
        else
        {
            using var manager = Cert("manager");
            using var admin = RelayDirectoryClient.CreateSocket(DirectoryUri, "/devices",pin,manager);
            await admin.ConnectAsync(DirectoryUri,cancel);
            async Task Permit(string[] scopes)
            {
                await SignalAsync(admin, new {type="device.permission.set",id=Guid.NewGuid().ToString("N"),controller,
                    host=hostId,allowed=true,access="original.control",scopes}, cancel);
                await ExpectAsync(admin,"device.result",cancel);
            }
            if(mode=="direct")
            {
                try
                {
                    using var wrong = await PublicOfficeConnection.OpenAsync(options with {GatewayFingerprint=new string('a',64),
                        AllowTurn=true},Console.WriteLine,cancel);
                    throw new Exception("证书不符应当拒绝");
                }
                catch (WebSocketException) { Console.WriteLine("网关指纹不符已拒绝"); }
                await Permit(["input"]);
                try
                {
                    using var denied = await PublicOfficeConnection.OpenAsync(options with {AllowTurn=true},Console.WriteLine,cancel);
                    throw new Exception("无媒体权限应当拒绝");
                }
                catch(UnauthorizedAccessException) { Console.WriteLine("无媒体权限已拒绝"); }
                await Permit(["media","input","clipboard","files.read"]);
            }
            await ExerciseAsync(options, true, mode, () => Permit(["media"]), cancel);
            if(mode=="direct")
            {
                await Permit(["media","input","clipboard","files.read"]);
                await ExerciseAsync(options,true,mode,null,cancel);
            }
        }
        await File.WriteAllTextAsync(FileAt("finished"),"1",cancel);
    }
}
