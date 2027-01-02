using System.Net.WebSockets;
using System.Text.Json;
using SIPSorcery.Net;
using VirtualDesktopClient.Shared;
using static VirtualDesktopClient.Shared.OfficePeer;

namespace Aasc.Streamer.BrowserMedia;

/// <summary>公网网关验证两类短期授权。客户端永远看不到插件管理凭据、TURN 密码或本地路径。</summary>
internal static class OfficeGateway
{
    internal static async Task ServeAsync(WebSocket signal, int port, OriginalAuthorization auth,
        OriginalConnectionGrant grants, string config, string controller, string mode, DateTime controllerEnd,
        DateTime hostEnd, CancellationToken cancel)
    {
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        using var plugin = new ClientWebSocket();
        plugin.Options.Proxy = null;
        // 实时撤权覆盖 ICE 协商和播放。失去目录监听时不得靠仍然可用的 UDP 套接字续播。
        TimeSpan remaining = (hostEnd < controllerEnd ? hostEnd : controllerEnd) - DateTime.UtcNow;
        if (remaining <= TimeSpan.Zero) throw new UnauthorizedAccessException();
        stop.CancelAfter(remaining < TimeSpan.FromHours(24) ? remaining : TimeSpan.FromHours(24));
        Task watch = auth.WatchAsync(stop.Token);
        Task flow = ConnectAsync(signal, plugin, port, grants, config, controller, mode, stop.Token);
        try
        {
            Task first = await Task.WhenAny(watch, flow);
            if (first == watch) stop.Cancel();
            await first;
        }
        catch (Exception error) when (!cancel.IsCancellationRequested)
        {
            // 只有网络路径类错误可以被对端用于中转回退。绝不向公网发送异常正文。
            string code = error switch
            {
                OfficeIceException ice => ice.Code,
                UnauthorizedAccessException => "permission",
                NotSupportedException => "unsupported",
                InvalidDataException { Message: "turn_disabled" } => "turn_disabled",
                _ => "closed"
            };
            using var deadline = new CancellationTokenSource(600);
            try { await SignalAsync(signal, new { type = "office.failed", error = code }, deadline.Token); }
            catch (Exception) { /* 对端可能已主动退出。 */ }
        }
        finally
        {
            stop.Cancel();
            plugin.Abort();
            signal.Abort();
            try { await Task.WhenAll(flow, watch); } catch (Exception) { }
        }
    }

    private static async Task ConnectAsync(WebSocket signal, ClientWebSocket plugin, int port,
        OriginalConnectionGrant grants, string config, string controller, string mode, CancellationToken cancel)
    {
        using var setup = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        setup.CancelAfter(TimeSpan.FromSeconds(55));
        CancellationToken deadline = setup.Token;
        await plugin.ConnectAsync(new Uri($"ws://127.0.0.1:{port}/session"), deadline);
        await SignalAsync(plugin, new { type = "session.challenge", protocol = 2 }, deadline);
        JsonElement prompt = await ExpectAsync(plugin, "session.challenge.ready", deadline);
        string challenge = prompt.GetProperty("data").GetString() ?? "";
        if (challenge.Length != 43) throw new UnauthorizedAccessException();
        await SignalAsync(signal, new { type = "office.challenge", challenge }, deadline);
        JsonElement answer = await ExpectAsync(signal, "office.authorize", deadline);
        string grant = answer.GetProperty("token").GetString() ?? "";
        if (!grants.VerifyPluginScope(grant, controller, challenge, "media")) throw new UnauthorizedAccessException();
        await SignalAsync(plugin, new { type = "session.authenticate", protocol = 2, kind = "relay.grant", token = grant }, deadline);
        JsonElement hello = await WaitForApprovalAsync(plugin, deadline);
        if (!hello.TryGetProperty("office", out JsonElement support) || support.ValueKind != JsonValueKind.True)
            throw new NotSupportedException();
        string stun = await StunAsync(config, deadline);
        await SignalAsync(signal, new { type = "office.gather" }, deadline);
        RTCIceServer? turn = null;
        if (mode != "direct")
        {
            // 当前路由只有控制端能指定 TURN 的传输方式。宿主必须在对端领完后再申请，不能代领。
            JsonElement selected = await ExpectAsync(signal, "office.turn", deadline);
            turn = await OriginalTunnelProgram.RequestTurn(config, controller, deadline);
            bool tcp = turn.urls.EndsWith("?transport=tcp", StringComparison.Ordinal);
            if (tcp != selected.GetProperty("tcp").GetBoolean() || (mode == "turn-tcp" && !tcp))
                throw new InvalidDataException("turn_route_mismatch");
        }
        await using var peer = new OfficePeer();
        using var abort = cancel.Register(peer.Abort);
        await peer.NegotiateAsync(signal, true, stun, turn, deadline);
        await peer.WriteAsync(OfficeRecord.Control, JsonSerializer.SerializeToUtf8Bytes(hello), deadline);
        using var live = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        Task[] tasks = [OfficeMessages.DeliverAsync(plugin, peer, live.Token),
            OfficeMessages.CaptureAsync(plugin, peer, live.Token), OfficePeer.WatchAsync(signal, live.Token)];
        try { await await Task.WhenAny(tasks); }
        finally
        {
            live.Cancel();
            plugin.Abort();
            peer.Abort();
            try { await Task.WhenAll(tasks); } catch (Exception) { }
        }
    }

    private static async Task<JsonElement> WaitForApprovalAsync(ClientWebSocket plugin, CancellationToken cancel)
    {
        string? pending = null;
        for (int round = 0; round < 82; round++)
        {
            using var doc = JsonDocument.Parse(await OriginalWebSocket.Receive(plugin, cancel));
            JsonElement obj = doc.RootElement;
            string type = OfficeRecord.MessageType(obj);
            if (type == "session.ready") return obj.Clone();
            if (type != "session.pending") throw new UnauthorizedAccessException();
            string? id = obj.GetProperty("id").GetString();
            if (!Guid.TryParseExact(id, "N", out _) || (pending != null && pending != id)) throw new UnauthorizedAccessException();
            pending = id;
            await SignalAsync(plugin, new { type = "assist.wait", id }, cancel);
        }
        throw new UnauthorizedAccessException();
    }

    internal static async Task<string> StunAsync(string config, CancellationToken cancel)
    {
        if (new FileInfo(config).Length > 32768) throw new InvalidDataException();
        using var json = JsonDocument.Parse(await File.ReadAllBytesAsync(config, cancel));
        if (json.RootElement.TryGetProperty("stunServer",out var value) && value.ValueKind == JsonValueKind.String &&
            value.GetString() is { Length: > 0 and <= 256 } configured) return configured;
        Uri relay = new(json.RootElement.GetProperty("relayUrl").GetString()!, UriKind.Absolute);
        return $"stun:{relay.Host}:{relay.Port}";
    }
}
