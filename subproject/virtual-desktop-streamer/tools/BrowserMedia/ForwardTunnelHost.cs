using System.Buffers.Binary;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using System.Threading.Channels;
using Aasc.Streamer.Plugin.RemoteGamepad;
using SIPSorcery.Net;
using VirtualDesktopClient.Shared;

namespace Aasc.Streamer.BrowserMedia;

/// <summary>
/// 宿主机侧双向端口转发引擎：支持正向（远端目标→控制端监听）与反向（控制端本地服务→宿主机监听）TCP/UDP 转发，
/// 底层通过 ITunnelChannel 同时兼容双栈 QUIC（OfficeTransport）与既有 SIPSorcery WebRTC DataChannel。
/// 所有监听与流异常严格隔离，绝不中断主音视频隧道。
/// </summary>
internal sealed class ForwardTunnelHost : IDisposable
{
    private const int MaxTcpStreams = 64, MaxTcpPayload = 16379, TcpQueueDepth = 128;
    private const int MaxUdpFlows = 128, MaxUdpPayload = 16000;
    private const int MaxRevListeners = 16, MaxRevTcpStreams = 64, MaxRevUdpFlows = 128;
    private const long UdpIdleMs = 60_000;

    // 正向转发操作码（保持原值 100% 兼容）
    private const byte TcpOpenReq = 1, TcpOpenOk = 2, TcpOpenErr = 3, TcpData = 4, TcpFin = 5, TcpRst = 6;
    private const byte UdpDatagramC2H = 1, UdpDatagramH2C = 2, UdpFlowClose = 3;

    // 反向转发操作码（控制端本地服务 → 宿主机监听）
    private const byte RevListenReq = 10, RevListenOk = 11, RevListenErr = 12, RevUnlisten = 13;
    private const byte RevTcpAccept = 14, RevTcpAcceptOk = 15, RevTcpAcceptErr = 16, RevTcpData = 17, RevTcpFin = 18, RevTcpRst = 19;
    private const byte RevUdpH2C = 10, RevUdpC2H = 11, RevUdpClose = 12;

    private readonly object gate = new();
    private readonly CancellationTokenSource stop;
    private readonly Func<IPAddress, int, bool, IPAddress?>? restrict;
    private readonly SemaphoreSlim tcpSendGate = new(1, 1);
    private readonly SemaphoreSlim udpSendGate = new(1, 1);
    private readonly Dictionary<uint, Flow> tcpStreams = new();
    private readonly Dictionary<uint, Flow> udpFlows = new();
    private readonly Dictionary<uint, RevListener> revListeners = new();
    private readonly Dictionary<uint, RevTcpFlow> revTcpStreams = new();
    private readonly Dictionary<uint, RevUdpFlow> revUdpFlows = new();
    private readonly Channel<(byte Op, uint Id, string Code)> responses = Channel.CreateBounded<(byte, uint, string)>(128);
    private ITunnelChannel? tcpChannel, udpChannel;
    private Task? responder, reaper, shutdown;
    private int nextRevStreamId, nextRevUdpFlowId;

    internal ForwardTunnelHost(CancellationToken parentToken, Func<IPAddress, int, bool, IPAddress?>? restrict = null)
    {
        stop = CancellationTokenSource.CreateLinkedTokenSource(parentToken);
        this.restrict = restrict;
    }

    internal void AttachTcp(RTCDataChannel channel) => AttachTcp(new SipsorceryTunnelChannel(channel));
    internal void AttachUdp(RTCDataChannel channel) => AttachUdp(new SipsorceryTunnelChannel(channel));

    internal void AttachTcp(ITunnelChannel channel)
    {
        lock (gate)
        {
            if (shutdown != null) return;
            tcpChannel = channel;
            responder = SendResponsesAsync();
            channel.MessageReceived += ReceiveTcp;
            channel.Closed += () =>
            {
                CloseAll(tcpStreams);
                CloseAllReverse();
            };
        }
    }

    internal void AttachUdp(ITunnelChannel channel)
    {
        lock (gate)
        {
            if (shutdown != null) return;
            udpChannel = channel;
            reaper = ReapIdleUdpFlowsAsync();
            channel.MessageReceived += ReceiveUdp;
            channel.Closed += () =>
            {
                CloseAll(udpFlows);
                CloseAllRevUdp();
            };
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
        byte op = data[0];
        uint id = BinaryPrimitives.ReadUInt32LittleEndian(data.AsSpan(1));
        switch (op)
        {
            case TcpOpenReq:
                HandleForwardTcpOpen(id, data);
                return;
            case RevListenReq:
                HandleRevListenReq(id, data);
                return;
            case RevUnlisten:
                if (data.Length == 5) StopRevListener(id);
                return;
            case RevTcpAcceptOk:
            case RevTcpAcceptErr:
            case RevTcpData:
            case RevTcpFin:
            case RevTcpRst:
                HandleRevTcpInbound(op, id, data);
                return;
        }

        lock (gate)
        {
            if (!tcpStreams.TryGetValue(id, out Flow? stream)) return;
            switch (op)
            {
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

    private void HandleForwardTcpOpen(uint id, byte[] data)
    {
        if (data.Length > 5 + MaxTcpPayload)
        {
            responses.Writer.TryWrite((TcpOpenErr, id, "invalid_target"));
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
        if (error != null) responses.Writer.TryWrite((TcpOpenErr, id, error));
    }

    private void HandleRevListenReq(uint listenId, byte[] data)
    {
        if (restrict != null)
        {
            responses.Writer.TryWrite((RevListenErr, listenId, "reverse_disabled"));
            return;
        }
        if (data.Length > 5 + 1024)
        {
            responses.Writer.TryWrite((RevListenErr, listenId, "invalid_request"));
            return;
        }
        string protocol;
        int port;
        bool bindAll;
        try
        {
            using JsonDocument doc = JsonDocument.Parse(data.AsMemory(5), new JsonDocumentOptions { AllowDuplicateProperties = false });
            JsonElement root = doc.RootElement;
            protocol = (root.GetProperty("protocol").GetString() ?? "").Trim().ToLowerInvariant();
            port = root.GetProperty("port").GetInt32();
            bindAll = root.TryGetProperty("bindAll", out var ba) && ba.ValueKind == JsonValueKind.True;
        }
        catch (Exception)
        {
            responses.Writer.TryWrite((RevListenErr, listenId, "invalid_request"));
            return;
        }
        if (protocol is not ("tcp" or "udp") || port is < 1024 or > 65535)
        {
            responses.Writer.TryWrite((RevListenErr, listenId, "invalid_port"));
            return;
        }

        IPAddress bindIp = bindAll ? IPAddress.Any : IPAddress.Loopback;
        RevListener listener;
        lock (gate)
        {
            if (stop.IsCancellationRequested) return;
            if (revListeners.ContainsKey(listenId))
            {
                responses.Writer.TryWrite((RevListenErr, listenId, "duplicate_listener"));
                return;
            }
            if (revListeners.Count >= MaxRevListeners)
            {
                responses.Writer.TryWrite((RevListenErr, listenId, "limit_reached"));
                return;
            }
            try
            {
                if (protocol == "tcp")
                {
                    var tcp = new TcpListener(bindIp, port);
                    tcp.Start(16);
                    listener = new RevListener(listenId, protocol, tcp, null, stop.Token);
                    listener.Work = Task.Run(() => RunRevTcpListenerAsync(listener));
                }
                else
                {
                    var udp = new UdpClient(new IPEndPoint(bindIp, port)) { EnableBroadcast = false };
                    listener = new RevListener(listenId, protocol, null, udp, stop.Token);
                    listener.Work = Task.Run(() => RunRevUdpListenerAsync(listener));
                }
            }
            catch (SocketException ex)
            {
                string code = ex.SocketErrorCode == SocketError.AddressAlreadyInUse ? "port_in_use" : "listen_failed";
                responses.Writer.TryWrite((RevListenErr, listenId, code));
                return;
            }
            catch (Exception)
            {
                responses.Writer.TryWrite((RevListenErr, listenId, "listen_failed"));
                return;
            }
            revListeners.Add(listenId, listener);
        }
        responses.Writer.TryWrite((RevListenOk, listenId, ""));
    }

    private void StopRevListener(uint listenId)
    {
        RevListener? listener;
        List<RevTcpFlow> tcpToAbort = [];
        List<RevUdpFlow> udpToAbort = [];
        lock (gate)
        {
            if (!revListeners.Remove(listenId, out listener)) return;
            foreach (var f in revTcpStreams.Values)
                if (f.ListenId == listenId) tcpToAbort.Add(f);
            foreach (var u in revUdpFlows.Values)
                if (u.ListenId == listenId) udpToAbort.Add(u);
            foreach (var u in udpToAbort) revUdpFlows.Remove(u.Id);
        }
        listener.Stop();
        foreach (var f in tcpToAbort) f.Abort(reset: true);
    }

    private async Task RunRevTcpListenerAsync(RevListener listener)
    {
        try
        {
            while (!listener.Token.IsCancellationRequested)
            {
                TcpClient client = await listener.Tcp!.AcceptTcpClientAsync(listener.Token);
                client.NoDelay = true;
                RevTcpFlow? flow = null;
                lock (gate)
                {
                    if (!listener.Token.IsCancellationRequested && revTcpStreams.Count < MaxRevTcpStreams)
                    {
                        uint streamId = unchecked((uint)Interlocked.Increment(ref nextRevStreamId));
                        if (streamId == 0) streamId = unchecked((uint)Interlocked.Increment(ref nextRevStreamId));
                        flow = new RevTcpFlow(streamId, listener.Id, client, TcpQueueDepth, listener.Token);
                        revTcpStreams.Add(streamId, flow);
                        flow.Work = Task.Run(() => RunRevTcpFlowAsync(flow));
                    }
                }
                if (flow == null) client.Dispose();
            }
        }
        catch (Exception) { }
        finally
        {
            lock (gate) { revListeners.Remove(listener.Id); }
            listener.Dispose();
        }
    }

    private async Task RunRevTcpFlowAsync(RevTcpFlow flow)
    {
        bool accepted = false;
        try
        {
            byte[] listenBuf = new byte[4];
            BinaryPrimitives.WriteUInt32LittleEndian(listenBuf, flow.ListenId);
            await SendTcpAsync(RevTcpAccept, flow.Id, listenBuf, flow.Token);
            string? err = await flow.Accepted.Task.WaitAsync(TimeSpan.FromSeconds(10), flow.Token);
            if (err != null) return;
            accepted = true;
            using NetworkStream stream = flow.Client.GetStream();
            async Task ReadAsync()
            {
                byte[] buffer = new byte[MaxTcpPayload];
                while (true)
                {
                    int n = await stream.ReadAsync(buffer, flow.Token);
                    await SendTcpAsync(n == 0 ? RevTcpFin : RevTcpData, flow.Id, buffer.AsMemory(0, n), flow.Token);
                    if (n == 0) return;
                }
            }
            async Task WriteAsync()
            {
                await foreach (byte[] chunk in flow.Queue.Reader.ReadAllAsync(flow.Token))
                    await stream.WriteAsync(chunk, flow.Token);
                flow.Client.Client.Shutdown(SocketShutdown.Send);
            }
            await Task.WhenAll(flow.PumpAsync(ReadAsync, true), flow.PumpAsync(WriteAsync, true));
        }
        catch (Exception) when (flow.Token.IsCancellationRequested) { }
        catch (Exception) { flow.Abort(reset: true); }
        finally
        {
            if (accepted && flow.Reset && !stop.IsCancellationRequested)
            {
                try { await SendTcpAsync(RevTcpRst, flow.Id, default, stop.Token); }
                catch (Exception) { }
            }
            lock (gate) { revTcpStreams.Remove(flow.Id); }
            flow.Dispose();
        }
    }

    private void HandleRevTcpInbound(byte op, uint streamId, byte[] data)
    {
        lock (gate)
        {
            if (!revTcpStreams.TryGetValue(streamId, out RevTcpFlow? flow)) return;
            switch (op)
            {
                case RevTcpAcceptOk when data.Length == 5:
                    flow.Accepted.TrySetResult(null);
                    break;
                case RevTcpAcceptErr:
                    flow.Accepted.TrySetResult(data.Length > 5 ? Encoding.UTF8.GetString(data, 5, data.Length - 5) : "rejected");
                    flow.Abort();
                    break;
                case RevTcpData when data.Length is > 5 and <= 5 + MaxTcpPayload:
                    if (!flow.Queue.Writer.TryWrite(data.AsSpan(5).ToArray())) flow.Abort(reset: true);
                    break;
                case RevTcpFin when data.Length == 5:
                    flow.Queue.Writer.TryComplete();
                    break;
                case RevTcpRst when data.Length == 5:
                    flow.Abort();
                    break;
                default:
                    flow.Abort(reset: true);
                    break;
            }
        }
    }

    private async Task RunRevUdpListenerAsync(RevListener listener)
    {
        try
        {
            while (!listener.Token.IsCancellationRequested)
            {
                UdpReceiveResult packet = await listener.Udp!.ReceiveAsync(listener.Token);
                if (packet.Buffer.Length > MaxUdpPayload) continue;
                string epKey = packet.RemoteEndPoint.ToString();
                uint flowId;
                lock (gate)
                {
                    if (listener.Token.IsCancellationRequested) break;
                    if (!listener.UdpEndpoints.TryGetValue(epKey, out flowId))
                    {
                        if (revUdpFlows.Count >= MaxRevUdpFlows) continue;
                        flowId = unchecked((uint)Interlocked.Increment(ref nextRevUdpFlowId));
                        if (flowId == 0) flowId = unchecked((uint)Interlocked.Increment(ref nextRevUdpFlowId));
                        var flow = new RevUdpFlow(flowId, listener.Id, listener, packet.RemoteEndPoint);
                        listener.UdpEndpoints[epKey] = flowId;
                        revUdpFlows[flowId] = flow;
                    }
                    else if (revUdpFlows.TryGetValue(flowId, out var existing))
                    {
                        existing.Touch();
                    }
                }
                await SendRevUdpH2CAsync(flowId, listener.Id, packet.Buffer, listener.Token);
            }
        }
        catch (Exception) { }
        finally
        {
            lock (gate)
            {
                revListeners.Remove(listener.Id);
                foreach (var kv in revUdpFlows.Where(x => x.Value.ListenId == listener.Id).ToArray())
                    revUdpFlows.Remove(kv.Key);
            }
            listener.Dispose();
        }
    }

    private async Task SendRevUdpH2CAsync(uint flowId, uint listenId, byte[] payload, CancellationToken cancel)
    {
        if (udpChannel == null) return;
        byte[] body = new byte[4 + payload.Length];
        BinaryPrimitives.WriteUInt32LittleEndian(body.AsSpan(0, 4), listenId);
        Buffer.BlockCopy(payload, 0, body, 4, payload.Length);
        await udpSendGate.WaitAsync(cancel);
        try
        {
            ITunnelChannel channel = udpChannel;
            if (!channel.IsOpen || channel.BufferedAmount > 524288UL) return;
            SendFrame(channel, RevUdpH2C, flowId, body);
        }
        finally { udpSendGate.Release(); }
    }

    private string? ReserveTcp(uint id, IPEndPoint target)
    {
        lock (gate)
        {
            if (stop.IsCancellationRequested) return null;
            if (tcpStreams.ContainsKey(id)) return "duplicate_stream";
            if (tcpStreams.Count >= MaxTcpStreams) return "limit_reached";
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
                catch (Exception) { }
            }
            Release(tcpStreams, flow);
        }
    }

    private async Task SendResponsesAsync()
    {
        try
        {
            await foreach ((byte op, uint id, string code) in responses.Reader.ReadAllAsync(stop.Token))
            {
                try
                {
                    byte[] payload = string.IsNullOrEmpty(code) ? [] : Encoding.UTF8.GetBytes(code);
                    await SendTcpAsync(op, id, payload, stop.Token);
                }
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
            ITunnelChannel channel = tcpChannel!;
            while (channel.BufferedAmount > 262144UL) await Task.Delay(1, timeout.Token);
            timeout.Token.ThrowIfCancellationRequested();
            if (!channel.IsOpen) throw new IOException("forward_closed");
            SendFrame(channel, op, id, payload.Span);
        }
        finally { tcpSendGate.Release(); }
    }

    private void ReceiveUdp(byte[] data)
    {
        if (stop.IsCancellationRequested || data.Length is < 5 or > 16384) return;
        byte op = data[0];
        uint id = BinaryPrimitives.ReadUInt32LittleEndian(data.AsSpan(1));
        if (op == UdpFlowClose && data.Length == 5)
        {
            lock (gate) { if (udpFlows.TryGetValue(id, out Flow? old)) old.Abort(); }
            return;
        }
        if (op == RevUdpClose && data.Length == 5)
        {
            RemoveRevUdpFlow(id);
            return;
        }
        if (op == RevUdpC2H)
        {
            if (data.Length - 5 > MaxUdpPayload) return;
            RevUdpFlow? revFlow;
            lock (gate) { revUdpFlows.TryGetValue(id, out revFlow); }
            if (revFlow == null) return;
            revFlow.Touch();
            byte[] replyBytes = data.AsSpan(5).ToArray();
            _ = revFlow.SendBackAsync(replyBytes);
            return;
        }
        if (op != UdpDatagramC2H || data.Length < 8) return;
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
            if (flow.Target.Equals(target) && flow.Queue.Writer.TryWrite(data.AsSpan(offset).ToArray())) flow.Touch();
        }
    }

    private void RemoveRevUdpFlow(uint flowId)
    {
        lock (gate)
        {
            if (revUdpFlows.Remove(flowId, out RevUdpFlow? flow))
                flow.Listener.RemoveEndpoint(flow.RemoteEndPoint, flowId);
        }
    }

    private async Task RunUdpAsync(Flow flow)
    {
        try
        {
            flow.Token.ThrowIfCancellationRequested();
            using UdpClient udp = new(flow.Target.AddressFamily) { EnableBroadcast = false };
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
                        ITunnelChannel channel = udpChannel!;
                        if (!channel.IsOpen || channel.BufferedAmount > 524288UL) continue;
                        SendFrame(channel, UdpDatagramH2C, flow.Id, result.Buffer);
                        flow.Touch();
                    }
                    finally { udpSendGate.Release(); }
                }
            }
            await Task.WhenAll(flow.PumpAsync(WriteAsync, false), flow.PumpAsync(ReadAsync, false));
        }
        catch (Exception) { }
        finally { Release(udpFlows, flow); }
    }

    private static void SendFrame(ITunnelChannel channel, byte op, uint id, ReadOnlySpan<byte> payload)
    {
        byte[] frame = new byte[5 + payload.Length];
        frame[0] = op;
        BinaryPrimitives.WriteUInt32LittleEndian(frame.AsSpan(1), id);
        payload.CopyTo(frame.AsSpan(5));
        channel.Send(frame);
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
                    foreach (RevUdpFlow rev in revUdpFlows.Values.ToArray())
                        if (now - rev.LastActiveMs > UdpIdleMs)
                        {
                            revUdpFlows.Remove(rev.Id);
                            rev.Listener.RemoveEndpoint(rev.RemoteEndPoint, rev.Id);
                        }
                }
            }
        }
        catch (OperationCanceledException) when (stop.IsCancellationRequested) { }
    }

    private void Release(Dictionary<uint, Flow> table, Flow flow)
    {
        lock (gate) { table.Remove(flow.Id); }
        flow.Dispose();
    }

    private void CloseAll(Dictionary<uint, Flow> table)
    {
        lock (gate) { foreach (Flow flow in table.Values.ToArray()) flow.Abort(); }
    }

    private void CloseAllRevUdp()
    {
        lock (gate)
        {
            foreach (RevUdpFlow flow in revUdpFlows.Values.ToArray())
                flow.Listener.RemoveEndpoint(flow.RemoteEndPoint, flow.Id);
            revUdpFlows.Clear();
        }
    }

    private void CloseAllReverse()
    {
        RevListener[] listeners;
        RevTcpFlow[] flows;
        lock (gate)
        {
            listeners = revListeners.Values.ToArray();
            revListeners.Clear();
            flows = revTcpStreams.Values.ToArray();
            revUdpFlows.Clear();
        }
        foreach (var l in listeners) l.Stop();
        foreach (var f in flows) f.Abort();
    }

    internal Task StopAsync()
    {
        lock (gate)
        {
            if (shutdown != null) return shutdown;
            List<Task> tasks = tcpStreams.Values.Concat(udpFlows.Values).Select(flow => flow.Work)
                .Concat(revListeners.Values.Select(l => l.Work))
                .Concat(revTcpStreams.Values.Select(f => f.Work))
                .ToList();
            if (responder != null) tasks.Add(responder);
            if (reaper != null) tasks.Add(reaper);
            stop.Cancel();
            responses.Writer.TryComplete();
            foreach (var l in revListeners.Values.ToArray()) l.Stop();
            foreach (var f in revTcpStreams.Values.ToArray()) f.Abort();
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

    private sealed class RevListener(uint id, string protocol, TcpListener? tcp, UdpClient? udp, CancellationToken parent) : IDisposable
    {
        private readonly CancellationTokenSource cancel = CancellationTokenSource.CreateLinkedTokenSource(parent);
        private int stopped, disposed;
        internal readonly uint Id = id;
        internal readonly string Protocol = protocol;
        internal readonly TcpListener? Tcp = tcp;
        internal readonly UdpClient? Udp = udp;
        internal readonly Dictionary<string, uint> UdpEndpoints = new(StringComparer.Ordinal);
        internal Task Work = Task.CompletedTask;
        internal CancellationToken Token => cancel.Token;

        internal void RemoveEndpoint(IPEndPoint ep, uint flowId)
        {
            string key = ep.ToString();
            if (UdpEndpoints.TryGetValue(key, out uint cur) && cur == flowId) UdpEndpoints.Remove(key);
        }

        internal void Stop()
        {
            if (Interlocked.Exchange(ref stopped, 1) != 0) return;
            try { cancel.Cancel(); } catch (Exception) { }
            try { Tcp?.Stop(); } catch (Exception) { }
            try { Udp?.Dispose(); } catch (Exception) { }
        }

        public void Dispose()
        {
            if (Interlocked.Exchange(ref disposed, 1) != 0) return;
            Stop();
            cancel.Dispose();
        }
    }

    private sealed class RevTcpFlow(uint id, uint listenId, TcpClient client, int depth, CancellationToken parent) : IDisposable
    {
        private readonly CancellationTokenSource cancel = CancellationTokenSource.CreateLinkedTokenSource(parent);
        private int reason, disposed;
        internal readonly uint Id = id;
        internal readonly uint ListenId = listenId;
        internal readonly TcpClient Client = client;
        internal readonly TaskCompletionSource<string?> Accepted = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal readonly Channel<byte[]> Queue = Channel.CreateBounded<byte[]>(new BoundedChannelOptions(depth)
            { SingleReader = true, FullMode = BoundedChannelFullMode.Wait });
        internal Task Work = Task.CompletedTask;
        internal CancellationToken Token => cancel.Token;
        internal bool Reset => Volatile.Read(ref reason) == 2;

        internal void Abort(bool reset = false)
        {
            if (Interlocked.CompareExchange(ref reason, reset ? 2 : 1, 0) != 0) return;
            Accepted.TrySetResult("aborted");
            Queue.Writer.TryComplete();
            try { cancel.Cancel(); } catch (Exception) { }
        }

        internal async Task PumpAsync(Func<Task> pump, bool reset)
        {
            try { await pump(); }
            catch (Exception) { Abort(reset); }
        }

        public void Dispose()
        {
            if (Interlocked.Exchange(ref disposed, 1) != 0) return;
            Abort();
            try { Client.Dispose(); } catch (Exception) { }
            cancel.Dispose();
        }
    }

    private sealed class RevUdpFlow(uint id, uint listenId, RevListener listener, IPEndPoint remoteEndPoint)
    {
        private long lastActive = Environment.TickCount64;
        internal readonly uint Id = id;
        internal readonly uint ListenId = listenId;
        internal readonly RevListener Listener = listener;
        internal readonly IPEndPoint RemoteEndPoint = remoteEndPoint;
        internal long LastActiveMs => Volatile.Read(ref lastActive);
        internal void Touch() => Volatile.Write(ref lastActive, Environment.TickCount64);
        internal async Task SendBackAsync(byte[] payload)
        {
            try { if (Listener.Udp != null) await Listener.Udp.SendAsync(payload, RemoteEndPoint); }
            catch (Exception) { }
        }
    }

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
