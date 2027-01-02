using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using VirtualDesktopClient.Native;
using VirtualDesktopClient.Shared;

// 验证 Android 轻量公网 ADB UDP 转发器（方案 B）：
// 1. AdbRelayTcpBridge 白名单严格限制 127.0.0.1:<adbPort>
// 2. NativeRoute.AdbRelay 线路校验、默认控制模式与 VideoRotation 旋转坐标逆映射
// 3. 真实 WebRTC ICE/UDP/DTLS + ForwardTcp 端到端回环字节流透传与越权目标拦截
internal static class AdbRelayChecks
{
    internal static async Task Test()
    {
        // 1. 白名单边界检查
        if (!AdbRelayTcpBridge.IsAllowedTarget("127.0.0.1", 5555, 5555))
            throw new Exception("应允许 127.0.0.1:5555");
        foreach (var (host, port) in new[]
        {
            ("127.0.0.1", 5556), ("192.168.1.6", 5555), ("10.0.0.1", 5555),
            ("::1", 5555), ("localhost", 5555), ("0.0.0.0", 5555), ("", 5555), ("127.0.0.1", 0)
        })
        {
            if (AdbRelayTcpBridge.IsAllowedTarget(host, port, 5555))
                throw new Exception($"不应放行越权目标 {host}:{port}");
        }

        // 2. 线路与默认控制模式检查
        var scrcpyRoutes = NativeChoices.Routes("scrcpy");
        if (!scrcpyRoutes.SequenceEqual([NativeRoute.Adb, NativeRoute.AdbRelay]))
            throw new Exception("Android 手机线路应精简为 ADB 直连与公网 UDP 转发");
        var sampleScreen = new NativeScreen("s1", "手机内屏", "phone", 1080, 2220, 0, true, ["view", "sdk"], "");
        if (NativeChoices.DefaultMode(sampleScreen, NativeRoute.AdbRelay) != "sdk")
            throw new Exception("公网 UDP 转发应默认选择首选控制模式");
        string fakeHostId = new string('a', 64);
        var validProfile = new NativeProfile
        {
            Protocol = "scrcpy", Route = NativeRoute.AdbRelay, Gateway = "phone-adb",
            GatewayPort = 5555, HostId = fakeHostId
        };
        validProfile.Validate(false);

        // 3. VideoRotation 旋转逆映射检查
        VideoRotation.InverseMap(0.25f, 0.75f, 90, out float rx, out float ry);
        if (Math.Abs(rx - 0.75f) > 1e-4 || Math.Abs(ry - 0.75f) > 1e-4)
            throw new Exception("90 度旋转逆映射异常");

        // 4. 真实 WebRTC ICE/UDP/DTLS + ForwardTcp 端到端回环透传与越权拒绝测试
        using var rsa = RSA.Create(2048);
        var req = new CertificateRequest("CN=127.0.0.1", rsa, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
        var san = new SubjectAlternativeNameBuilder();
        san.AddIpAddress(IPAddress.Loopback);
        req.CertificateExtensions.Add(san.Build());
        using var cert = req.CreateSelfSigned(DateTimeOffset.UtcNow.AddMinutes(-5), DateTimeOffset.UtcNow.AddDays(1));
        using var serverCert = X509CertificateLoader.LoadPkcs12(cert.Export(X509ContentType.Pfx, "p"), "p");
        string certPin = Convert.ToHexString(SHA256.HashData(serverCert.RawData)).ToLowerInvariant();

        // 模拟本机 ADB 回环服务（127.0.0.1:<mockAdbPort>）与一个未授权同机端口（127.0.0.1:<forbiddenPort>）
        using var mockAdb = new TcpListener(IPAddress.Loopback, 0);
        using var forbidden = new TcpListener(IPAddress.Loopback, 0);
        mockAdb.Start();
        forbidden.Start();
        int mockAdbPort = ((IPEndPoint)mockAdb.LocalEndpoint).Port;
        int forbiddenPort = ((IPEndPoint)forbidden.LocalEndpoint).Port;

        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(25));
        Task echoTask = Task.Run(async () =>
        {
            try
            {
                using var client = await mockAdb.AcceptTcpClientAsync(cts.Token);
                using var s = client.GetStream();
                byte[] buf = new byte[1024];
                int n = await s.ReadAsync(buf, cts.Token);
                if (n > 0) await s.WriteAsync(buf.AsMemory(0, n), cts.Token);
            }
            catch { }
        });

        using var wssListener = new TcpListener(IPAddress.Loopback, 0);
        wssListener.Start();
        int wssPort = ((IPEndPoint)wssListener.LocalEndpoint).Port;
        Task hostTask = Task.Run(async () =>
        {
            try
            {
                using var tcp = await wssListener.AcceptTcpClientAsync(cts.Token);
                using var ssl = new SslStream(tcp.GetStream(), false, (_, _, _, _) => true);
                await ssl.AuthenticateAsServerAsync(new SslServerAuthenticationOptions
                {
                    ServerCertificate = serverCert,
                    ClientCertificateRequired = true,
                    EnabledSslProtocols = SslProtocols.Tls12 | SslProtocols.Tls13,
                    CertificateRevocationCheckMode = X509RevocationMode.NoCheck
                }, cts.Token);
                if (!await AdbRelayHost.UpgradeServerWebSocketAsync(ssl, cts.Token)) return;
                using var ws = WebSocket.CreateFromStream(ssl, true, null, TimeSpan.FromSeconds(20));
                await AdbRelayHost.ServeSessionAsync(ws, certPin, verifier: null, relayDevicesUrl: null,
                    relayPin: "", stunUrl: "", hostCert: serverCert, adbPort: mockAdbPort, _ => { }, cts.Token);
            }
            catch { }
        });

        var options = new OriginalTunnelOptions(
            new Uri($"wss://127.0.0.1:{wssPort}/original"),
            certPin, serverCert, null, "", "", "", ReverseRelay: false)
        {
            EnableForward = true,
            ForwardOnly = true
        };
        await using var tunnel = await OriginalTunnelClient.ConnectAsync(options, _ => { }, cts.Token);
        var pf = tunnel.PortForward ?? throw new Exception("缺少 PortForwardManager");

        using var probe1 = new TcpListener(IPAddress.Loopback, 0);
        using var probe2 = new TcpListener(IPAddress.Loopback, 0);
        probe1.Start(); probe2.Start();
        int localOk = ((IPEndPoint)probe1.LocalEndpoint).Port;
        int localDenied = ((IPEndPoint)probe2.LocalEndpoint).Port;
        probe1.Stop(); probe2.Stop();

        pf.ApplyRules([
            new PortForwardRule("ok", "adb", "tcp", localOk, false, "127.0.0.1", mockAdbPort, true),
            new PortForwardRule("deny", "other", "tcp", localDenied, false, "127.0.0.1", forbiddenPort, true)
        ]);
        await AdbRelayClientBridge.WaitRuleRunningAsync(pf, "ok", cts.Token);
        await AdbRelayClientBridge.WaitRuleRunningAsync(pf, "deny", cts.Token);

        // 合法目标透传验证
        using (var c = new TcpClient())
        {
            await c.ConnectAsync(IPAddress.Loopback, localOk, cts.Token);
            byte[] msg = Encoding.UTF8.GetBytes("CNXN-ADB-UDP-RELAY-OK");
            await c.GetStream().WriteAsync(msg, cts.Token);
            byte[] reply = new byte[msg.Length];
            await c.GetStream().ReadExactlyAsync(reply, cts.Token);
            if (!reply.SequenceEqual(msg)) throw new Exception("公网 UDP 转发字节不一致");
        }

        // 越权端口拦截验证（应被 AdbRelayTcpBridge 立即关闭）
        using (var bad = new TcpClient())
        {
            await bad.ConnectAsync(IPAddress.Loopback, localDenied, cts.Token);
            byte[] probe = new byte[8];
            int r = await bad.GetStream().ReadAsync(probe, cts.Token);
            if (r != 0) throw new Exception("越权端口未被拒绝");
        }

        cts.Cancel();
        try { await Task.WhenAll(echoTask, hostTask); } catch { }
        Console.WriteLine("PASS AdbRelayChecks (whitelist + WebRTC UDP ForwardTcp loopback)");
    }
}
