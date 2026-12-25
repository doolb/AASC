using System.Buffers.Binary;
using System.Collections.Concurrent;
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

    private readonly CancellationTokenSource stop;
    private readonly SemaphoreSlim tcpSendGate = new(1, 1);
    private readonly SemaphoreSlim udpSendGate = new(1, 1);
    private readonly ConcurrentDictionary<uint, TcpStreamState> tcpStreams = new();
    private readonly ConcurrentDictionary<uint, UdpFlowState> udpFlows = new();
    private RTCDataChannel? tcpChannel;
    private RTCDataChannel? udpChannel;
    private Task? udpReaper;
    private int disposed;

    internal ForwardTunnelHost(CancellationToken parentToken)
    {
        stop = CancellationTokenSource.CreateLinkedTokenSource(parentToken);
    }

    internal void AttachTcp(RTCDataChannel channel)
    {
        tcpChannel = channel;
        channel.onmessage += (dc, protocol, data) =>
        {
            if (stop.IsCancellationRequested || protocol != DataChannelPayloadProtocols.WebRTC_Binary || data.Length < 5 || data.Length > 16384)
                return;
            byte op = data[0];
            uint streamId = BinaryPrimitives.ReadUInt32LittleEndian(data.AsSpan(1, 4));
            ReadOnlyMemory<byte> payload = data.AsMemory(5);
            switch (op)
            {
                case TcpOpenReq:
                    _ = Task.Run(() => HandleTcpOpenAsync(streamId, payload.ToArray()));
                    break;
                case TcpData:
                    if (payload.Length > 0 && tcpStreams.TryGetValue(streamId, out var ds))
                    {
                        if (!ds.Outbound.Writer.TryWrite(payload.ToArray()))
                            CloseTcpStream(streamId, sendRst: true);
                    }
                    break;
                case TcpFin:
                    if (tcpStreams.TryGetValue(streamId, out var fs))
                        fs.Outbound.Writer.TryComplete();
                    break;
                case TcpRst:
                    CloseTcpStream(streamId, sendRst: false);
                    break;
            }
        };
        channel.onclose += CloseAllTcp;
    }

    internal void AttachUdp(RTCDataChannel channel)
    {
        udpChannel = channel;
        udpReaper = Task.Run(ReapIdleUdpFlowsAsync);
        channel.onmessage += (dc, protocol, data) =>
        {
            if (stop.IsCancellationRequested || protocol != DataChannelPayloadProtocols.WebRTC_Binary || data.Length < 5 || data.Length > 16384)
                return;
            byte op = data[0];
            uint flowId = BinaryPrimitives.ReadUInt32LittleEndian(data.AsSpan(1, 4));
            if (op == UdpFlowClose)
            {
                CloseUdpFlow(flowId);
                return;
            }
            if (op != UdpDatagramC2H || data.Length < 8) return;
            int addrLen = data[5];
            if (addrLen < 2 || addrLen > 64 || data.Length < 6 + addrLen + 2) return;
            string host = Encoding.UTF8.GetString(data, 6, addrLen);
            int port = BinaryPrimitives.ReadUInt16LittleEndian(data.AsSpan(6 + addrLen, 2));
            int payloadOffset = 6 + addrLen + 2;
            int payloadLen = data.Length - payloadOffset;
            if (payloadLen > MaxUdpPayload) return;
            if (!ForwardTargetPolicy.IsAllowed(host, port, isUdp: true, out var targetIp) || targetIp == null) return;
            byte[] payload = new byte[payloadLen];
            if (payloadLen > 0) Buffer.BlockCopy(data, payloadOffset, payload, 0, payloadLen);
            _ = Task.Run(() => ForwardUdpDatagramAsync(flowId, targetIp, port, payload));
        };
        channel.onclose += CloseAllUdp;
    }

    private async Task HandleTcpOpenAsync(uint streamId, byte[] payload)
    {
        string host = "";
        int port = 0;
        try
        {
            using var doc = JsonDocument.Parse(payload);
            var root = doc.RootElement;
            host = root.TryGetProperty("host", out var h) ? h.GetString() ?? "" : "";
            port = root.TryGetProperty("port", out var p) && p.TryGetInt32(out int pv) ? pv : 0;
        }
        catch (Exception)
        {
            await SendTcpFrameAsync(TcpOpenErr, streamId, Encoding.UTF8.GetBytes("invalid_target"));
            return;
        }

        if (!ForwardTargetPolicy.IsAllowed(host, port, isUdp: false, out var ip) || ip == null)
        {
            await SendTcpFrameAsync(TcpOpenErr, streamId, Encoding.UTF8.GetBytes("target_rejected"));
            return;
        }
        if (tcpStreams.Count >= MaxTcpStreams || tcpStreams.ContainsKey(streamId))
        {
            await SendTcpFrameAsync(TcpOpenErr, streamId, Encoding.UTF8.GetBytes("limit_reached"));
            return;
        }

        TcpClient? client = null;
        try
        {
            client = new TcpClient(ip.AddressFamily) { NoDelay = true };
            using var connectTimeout = CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
            connectTimeout.CancelAfter(TimeSpan.FromSeconds(8));
            await client.ConnectAsync(ip, port, connectTimeout.Token);
            var state = new TcpStreamState(streamId, client, stop.Token);
            if (!tcpStreams.TryAdd(streamId, state))
            {
                state.Dispose();
                await SendTcpFrameAsync(TcpOpenErr, streamId, Encoding.UTF8.GetBytes("duplicate_stream"));
                return;
            }
            client = null;
            await SendTcpFrameAsync(TcpOpenOk, streamId, ReadOnlyMemory<byte>.Empty);
            _ = Task.Run(() => PumpTcpStreamAsync(state));
        }
        catch (Exception)
        {
            client?.Dispose();
            await SendTcpFrameAsync(TcpOpenErr, streamId, Encoding.UTF8.GetBytes("connect_failed"));
        }
    }

    private async Task PumpTcpStreamAsync(TcpStreamState state)
    {
        try
        {
            using var stream = state.Client.GetStream();
            var toRemote = Task.Run(async () =>
            {
                var buffer = new byte[MaxTcpPayload];
                try
                {
                    while (!state.Cancel.IsCancellationRequested)
                    {
                        int n = await stream.ReadAsync(buffer, state.Cancel.Token);
                        if (n == 0) { await SendTcpFrameAsync(TcpFin, state.Id, ReadOnlyMemory<byte>.Empty); return; }
                        await SendTcpFrameAsync(TcpData, state.Id, buffer.AsMemory(0, n));
                    }
                }
                catch (Exception) { CloseTcpStream(state.Id, sendRst: true); }
            });
            var toLocal = Task.Run(async () =>
            {
                try
                {
                    await foreach (var chunk in state.Outbound.Reader.ReadAllAsync(state.Cancel.Token))
                        await stream.WriteAsync(chunk, state.Cancel.Token);
                    try { state.Client.Client.Shutdown(SocketShutdown.Send); } catch (Exception) { }
                }
                catch (Exception) { CloseTcpStream(state.Id, sendRst: true); }
            });
            await Task.WhenAll(toRemote, toLocal);
        }
        catch (Exception) { }
        finally { CloseTcpStream(state.Id, sendRst: false); }
    }

    private async Task SendTcpFrameAsync(byte op, uint streamId, ReadOnlyMemory<byte> payload)
    {
        var ch = tcpChannel;
        if (ch == null || stop.IsCancellationRequested) return;
        var frame = new byte[5 + payload.Length];
        frame[0] = op;
        BinaryPrimitives.WriteUInt32LittleEndian(frame.AsSpan(1, 4), streamId);
        if (!payload.IsEmpty) payload.Span.CopyTo(frame.AsSpan(5));
        try
        {
            await tcpSendGate.WaitAsync(stop.Token);
            try
            {
                long deadline = Environment.TickCount64 + 15000;
                while (ch.bufferedAmount > 262144UL)
                {
                    if (Environment.TickCount64 >= deadline || stop.IsCancellationRequested) return;
                    await Task.Delay(1, stop.Token);
                }
                if (ch.readyState != RTCDataChannelState.open) return;
                ch.send(frame, 0, frame.Length);
            }
            finally { tcpSendGate.Release(); }
        }
        catch (Exception) { }
    }

    private void CloseTcpStream(uint streamId, bool sendRst)
    {
        if (tcpStreams.TryRemove(streamId, out var state))
        {
            state.Dispose();
            if (sendRst && !stop.IsCancellationRequested)
                _ = SendTcpFrameAsync(TcpRst, streamId, ReadOnlyMemory<byte>.Empty);
        }
    }

    private void CloseAllTcp()
    {
        foreach (var id in tcpStreams.Keys.ToArray()) CloseTcpStream(id, sendRst: false);
    }

    private async Task ForwardUdpDatagramAsync(uint flowId, IPAddress targetIp, int port, byte[] payload)
    {
        if (stop.IsCancellationRequested) return;
        UdpFlowState? flow;
        if (!udpFlows.TryGetValue(flowId, out flow))
        {
            if (udpFlows.Count >= MaxUdpFlows) return;
            var udp = new UdpClient(targetIp.AddressFamily);
            try { udp.EnableBroadcast = false; } catch (Exception) { }
            var created = new UdpFlowState(flowId, udp, stop.Token);
            if (!udpFlows.TryAdd(flowId, created))
            {
                created.Dispose();
                if (!udpFlows.TryGetValue(flowId, out flow)) return;
            }
            else
            {
                flow = created;
                _ = Task.Run(() => PumpUdpReceiveAsync(flow));
            }
        }
        flow.Touch();
        try { await flow.Udp.SendAsync(payload, new IPEndPoint(targetIp, port), flow.Cancel.Token); }
        catch (Exception) { CloseUdpFlow(flowId); }
    }

    private async Task PumpUdpReceiveAsync(UdpFlowState flow)
    {
        try
        {
            while (!flow.Cancel.IsCancellationRequested)
            {
                var result = await flow.Udp.ReceiveAsync(flow.Cancel.Token);
                flow.Touch();
                if (result.Buffer.Length > MaxUdpPayload) continue;
                var ch = udpChannel;
                if (ch == null || ch.readyState != RTCDataChannelState.open || ch.bufferedAmount > 524288UL) continue;
                var frame = new byte[5 + result.Buffer.Length];
                frame[0] = UdpDatagramH2C;
                BinaryPrimitives.WriteUInt32LittleEndian(frame.AsSpan(1, 4), flow.Id);
                Buffer.BlockCopy(result.Buffer, 0, frame, 5, result.Buffer.Length);
                await udpSendGate.WaitAsync(flow.Cancel.Token);
                try
                {
                    if (ch.readyState == RTCDataChannelState.open && ch.bufferedAmount <= 524288UL)
                        ch.send(frame, 0, frame.Length);
                }
                finally { udpSendGate.Release(); }
            }
        }
        catch (Exception) { }
        finally { CloseUdpFlow(flow.Id); }
    }

    private async Task ReapIdleUdpFlowsAsync()
    {
        try
        {
            while (!stop.IsCancellationRequested)
            {
                await Task.Delay(10000, stop.Token);
                long now = Environment.TickCount64;
                foreach (var kv in udpFlows)
                {
                    if (now - kv.Value.LastActiveMs > UdpIdleMs) CloseUdpFlow(kv.Key);
                }
            }
        }
        catch (Exception) { }
    }

    private void CloseUdpFlow(uint flowId)
    {
        if (udpFlows.TryRemove(flowId, out var flow)) flow.Dispose();
    }

    private void CloseAllUdp()
    {
        foreach (var id in udpFlows.Keys.ToArray()) CloseUdpFlow(id);
    }

    public void Dispose()
    {
        if (Interlocked.Exchange(ref disposed, 1) != 0) return;
        stop.Cancel();
        CloseAllTcp();
        CloseAllUdp();
        try { udpReaper?.Wait(500); } catch (Exception) { }
        stop.Dispose();
        tcpSendGate.Dispose();
        udpSendGate.Dispose();
    }

    private sealed class TcpStreamState(uint id, TcpClient client, CancellationToken parent) : IDisposable
    {
        internal readonly uint Id = id;
        internal readonly TcpClient Client = client;
        internal readonly CancellationTokenSource Cancel = CancellationTokenSource.CreateLinkedTokenSource(parent);
        internal readonly Channel<byte[]> Outbound = System.Threading.Channels.Channel.CreateBounded<byte[]>(new BoundedChannelOptions(TcpQueueDepth) { SingleReader = true, FullMode = BoundedChannelFullMode.Wait });
        private int disposed;
        public void Dispose()
        {
            if (Interlocked.Exchange(ref disposed, 1) != 0) return;
            try { Cancel.Cancel(); } catch (Exception) { }
            Outbound.Writer.TryComplete();
            try { Client.Dispose(); } catch (Exception) { }
            Cancel.Dispose();
        }
    }

    private sealed class UdpFlowState(uint id, UdpClient udp, CancellationToken parent) : IDisposable
    {
        internal readonly uint Id = id;
        internal readonly UdpClient Udp = udp;
        internal readonly CancellationTokenSource Cancel = CancellationTokenSource.CreateLinkedTokenSource(parent);
        private long lastActive = Environment.TickCount64;
        private int disposed;
        internal long LastActiveMs => Volatile.Read(ref lastActive);
        internal void Touch() => Volatile.Write(ref lastActive, Environment.TickCount64);
        public void Dispose()
        {
            if (Interlocked.Exchange(ref disposed, 1) != 0) return;
            try { Cancel.Cancel(); } catch (Exception) { }
            try { Udp.Dispose(); } catch (Exception) { }
            Cancel.Dispose();
        }
    }
}
