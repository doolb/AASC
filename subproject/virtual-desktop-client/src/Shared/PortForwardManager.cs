using System.Buffers.Binary;
using System.Collections.Concurrent;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using System.Threading.Channels;
using SIPSorcery.Net;

namespace VirtualDesktopClient.Shared;

internal sealed record PortForwardRuleStatus(
    string RuleId,
    bool Running,
    int ActiveFlows,
    long TxBytes,
    long RxBytes,
    string? Error);

/// <summary>
/// 客户端侧双向端口转发管理器：支持正向（本机监听→远端目标）与反向（远端监听→本机目标）TCP/UDP 转发，
/// 底层通过 ITunnelChannel 同时兼容双栈 QUIC（OfficeTransport）与既有 SIPSorcery WebRTC DataChannel。
/// 所有异常严格限制在单条规则或单个流内，绝不触发外层音视频隧道中断。
/// </summary>
internal sealed class PortForwardManager : IDisposable
{
    private const int MaxTcpPayload = 16379, TcpQueueDepth = 128;
    private const int MaxUdpPayload = 16000;
    private const long UdpIdleMs = 60_000;

    // 正向操作码
    private const byte TcpOpenReq = 1, TcpOpenOk = 2, TcpOpenErr = 3, TcpData = 4, TcpFin = 5, TcpRst = 6;
    private const byte UdpDatagramC2H = 1, UdpDatagramH2C = 2, UdpFlowClose = 3;

    // 反向操作码
    private const byte RevListenReq = 10, RevListenOk = 11, RevListenErr = 12, RevUnlisten = 13;
    private const byte RevTcpAccept = 14, RevTcpAcceptOk = 15, RevTcpAcceptErr = 16, RevTcpData = 17, RevTcpFin = 18, RevTcpRst = 19;
    private const byte RevUdpH2C = 10, RevUdpC2H = 11, RevUdpClose = 12;

    private readonly CancellationTokenSource stop;
    private readonly SemaphoreSlim tcpSendGate = new(1, 1);
    private readonly SemaphoreSlim udpSendGate = new(1, 1);
    private readonly TaskCompletionSource<ITunnelChannel> tcpReady = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly TaskCompletionSource<ITunnelChannel> udpReady = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly ConcurrentDictionary<string, RuleRunner> runners = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<uint, RuleRunner> revRunners = new();
    private readonly ConcurrentDictionary<uint, TcpClientStream> tcpStreams = new();
    private readonly ConcurrentDictionary<uint, TcpClientStream> revTcpStreams = new();
    private readonly ConcurrentDictionary<uint, UdpFlowBinding> udpFlowsById = new();
    private readonly ConcurrentDictionary<uint, RevUdpFlowBinding> revUdpFlowsById = new();
    private readonly Task udpReaper;
    private int nextStreamId;
    private int nextFlowId;
    private int nextRevListenId;
    private int disposed;

    internal Action? Changed { get; set; }

    internal PortForwardManager(CancellationToken parentToken)
    {
        stop = CancellationTokenSource.CreateLinkedTokenSource(parentToken);
        udpReaper = Task.Run(ReapIdleUdpFlowsAsync);
    }

    internal void AttachTcp(RTCDataChannel channel) => AttachTcp(new SipsorceryTunnelChannel(channel));
    internal void AttachUdp(RTCDataChannel channel) => AttachUdp(new SipsorceryTunnelChannel(channel));

    internal void AttachTcp(ITunnelChannel channel)
    {
        channel.MessageReceived += data =>
        {
            if (stop.IsCancellationRequested || data.Length < 5 || data.Length > 16384)
                return;
            byte op = data[0];
            uint id = BinaryPrimitives.ReadUInt32LittleEndian(data.AsSpan(1, 4));
            switch (op)
            {
                case RevListenOk:
                    if (revRunners.TryGetValue(id, out var okRunner)) okRunner.CompleteRevListen(null);
                    return;
                case RevListenErr:
                    if (revRunners.TryGetValue(id, out var errRunner))
                        errRunner.CompleteRevListen(data.Length > 5 ? Encoding.UTF8.GetString(data, 5, data.Length - 5) : "listen_failed");
                    return;
                case RevTcpAccept:
                    if (data.Length == 9)
                    {
                        uint listenId = BinaryPrimitives.ReadUInt32LittleEndian(data.AsSpan(5, 4));
                        _ = Task.Run(() => HandleRevTcpAcceptAsync(id, listenId));
                    }
                    return;
                case RevTcpData:
                    if (revTcpStreams.TryGetValue(id, out var rDataStream) && data.Length > 5)
                    {
                        byte[] copy = new byte[data.Length - 5];
                        Buffer.BlockCopy(data, 5, copy, 0, copy.Length);
                        rDataStream.Owner.AddRx(copy.Length);
                        if (!rDataStream.Inbound.Writer.TryWrite(copy))
                            CloseRevTcpStream(id, sendRst: true);
                    }
                    return;
                case RevTcpFin:
                    if (revTcpStreams.TryGetValue(id, out var rFinStream))
                        rFinStream.Inbound.Writer.TryComplete();
                    return;
                case RevTcpRst:
                    CloseRevTcpStream(id, sendRst: false);
                    return;
            }

            if (!tcpStreams.TryGetValue(id, out var stream)) return;
            switch (op)
            {
                case TcpOpenOk:
                    stream.OpenResult.TrySetResult(null);
                    break;
                case TcpOpenErr:
                    string err = data.Length > 5 ? Encoding.UTF8.GetString(data, 5, data.Length - 5) : "open_failed";
                    stream.OpenResult.TrySetResult(err);
                    break;
                case TcpData:
                    if (data.Length > 5)
                    {
                        byte[] copy = new byte[data.Length - 5];
                        Buffer.BlockCopy(data, 5, copy, 0, copy.Length);
                        stream.Owner.AddRx(copy.Length);
                        if (!stream.Inbound.Writer.TryWrite(copy))
                            CloseTcpStream(id, sendRst: true);
                    }
                    break;
                case TcpFin:
                    stream.Inbound.Writer.TryComplete();
                    break;
                case TcpRst:
                    CloseTcpStream(id, sendRst: false);
                    break;
            }
        };
        channel.Closed += () =>
        {
            foreach (var id in tcpStreams.Keys.ToArray()) CloseTcpStream(id, sendRst: false);
            foreach (var id in revTcpStreams.Keys.ToArray()) CloseRevTcpStream(id, sendRst: false);
            foreach (var r in revRunners.Values.ToArray()) r.CompleteRevListen("channel_closed");
        };
        tcpReady.TrySetResult(channel);
    }

    internal void AttachUdp(ITunnelChannel channel)
    {
        channel.MessageReceived += data =>
        {
            if (stop.IsCancellationRequested || data.Length < 5 || data.Length > 16384)
                return;
            byte op = data[0];
            uint flowId = BinaryPrimitives.ReadUInt32LittleEndian(data.AsSpan(1, 4));
            if (op == RevUdpH2C)
            {
                if (data.Length < 9) return;
                uint listenId = BinaryPrimitives.ReadUInt32LittleEndian(data.AsSpan(5, 4));
                byte[] payload = new byte[data.Length - 9];
                if (payload.Length > 0) Buffer.BlockCopy(data, 9, payload, 0, payload.Length);
                HandleRevUdpDatagram(flowId, listenId, payload);
                return;
            }
            if (op != UdpDatagramH2C) return;
            if (!udpFlowsById.TryGetValue(flowId, out var binding)) return;
            binding.Touch();
            byte[] bytes = new byte[data.Length - 5];
            if (bytes.Length > 0) Buffer.BlockCopy(data, 5, bytes, 0, bytes.Length);
            binding.Owner.AddRx(bytes.Length);
            _ = binding.SendBackAsync(bytes);
        };
        channel.Closed += () =>
        {
            foreach (var kv in udpFlowsById.ToArray()) RemoveUdpFlow(kv.Key, sendClose: false);
            foreach (var kv in revUdpFlowsById.ToArray()) RemoveRevUdpFlow(kv.Key, sendClose: false);
        };
        udpReady.TrySetResult(channel);
    }

    internal async Task WaitReadyAsync(CancellationToken cancel)
    {
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(stop.Token, cancel);
        var tcp = await tcpReady.Task.WaitAsync(TimeSpan.FromSeconds(15), linked.Token);
        var udp = await udpReady.Task.WaitAsync(TimeSpan.FromSeconds(15), linked.Token);
        long deadline = Environment.TickCount64 + 15000;
        while (!tcp.IsOpen || !udp.IsOpen)
        {
            if (Environment.TickCount64 >= deadline) throw new TimeoutException("端口转发通道未打开");
            await Task.Delay(10, linked.Token);
        }
    }

    internal void ApplyRules(IEnumerable<PortForwardRule> rules)
    {
        if (Volatile.Read(ref disposed) != 0) return;
        var desired = new Dictionary<string, PortForwardRule>(StringComparer.Ordinal);
        foreach (var r in rules)
        {
            if (r.Enabled) desired[r.Id] = PortForwardRule.Normalize(r);
        }
        foreach (var existing in runners.ToArray())
        {
            if (!desired.TryGetValue(existing.Key, out var next) || existing.Value.Rule != next)
            {
                if (runners.TryRemove(existing.Key, out var removed)) removed.Dispose();
            }
        }
        foreach (var kv in desired)
        {
            if (runners.ContainsKey(kv.Key)) continue;
            var runner = new RuleRunner(this, kv.Value, stop.Token);
            if (runners.TryAdd(kv.Key, runner)) runner.Start();
            else runner.Dispose();
        }
        Changed?.Invoke();
    }

    internal PortForwardRuleStatus GetStatus(string ruleId)
    {
        if (runners.TryGetValue(ruleId, out var r)) return r.Snapshot();
        return new PortForwardRuleStatus(ruleId, false, 0, 0, 0, null);
    }

    internal void StopAll()
    {
        foreach (var kv in runners.ToArray())
        {
            if (runners.TryRemove(kv.Key, out var runner)) runner.Dispose();
        }
        foreach (var id in tcpStreams.Keys.ToArray()) CloseTcpStream(id, sendRst: false);
        foreach (var id in revTcpStreams.Keys.ToArray()) CloseRevTcpStream(id, sendRst: false);
        foreach (var id in udpFlowsById.Keys.ToArray()) RemoveUdpFlow(id, sendClose: false);
        foreach (var id in revUdpFlowsById.Keys.ToArray()) RemoveRevUdpFlow(id, sendClose: false);
        Changed?.Invoke();
    }

    private async Task HandleRevTcpAcceptAsync(uint streamId, uint listenId)
    {
        if (!revRunners.TryGetValue(listenId, out var owner) || !owner.IsRunning)
        {
            try { await SendTcpFrameAsync(RevTcpAcceptErr, streamId, "no_listener"u8.ToArray(), stop.Token); }
            catch (Exception) { }
            return;
        }
        TcpClient? localClient = null;
        try
        {
            if (!IPAddress.TryParse(owner.Rule.RemoteHost, out var targetIp))
                throw new InvalidDataException("invalid_local_target");
            localClient = new TcpClient(targetIp.AddressFamily) { NoDelay = true };
            using (var timeout = CancellationTokenSource.CreateLinkedTokenSource(owner.Token))
            {
                timeout.CancelAfter(TimeSpan.FromSeconds(8));
                await localClient.ConnectAsync(targetIp, owner.Rule.LocalPort, timeout.Token);
            }
            var state = new TcpClientStream(streamId, owner, localClient, owner.Token);
            if (!revTcpStreams.TryAdd(streamId, state))
            {
                state.Dispose();
                await SendTcpFrameAsync(RevTcpAcceptErr, streamId, "duplicate_stream"u8.ToArray(), stop.Token);
                return;
            }
            localClient = null; // 生命周期移交 TcpClientStream
            owner.AdjustActive(1);
            Changed?.Invoke();
            await SendTcpFrameAsync(RevTcpAcceptOk, streamId, ReadOnlyMemory<byte>.Empty, state.Cancel.Token);
            using var stream = state.Client.GetStream();
            var toRemote = Task.Run(async () =>
            {
                var buffer = new byte[MaxTcpPayload];
                try
                {
                    while (!state.Cancel.IsCancellationRequested)
                    {
                        int n = await stream.ReadAsync(buffer, state.Cancel.Token);
                        if (n == 0) { await SendTcpFrameAsync(RevTcpFin, streamId, ReadOnlyMemory<byte>.Empty, state.Cancel.Token); return; }
                        owner.AddTx(n);
                        await SendTcpFrameAsync(RevTcpData, streamId, buffer.AsMemory(0, n), state.Cancel.Token);
                    }
                }
                catch (Exception) { CloseRevTcpStream(streamId, sendRst: true); }
            });
            var toLocal = Task.Run(async () =>
            {
                try
                {
                    await foreach (var chunk in state.Inbound.Reader.ReadAllAsync(state.Cancel.Token))
                        await stream.WriteAsync(chunk, state.Cancel.Token);
                    try { state.Client.Client.Shutdown(SocketShutdown.Send); } catch (Exception) { }
                }
                catch (Exception) { CloseRevTcpStream(streamId, sendRst: true); }
            });
            await Task.WhenAll(toRemote, toLocal);
        }
        catch (Exception)
        {
            try { localClient?.Dispose(); } catch (Exception) { }
            if (!revTcpStreams.ContainsKey(streamId))
            {
                try { await SendTcpFrameAsync(RevTcpAcceptErr, streamId, "connect_failed"u8.ToArray(), stop.Token); }
                catch (Exception) { }
            }
            else
            {
                CloseRevTcpStream(streamId, sendRst: true);
            }
        }
        finally
        {
            CloseRevTcpStream(streamId, sendRst: false);
        }
    }

    private void HandleRevUdpDatagram(uint flowId, uint listenId, byte[] payload)
    {
        if (payload.Length > MaxUdpPayload) return;
        if (!revRunners.TryGetValue(listenId, out var owner) || !owner.IsRunning) return;
        if (!revUdpFlowsById.TryGetValue(flowId, out var binding))
        {
            if (!IPAddress.TryParse(owner.Rule.RemoteHost, out var targetIp)) return;
            var created = new RevUdpFlowBinding(flowId, owner, new IPEndPoint(targetIp, owner.Rule.LocalPort), this, owner.Token);
            if (!revUdpFlowsById.TryAdd(flowId, created))
            {
                created.Dispose();
                if (!revUdpFlowsById.TryGetValue(flowId, out binding)) return;
            }
            else
            {
                binding = created;
                owner.AdjustActive(1);
                Changed?.Invoke();
                created.StartReceive();
            }
        }
        binding.Touch();
        owner.AddRx(payload.Length);
        _ = binding.SendToLocalAsync(payload);
    }

    private async Task SendTcpFrameAsync(byte op, uint streamId, ReadOnlyMemory<byte> payload, CancellationToken cancel)
    {
        var ch = await tcpReady.Task.WaitAsync(cancel);
        var frame = new byte[5 + payload.Length];
        frame[0] = op;
        BinaryPrimitives.WriteUInt32LittleEndian(frame.AsSpan(1, 4), streamId);
        if (!payload.IsEmpty) payload.Span.CopyTo(frame.AsSpan(5));
        await tcpSendGate.WaitAsync(cancel);
        try
        {
            long deadline = Environment.TickCount64 + 15000;
            while (ch.BufferedAmount > 262144UL)
            {
                if (Environment.TickCount64 >= deadline) throw new TimeoutException("forward_tcp_backpressure");
                await Task.Delay(1, cancel);
            }
            if (!ch.IsOpen) throw new IOException("forward_tcp_closed");
            ch.Send(frame);
        }
        finally { tcpSendGate.Release(); }
    }

    private async Task SendUdpDatagramAsync(uint flowId, string remoteHost, int remotePort, ReadOnlyMemory<byte> payload, CancellationToken cancel)
    {
        if (payload.Length > MaxUdpPayload) return;
        var ch = await udpReady.Task.WaitAsync(cancel);
        if (!ch.IsOpen || ch.BufferedAmount > 524288UL) return;
        byte[] addrBytes = Encoding.UTF8.GetBytes(remoteHost);
        if (addrBytes.Length is < 2 or > 64) return;
        var frame = new byte[6 + addrBytes.Length + 2 + payload.Length];
        frame[0] = UdpDatagramC2H;
        BinaryPrimitives.WriteUInt32LittleEndian(frame.AsSpan(1, 4), flowId);
        frame[5] = (byte)addrBytes.Length;
        Buffer.BlockCopy(addrBytes, 0, frame, 6, addrBytes.Length);
        BinaryPrimitives.WriteUInt16LittleEndian(frame.AsSpan(6 + addrBytes.Length, 2), (ushort)remotePort);
        payload.Span.CopyTo(frame.AsSpan(8 + addrBytes.Length));
        await udpSendGate.WaitAsync(cancel);
        try
        {
            if (ch.IsOpen && ch.BufferedAmount <= 524288UL)
                ch.Send(frame);
        }
        finally { udpSendGate.Release(); }
    }

    private async Task SendRevUdpReplyAsync(uint flowId, ReadOnlyMemory<byte> payload, CancellationToken cancel)
    {
        if (payload.Length > MaxUdpPayload) return;
        var ch = await udpReady.Task.WaitAsync(cancel);
        if (!ch.IsOpen || ch.BufferedAmount > 524288UL) return;
        var frame = new byte[5 + payload.Length];
        frame[0] = RevUdpC2H;
        BinaryPrimitives.WriteUInt32LittleEndian(frame.AsSpan(1, 4), flowId);
        payload.Span.CopyTo(frame.AsSpan(5));
        await udpSendGate.WaitAsync(cancel);
        try
        {
            if (ch.IsOpen && ch.BufferedAmount <= 524288UL)
                ch.Send(frame);
        }
        finally { udpSendGate.Release(); }
    }

    private async Task SendUdpCloseFrameAsync(byte op, uint flowId)
    {
        if (!udpReady.Task.IsCompletedSuccessfully || stop.IsCancellationRequested) return;
        var ch = udpReady.Task.Result;
        if (!ch.IsOpen) return;
        var frame = new byte[5];
        frame[0] = op;
        BinaryPrimitives.WriteUInt32LittleEndian(frame.AsSpan(1, 4), flowId);
        try
        {
            await udpSendGate.WaitAsync(stop.Token);
            try { if (ch.IsOpen) ch.Send(frame); }
            finally { udpSendGate.Release(); }
        }
        catch (Exception) { }
    }

    private void CloseTcpStream(uint streamId, bool sendRst)
    {
        if (tcpStreams.TryRemove(streamId, out var s))
        {
            s.Owner.AdjustActive(-1);
            s.Dispose();
            if (sendRst && !stop.IsCancellationRequested)
                _ = Task.Run(async () => { try { await SendTcpFrameAsync(TcpRst, streamId, ReadOnlyMemory<byte>.Empty, stop.Token); } catch (Exception) { } });
            Changed?.Invoke();
        }
    }

    private void CloseRevTcpStream(uint streamId, bool sendRst)
    {
        if (revTcpStreams.TryRemove(streamId, out var s))
        {
            s.Owner.AdjustActive(-1);
            s.Dispose();
            if (sendRst && !stop.IsCancellationRequested)
                _ = Task.Run(async () => { try { await SendTcpFrameAsync(RevTcpRst, streamId, ReadOnlyMemory<byte>.Empty, stop.Token); } catch (Exception) { } });
            Changed?.Invoke();
        }
    }

    private void RemoveUdpFlow(uint flowId, bool sendClose)
    {
        if (udpFlowsById.TryRemove(flowId, out var binding))
        {
            binding.Owner.RemoveUdpEndpoint(binding.ClientEndPoint, flowId);
            binding.Owner.AdjustActive(-1);
            if (sendClose) _ = SendUdpCloseFrameAsync(UdpFlowClose, flowId);
            Changed?.Invoke();
        }
    }

    private void RemoveRevUdpFlow(uint flowId, bool sendClose)
    {
        if (revUdpFlowsById.TryRemove(flowId, out var binding))
        {
            binding.Owner.AdjustActive(-1);
            binding.Dispose();
            if (sendClose) _ = SendUdpCloseFrameAsync(RevUdpClose, flowId);
            Changed?.Invoke();
        }
    }

    private async Task ReapIdleUdpFlowsAsync()
    {
        try
        {
            while (!stop.IsCancellationRequested)
            {
                await Task.Delay(10000, stop.Token);
                long now = Environment.TickCount64;
                foreach (var kv in udpFlowsById)
                {
                    if (now - kv.Value.LastActiveMs > UdpIdleMs) RemoveUdpFlow(kv.Key, sendClose: true);
                }
                foreach (var kv in revUdpFlowsById)
                {
                    if (now - kv.Value.LastActiveMs > UdpIdleMs) RemoveRevUdpFlow(kv.Key, sendClose: true);
                }
            }
        }
        catch (Exception) { }
    }

    public void Dispose()
    {
        if (Interlocked.Exchange(ref disposed, 1) != 0) return;
        stop.Cancel();
        StopAll();
        tcpReady.TrySetCanceled();
        udpReady.TrySetCanceled();
        try { udpReaper.Wait(500); } catch (Exception) { }
        stop.Dispose();
        tcpSendGate.Dispose();
        udpSendGate.Dispose();
    }

    private sealed class RuleRunner : IDisposable
    {
        private readonly PortForwardManager manager;
        internal readonly PortForwardRule Rule;
        private readonly CancellationTokenSource cancel;
        private readonly ConcurrentDictionary<string, uint> udpEndpointToFlow = new(StringComparer.Ordinal);
        private readonly TaskCompletionSource<string?> revListenResult = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private TcpListener? tcpListener;
        private UdpClient? udpListener;
        private uint revListenId;
        private int activeFlows, running, disposed;
        private long txBytes, rxBytes;
        private volatile string? lastError;

        internal RuleRunner(PortForwardManager manager, PortForwardRule rule, CancellationToken parent)
        {
            this.manager = manager;
            Rule = rule;
            cancel = CancellationTokenSource.CreateLinkedTokenSource(parent);
        }

        internal CancellationToken Token => cancel.Token;
        internal bool IsRunning => Volatile.Read(ref running) != 0 && !cancel.IsCancellationRequested;
        internal void AddTx(long n) => Interlocked.Add(ref txBytes, n);
        internal void AddRx(long n) => Interlocked.Add(ref rxBytes, n);
        internal void AdjustActive(int delta) => Interlocked.Add(ref activeFlows, delta);
        internal void CompleteRevListen(string? err) => revListenResult.TrySetResult(err);
        internal void RemoveUdpEndpoint(IPEndPoint ep, uint flowId)
        {
            string key = ep.ToString();
            if (udpEndpointToFlow.TryGetValue(key, out uint current) && current == flowId)
                udpEndpointToFlow.TryRemove(key, out _);
        }

        internal PortForwardRuleStatus Snapshot() => new(
            Rule.Id,
            Volatile.Read(ref running) != 0,
            Math.Max(0, Volatile.Read(ref activeFlows)),
            Interlocked.Read(ref txBytes),
            Interlocked.Read(ref rxBytes),
            lastError);

        internal void Start()
        {
            if (Rule.IsReverse) _ = Task.Run(RunReverseListenerAsync);
            else if (Rule.Protocol == "tcp") _ = Task.Run(RunTcpListenerAsync);
            else _ = Task.Run(RunUdpListenerAsync);
        }

        private async Task RunReverseListenerAsync()
        {
            uint listenId = unchecked((uint)Interlocked.Increment(ref manager.nextRevListenId));
            if (listenId == 0) listenId = unchecked((uint)Interlocked.Increment(ref manager.nextRevListenId));
            revListenId = listenId;
            manager.revRunners[listenId] = this;
            try
            {
                await manager.WaitReadyAsync(cancel.Token);
                byte[] payload = JsonSerializer.SerializeToUtf8Bytes(new
                {
                    protocol = Rule.Protocol,
                    port = Rule.RemotePort,
                    bindAll = Rule.BindAll
                });
                await manager.SendTcpFrameAsync(RevListenReq, listenId, payload, cancel.Token);
                string? err = await revListenResult.Task.WaitAsync(TimeSpan.FromSeconds(10), cancel.Token);
                if (err != null)
                {
                    lastError = err switch
                    {
                        "port_in_use" => "远端端口已被占用",
                        "invalid_port" => "远端端口无效（需 1024–65535）",
                        "limit_reached" => "远端反向监听数量达上限",
                        "reverse_disabled" => "当前宿主模式不允许反向转发",
                        "channel_closed" => "转发通道已关闭",
                        _ => "远端启动监听失败（" + err + "）"
                    };
                    Volatile.Write(ref running, 0);
                    manager.Changed?.Invoke();
                    return;
                }
                Volatile.Write(ref running, 1);
                lastError = null;
                manager.Changed?.Invoke();
                await Task.Delay(Timeout.Infinite, cancel.Token);
            }
            catch (TimeoutException) when (!cancel.IsCancellationRequested)
            {
                lastError = "宿主未响应反向监听，请更新宿主";
                Volatile.Write(ref running, 0);
                manager.Changed?.Invoke();
            }
            catch (OperationCanceledException) when (cancel.IsCancellationRequested) { }
            catch (Exception ex)
            {
                lastError = ex.GetBaseException().Message;
                Volatile.Write(ref running, 0);
                manager.Changed?.Invoke();
            }
            finally
            {
                Volatile.Write(ref running, 0);
                manager.revRunners.TryRemove(listenId, out _);
                manager.Changed?.Invoke();
            }
        }

        private async Task RunTcpListenerAsync()
        {
            try
            {
                var bindIp = Rule.BindAll ? IPAddress.Any : IPAddress.Loopback;
                tcpListener = new TcpListener(bindIp, Rule.LocalPort);
                tcpListener.Start(16);
                Volatile.Write(ref running, 1);
                lastError = null;
                manager.Changed?.Invoke();
                while (!cancel.IsCancellationRequested)
                {
                    var client = await tcpListener.AcceptTcpClientAsync(cancel.Token);
                    client.NoDelay = true;
                    _ = Task.Run(() => HandleTcpClientAsync(client));
                }
            }
            catch (OperationCanceledException) when (cancel.IsCancellationRequested) { }
            catch (Exception ex)
            {
                lastError = ex.GetBaseException().Message;
            }
            finally
            {
                Volatile.Write(ref running, 0);
                try { tcpListener?.Stop(); } catch (Exception) { }
                manager.Changed?.Invoke();
            }
        }

        private async Task HandleTcpClientAsync(TcpClient client)
        {
            uint streamId = unchecked((uint)Interlocked.Increment(ref manager.nextStreamId));
            var state = new TcpClientStream(streamId, this, client, cancel.Token);
            if (!manager.tcpStreams.TryAdd(streamId, state)) { state.Dispose(); return; }
            AdjustActive(1);
            manager.Changed?.Invoke();
            try
            {
                byte[] openPayload = JsonSerializer.SerializeToUtf8Bytes(new { host = Rule.RemoteHost, port = Rule.RemotePort });
                await manager.SendTcpFrameAsync(TcpOpenReq, streamId, openPayload, state.Cancel.Token);
                string? openErr = await state.OpenResult.Task.WaitAsync(TimeSpan.FromSeconds(10), state.Cancel.Token);
                if (openErr != null)
                {
                    lastError = openErr switch
                    {
                        "target_rejected" => "宿主拒绝目标地址",
                        "limit_reached" => "并发连接数达上限",
                        _ => "远端连接失败"
                    };
                    manager.CloseTcpStream(streamId, sendRst: false);
                    return;
                }
                lastError = null;
                using var stream = client.GetStream();
                var toRemote = Task.Run(async () =>
                {
                    var buffer = new byte[MaxTcpPayload];
                    try
                    {
                        while (!state.Cancel.IsCancellationRequested)
                        {
                            int n = await stream.ReadAsync(buffer, state.Cancel.Token);
                            if (n == 0) { await manager.SendTcpFrameAsync(TcpFin, streamId, ReadOnlyMemory<byte>.Empty, state.Cancel.Token); return; }
                            AddTx(n);
                            await manager.SendTcpFrameAsync(TcpData, streamId, buffer.AsMemory(0, n), state.Cancel.Token);
                        }
                    }
                    catch (Exception) { manager.CloseTcpStream(streamId, sendRst: true); }
                });
                var toLocal = Task.Run(async () =>
                {
                    try
                    {
                        await foreach (var chunk in state.Inbound.Reader.ReadAllAsync(state.Cancel.Token))
                            await stream.WriteAsync(chunk, state.Cancel.Token);
                        try { client.Client.Shutdown(SocketShutdown.Send); } catch (Exception) { }
                    }
                    catch (Exception) { manager.CloseTcpStream(streamId, sendRst: true); }
                });
                await Task.WhenAll(toRemote, toLocal);
            }
            catch (Exception) { manager.CloseTcpStream(streamId, sendRst: true); }
            finally { manager.CloseTcpStream(streamId, sendRst: false); }
        }

        private async Task RunUdpListenerAsync()
        {
            try
            {
                var bindIp = Rule.BindAll ? IPAddress.Any : IPAddress.Loopback;
                udpListener = new UdpClient(new IPEndPoint(bindIp, Rule.LocalPort));
                Volatile.Write(ref running, 1);
                lastError = null;
                manager.Changed?.Invoke();
                while (!cancel.IsCancellationRequested)
                {
                    var packet = await udpListener.ReceiveAsync(cancel.Token);
                    if (packet.Buffer.Length > MaxUdpPayload) continue;
                    string epKey = packet.RemoteEndPoint.ToString();
                    uint flowId = udpEndpointToFlow.GetOrAdd(epKey, _ =>
                    {
                        uint id = unchecked((uint)Interlocked.Increment(ref manager.nextFlowId));
                        var binding = new UdpFlowBinding(id, this, udpListener, packet.RemoteEndPoint);
                        if (manager.udpFlowsById.TryAdd(id, binding))
                        {
                            AdjustActive(1);
                            manager.Changed?.Invoke();
                        }
                        return id;
                    });
                    if (manager.udpFlowsById.TryGetValue(flowId, out var existing)) existing.Touch();
                    AddTx(packet.Buffer.Length);
                    await manager.SendUdpDatagramAsync(flowId, Rule.RemoteHost, Rule.RemotePort, packet.Buffer, cancel.Token);
                }
            }
            catch (OperationCanceledException) when (cancel.IsCancellationRequested) { }
            catch (Exception ex)
            {
                lastError = ex.GetBaseException().Message;
            }
            finally
            {
                Volatile.Write(ref running, 0);
                foreach (var fid in udpEndpointToFlow.Values.ToArray()) manager.RemoveUdpFlow(fid, sendClose: true);
                udpEndpointToFlow.Clear();
                try { udpListener?.Dispose(); } catch (Exception) { }
                manager.Changed?.Invoke();
            }
        }

        public void Dispose()
        {
            if (Interlocked.Exchange(ref disposed, 1) != 0) return;
            uint lid = revListenId;
            try { cancel.Cancel(); } catch (Exception) { }
            revListenResult.TrySetCanceled();
            if (Rule.IsReverse && lid != 0)
            {
                manager.revRunners.TryRemove(lid, out _);
                if (!manager.stop.IsCancellationRequested)
                    _ = Task.Run(async () => { try { await manager.SendTcpFrameAsync(RevUnlisten, lid, ReadOnlyMemory<byte>.Empty, manager.stop.Token); } catch (Exception) { } });
                foreach (var kv in manager.revTcpStreams.ToArray())
                    if (ReferenceEquals(kv.Value.Owner, this)) manager.CloseRevTcpStream(kv.Key, sendRst: true);
                foreach (var kv in manager.revUdpFlowsById.ToArray())
                    if (ReferenceEquals(kv.Value.Owner, this)) manager.RemoveRevUdpFlow(kv.Key, sendClose: true);
            }
            try { tcpListener?.Stop(); } catch (Exception) { }
            try { udpListener?.Dispose(); } catch (Exception) { }
            foreach (var kv in manager.tcpStreams.ToArray())
                if (ReferenceEquals(kv.Value.Owner, this)) manager.CloseTcpStream(kv.Key, sendRst: true);
            foreach (var fid in udpEndpointToFlow.Values.ToArray()) manager.RemoveUdpFlow(fid, sendClose: true);
            udpEndpointToFlow.Clear();
            cancel.Dispose();
        }
    }

    private sealed class TcpClientStream(uint id, RuleRunner owner, TcpClient client, CancellationToken parent) : IDisposable
    {
        internal readonly uint Id = id;
        internal readonly RuleRunner Owner = owner;
        internal readonly TcpClient Client = client;
        internal readonly CancellationTokenSource Cancel = CancellationTokenSource.CreateLinkedTokenSource(parent);
        internal readonly TaskCompletionSource<string?> OpenResult = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal readonly Channel<byte[]> Inbound = System.Threading.Channels.Channel.CreateBounded<byte[]>(new BoundedChannelOptions(TcpQueueDepth) { SingleReader = true, FullMode = BoundedChannelFullMode.Wait });
        private int disposed;
        public void Dispose()
        {
            if (Interlocked.Exchange(ref disposed, 1) != 0) return;
            try { Cancel.Cancel(); } catch (Exception) { }
            OpenResult.TrySetCanceled();
            Inbound.Writer.TryComplete();
            try { Client.Dispose(); } catch (Exception) { }
            Cancel.Dispose();
        }
    }

    private sealed class UdpFlowBinding(uint id, RuleRunner owner, UdpClient localUdp, IPEndPoint clientEndPoint)
    {
        internal readonly uint Id = id;
        internal readonly RuleRunner Owner = owner;
        internal readonly IPEndPoint ClientEndPoint = clientEndPoint;
        private long lastActive = Environment.TickCount64;
        internal long LastActiveMs => Volatile.Read(ref lastActive);
        internal void Touch() => Volatile.Write(ref lastActive, Environment.TickCount64);
        internal async Task SendBackAsync(byte[] payload)
        {
            try { await localUdp.SendAsync(payload, ClientEndPoint); }
            catch (Exception) { }
        }
    }

    private sealed class RevUdpFlowBinding : IDisposable
    {
        private readonly uint flowId;
        internal readonly RuleRunner Owner;
        private readonly IPEndPoint localTarget;
        private readonly PortForwardManager manager;
        private readonly CancellationTokenSource cancel;
        private readonly UdpClient localUdp;
        private long lastActive = Environment.TickCount64;
        private int disposed;

        internal RevUdpFlowBinding(uint flowId, RuleRunner owner, IPEndPoint localTarget, PortForwardManager manager, CancellationToken parent)
        {
            this.flowId = flowId;
            Owner = owner;
            this.localTarget = localTarget;
            this.manager = manager;
            cancel = CancellationTokenSource.CreateLinkedTokenSource(parent);
            localUdp = new UdpClient(localTarget.AddressFamily) { EnableBroadcast = false };
            localUdp.Connect(localTarget);
        }

        internal long LastActiveMs => Volatile.Read(ref lastActive);
        internal void Touch() => Volatile.Write(ref lastActive, Environment.TickCount64);

        internal void StartReceive() => _ = Task.Run(ReceiveLoopAsync);

        internal async Task SendToLocalAsync(byte[] payload)
        {
            try { await localUdp.SendAsync(payload, cancel.Token); }
            catch (Exception) { }
        }

        private async Task ReceiveLoopAsync()
        {
            try
            {
                while (!cancel.IsCancellationRequested)
                {
                    UdpReceiveResult res = await localUdp.ReceiveAsync(cancel.Token);
                    if (!localTarget.Equals(res.RemoteEndPoint) || res.Buffer.Length > MaxUdpPayload) continue;
                    Touch();
                    Owner.AddTx(res.Buffer.Length);
                    await manager.SendRevUdpReplyAsync(flowId, res.Buffer, cancel.Token);
                }
            }
            catch (Exception) { }
            finally { manager.RemoveRevUdpFlow(flowId, sendClose: false); }
        }

        public void Dispose()
        {
            if (Interlocked.Exchange(ref disposed, 1) != 0) return;
            try { cancel.Cancel(); } catch (Exception) { }
            try { localUdp.Dispose(); } catch (Exception) { }
            cancel.Dispose();
        }
    }
}
