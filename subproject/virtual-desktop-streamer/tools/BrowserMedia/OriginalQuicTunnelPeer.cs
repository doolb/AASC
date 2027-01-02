using System.Buffers.Binary;
using System.Net;
using System.Net.Sockets;
using System.Text.Json;
using System.Threading.Channels;
using Aasc.Streamer.Plugin.RemoteGamepad;
using SIPSorcery.Net;
using VirtualDesktopClient.Shared;

namespace Aasc.Streamer.BrowserMedia;

/// <summary>
/// 基于 OfficeTransport（pion/ice/v4 IPv4+IPv6 双栈 + QUIC TLS 1.3）的宿主原协议与仅端口转发工作组件。
/// 复用与 OriginalTunnelPeer 完全一致的四通道、Discovery RTT、Plugin 辅助通道及 ForwardTunnelHost 语义。
/// </summary>
internal sealed class OriginalQuicTunnelPeer : IDisposable
{
    private const int QueueDepth = 256, MaxFrame = 16385;
    private readonly string stun;
    private readonly RTCIceServer? turn;
    private readonly Action<string, object?, string?> reply;
    private readonly CancellationTokenSource stop;
    private readonly OriginalProtocolTunnel? tunnel;
    private readonly int pluginPort;
    private readonly bool enableForward, forwardOnly;
    private readonly object gate = new();
    private readonly SemaphoreSlim signal = new(1, 1);
    private readonly Dictionary<string, ChannelState> channels = new(StringComparer.Ordinal);
    private readonly List<Task> readers = new();
    private OfficePeer? peer;
    private QuicTunnelMux? mux;
    private ForwardTunnelHost? forwardHost;
    private Channel<byte[]>? pluginInbound;
    private CancellationTokenSource? pluginCancel;
    private TcpClient? pluginSocket;
    private bool answered;
    private int failed, disposed;
    public bool Failed => Volatile.Read(ref failed) != 0;

    internal OriginalQuicTunnelPeer(string stun, Action<string, object?, string?> reply, CancellationTokenSource stop,
        RTCIceServer? turn = null, int pluginPort = 0, bool enableForward = false, bool forwardOnly = false,
        Dictionary<OriginalChannel, int>? testPorts = null, int discoveryPort = 0)
    {
        this.stun = stun;
        this.turn = turn;
        this.reply = reply;
        this.stop = stop;
        this.pluginPort = pluginPort;
        this.enableForward = enableForward || forwardOnly;
        this.forwardOnly = forwardOnly;
        tunnel = forwardOnly ? null : (testPorts == null
            ? new OriginalProtocolTunnel(SendAsync)
            : new OriginalProtocolTunnel(testPorts, discoveryPort, SendAsync));
    }

    internal async Task SignalAsync(byte[] bytes)
    {
        if (bytes.Length > 131072) throw new InvalidDataException("original_signal_too_large");
        await signal.WaitAsync(stop.Token);
        try
        {
            using var json = JsonDocument.Parse(bytes);
            var root = json.RootElement;
            string type = root.GetProperty("type").GetString() ?? "";
            string data = root.GetProperty("data").GetString() ?? "";
            if (data.Length > 65536) throw new InvalidDataException("original_signal_too_large");
            switch (type)
            {
                case "rtc.offer":
                    if (answered || string.IsNullOrWhiteSpace(data)) throw new InvalidDataException("invalid_original_offer");
                    answered = true;
                    await StartQuicHandshakeAsync(data);
                    break;
                case "rtc.ice":
                    // QUIC 模式在 offer/answer 已一次性交换完整候选列表，忽略冗余 Trickle ICE。
                    break;
                default:
                    throw new InvalidDataException("invalid_original_signal");
            }
        }
        finally { signal.Release(); }
    }

    private async Task StartQuicHandshakeAsync(string remoteCandidatesJson)
    {
        var officePeer = new OfficePeer();
        peer = officePeer;
        using var abort = stop.Token.Register(officePeer.Abort);
        string localCandidates;
        try
        {
            localCandidates = await officePeer.StartTunnelGatherAsync(server: true, stun, turn, stop.Token);
        }
        catch (OfficeIceException)
        {
            Fail("original_ice_disconnected");
            return;
        }
        // 先将本端双栈候选 JSON 通过 rtc.answer 发给控制端，随后异步完成 ICE + QUIC 建连。
        reply("rtc.answer", localCandidates, null);
        lock (gate)
        {
            readers.Add(Task.Run(() => CompleteAndServeAsync(officePeer, remoteCandidatesJson)));
        }
    }

    private async Task CompleteAndServeAsync(OfficePeer officePeer, string remoteCandidatesJson)
    {
        try
        {
            await officePeer.CompleteTunnelAsync(remoteCandidatesJson, turn, stop.Token);
            if (!stop.IsCancellationRequested) reply("rtc.state", "connected", null);

            var quicMux = new QuicTunnelMux(officePeer, stop.Token, _ => Fail("original_ice_disconnected"));
            mux = quicMux;

            IEnumerable<string> coreLabels = forwardOnly
                ? ["Discovery"]
                : Enum.GetNames<OriginalChannel>().Append("Discovery");
            foreach (string label in coreLabels)
            {
                var ch = quicMux.OpenChannel(label);
                RegisterChannel(ch);
            }
            if (!forwardOnly && pluginPort is >= 1024 and <= 65535)
            {
                var pluginChannel = quicMux.OpenChannel("Plugin");
                RegisterPluginChannel(pluginChannel);
            }
            if (enableForward)
            {
                forwardHost = new ForwardTunnelHost(stop.Token);
                forwardHost.AttachTcp(quicMux.OpenChannel("ForwardTcp"));
                forwardHost.AttachUdp(quicMux.OpenChannel("ForwardUdp"));
            }

            await quicMux.RunReadLoopAsync();
        }
        catch (OperationCanceledException) when (stop.IsCancellationRequested) { }
        catch (Exception)
        {
            Fail("original_ice_disconnected");
        }
    }

    private void RegisterChannel(ITunnelChannel channel)
    {
        if (stop.IsCancellationRequested) return;
        OriginalChannel? name = null;
        if (channel.Label != "Discovery")
        {
            if (!Enum.TryParse(channel.Label, out OriginalChannel parsed) || !Enum.IsDefined(typeof(OriginalChannel), parsed) || parsed.ToString() != channel.Label)
            { Fail("invalid_original_channel"); return; }
            name = parsed;
        }
        var state = new ChannelState(channel, name);
        lock (gate)
        {
            if (channels.ContainsKey(channel.Label)) { Fail("duplicate_original_channel"); return; }
            channels.Add(channel.Label, state);
        }
        channel.MessageReceived += data =>
        {
            if (stop.IsCancellationRequested) return;
            bool open = state.Name.HasValue && !state.Ready && data.Length == 1 &&
                (data[0] == 3 || (state.Name == OriginalChannel.Audio && data[0] == 6) || (state.Name == OriginalChannel.Input && data[0] == 8));
            if (data.Length < 1 || data.Length > MaxFrame || (!state.Ready && !open) || !state.Input.Writer.TryWrite(data))
                Fail("invalid_or_overflow_original_frame");
        };
        channel.Closed += () => { if (!stop.IsCancellationRequested) Fail("original_channel_closed"); };
        lock (gate) readers.Add(RunChannelAsync(state));
    }

    private void RegisterPluginChannel(ITunnelChannel channel)
    {
        if (stop.IsCancellationRequested) return;
        var inbound = Channel.CreateBounded<byte[]>(new BoundedChannelOptions(1024) { SingleReader = true, FullMode = BoundedChannelFullMode.Wait });
        var localCancel = CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
        var sending = new SemaphoreSlim(1, 1);
        lock (gate)
        {
            pluginInbound = inbound;
            pluginCancel = localCancel;
        }
        void AbortPluginOnly()
        {
            try { localCancel.Cancel(); } catch (Exception) { }
            inbound.Writer.TryComplete();
            TcpClient? activeSocket;
            lock (gate) { activeSocket = pluginSocket; pluginSocket = null; }
            try { activeSocket?.Dispose(); } catch (Exception) { }
        }
        channel.MessageReceived += data =>
        {
            if (localCancel.IsCancellationRequested) return;
            if (data.Length < 1 || data.Length > MaxFrame || !inbound.Writer.TryWrite(data))
                AbortPluginOnly();
        };
        channel.Closed += AbortPluginOnly;
        lock (gate) readers.Add(RunPluginChannelAsync(channel, inbound, sending, localCancel, AbortPluginOnly));
    }

    private async Task RunPluginChannelAsync(ITunnelChannel channel, Channel<byte[]> inbound, SemaphoreSlim sending,
        CancellationTokenSource localCancel, Action abortPlugin)
    {
        async Task SendPluginFrameAsync(byte[] frame)
        {
            await sending.WaitAsync(localCancel.Token);
            try
            {
                long deadline = Environment.TickCount64 + 20000;
                while (channel.BufferedAmount > 262144UL)
                {
                    if (Environment.TickCount64 >= deadline) throw new TimeoutException("plugin_channel_backpressure");
                    await Task.Delay(1, localCancel.Token);
                }
                if (!channel.IsOpen) throw new IOException("plugin_channel_closed");
                channel.Send(frame);
            }
            finally { sending.Release(); }
        }
        try
        {
            byte[] openCommand = await inbound.Reader.ReadAsync(localCancel.Token);
            if (openCommand.Length != 1 || openCommand[0] != 3) return;
            var tcp = new TcpClient { NoDelay = true };
            lock (gate)
            {
                if (localCancel.IsCancellationRequested) { tcp.Dispose(); return; }
                pluginSocket = tcp;
            }
            await tcp.ConnectAsync(IPAddress.Loopback, pluginPort, localCancel.Token);
            await SendPluginFrameAsync([2]);
            using var stream = tcp.GetStream();
            var toRemote = Task.Run(async () =>
            {
                var buffer = new byte[MaxFrame - 1];
                try
                {
                    while (!localCancel.IsCancellationRequested)
                    {
                        int n = await stream.ReadAsync(buffer, localCancel.Token);
                        if (n == 0) { await SendPluginFrameAsync([1]); return; }
                        var frame = new byte[n + 1]; frame[0] = 0; Buffer.BlockCopy(buffer, 0, frame, 1, n);
                        await SendPluginFrameAsync(frame);
                    }
                }
                catch (Exception) { abortPlugin(); }
            });
            var toLocal = Task.Run(async () =>
            {
                try
                {
                    await foreach (var frame in inbound.Reader.ReadAllAsync(localCancel.Token))
                    {
                        if (frame.Length == 1 && frame[0] == 1) { try { tcp.Client.Shutdown(SocketShutdown.Send); } catch (Exception) { } return; }
                        if (frame.Length <= 1 || frame[0] != 0) { abortPlugin(); return; }
                        await stream.WriteAsync(frame.AsMemory(1), localCancel.Token);
                    }
                }
                catch (Exception) { abortPlugin(); }
            });
            await Task.WhenAll(toRemote, toLocal);
        }
        catch (Exception) { }
        finally
        {
            abortPlugin();
            localCancel.Dispose();
            sending.Dispose();
        }
    }

    private async Task RunChannelAsync(ChannelState state)
    {
        try
        {
            if (state.Name.HasValue)
            {
                byte[] command = await state.Input.Reader.ReadAsync(stop.Token);
                bool opusOpen = state.Name == OriginalChannel.Audio && command.Length == 1 && command[0] == 6;
                bool inputCapOpen = state.Name == OriginalChannel.Input && command.Length == 1 && command[0] == 8;
                if (!opusOpen && !inputCapOpen && (command.Length != 1 || command[0] != 3)) throw new InvalidDataException("original_open_required");
                if (opusOpen) state.AudioOpus = new OriginalTunnelPeer.AudioOpusStreamEncoder();
                if (inputCapOpen) state.InputBitrateCap = new OriginalTunnelPeer.InputBitrateCapFilter(1_048_576);
                if (tunnel == null) throw new InvalidOperationException("forward_only_mode");
                await tunnel.OpenAsync(state.Name.Value);
            }
            state.Ready = true;
            await SendAsync(state.Name, [2]);
            state.OutboundReady.TrySetResult();
            await foreach (var data in state.Input.Reader.ReadAllAsync(stop.Token))
            {
                if (!state.Name.HasValue && data.Length == 9 && data[0] == 4)
                {
                    var pong = new byte[9]; pong[0] = 5; Buffer.BlockCopy(data, 1, pong, 1, 8);
                    await SendAsync(null, pong);
                    continue;
                }
                if (tunnel != null) await tunnel.ReceiveAsync(state.Name, data);
            }
        }
        catch (OperationCanceledException) when (stop.IsCancellationRequested) { }
        catch (Exception) { Fail("original_channel_failed"); }
    }

    private async Task SendAsync(OriginalChannel? name, byte[] data)
    {
        string label = name?.ToString() ?? "Discovery";
        ChannelState state;
        lock (gate) { if (!channels.TryGetValue(label, out state!)) throw new InvalidOperationException("original_channel_not_open"); }
        if (data.Length != 1 || data[0] != 2) await state.OutboundReady.Task.WaitAsync(stop.Token);
        await state.Sending.WaitAsync(stop.Token);
        try
        {
            if (name == OriginalChannel.Input && state.InputBitrateCap != null && !(data.Length == 1 && data[0] == 2))
            {
                if (data.Length == 1 && data[0] == 1) await SendFrameLockedAsync(name, state, data);
                else if (data.Length > 1 && data[0] == 0)
                    foreach (var packet in state.InputBitrateCap.FilterTcpChunk(data.AsSpan(1)))
                        await SendFrameLockedAsync(name, state, packet);
                else throw new InvalidDataException("invalid_input_tunnel_frame");
                return;
            }
            if (name == OriginalChannel.Audio && state.AudioOpus != null && !(data.Length == 1 && data[0] == 2))
            {
                if (data.Length == 1 && data[0] == 1)
                {
                    if (state.AudioOpus.FlushSilence() is { } silence) await SendFrameLockedAsync(name, state, silence);
                    await SendFrameLockedAsync(name, state, data);
                }
                else if (data.Length > 1 && data[0] == 0)
                    foreach (var packet in state.AudioOpus.EncodeTcpChunk(data.AsSpan(1)))
                        await SendFrameLockedAsync(name, state, packet);
                else throw new InvalidDataException("invalid_audio_tunnel_frame");
                return;
            }
            await SendFrameLockedAsync(name, state, data);
        }
        finally { state.Sending.Release(); }
    }

    private async Task SendFrameLockedAsync(OriginalChannel? name, ChannelState state, byte[] data)
    {
        long deadline = Environment.TickCount64 + 10000;
        ulong maxBuffered = name == OriginalChannel.Video ? 131072UL : 262144UL;
        while (state.Channel.BufferedAmount > maxBuffered)
        {
            if (Environment.TickCount64 >= deadline) { Fail("original_channel_backpressure"); throw new TimeoutException("original_channel_backpressure"); }
            await Task.Delay(1, stop.Token);
        }
        if (!state.Channel.IsOpen) { Fail("original_channel_closed"); throw new InvalidOperationException("original_channel_closed"); }
        state.Channel.Send(data);
    }

    private void Fail(string error)
    {
        if (stop.IsCancellationRequested || Interlocked.Exchange(ref failed, 1) != 0) return;
        reply("rtc.error", null, error);
        stop.Cancel();
        mux?.CloseAll();
        peer?.Abort();
        forwardHost?.Dispose();
        tunnel?.Dispose();
    }

    internal async Task StopAsync()
    {
        Dispose();
        Task[] pending;
        lock (gate) pending = readers.ToArray();
        try { await Task.WhenAll(pending); } catch (Exception) { }
        if (forwardHost != null) await forwardHost.StopAsync();
        if (tunnel != null) try { await tunnel.StopAsync(); } catch (Exception) { }
        if (peer != null) try { await peer.DisposeAsync(); } catch (Exception) { }
    }

    public void Dispose()
    {
        if (Interlocked.Exchange(ref disposed, 1) != 0) return;
        stop.Cancel();
        mux?.CloseAll();
        peer?.Abort();
        forwardHost?.Dispose();
        tunnel?.Dispose();
        lock (gate)
        {
            foreach (var ch in channels.Values) { ch.Input.Writer.TryComplete(); ch.AudioOpus?.Dispose(); }
            pluginInbound?.Writer.TryComplete();
            try { pluginCancel?.Cancel(); } catch (Exception) { }
            try { pluginSocket?.Dispose(); } catch (Exception) { }
            pluginSocket = null;
        }
    }

    private sealed class ChannelState(ITunnelChannel channel, OriginalChannel? name)
    {
        internal readonly ITunnelChannel Channel = channel;
        internal readonly OriginalChannel? Name = name;
        internal readonly Channel<byte[]> Input = System.Threading.Channels.Channel.CreateBounded<byte[]>(new BoundedChannelOptions(QueueDepth) { SingleReader = true, FullMode = BoundedChannelFullMode.Wait });
        internal readonly SemaphoreSlim Sending = new(1, 1);
        internal readonly TaskCompletionSource OutboundReady = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal OriginalTunnelPeer.AudioOpusStreamEncoder? AudioOpus;
        internal OriginalTunnelPeer.InputBitrateCapFilter? InputBitrateCap;
        internal volatile bool Ready;
    }
}
