using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using VirtualDesktop.Server.Config;
using VirtualDesktop.Server.Gateway;
using VirtualDesktopClient.Shared;

namespace ServerTests;

internal static partial class Suite
{
    /// <summary>保持真实 TCP 和 UDP 目标。撤权后在目标端观察 EOF 或重置，防止只测到 UI 状态变化。</summary>
    private sealed class LivePair : IDisposable
    {
        private readonly TcpListener listener = new(Loopback, 0);
        private readonly TcpClient sender = new() { NoDelay = true };
        private readonly UdpClient target = new(new IPEndPoint(Loopback, 0));
        private readonly UdpClient source = new(new IPEndPoint(Loopback, 0));
        private readonly byte[] payload = RandomNumberGenerator.GetBytes(16379);
        private readonly byte[] buffer = new byte[16379];
        private readonly IPEndPoint udp = new(Loopback, FreeUdpPort());
        private TcpClient receiver = null!;

        internal async Task OpenAsync(OriginalTunnelClient tunnel, CancellationToken cancel)
        {
            listener.Start();
            int tcpPort = FreeTcpPort();
            PortForwardManager manager = tunnel.PortForward!;
            manager.ApplyRules([
                new("live-tcp", "tcp", "tcp", tcpPort, false, "127.0.0.1", ((IPEndPoint)listener.LocalEndpoint).Port, true),
                new("live-udp", "udp", "udp", udp.Port, false, "127.0.0.1", ((IPEndPoint)target.Client.LocalEndPoint!).Port, true)
            ]);
            await UntilAsync(() => manager.GetStatus("live-tcp").Running && manager.GetStatus("live-udp").Running, cancel);
            await sender.ConnectAsync(Loopback, tcpPort, cancel);
            receiver = await listener.AcceptTcpClientAsync(cancel).AsTask().WaitAsync(TimeSpan.FromSeconds(12), cancel);
            receiver.NoDelay = true;
        }

        internal async Task PingAsync(CancellationToken cancel)
        {
            using CancellationTokenSource limit = CancellationTokenSource.CreateLinkedTokenSource(cancel);
            limit.CancelAfter(TimeSpan.FromSeconds(10));
            CancellationToken token = limit.Token;
            RandomNumberGenerator.Fill(payload.AsSpan(0, 16));
            await sender.GetStream().WriteAsync(payload, token);
            await receiver.GetStream().ReadExactlyAsync(buffer, token);
            await receiver.GetStream().WriteAsync(buffer, token);
            await sender.GetStream().ReadExactlyAsync(buffer, token);
            Check(payload.SequenceEqual(buffer), "长连接 TCP 回包");
            await source.SendAsync(payload.AsMemory(0, 1024), udp, token);
            UdpReceiveResult packet = await target.ReceiveAsync(token);
            await target.SendAsync(packet.Buffer, packet.RemoteEndPoint, token);
            UdpReceiveResult response = await source.ReceiveAsync(token);
            Check(response.Buffer.AsSpan().SequenceEqual(payload.AsSpan(0, 1024)), "长连接 UDP 回包");
        }

        internal async Task ClosedAsync(CancellationToken cancel)
        {
            try
            {
                int n = await receiver.GetStream().ReadAsync(buffer, cancel).AsTask().WaitAsync(TimeSpan.FromSeconds(6), cancel);
                Check(n == 0, "撤权后目标 TCP 仍收到数据");
            }
            catch (IOException) { /* 操作系统也可用连接重置表示强制回收。 */ }
        }

        public void Dispose()
        {
            receiver?.Dispose();
            sender.Dispose();
            listener.Dispose();
            target.Dispose();
            source.Dispose();
        }
    }

    private static async Task LoadAsync(string root, CancellationToken cancel)
    {
        using PrivateDirectory dir = new(Path.Combine(root, "load"), true);
        int port = FreeTcpPort();
        await Setup.ConfigureAsync(dir, new(["setup", "--lan-address", Lan.ToString(), "--lan-port", port.ToString(),
            "--max-sessions", "1", "--loopback-only", "true"]), cancel);
        using X509Certificate2 gateway = new Identities(dir).Gateway("gateway.local");
        using X509Certificate2 controller = new RelayAccountStore(Path.Combine(root, "load-controller")).EnsureCertificate().Certificate;
        string pin = Identities.Fingerprint(controller);
        OriginalTunnelOptions options = new(new UriBuilder("wss", Lan.ToString(), port, "/original").Uri,
            Identities.Fingerprint(gateway), controller, null, "", "", "") { ForwardOnly = true };
        ServerConfig config = ServerConfig.Load(dir);
        void Trust(params string[] pins) => (config with { Lan = config.Lan with { AllowedControllerPins = pins } }).Save(dir);
        using CancellationTokenSource running = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        Task service = ForwardGatewayHost.RunAsync(dir, running.Token);
        List<long> connects = [], closes = [];
        List<int> fds = [];
        long peak = 0, packets = 0;
        Stopwatch clock = Stopwatch.StartNew();
        int round = 0;
        string step = "启动";
        bool failed = false;
        try
        {
            const int rounds = 100;
            for (round = 1; round <= rounds; round++)
            {
                if (service.IsCompleted) await service;
                step = "信任与建连";
                Trust(pin);
                TaskCompletionSource failure = new(TaskCreationOptions.RunContinuationsAsynchronously);
                Stopwatch watch = Stopwatch.StartNew();
                await using (OriginalTunnelClient tunnel = await OriginalTunnelClient.ConnectAsync(options, _ => failure.TrySetResult(), cancel))
                {
                    connects.Add(watch.ElapsedMilliseconds);
                    using LivePair pair = new();
                    step = "启动转发";
                    await pair.OpenAsync(tunnel, cancel);
                    step = "双向收发";
                    do
                    {
                        await pair.PingAsync(cancel);
                        packets++;
                        await Task.Delay(250, cancel);
                    } while (clock.Elapsed < TimeSpan.FromSeconds(1800.0 * round / rounds));
                    watch.Restart();
                    step = "撤权后回收目标";
                    Trust();
                    await pair.ClosedAsync(cancel);
                    step = "通知控制端";
                    await failure.Task.WaitAsync(TimeSpan.FromSeconds(6), cancel);
                    closes.Add(watch.ElapsedMilliseconds);
                    step = "释放和采样";
                }
                await Task.Delay(200, cancel);
                fds.Add(Directory.EnumerateFileSystemEntries("/proc/self/fd").Count());
                long rss = Environment.WorkingSet / 1048576;
                peak = Math.Max(rss, peak);
                if (round == 1 || round % 10 == 0)
                    Console.WriteLine($"轮次 {round} 耗时 {clock.Elapsed.TotalSeconds:F1}s 进程 RSS {rss} MiB FD {fds[^1]} 往返 {packets}");
            }
            static long Percentile(List<long> data, int rank) => data.Order().ElementAt(rank - 1);
            Check(fds.TakeLast(10).Average() < fds.Take(10).Average() + 10, "文件描述符持续增长");
            double mib = packets * 2.0 * (16379 + 1024) / 1048576;
            Console.WriteLine($"通过  Q3 建连 p50/p95 {Percentile(connects, 50)}/{Percentile(connects, 95)} ms，" +
                $"撤权 p50/p95 {Percentile(closes, 50)}/{Percentile(closes, 95)} ms，限速双向 {mib:F2} MiB，" +
                $"平均 {mib * 1024 / clock.Elapsed.TotalSeconds:F1} KiB/s，采样 RSS 峰值 {peak} MiB，FD {fds.Min()}–{fds.Max()}");
        }
        catch (Exception)
        {
            failed = true;
            Console.Error.WriteLine($"长测第 {round} 轮，阶段 {step}，已运行 {clock.Elapsed.TotalSeconds:F1}s，往返 {packets}");
            throw;
        }
        finally
        {
            try { running.Cancel(); await service.WaitAsync(TimeSpan.FromSeconds(10)); }
            catch (Exception ex) when (failed) { Console.Error.WriteLine("长测清理另有异常  " + ex.GetType().Name); }
        }
    }
}
