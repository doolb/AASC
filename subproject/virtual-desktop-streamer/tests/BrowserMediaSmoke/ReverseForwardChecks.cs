using System.Net;
using System.Net.Sockets;
using System.Text;
using Aasc.Streamer.BrowserMedia;
using VirtualDesktopClient.Shared;

/// <summary>
/// 端到端验证：双栈 OfficeTransport（pion/ice/v4 + QUIC）通用隧道 + 正向/反向 TCP 与 UDP 端口转发。
/// 使用真实 OfficeTransport 进程、真实系统 UDP/TCP 套接字与 ForwardTunnelHost ↔ PortForwardManager。
/// </summary>
internal static class ReverseForwardChecks
{
    internal static async Task RunAsync(Action<bool, string> check)
    {
        // 1. 规则校验：正向与反向端口/目标边界及旧规则默认方向兼容
        var fwdRule = PortForwardRule.Normalize(new PortForwardRule("", "web", "tcp", 18080, false, "127.0.0.1", 80));
        check(!fwdRule.IsReverse && fwdRule.Direction == "forward", "旧 8 参数 PortForwardRule 默认归类为 forward");

        var revTcpRuleSpec = PortForwardRule.Normalize(new PortForwardRule("", "dev", "tcp", 80, false, "127.0.0.1", 19090, true, "reverse"));
        check(revTcpRuleSpec.IsReverse && revTcpRuleSpec.Summary.Contains("反向 TCP") && revTcpRuleSpec.Summary.Contains("远端 127.0.0.1:19090 → 本地 127.0.0.1:80"),
            "反向 TCP 规则允许本地目标端口 80 且远端监听端口 19090");

        bool rejectedLowRevPort = false;
        try { PortForwardRule.Normalize(new PortForwardRule("", "", "tcp", 8080, false, "127.0.0.1", 80, true, "reverse")); }
        catch (ArgumentException) { rejectedLowRevPort = true; }
        check(rejectedLowRevPort, "反向规则拒绝远端监听端口 < 1024");

        bool rejectedPublicIp = false;
        try { PortForwardRule.Normalize(new PortForwardRule("", "", "udp", 5353, false, "8.8.8.8", 19053, true, "reverse")); }
        catch (ArgumentException) { rejectedPublicIp = true; }
        check(rejectedPublicIp, "反向规则拒绝公网目标 IP");

        // 2. 启动真实双栈 OfficeTransport（mode="tunnel"）客户端与宿主对端
        check(OfficePeer.Installed, "BrowserMediaSmoke 输出目录包含 OfficeTransport 可执行文件");
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        await using var clientPeer = new OfficePeer();
        await using var hostPeer = new OfficePeer();

        var gatherClient = clientPeer.StartTunnelGatherAsync(server: false, "", null, cts.Token);
        var gatherHost = hostPeer.StartTunnelGatherAsync(server: true, "", null, cts.Token);
        string clientCand = await gatherClient;
        string hostCand = await gatherHost;

        var doneClient = clientPeer.CompleteTunnelAsync(hostCand, null, cts.Token);
        var doneHost = hostPeer.CompleteTunnelAsync(clientCand, null, cts.Token);
        var clientPath = await doneClient;
        var hostPath = await doneHost;
        check(!clientPath.Relayed && !hostPath.Relayed, $"双栈 OfficeTransport 隧道直达建连成功（{clientPath.Label}）");

        var clientMux = new QuicTunnelMux(clientPeer, cts.Token, _ => { });
        var hostMux = new QuicTunnelMux(hostPeer, cts.Token, _ => { });

        using var forwardHost = new ForwardTunnelHost(cts.Token);
        using var forwardClient = new PortForwardManager(cts.Token);
        forwardHost.AttachTcp(hostMux.OpenChannel("ForwardTcp"));
        forwardHost.AttachUdp(hostMux.OpenChannel("ForwardUdp"));
        forwardClient.AttachTcp(clientMux.OpenChannel("ForwardTcp"));
        forwardClient.AttachUdp(clientMux.OpenChannel("ForwardUdp"));

        var hostRead = Task.Run(() => hostMux.RunReadLoopAsync(), cts.Token);
        var clientRead = Task.Run(() => clientMux.RunReadLoopAsync(), cts.Token);
        await forwardClient.WaitReadyAsync(cts.Token);

        // 准备本地 TCP Echo 与 UDP Echo 服务
        using var tcpEcho = new TcpListener(IPAddress.Loopback, 0);
        tcpEcho.Start();
        int tcpEchoPort = ((IPEndPoint)tcpEcho.LocalEndpoint).Port;
        var tcpEchoTask = Task.Run(async () =>
        {
            try
            {
                while (!cts.IsCancellationRequested)
                {
                    var sock = await tcpEcho.AcceptTcpClientAsync(cts.Token);
                    _ = Task.Run(async () =>
                    {
                        using (sock)
                        {
                            using var s = sock.GetStream();
                            byte[] buf = new byte[4096];
                            int n;
                            while ((n = await s.ReadAsync(buf, cts.Token)) > 0)
                                await s.WriteAsync(buf.AsMemory(0, n), cts.Token);
                        }
                    }, cts.Token);
                }
            }
            catch { }
        }, cts.Token);

        using var udpEcho = new UdpClient(new IPEndPoint(IPAddress.Loopback, 0));
        int udpEchoPort = ((IPEndPoint)udpEcho.Client.LocalEndPoint!).Port;
        var udpEchoTask = Task.Run(async () =>
        {
            try
            {
                while (!cts.IsCancellationRequested)
                {
                    var r = await udpEcho.ReceiveAsync(cts.Token);
                    byte[] resp = Encoding.UTF8.GetBytes("ECHO:" + Encoding.UTF8.GetString(r.Buffer));
                    await udpEcho.SendAsync(resp, r.RemoteEndPoint, cts.Token);
                }
            }
            catch { }
        }, cts.Token);

        int fwdTcpListen = FindFreeTcpPort();
        int fwdUdpListen = FindFreeUdpPort();
        int revTcpListen = FindFreeTcpPort();
        int revUdpListen = FindFreeUdpPort();

        var rFwdTcp = new PortForwardRule("ftcp", "fwd-tcp", "tcp", fwdTcpListen, false, "127.0.0.1", tcpEchoPort, true, "forward");
        var rFwdUdp = new PortForwardRule("fudp", "fwd-udp", "udp", fwdUdpListen, false, "127.0.0.1", udpEchoPort, true, "forward");
        var rRevTcp = new PortForwardRule("rtcp", "rev-tcp", "tcp", tcpEchoPort, false, "127.0.0.1", revTcpListen, true, "reverse");
        var rRevUdp = new PortForwardRule("rudp", "rev-udp", "udp", udpEchoPort, false, "127.0.0.1", revUdpListen, true, "reverse");

        forwardClient.ApplyRules([rFwdTcp, rFwdUdp, rRevTcp, rRevUdp]);
        await WaitRunningAsync(forwardClient, ["ftcp", "fudp", "rtcp", "rudp"], cts.Token);
        check(true, "正向与反向共 4 条 TCP/UDP 规则全部进入监听状态");

        // 3. 正向 TCP 往返
        check(await TcpRoundTripAsync(fwdTcpListen, "hello-forward-tcp", cts.Token) == "hello-forward-tcp",
            "双栈 QUIC 正向 TCP 端口转发收发一致");

        // 4. 正向 UDP 往返
        check(await UdpRoundTripAsync(fwdUdpListen, "hello-forward-udp", cts.Token) == "ECHO:hello-forward-udp",
            "双栈 QUIC 正向 UDP 端口转发收发一致");

        // 5. 反向 TCP 往返（连接宿主机监听端口 revTcpListen → 访问客户端本地 tcpEchoPort）
        check(await TcpRoundTripAsync(revTcpListen, "hello-reverse-tcp-12345", cts.Token) == "hello-reverse-tcp-12345",
            "双栈 QUIC 反向 TCP 端口转发（本地→远端）收发一致");
        var rtcpStat = forwardClient.GetStatus("rtcp");
        check(rtcpStat.TxBytes > 0 && rtcpStat.RxBytes > 0, "反向 TCP 规则收发字节统计准确");

        // 6. 反向 UDP 往返（发往宿主机监听端口 revUdpListen → 转发至客户端本地 udpEchoPort 并回包）
        check(await UdpRoundTripAsync(revUdpListen, "hello-reverse-udp-67890", cts.Token) == "ECHO:hello-reverse-udp-67890",
            "双栈 QUIC 反向 UDP 端口转发（本地→远端）收发一致");
        var rudpStat = forwardClient.GetStatus("rudp");
        check(rudpStat.TxBytes > 0 && rudpStat.RxBytes > 0, "反向 UDP 规则收发字节统计准确");

        // 7. 端口占用冲突报错检测
        var rRevDup = new PortForwardRule("rdup", "dup", "tcp", tcpEchoPort, false, "127.0.0.1", revTcpListen, true, "reverse");
        forwardClient.ApplyRules([rFwdTcp, rFwdUdp, rRevTcp, rRevUdp, rRevDup]);
        long dupDeadline = Environment.TickCount64 + 5000;
        while (string.IsNullOrEmpty(forwardClient.GetStatus("rdup").Error) && Environment.TickCount64 < dupDeadline)
            await Task.Delay(25, cts.Token);
        check(forwardClient.GetStatus("rdup").Error?.Contains("占用") == true, "反向监听端口冲突正确回报远端端口已被占用");

        // 8. 停用反向规则后远端监听端口立即释放
        forwardClient.ApplyRules([]);
        bool released = false;
        for (int i = 0; i < 40; i++)
        {
            try
            {
                using var probe = new TcpListener(IPAddress.Loopback, revTcpListen);
                probe.Start();
                probe.Stop();
                released = true;
                break;
            }
            catch (SocketException) { await Task.Delay(50, cts.Token); }
        }
        check(released, "停用反向规则后宿主端监听端口立即释放");

        cts.Cancel();
        clientMux.CloseAll();
        hostMux.CloseAll();
        await forwardHost.StopAsync();
        try { await Task.WhenAll(hostRead, clientRead, tcpEchoTask, udpEchoTask); } catch { }
    }

    private static async Task WaitRunningAsync(PortForwardManager manager, string[] ids, CancellationToken ct)
    {
        long deadline = Environment.TickCount64 + 8000;
        while (Environment.TickCount64 < deadline)
        {
            bool all = true;
            foreach (string id in ids)
            {
                var st = manager.GetStatus(id);
                if (!string.IsNullOrEmpty(st.Error)) throw new Exception($"规则 {id} 启动失败：{st.Error}");
                if (!st.Running) { all = false; break; }
            }
            if (all) return;
            await Task.Delay(25, ct);
        }
        throw new TimeoutException("等待转发规则启动超时");
    }

    private static async Task<string> TcpRoundTripAsync(int port, string message, CancellationToken ct)
    {
        using var client = new TcpClient { NoDelay = true };
        await client.ConnectAsync(IPAddress.Loopback, port, ct);
        using var stream = client.GetStream();
        byte[] payload = Encoding.UTF8.GetBytes(message);
        await stream.WriteAsync(payload, ct);
        client.Client.Shutdown(SocketShutdown.Send);
        using var ms = new MemoryStream();
        await stream.CopyToAsync(ms, ct);
        return Encoding.UTF8.GetString(ms.ToArray());
    }

    private static async Task<string> UdpRoundTripAsync(int port, string message, CancellationToken ct)
    {
        using var udp = new UdpClient(AddressFamily.InterNetwork);
        byte[] payload = Encoding.UTF8.GetBytes(message);
        await udp.SendAsync(payload, new IPEndPoint(IPAddress.Loopback, port), ct);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(5));
        var res = await udp.ReceiveAsync(timeout.Token);
        return Encoding.UTF8.GetString(res.Buffer);
    }

    private static int FindFreeTcpPort()
    {
        using var l = new TcpListener(IPAddress.Loopback, 0);
        l.Start();
        return ((IPEndPoint)l.LocalEndpoint).Port;
    }

    private static int FindFreeUdpPort()
    {
        using var u = new UdpClient(new IPEndPoint(IPAddress.Loopback, 0));
        return ((IPEndPoint)u.Client.LocalEndPoint!).Port;
    }
}
