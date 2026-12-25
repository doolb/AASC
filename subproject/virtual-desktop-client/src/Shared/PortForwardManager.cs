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
/// 客户端侧 Phase 4B 端口转发管理器：将多条 TCP/UDP 本地监听规则复用到 WebRTC ForwardTcp / ForwardUdp DataChannel。
/// 所有异常严格限制在单条规则或单个流内，绝不触发外层音视频隧道中断。
/// </summary>
internal sealed class PortForwardManager : IDisposable
{
    private const int MaxTcpPayload = 16379, TcpQueueDepth = 128;
    private const int MaxUdpPayload = 16000;
    private const long UdpIdleMs = 60_000;

    private const byte TcpOpenReq = 1, TcpOpenOk = 2, TcpOpenErr = 3, TcpData = 4, TcpFin = 5, TcpRst = 6;
    private const byte UdpDatagramC2H = 1, UdpDatagramH2C = 2, UdpFlowClose = 3;

    private readonly CancellationTokenSource stop;
    private readonly SemaphoreSlim tcpSendGate = new(1, 1);
    private readonly SemaphoreSlim udpSendGate = new(1, 1);
    private readonly TaskCompletionSource<RTCDataChannel> tcpReady = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly TaskCompletionSource<RTCDataChannel> udpReady = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly ConcurrentDictionary<string, RuleRunner> runners = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<uint, TcpClientStream> tcpStreams = new();
    private readonly ConcurrentDictionary<uint, UdpFlowBinding> udpFlowsById = new();
    private readonly Task udpReaper;
    private int nextStreamId;
    private int nextFlowId;
    private int disposed;

    internal Action? Changed { get; set; }

    internal PortForwardManager(CancellationToken parentToken)
    {
        stop = CancellationTokenSource.CreateLinkedTokenSource(parentToken);
        udpReaper = Task.Run(ReapIdleUdpFlowsAsync);
    }

    internal void AttachTcp(RTCDataChannel channel)
    {
        channel.onmessage += (dc, protocol, data) =>
        {
            if (stop.IsCancellationRequested || protocol != DataChannelPayloadProtocols.WebRTC_Binary || data.Length < 5 || data.Length > 16384)
                return;
            byte op = data[0];
            uint streamId = BinaryPrimitives.ReadUInt32LittleEndian(data.AsSpan(1, 4));
            if (!tcpStreams.TryGetValue(streamId, out var stream)) return;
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
                            CloseTcpStream(streamId, sendRst: true);
                    }
                    break;
                case TcpFin:
                    stream.Inbound.Writer.TryComplete();
                    break;
                case TcpRst:
                    CloseTcpStream(streamId, sendRst: false);
                    break;
            }
        };
        channel.onclose += () =>
        {
            foreach (var id in tcpStreams.Keys.ToArray()) CloseTcpStream(id, sendRst: false);
        };
        tcpReady.TrySetResult(channel);
    }

    internal void AttachUdp(RTCDataChannel channel)
    {
        channel.onmessage += (dc, protocol, data) =>
        {
            if (stop.IsCancellationRequested || protocol != DataChannelPayloadProtocols.WebRTC_Binary || data.Length < 5 || data.Length > 16384)
                return;
            if (data[0] != UdpDatagramH2C) return;
            uint flowId = BinaryPrimitives.ReadUInt32LittleEndian(data.AsSpan(1, 4));
            if (!udpFlowsById.TryGetValue(flowId, out var binding)) return;
            binding.Touch();
            byte[] payload = new byte[data.Length - 5];
            if (payload.Length > 0) Buffer.BlockCopy(data, 5, payload, 0, payload.Length);
            binding.Owner.AddRx(payload.Length);
            _ = binding.SendBackAsync(payload);
        };
        channel.onclose += () =>
        {
            foreach (var kv in udpFlowsById.ToArray()) RemoveUdpFlow(kv.Key, sendClose: false);
        };
        udpReady.TrySetResult(channel);
    }

    internal async Task WaitReadyAsync(CancellationToken cancel)
    {
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(stop.Token, cancel);
        var tcp = await tcpReady.Task.WaitAsync(TimeSpan.FromSeconds(15), linked.Token);
        var udp = await udpReady.Task.WaitAsync(TimeSpan.FromSeconds(15), linked.Token);
        long deadline = Environment.TickCount64 + 15000;
        while (tcp.readyState != RTCDataChannelState.open || udp.readyState != RTCDataChannelState.open)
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
        // 停止已移除、停用或参数变更的规则。
        foreach (var existing in runners.ToArray())
        {
            if (!desired.TryGetValue(existing.Key, out var next) || existing.Value.Rule != next)
            {
                if (runners.TryRemove(existing.Key, out var removed)) removed.Dispose();
            }
        }
        // 启动新增或变更的启用规则。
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
        foreach (var id in udpFlowsById.Keys.ToArray()) RemoveUdpFlow(id, sendClose: false);
        Changed?.Invoke();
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
            while (ch.bufferedAmount > 262144UL)
            {
                if (Environment.TickCount64 >= deadline) throw new TimeoutException("forward_tcp_backpressure");
                await Task.Delay(1, cancel);
            }
            if (ch.readyState != RTCDataChannelState.open) throw new IOException("forward_tcp_closed");
            ch.send(frame, 0, frame.Length);
        }
        finally { tcpSendGate.Release(); }
    }

    private async Task SendUdpDatagramAsync(uint flowId, string remoteHost, int remotePort, ReadOnlyMemory<byte> payload, CancellationToken cancel)
    {
        if (payload.Length > MaxUdpPayload) return;
        var ch = await udpReady.Task.WaitAsync(cancel);
        if (ch.readyState != RTCDataChannelState.open || ch.bufferedAmount > 524288UL) return;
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
            if (ch.readyState == RTCDataChannelState.open && ch.bufferedAmount <= 524288UL)
                ch.send(frame, 0, frame.Length);
        }
        finally { udpSendGate.Release(); }
    }

    private async Task SendUdpCloseAsync(uint flowId)
    {
        if (!udpReady.Task.IsCompletedSuccessfully || stop.IsCancellationRequested) return;
        var ch = udpReady.Task.Result;
        if (ch.readyState != RTCDataChannelState.open) return;
        var frame = new byte[5];
        frame[0] = UdpFlowClose;
        BinaryPrimitives.WriteUInt32LittleEndian(frame.AsSpan(1, 4), flowId);
        try
        {
            await udpSendGate.WaitAsync(stop.Token);
            try { if (ch.readyState == RTCDataChannelState.open) ch.send(frame, 0, frame.Length); }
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

    private void RemoveUdpFlow(uint flowId, bool sendClose)
    {
        if (udpFlowsById.TryRemove(flowId, out var binding))
        {
            binding.Owner.RemoveUdpEndpoint(binding.ClientEndPoint, flowId);
            binding.Owner.AdjustActive(-1);
            if (sendClose) _ = SendUdpCloseAsync(flowId);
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
        private TcpListener? tcpListener;
        private UdpClient? udpListener;
        private int activeFlows, running, disposed;
        private long txBytes, rxBytes;
        private volatile string? lastError;

        internal RuleRunner(PortForwardManager manager, PortForwardRule rule, CancellationToken parent)
        {
            this.manager = manager;
            Rule = rule;
            cancel = CancellationTokenSource.CreateLinkedTokenSource(parent);
        }

        internal void AddTx(long n) => Interlocked.Add(ref txBytes, n);
        internal void AddRx(long n) => Interlocked.Add(ref rxBytes, n);
        internal void AdjustActive(int delta) => Interlocked.Add(ref activeFlows, delta);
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
            if (Rule.Protocol == "tcp") _ = Task.Run(RunTcpListenerAsync);
            else _ = Task.Run(RunUdpListenerAsync);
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
            try { cancel.Cancel(); } catch (Exception) { }
            try { tcpListener?.Stop(); } catch (Exception) { }
            try { udpListener?.Dispose(); } catch (Exception) { }
            foreach (var kv in manager.tcpStreams.ToArray())
            {
                if (ReferenceEquals(kv.Value.Owner, this)) manager.CloseTcpStream(kv.Key, sendRst: true);
            }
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
}
