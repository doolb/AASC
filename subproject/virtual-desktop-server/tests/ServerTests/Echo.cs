using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using VirtualDesktopClient.Shared;

namespace ServerTests;

internal static partial class Suite
{
    private static async Task EchoAsync(OriginalTunnelClient tunnel, CancellationToken parent)
    {
        using CancellationTokenSource budget = CancellationTokenSource.CreateLinkedTokenSource(parent);
        budget.CancelAfter(TimeSpan.FromSeconds(30));
        CancellationToken cancel = budget.Token;
        using TcpListener tcp = new(Loopback, 0);
        tcp.Start();
        using UdpClient udp = new(new IPEndPoint(Loopback, 0));
        int tcpPort = FreeTcpPort(), udpPort = FreeUdpPort();
        PortForwardManager manager = tunnel.PortForward ?? throw new InvalidOperationException("缺少转发通道");
        manager.ApplyRules([
            new("tcp", "TCP", "tcp", tcpPort, false, "127.0.0.1", ((IPEndPoint)tcp.LocalEndpoint).Port, true),
            new("udp", "UDP", "udp", udpPort, false, "127.0.0.1", ((IPEndPoint)udp.Client.LocalEndPoint!).Port, true)
        ]);
        await UntilAsync(() => manager.GetStatus("tcp").Running && manager.GetStatus("udp").Running, cancel);
        // 目标刻意等 FIN 后才写回，验证半关闭不会吞掉回包。
        async Task RespondAsync()
        {
            using TcpClient incoming = await tcp.AcceptTcpClientAsync(cancel);
            using MemoryStream request = new();
            await incoming.GetStream().CopyToAsync(request, cancel);
            Check(request.Length == 65536, "TCP 到达目标的长度");
            await incoming.GetStream().WriteAsync(request.ToArray(), cancel);
            incoming.Client.Shutdown(SocketShutdown.Send);
        }
        async Task RoundTripAsync()
        {
            using TcpClient client = new() { NoDelay = true };
            await client.ConnectAsync(Loopback, tcpPort, cancel);
            byte[] payload = RandomNumberGenerator.GetBytes(65536);
            NetworkStream stream = client.GetStream();
            await stream.WriteAsync(payload, cancel);
            client.Client.Shutdown(SocketShutdown.Send);
            using MemoryStream response = new();
            await stream.CopyToAsync(response, cancel);
            Check(response.ToArray().SequenceEqual(payload), "TCP 回包逐字节一致");
        }
        await Task.WhenAll(Enumerable.Range(0, 4).SelectMany(_ => new[] { RespondAsync(), RoundTripAsync() }));
        await UntilAsync(() => manager.GetStatus("tcp").ActiveFlows == 0, cancel);
        Check(manager.GetStatus("tcp") is { TxBytes: 262144, RxBytes: 262144 }, "TCP 流统计");
        using UdpClient sender = new(new IPEndPoint(Loopback, 0));
        IPEndPoint destination = new(Loopback, udpPort);
        foreach (int size in new[] { 0, 1, 64, 1024, 4096, 16000 })
        {
            byte[] payload = RandomNumberGenerator.GetBytes(size);
            await sender.SendAsync(payload, destination, cancel);
            UdpReceiveResult request = await udp.ReceiveAsync(cancel);
            Check(request.Buffer.SequenceEqual(payload), "UDP 到达目标的内容");
            await udp.SendAsync(request.Buffer, request.RemoteEndPoint, cancel);
            UdpReceiveResult response = await sender.ReceiveAsync(cancel);
            Check(response.Buffer.SequenceEqual(payload), "UDP 回包逐字节一致");
        }
        manager.StopAll();
        Console.WriteLine($"通过  P2/P3 {tunnel.IcePathCode} TCP 4 × 64 KiB 半关闭，UDP 0–16000 字节");
    }
}
