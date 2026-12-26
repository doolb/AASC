using System.Net;
using System.Net.WebSockets;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using System.Threading.Channels;
using Aasc.Streamer.BrowserMedia;
using SIPSorcery.Net;
using VirtualDesktop.Server.Config;
using VirtualDesktop.Server.Gateway;
using VirtualDesktopClient.Shared;
using static Aasc.Streamer.BrowserMedia.OriginalWebSocket;

namespace VirtualDesktop.Server.Tunnel;

/// <summary>每条已认证的 WSS 只接受一次仅转发协商，不创建原厂桌面、发现或插件套接字。</summary>
internal sealed class ForwardOnlySession(ServerConfig config, ForwardPolicy policy, LanTlsListener listener,
    X509Certificate2? host, string controller, WebSocket socket)
{
    private static readonly JsonDocumentOptions Strict = new() { AllowDuplicateProperties = false };
    private readonly bool reverse = listener.Mode == Entry.Reverse;
    private readonly Channel<object> replies = Channel.CreateBounded<object>(new BoundedChannelOptions(256)
        { SingleReader = true, FullMode = BoundedChannelFullMode.Wait });

    internal async Task RunAsync(CancellationToken cancel)
    {
        using CancellationTokenSource first = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        first.CancelAfter(TimeSpan.FromSeconds(15));
        using JsonDocument request = JsonDocument.Parse(await Receive(socket, first.Token), Strict);
        JsonElement offer = request.RootElement;
        string id = Required(offer, "id", 128);
        if (Required(offer, "type", 32) != "rtc.original.offer") throw new InvalidDataException("offer_required");
        if (!Flag(offer, "forwardOnly"))
        {
            await Send(socket, new { type = "operation.error", id, error = "forward_only_host" }, null, first.Token);
            return;
        }

        string data = Required(offer, "data", 65536);
        ValidateOffer(data, !reverse);
        bool useTurn = Flag(offer, "allowTurn");
        if (useTurn && (!reverse || !config.Relay.AllowTurn))
        {
            await Send(socket, new { type = "rtc.error", id, error = "turn_disabled" }, null, first.Token);
            return;
        }
        (IPAddress bind, RTCIceServer? turn) = await MediaPathAsync(useTurn, cancel);
        using CancellationTokenSource lifetime = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        using CancellationTokenSource peerStop = CancellationTokenSource.CreateLinkedTokenSource(lifetime.Token);
        void Reply(string type, object? data, string? error)
        {
            if (lifetime.IsCancellationRequested) return;
            if (!replies.Writer.TryWrite(new { type, id, data, error })) lifetime.Cancel();
            if (type == "rtc.error") replies.Writer.TryComplete();
        }

        // Peer 的终止回调先排队 rtc.error，独立写循环将错误发完再中断读循环。
        using OriginalTunnelPeer peer = new(bind, 0, reverse ? config.Relay.Stun : "", Reply, peerStop,
            turn, enableForward: true, forwardOnly: true, restrictTarget: policy.Restrict);
        Task writer = WriteAsync(lifetime);
        try
        {
            await SignalAsync(peer, "rtc.offer", data);
            for (int i = 1; i < 512; i++)
            {
                using JsonDocument next = JsonDocument.Parse(await Receive(socket, lifetime.Token), Strict);
                JsonElement message = next.RootElement;
                if (Required(message, "id", 128) != id) throw new InvalidDataException("wrong_id");
                switch (Required(message, "type", 32))
                {
                    case "rtc.original.ice":
                        string ice = Required(message, "data", 65536);
                        if (!reverse)
                        {
                            using JsonDocument candidate = JsonDocument.Parse(ice, Strict);
                            ValidateCandidate(Required(candidate.RootElement, "candidate", 1024));
                        }
                        await SignalAsync(peer, "rtc.ice", ice);
                        break;
                    case "rtc.original.stop":
                        peerStop.Cancel();
                        replies.Writer.TryWrite(new { type = "original.stopped", id });
                        return;
                    default:
                        throw new InvalidDataException("invalid_signal");
                }
            }
            throw new InvalidDataException("signal_limit");
        }
        finally
        {
            peerStop.Cancel();
            replies.Writer.TryComplete();
            lifetime.CancelAfter(TimeSpan.FromSeconds(2));
            await peer.StopAsync();
            await writer;
        }
    }

    private async Task WriteAsync(CancellationTokenSource lifetime)
    {
        try
        {
            await foreach (object message in replies.Reader.ReadAllAsync(lifetime.Token))
            {
                using CancellationTokenSource timeout = CancellationTokenSource.CreateLinkedTokenSource(lifetime.Token);
                timeout.CancelAfter(TimeSpan.FromSeconds(10));
                await Send(socket, message, null, timeout.Token);
            }
        }
        finally { lifetime.Cancel(); }
    }

    private async Task<(IPAddress Address, RTCIceServer? Turn)> MediaPathAsync(bool useTurn, CancellationToken cancel)
    {
        if (!reverse) return (listener.Endpoint.Address, null);
        Uri devices = new(config.Relay.DevicesUrl);
        RTCIceServer? turn = useTurn
            ? await RelayTurnClient.RequestAsync(devices, config.Relay.Pin, host!, controller, cancel)
            : null;
        IPAddress bind = await MediaSourceAddress.ChooseAsync(devices.DnsSafeHost, devices.Port, cancel, turn?.urls);
        return (bind, turn);
    }

    private static Task SignalAsync(OriginalTunnelPeer peer, string type, string data) =>
        peer.SignalAsync(JsonSerializer.SerializeToUtf8Bytes(new { type, data }));

    private static bool Flag(JsonElement root, string key) =>
        root.TryGetProperty(key, out JsonElement flag) && flag.ValueKind == JsonValueKind.True;

    private static string Required(JsonElement root, string key, int max) =>
        root.GetProperty(key).GetString() is string value && value.Length > 0 && value.Length <= max
            ? value : throw new InvalidDataException("invalid_signal");

    internal static void ValidateOffer(string data, bool lan)
    {
        using JsonDocument json = JsonDocument.Parse(data, Strict);
        if (!RTCSessionDescriptionInit.TryParse(data, out RTCSessionDescriptionInit offer) || offer.type != RTCSdpType.offer)
            throw new InvalidDataException("invalid_offer");
        // 使用与 Peer 相同的解析器检查应用层媒体及所有作用域的候选，避免只检查增量 ICE。
        SDP description = SDP.ParseSDPDescription(offer.sdp);
        if (description.Media.Count != 1 || description.Media[0].Media != SDPMediaTypesEnum.application)
            throw new InvalidDataException("data_channel_required");
        if (!lan) return;
        foreach (string candidate in description.IceCandidates ?? []) ValidateCandidate(candidate);
        foreach (string candidate in description.Media[0].IceCandidates ?? []) ValidateCandidate(candidate);
    }

    internal static void ValidateCandidate(string candidate)
    {
        string[] fields = candidate.Split(' ', StringSplitOptions.RemoveEmptyEntries);
        if (fields.Length < 8 || candidate.Any(char.IsControl) || !fields[2].Equals("udp", StringComparison.OrdinalIgnoreCase) ||
            fields[6] != "typ" || fields[7] != "host" || !IPAddress.TryParse(fields[4], out IPAddress? address) ||
            !ServerConfig.Local(address) || !ushort.TryParse(fields[5], out ushort port) || port == 0)
            throw new InvalidDataException("invalid_lan_candidate");
    }
}
