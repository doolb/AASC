using System.Net.WebSockets;
using System.Text.Json;

namespace Aasc.Streamer.Plugin.RemoteGamepad;

/// <summary>原版手机分享的最小适配层。这个房间中没有任何桌面操作、账户或转发路由。</summary>
internal sealed partial class MobileShareRoom(Func<byte[], bool> authorizeLocal, Action ended)
{
    private static readonly JsonSerializerOptions Wire = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        AllowDuplicateProperties = false,
        MaxDepth = 4
    };

    private static async Task<RemoteRequest> ReadAsync(WebSocket socket, CancellationToken token, int seconds)
    {
        using CancellationTokenSource timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
        timeout.CancelAfter(TimeSpan.FromSeconds(seconds));
        byte[] data = new byte[2048];
        int count = 0;
        while (count < data.Length)
        {
            ValueWebSocketReceiveResult part = await socket.ReceiveAsync(data.AsMemory(count), timeout.Token);
            if (part.MessageType != WebSocketMessageType.Text) throw new EndOfStreamException();
            count += part.Count;
            if (part.EndOfMessage) return JsonSerializer.Deserialize<RemoteRequest>(data.AsSpan(0, count), Wire)
                ?? throw new InvalidDataException("invalid_message");
        }
        throw new InvalidDataException("message_too_large");
    }

    internal async Task ServeAsync(WebSocket socket, bool viewer, CancellationToken cancel)
    {
        SemaphoreSlim sending = new(1, 1);
        RemoteRequest first = await ReadAsync(socket, cancel, 5);
        if (!viewer)
        {
            if (first.Type == "mobile.join") await MobileJoinAsync(first, socket, sending, cancel);
            return;
        }
        if (first.Type != "mobile.viewer" || first.Protocol != 2 || first.Token is not {Length: 64} ||
            !authorizeLocal(Convert.FromHexString(first.Token))) return;
        try
        {
            await ReplyAsync(socket, sending, new() { Type = "mobile.ready" }, cancel);
            while (!cancel.IsCancellationRequested)
            {
                RemoteRequest command = await ReadAsync(socket, cancel, 120);
                if (command.Type is not ("mobile.invite" or "mobile.accept" or "mobile.pulse" or "mobile.end")) break;
                await MobileCommandAsync(socket, sending, command, cancel);
            }
        }
        finally { LeaveMobile(socket); ended(); }
    }

    private static Task ReplyAsync(WebSocket socket, SemaphoreSlim gate, RemoteReply message, CancellationToken cancel) =>
        WriteAsync(socket, gate, JsonSerializer.SerializeToUtf8Bytes(new { message.Type, message.Id, message.Error, message.Data }, Wire),
            WebSocketMessageType.Text, cancel);

    private static Task BinaryAsync(WebSocket socket, SemaphoreSlim gate, byte[] bytes, byte kind, int protocol, CancellationToken cancel)
    {
        if (kind != 0 || protocol != 1 || bytes.Length == 0 || bytes[0] != 5) throw new InvalidDataException("invalid_packet");
        return WriteAsync(socket, gate, bytes, WebSocketMessageType.Binary, cancel);
    }

    private static async Task WriteAsync(WebSocket socket, SemaphoreSlim gate, byte[] bytes, WebSocketMessageType type, CancellationToken cancel)
    {
        using CancellationTokenSource timeout = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        timeout.CancelAfter(TimeSpan.FromSeconds(2));
        await gate.WaitAsync(timeout.Token);
        try { await socket.SendAsync(bytes.AsMemory(), type, true, timeout.Token); }
        finally { gate.Release(); }
    }
}
