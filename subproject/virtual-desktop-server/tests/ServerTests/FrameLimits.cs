using System.Buffers.Binary;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Text;
using System.Text.Json;
using System.Threading.Channels;
using SIPSorcery.Net;
using VirtualDesktopClient.Shared;

namespace ServerTests;

internal static partial class Suite
{
    private sealed class Wire
    {
        private readonly RTCDataChannel channel;
        private readonly Channel<byte[]> received = Channel.CreateBounded<byte[]>(256);

        internal Wire(PortForwardManager manager, string name)
        {
            // 只在自测进程直接使用已认证的标准通道。保留生产客户端的规则校验与封装。
            FieldInfo ready = typeof(PortForwardManager).GetField(name, BindingFlags.Instance | BindingFlags.NonPublic)
                ?? throw new MissingFieldException(name);
            channel = ((TaskCompletionSource<RTCDataChannel>)ready.GetValue(manager)!).Task.GetAwaiter().GetResult();
            channel.onmessage += (_, protocol, bytes) =>
            {
                if (protocol == DataChannelPayloadProtocols.WebRTC_Binary) received.Writer.TryWrite(bytes);
            };
        }

        internal bool HasReply => received.Reader.TryPeek(out _);
        internal bool CanSend => channel.bufferedAmount <= 262144UL;

        internal void Send(byte op, uint id, ReadOnlySpan<byte> body = default)
        {
            byte[] frame = new byte[body.Length + 5];
            frame[0] = op;
            BinaryPrimitives.WriteUInt32LittleEndian(frame.AsSpan(1), id);
            body.CopyTo(frame.AsSpan(5));
            channel.send(frame, 0, frame.Length);
        }

        internal async Task<(byte Op, uint Id, byte[] Data)> ReadAsync(CancellationToken cancel)
        {
            byte[] data = await received.Reader.ReadAsync(cancel).AsTask().WaitAsync(TimeSpan.FromSeconds(10), cancel);
            return (data[0], BinaryPrimitives.ReadUInt32LittleEndian(data.AsSpan(1)), data[5..]);
        }

        internal void Datagram(uint id, int port, int length = 1, byte value = 1)
        {
            ReadOnlySpan<byte> ip = "127.0.0.1"u8;
            byte[] payload = new byte[1 + ip.Length + 2 + length];
            payload[0] = (byte)ip.Length;
            ip.CopyTo(payload.AsSpan(1));
            BinaryPrimitives.WriteUInt16LittleEndian(payload.AsSpan(1 + ip.Length), (ushort)port);
            payload.AsSpan(ip.Length + 3).Fill(value);
            Send(1, id, payload);
        }
    }

    private static async Task SlowTargetAsync(Wire tcp, CancellationToken cancel)
    {
        // 在建连前缩小接收窗口。第一条连接持有到测试结束，始终不从中读取数据。
        // 第二条流提前打开，确保慢流积压时同一 Peer 中确实还有可用的业务流。
        using TcpListener target = new(Loopback, 0);
        target.Server.ReceiveBufferSize = 4096;
        target.Start(2);
        byte[] address = JsonSerializer.SerializeToUtf8Bytes(new { host = "127.0.0.1", port = ((IPEndPoint)target.LocalEndpoint).Port });
        async Task<TcpClient> OpenAsync(uint id)
        {
            tcp.Send(1, id, address);
            Check(await tcp.ReadAsync(cancel) is (2, var opened, []) && opened == id, "背压自测建流");
            return await target.AcceptTcpClientAsync(cancel).AsTask().WaitAsync(TimeSpan.FromSeconds(8), cancel);
        }
        const uint blockedId = 910, activeId = 911;
        using TcpClient blocked = await OpenAsync(blockedId);
        using TcpClient active = await OpenAsync(activeId);
        byte[] payload = new byte[16379];
        tcp.Send(4, blockedId, payload);
        await UntilAsync(() => blocked.Available > 0, cancel);
        // 与生产发送端相同，SCTP 排队超过 256 KiB 即暂停写入。上限防止失败时无界生成数据。
        int sent = 1;
        while (!tcp.HasReply && sent < 1024)
        {
            if (tcp.CanSend)
            {
                tcp.Send(4, blockedId, payload);
                sent++;
            }
            await Task.Delay(1, cancel);
        }
        Check(await tcp.ReadAsync(cancel) is (6, blockedId, []), "慢目标应单独收到复位");
        tcp.Send(4, activeId, [0x5a]);
        byte[] marker = new byte[1];
        NetworkStream stream = active.GetStream();
        await stream.ReadExactlyAsync(marker, cancel).AsTask().WaitAsync(TimeSpan.FromSeconds(8), cancel);
        Check(marker is [0x5a], "积压期间邻流请求");
        await stream.WriteAsync(marker, cancel);
        Check(await tcp.ReadAsync(cancel) is (4, activeId, [0x5a]), "慢目标复位后邻流应答");
        // 双向等待 FIN。若直接释放目标，目标 EOF 可能先于客户端 RST 到达，留下尚未消费的帧。
        tcp.Send(5, activeId);
        Check(await stream.ReadAsync(marker, cancel).AsTask().WaitAsync(TimeSpan.FromSeconds(8), cancel) == 0, "邻流半关闭");
        active.Client.Shutdown(SocketShutdown.Send);
        Check(await tcp.ReadAsync(cancel) is (5, activeId, []), "邻流 FIN");
        Console.WriteLine($"通过  P2 不读目标累计发送 {sent} 帧后观察到 RST，已建邻流仍可双向传输");
    }

    private static async Task LimitsAsync(OriginalTunnelClient tunnel, CancellationToken cancel)
    {
        Wire tcp = new(tunnel.PortForward!, "tcpReady");
        Wire udp = new(tunnel.PortForward!, "udpReady");
        await SlowTargetAsync(tcp, cancel);
        using TcpListener target = new(Loopback, 0);
        target.Start(80);
        int port = ((IPEndPoint)target.LocalEndpoint).Port;
        byte[] Target(string ip, int number) => JsonSerializer.SerializeToUtf8Bytes(new { host = ip, port = number });
        async Task RejectedAsync(uint id, byte[] body, string code)
        {
            tcp.Send(1, id, body);
            var error = await tcp.ReadAsync(cancel);
            Check(error.Op == 3 && error.Id == id && Encoding.UTF8.GetString(error.Data) == code,
                $"TCP 拒绝码 {code} 流 {id}，收到操作 {error.Op} 流 {error.Id}");
        }
        await RejectedAsync(900, [0xff], "invalid_target");
        await RejectedAsync(904, new byte[16380], "invalid_target");
        await RejectedAsync(901, Target("127.0.0.1", 0), "target_rejected");
        await RejectedAsync(902, Target("127.0.0.1", FreeTcpPort()), "connect_failed");
        // 只触及当前命名空间的私网和回环。公网及元数据目标在纯策略测试中覆盖。
        if (!IPAddress.IsLoopback(Lan)) await RejectedAsync(903, Target(Lan.ToString(), port), "target_rejected");
        byte[] valid = Target("127.0.0.1", port);
        for (uint i = 1; i <= 65; i++) tcp.Send(1, i, valid);
        HashSet<uint> opened = [];
        for (int i = 0; i < 65; i++)
        {
            var answer = await tcp.ReadAsync(cancel);
            if (answer.Op == 2) Check(opened.Add(answer.Id), "重复 TCP 流");
            else Check(answer.Op == 3 && Encoding.UTF8.GetString(answer.Data) == "limit_reached", "第 65 条 TCP 未受限");
        }
        Check(opened.Count == 64, "TCP 峰值");
        await RejectedAsync(opened.First(), valid, "duplicate_stream");
        // 保持其他目标连接打开，等待另一条流的实际数据，避免依赖 TCP 接受顺序或用定时等待猜测。
        uint bad = opened.First(), good = opened.Skip(1).First();
        List<TcpClient> sockets = [];
        try
        {
            for (int i = 0; i < 64; i++) sockets.Add(await target.AcceptTcpClientAsync(cancel));
            tcp.Send(4, bad, new byte[16380]);
            Check(await tcp.ReadAsync(cancel) is (6, var reset, []) && reset == bad, "超长 TCP DATA 复位");
            tcp.Send(4, good, new byte[16379]);
            tcp.Send(5, good);
            await UntilAsync(() => sockets.Any(item => item.Available > 0), cancel);
            TcpClient otherStream = sockets.Single(item => item.Available > 0);
            using MemoryStream bytes = new();
            await otherStream.GetStream().CopyToAsync(bytes, cancel).WaitAsync(TimeSpan.FromSeconds(8), cancel);
            Check(bytes.Length == 16379, "合法 TCP 邻流载荷");
        }
        finally { foreach (TcpClient socket in sockets) socket.Dispose(); }
        Check(!target.Pending(), "超过上限的 TCP 不得拨号");
        foreach (uint id in opened) tcp.Send(6, id);

        using UdpClient destination = new(new IPEndPoint(Loopback, 0));
        using UdpClient other = new(new IPEndPoint(Loopback, 0));
        int destPort = ((IPEndPoint)destination.Client.LocalEndPoint!).Port;
        int otherPort = ((IPEndPoint)other.Client.LocalEndPoint!).Port;
        async Task<UdpReceiveResult> ReceiveAsync() =>
            await destination.ReceiveAsync(cancel).AsTask().WaitAsync(TimeSpan.FromSeconds(6), cancel);
        IPEndPoint? first = null;
        for (uint id = 1; id <= 128; id++)
        {
            udp.Datagram(id, destPort);
            UdpReceiveResult packet = await ReceiveAsync();
            first ??= packet.RemoteEndPoint;
        }
        udp.Datagram(129, destPort, value: 2);
        udp.Datagram(1, otherPort);
        udp.Datagram(1, destPort, length: 16001);
        await other.SendAsync(new byte[] { 7 }, first!, cancel);
        await Task.Delay(300, cancel);
        udp.Datagram(1, destPort, value: 3);
        UdpReceiveResult next = await ReceiveAsync();
        Check(next.Buffer is [3] && next.RemoteEndPoint.Equals(first) && other.Available == 0, "UDP 不能换目标、超长或超额");
        await destination.SendAsync(new byte[] { 8 }, first!, cancel);
        var reply = await udp.ReadAsync(cancel);
        Check(reply is (2, 1, [8]), "UDP 回包来源");
        udp.Send(3, 2);
        await Task.Delay(300, cancel);
        udp.Datagram(129, destPort);
        await ReceiveAsync();
        // 手工创建的流没有客户端的自动 CLOSE，必须由宿主自己的空闲扫描器回收。
        Console.WriteLine("通过  Q1/P2/P3 TCP 64/65、UDP 128/129、同号目标、包长及错误来源，开始等待 60 秒空闲回收");
        await Task.Delay(TimeSpan.FromSeconds(72), cancel);
        udp.Datagram(130, destPort, value: 4);
        Check((await ReceiveAsync()).Buffer is [4], "UDP 空闲回收后可新增流");
        Console.WriteLine("通过  P3/Q2 丢失 CLOSE 后自主清理，空闲会话保持可用");
    }
}
