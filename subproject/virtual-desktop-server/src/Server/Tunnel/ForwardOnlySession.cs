using System.Net;
using System.Net.WebSockets;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using System.Threading.Channels;
using Aasc.Streamer.BrowserMedia;
using SIPSorcery.Net;
using VirtualDesktop.Server.Config;
using VirtualDesktop.Server.Desktop;
using VirtualDesktop.Server.Gateway;
using VirtualDesktopClient.Shared;
using static Aasc.Streamer.BrowserMedia.OriginalWebSocket;

namespace VirtualDesktop.Server.Tunnel;

/// <summary>每条已认证的 WSS 只协商一次。仅转发与独立桌面互斥，均不创建原厂套接字。</summary>
internal sealed class ForwardOnlySession(ServerConfig config, ForwardPolicy policy, LanTlsListener listener,
    X509Certificate2? host, string controller, WebSocket socket, SessionAccess access, DesktopHost desktops)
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
        bool desktop = Flag(offer, "desktop"), forward = Flag(offer, "forwardOnly");
        if (desktop == forward || (desktop && !access.Desktop) || (forward && !access.Forward))
        {
            string error = !desktop && !forward && !access.Desktop ? "forward_only_host" : "access_denied";
            await Send(socket, new { type = "operation.error", id, error }, null, first.Token);
            return;
        }

        string data = Required(offer, "data", 65536);
        bool rtp = Flag(offer, "desktopRtp");
        if (rtp && !desktop) throw new InvalidDataException("desktop_required");
        ValidateOffer(data, !reverse, rtp);
        DesktopMediaTracks? media = rtp ? new() : null;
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
            turn, enableForward: true, forwardOnly: true, restrictTarget: policy.Restrict)
        {
            Desktop = desktop ? (channel, token) => desktops.ServeAsync(channel, controller, access, token, cancel, media) : null,
            DesktopTracks = media == null ? null : media.Attach,
            DesktopForward = access.Forward && Flag(offer, "enableForward")
        };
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

    internal static void ValidateOffer(string data, bool lan, bool desktopRtp = false)
    {
        using JsonDocument json = JsonDocument.Parse(data, Strict);
        if (!RTCSessionDescriptionInit.TryParse(data, out RTCSessionDescriptionInit offer) || offer.type != RTCSdpType.offer)
            throw new InvalidDataException("invalid_offer");
        // 使用与 Peer 相同的解析器检查应用层媒体及所有作用域的候选，避免只检查增量 ICE。
        SDP description = SDP.ParseSDPDescription(offer.sdp);
        if (description.Media.Count != (desktopRtp ? 3 : 1) ||
            description.Media.Count(section => section.Media == SDPMediaTypesEnum.application) != 1)
            throw new InvalidDataException("data_channel_required");
        if (desktopRtp)
        {
            if (description.Media.Single(m => m.Media == SDPMediaTypesEnum.application).Transport != "UDP/DTLS/SCTP")
                throw new InvalidDataException("invalid_desktop_transport");
            foreach (SDPMediaTypesEnum type in new[] { SDPMediaTypesEnum.video, SDPMediaTypesEnum.audio })
            {
                SDPMediaAnnouncement[] tracks = description.Media.Where(m => m.Media == type).ToArray();
                if (tracks.Length != 1 || tracks[0].MediaStreamStatus != MediaStreamStatusEnum.RecvOnly ||
                    tracks[0].Transport is not ("UDP/TLS/RTP/SAVP" or "UDP/TLS/RTP/SAVPF") || !ValidFormats(tracks[0]))
                    throw new InvalidDataException("invalid_desktop_tracks");
            }
        }
        if (!lan) return;
        foreach (string candidate in description.IceCandidates ?? []) ValidateCandidate(candidate);
        foreach (SDPMediaAnnouncement section in description.Media)
            foreach (string candidate in section.IceCandidates ?? []) ValidateCandidate(candidate);
    }

    private static bool ValidFormats(SDPMediaAnnouncement track)
    {
        // SIPSorcery 会在 Opus 之外默认公布 telephone-event。它不属于可播放的音轨。
        if (track.MediaFormats.Count is < 1 or > 3) return false;
        int opus = 0;
        foreach (SDPAudioVideoMediaFormat format in track.MediaFormats.Values)
        {
            if (track.Media == SDPMediaTypesEnum.video)
            {
                if (!string.Equals(format.Rtpmap, "H264/90000", StringComparison.OrdinalIgnoreCase)) return false;
                continue;
            }
            if (string.Equals(format.Rtpmap, "opus/48000/2", StringComparison.OrdinalIgnoreCase)) opus++;
            else if (!string.Equals(format.Rtpmap, "telephone-event/8000", StringComparison.OrdinalIgnoreCase)) return false;
        }
        return track.Media == SDPMediaTypesEnum.video || opus == 1 && track.MediaFormats.Count <= 2;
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
