using System.Buffers.Binary;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using System.Threading.Channels;
using Aasc.Streamer.Plugin.RemoteGamepad;
using SIPSorcery.Net;

namespace Aasc.Streamer.BrowserMedia;

/// <summary>
/// 宿主机侧 Phase 4B 端口转发引擎：在单一 WebRTC 会话内复用可靠有序 ForwardTcp 与不可靠无序 ForwardUdp，
/// 所有目标均经 ForwardTargetPolicy 强制核验；单流异常与背压严格隔离，绝不中断主音视频隧道。
/// </summary>
internal sealed class ForwardTunnelHost : IDisposable
{
    private const int MaxTcpStreams = 64, MaxTcpPayload = 16379, TcpQueueDepth = 128;
    private const int MaxUdpFlows = 128, MaxUdpPayload = 16000;
    private const long UdpIdleMs = 60_000;

    private const byte TcpOpenReq = 1, TcpOpenOk = 2, TcpOpenErr = 3, TcpData = 4, TcpFin = 5, TcpRst = 6;
    private const byte UdpDatagramC2H = 1, UdpDatagramH2C = 2, UdpFlowClose = 3;

    private readonly object gate = new();
    private readonly CancellationTokenSource stop;
    private readonly Func<IPAddress, int, bool, IPAddress?>? restrict;
    private readonly SemaphoreSlim tcpSendGate = new(1, 1);
    private readonly SemaphoreSlim udpSendGate = new(1, 1);
    private readonly Dictionary<uint, Flow> tcpStreams = new();
    private readonly Dictionary<uint, Flow> udpFlows = new();
    private readonly Channel<(uint Id, string Code)> rejections = Channel.CreateBounded<(uint, string)>(128);
    private RTCDataChannel? tcpChannel, udpChannel;
    private Task? errors, reaper, shutdown;

    internal ForwardTunnelHost(CancellationToken parentToken, Func<IPAddress, int, bool, IPAddress?>? restrict = null)
    {
        stop = CancellationTokenSource.CreateLinkedTokenSource(parentToken);
        this.restrict = restrict;
    }

    internal void AttachTcp(RTCDataChannel channel)
    {
        lock (gate)
        {
            if (shutdown != null) return;
            tcpChannel = channel;
            errors = SendRejectionsAsync();
            channel.onmessage += (_, protocol, data) =>
            {
                if (protocol == DataChannelPayloadProtocols.WebRTC_Binary) ReceiveTcp(data);
            };
            channel.onclose += () => CloseAll(tcpStreams);
        }
    }

    internal void AttachUdp(RTCDataChannel channel)
    {
        lock (gate)
        {
            if (shutdown != null) return;
            udpChannel = channel;
            reaper = ReapIdleUdpFlowsAsync();
            channel.onmessage += (_, protocol, data) =>
            {
                if (protocol == DataChannelPayloadProtocols.WebRTC_Binary) ReceiveUdp(data);
            };
            channel.onclose += () => CloseAll(udpFlows);
        }
    }

    // 先通过共享策略，再允许具体宿主进一步收窄或确定链路本地接口，不能改写 IP。
    private IPEndPoint? Target(string host, int port, bool udp)
    {
        if (!ForwardTargetPolicy.IsAllowed(host, port, udp, out IPAddress? ip) || ip == null) return null;
        IPAddress? result = restrict == null ? ip : restrict(ip, port, udp);
        if (result == null || !ip.GetAddressBytes().AsSpan().SequenceEqual(result.GetAddressBytes())) return null;
        return new IPEndPoint(result, port);
    }

    private void ReceiveTcp(byte[] data)
    {
        if (stop.IsCancellationRequested || data.Length < 5) return;
        uint id = BinaryPrimitives.ReadUInt32LittleEndian(data.AsSpan(1));
        if (data[0] == TcpOpenReq)
        {
            if (data.Length > 5 + MaxTcpPayload)
            {
                rejections.Writer.TryWrite((id, "invalid_target"));
                return;
            }
            string? error;
            try
            {
                using JsonDocument doc = JsonDocument.Parse(data.AsMemory(5), new JsonDocumentOptions { AllowDuplicateProperties = false });
                JsonElement root = doc.RootElement;
                IPEndPoint? target = Target(root.GetProperty("host").GetString() ?? "", root.GetProperty("port").GetInt32(), false);
                error = target == null ? "target_rejected" : ReserveTcp(id, target);
            }
            catch (Exception) { error = "invalid_target"; }
            // 只保留有限个待发拒绝，不能为每个无效请求生成独立的等待任务。
            if (error != null) rejections.Writer.TryWrite((id, error));
            return;
        }

        lock (gate)
        {
            if (!tcpStreams.TryGetValue(id, out Flow? stream)) return;
            switch (data[0])
            {
                // 空帧和超长 DATA 都走下方单流复位，可靠字节流不能丢掉其中一段后继续写入。
                case TcpData when data.Length is > 5 and <= 5 + MaxTcpPayload:
                    if (!stream.Queue.Writer.TryWrite(data.AsSpan(5).ToArray())) stream.Abort(reset: true);
                    break;
                case TcpFin when data.Length == 5:
                    stream.Queue.Writer.TryComplete();
                    break;
                case TcpRst when data.Length == 5:
                    stream.Abort();
                    break;
                default:
                    stream.Abort(reset: true);
                    break;
            }
        }
    }

    private string? ReserveTcp(uint id, IPEndPoint target)
    {
        lock (gate)
        {
            if (stop.IsCancellationRequested) return null;
            if (tcpStreams.ContainsKey(id)) return "duplicate_stream";
            if (tcpStreams.Count >= MaxTcpStreams) return "limit_reached";
            // 连接中的流也占用名额。RST 可以在 ConnectAsync 完成前找到并取消它。
            Flow flow = new(id, target, TcpQueueDepth, stop.Token);
            tcpStreams.Add(id, flow);
            flow.Work = Task.Run(() => RunTcpAsync(flow));
            return null;
        }
    }

    private async Task RunTcpAsync(Flow flow)
    {
        bool opened = false;
        try
        {
            flow.Token.ThrowIfCancellationRequested();
            using TcpClient client = new(flow.Target.AddressFamily) { NoDelay = true };
            using (CancellationTokenSource timeout = CancellationTokenSource.CreateLinkedTokenSource(flow.Token))
            {
                timeout.CancelAfter(TimeSpan.FromSeconds(8));
                await client.ConnectAsync(flow.Target, timeout.Token);
            }
            await SendTcpAsync(TcpOpenOk, flow.Id, default, flow.Token);
            opened = true;
            using NetworkStream stream = client.GetStream();
            async Task ReadAsync()
            {
                byte[] buffer = new byte[MaxTcpPayload];
                while (true)
                {
                    int n = await stream.ReadAsync(buffer, flow.Token);
                    await SendTcpAsync(n == 0 ? TcpFin : TcpData, flow.Id, buffer.AsMemory(0, n), flow.Token);
                    if (n == 0) return;
                }
            }
            async Task WriteAsync()
            {
                await foreach (byte[] chunk in flow.Queue.Reader.ReadAllAsync(flow.Token))
                    await stream.WriteAsync(chunk, flow.Token);
                // FIN 只半关闭写端。目标可能等收到 EOF 后才返回响应。
                client.Client.Shutdown(SocketShutdown.Send);
            }
            await Task.WhenAll(flow.PumpAsync(ReadAsync, true), flow.PumpAsync(WriteAsync, true));
        }
        catch (Exception) when (flow.Token.IsCancellationRequested) { }
        catch (Exception) { flow.Abort(reset: true); }
        finally
        {
            if (flow.Reset && !stop.IsCancellationRequested)
            {
                try
                {
                    await SendTcpAsync(opened ? TcpRst : TcpOpenErr, flow.Id,
                        opened ? default : "connect_failed"u8.ToArray(), stop.Token);
                }
                catch (Exception) { /* 通道已不可写，该流仍必须归还名额。 */ }
            }
            Release(tcpStreams, flow);
        }
    }

    private async Task SendRejectionsAsync()
    {
        try
        {
            await foreach ((uint id, string code) in rejections.Reader.ReadAllAsync(stop.Token))
            {
                try { await SendTcpAsync(TcpOpenErr, id, Encoding.UTF8.GetBytes(code), stop.Token); }
                catch (Exception) when (!stop.IsCancellationRequested) { }
            }
        }
        catch (Exception) when (stop.IsCancellationRequested) { }
    }

    private async Task SendTcpAsync(byte op, uint id, ReadOnlyMemory<byte> payload, CancellationToken cancel)
    {
        using CancellationTokenSource timeout = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        timeout.CancelAfter(TimeSpan.FromSeconds(15));
        await tcpSendGate.WaitAsync(timeout.Token);
        try
        {
            RTCDataChannel channel = tcpChannel!;
            while (channel.bufferedAmount > 262144UL) await Task.Delay(1, timeout.Token);
            timeout.Token.ThrowIfCancellationRequested();
            if (channel.readyState != RTCDataChannelState.open) throw new IOException("forward_closed");
            SendFrame(channel, op, id, payload.Span);
        }
        finally { tcpSendGate.Release(); }
    }

    private void ReceiveUdp(byte[] data)
    {
        if (stop.IsCancellationRequested || data.Length is < 5 or > 16384) return;
        uint id = BinaryPrimitives.ReadUInt32LittleEndian(data.AsSpan(1));
        if (data[0] == UdpFlowClose && data.Length == 5)
        {
            lock (gate) { if (udpFlows.TryGetValue(id, out Flow? old)) old.Abort(); }
            return;
        }
        if (data[0] != UdpDatagramC2H || data.Length < 8) return;
        int size = data[5], offset = 8 + size;
        if (size is < 2 or > 64 || data.Length < offset || data.Length - offset > MaxUdpPayload) return;
        string host = Encoding.UTF8.GetString(data, 6, size);
        int port = BinaryPrimitives.ReadUInt16LittleEndian(data.AsSpan(6 + size));
        IPEndPoint? target;
        try { target = Target(host, port, true); }
        catch (Exception) { return; }
        if (target == null) return;
        lock (gate)
        {
            if (stop.IsCancellationRequested) return;
            if (!udpFlows.TryGetValue(id, out Flow? flow))
            {
                if (udpFlows.Count >= MaxUdpFlows) return;
                flow = new Flow(id, target, 8, stop.Token);
                udpFlows.Add(id, flow);
                flow.Work = Task.Run(() => RunUdpAsync(flow));
            }
            // 同一 flowId 不得改变回包目标。不为每个数据报创建独立任务。
            if (flow.Target.Equals(target) && flow.Queue.Writer.TryWrite(data.AsSpan(offset).ToArray())) flow.Touch();
        }
    }

    private async Task RunUdpAsync(Flow flow)
    {
        try
        {
            flow.Token.ThrowIfCancellationRequested();
            using UdpClient udp = new(flow.Target.AddressFamily) { EnableBroadcast = false };
            // 连接式 UDP 让内核只递交该目标的回包，用户态仍复核端点和长度。
            udp.Connect(flow.Target);
            async Task WriteAsync()
            {
                await foreach (byte[] packet in flow.Queue.Reader.ReadAllAsync(flow.Token))
                    await udp.SendAsync(packet.AsMemory(), flow.Token);
            }
            async Task ReadAsync()
            {
                while (!flow.Token.IsCancellationRequested)
                {
                    UdpReceiveResult result = await udp.ReceiveAsync(flow.Token);
                    if (!flow.Target.Equals(result.RemoteEndPoint) || result.Buffer.Length > MaxUdpPayload) continue;
                    await udpSendGate.WaitAsync(flow.Token);
                    try
                    {
                        RTCDataChannel channel = udpChannel!;
                        if (channel.readyState != RTCDataChannelState.open || channel.bufferedAmount > 524288UL) continue;
                        SendFrame(channel, UdpDatagramH2C, flow.Id, result.Buffer);
                        flow.Touch();
                    }
                    finally { udpSendGate.Release(); }
                }
            }
            await Task.WhenAll(flow.PumpAsync(WriteAsync, false), flow.PumpAsync(ReadAsync, false));
        }
        catch (Exception) { /* UDP 无 OPEN_ERR，目标不可用时只回收本流。 */ }
        finally { Release(udpFlows, flow); }
    }

    private static void SendFrame(RTCDataChannel channel, byte op, uint id, ReadOnlySpan<byte> payload)
    {
        byte[] frame = new byte[5 + payload.Length];
        frame[0] = op;
        BinaryPrimitives.WriteUInt32LittleEndian(frame.AsSpan(1), id);
        payload.CopyTo(frame.AsSpan(5));
        channel.send(frame, 0, frame.Length);
    }

    private async Task ReapIdleUdpFlowsAsync()
    {
        try
        {
            while (!stop.IsCancellationRequested)
            {
                await Task.Delay(10000, stop.Token);
                long now = Environment.TickCount64;
                lock (gate)
                {
                    foreach (Flow flow in udpFlows.Values.ToArray())
                        if (now - flow.LastActiveMs > UdpIdleMs) flow.Abort();
                }
            }
        }
        catch (OperationCanceledException) when (stop.IsCancellationRequested) { }
    }

    private void Release(Dictionary<uint, Flow> table, Flow flow)
    {
        // 仅该任务负责从表中移除自己。释放前 ID 一直被占用，旧任务不会删除同号新流。
        lock (gate) { table.Remove(flow.Id); }
        flow.Dispose();
    }

    private void CloseAll(Dictionary<uint, Flow> table)
    {
        lock (gate) { foreach (Flow flow in table.Values.ToArray()) flow.Abort(); }
    }

    internal Task StopAsync()
    {
        lock (gate)
        {
            if (shutdown != null) return shutdown;
            List<Task> tasks = tcpStreams.Values.Concat(udpFlows.Values).Select(flow => flow.Work).ToList();
            if (errors != null) tasks.Add(errors);
            if (reaper != null) tasks.Add(reaper);
            stop.Cancel();
            rejections.Writer.TryComplete();
            shutdown = FinishAsync(tasks);
            return shutdown;
        }
    }

    private async Task FinishAsync(List<Task> tasks)
    {
        try { await Task.WhenAll(tasks); }
        finally { tcpSendGate.Dispose(); udpSendGate.Dispose(); stop.Dispose(); }
    }

    public void Dispose() => _ = StopAsync();

    private sealed class Flow(uint id, IPEndPoint target, int depth, CancellationToken parent) : IDisposable
    {
        private readonly CancellationTokenSource cancel = CancellationTokenSource.CreateLinkedTokenSource(parent);
        private int reason;
        private long lastActive = Environment.TickCount64;
        internal readonly uint Id = id;
        internal readonly IPEndPoint Target = target;
        internal Task Work = Task.CompletedTask;
        internal readonly Channel<byte[]> Queue = Channel.CreateBounded<byte[]>(new BoundedChannelOptions(depth)
            { SingleReader = true, FullMode = BoundedChannelFullMode.Wait });
        internal long LastActiveMs => Volatile.Read(ref lastActive);
        internal void Touch() => Volatile.Write(ref lastActive, Environment.TickCount64);
        internal CancellationToken Token => cancel.Token;
        internal bool Reset => Volatile.Read(ref reason) == 2;
        internal void Abort(bool reset = false)
        {
            if (Interlocked.CompareExchange(ref reason, reset ? 2 : 1, 0) != 0) return;
            Queue.Writer.TryComplete();
            cancel.Cancel();
        }

        internal async Task PumpAsync(Func<Task> pump, bool reset)
        {
            try { await pump(); }
            catch (Exception) { Abort(reset); }
        }
        public void Dispose() => cancel.Dispose();
    }
}
