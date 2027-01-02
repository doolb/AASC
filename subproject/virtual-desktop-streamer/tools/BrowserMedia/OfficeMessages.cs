using System.Net.WebSockets;
using System.Text.Json;
using VirtualDesktopClient.Shared;
using static VirtualDesktopClient.Shared.OfficeRecord;

namespace Aasc.Streamer.BrowserMedia;

/// <summary>办公网关只桥接已获授权的插件业务消息。插件还会对每条请求检查具体权限和有效期。</summary>
internal static class OfficeMessages
{
    // 不接受任意 session、管理、RTC、原协议或端口转发命令。往后增加插件能力必须在此显式开放。
    private static bool Allowed(string type, JsonElement request) => type switch
    {
        "session.ping" or "office.start" or "office.ack" or "office.sync" or "video.stop" or
        "audio.start" or "audio.stop" or "desktop.snapshot" or "input.send" or "input.release" or
        "input.touch" or "window.list" or "window.activate" or "window.release" or
        "window.resize" or "window.crop" or "telemetry.start" or
        "display.resolution.status" or "display.resolution.match" or "display.resolution.restore" or
        "annotation.open" or "annotation.join" or "annotation.leave" or "annotation.stroke" or "annotation.clear" or
        "security.status" or "security.lock" or "security.arm" or "security.disarm" or "security.mute" or
        "security.restore" or "shortcut.list" or "shortcut.launch" or "shortcut.wake" or
        "monitor.session.status" or "monitor.session.add" or "monitor.session.mode" or "monitor.session.end" or
        "monitor.status" or "monitor.ensure" or "monitor.add" or "monitor.remove" or "monitor.mode" or
        "power.sleep" or "file.list" or "file.get" or "file.read" or "file.put" or "file.write" or
        "file.finish" or "file.cancel" or "file.pause" or "file.resume" or "clipboard.get" or
        "clipboard.set" or "clipboard.subscribe" or "clipboard.image.get" or "clipboard.image.binary" or
        "clipboard.files.get" or "clipboard.file.read" or "clipboard.file.put" or "clipboard.file.write" or
        "clipboard.file.finish" or "clipboard.files.commit" => true,
        "config.set" => !request.TryGetProperty("scope", out var scope) ||
            scope.GetString() is "input.pointerMode" or "display.virtual" or "access.shortcuts" or "desktop.x11Display" or "desktop.monitor",
        _ => false
    };

    internal static WebSocketMessageType Check(OfficeRecord frame)
    {
        if (frame.Kind == BulkBinary && frame.Data.Length is > 1 and <= 8388609 && frame.Data[0] == 4)
            return WebSocketMessageType.Binary;
        if (frame.Kind is not (Control or BulkText or Motion or PointerFence) || frame.Data.Length > 1024 * 1024)
            throw new InvalidDataException("办公请求类型或长度不合法");
        using var json = JsonDocument.Parse(frame.Data);
        JsonElement request = json.RootElement;
        string type = MessageType(request);
        if (!Allowed(type, request) || Bulk(type) != (frame.Kind == BulkText))
            throw new InvalidDataException("该请求不能在此办公通道使用");
        if (frame.Kind == Motion && (type != "input.send" || request.GetProperty("kind").GetString() != "MouseMove"))
            throw new InvalidDataException("数据报仅限绝对移动");
        if (frame.Kind == PointerFence && type is not ("input.send" or "input.release"))
            throw new InvalidDataException("无效输入边界");
        return WebSocketMessageType.Text;
    }

    internal static async Task DeliverAsync(WebSocket plugin, OfficePeer peer, CancellationToken cancel)
    {
        while (true)
        {
            OfficeRecord record = await peer.ReadAsync(cancel);
            await plugin.SendAsync(record.Data.AsMemory(), Check(record), true, cancel);
        }
    }

    internal static async Task CaptureAsync(WebSocket plugin, OfficePeer peer, CancellationToken cancel)
    {
        byte[] block = new byte[65536];
        using var buffer = new MemoryStream();
        using var opus = new OpusAudio(96000);
        var packets = new List<byte[]>();
        while (true)
        {
            buffer.SetLength(0);
            ValueWebSocketReceiveResult part;
            do
            {
                part = await plugin.ReceiveAsync(block.AsMemory(), cancel);
                if (part.MessageType == WebSocketMessageType.Close) return;
                if (buffer.Length + part.Count > Limit(BulkBinary)) throw new InvalidDataException("办公消息过长");
                buffer.Write(block, 0, part.Count);
            } while (!part.EndOfMessage);
            if (buffer.Length == 0) throw new InvalidDataException("办公空消息");
            Memory<byte> data = buffer.GetBuffer().AsMemory(0, (int)buffer.Length);
            if (part.MessageType == WebSocketMessageType.Text)
            {
                using var doc = JsonDocument.Parse(data);
                string type = MessageType(doc.RootElement);
                if (type is "audio.ready" or "audio.stopped") opus.Reset();
                await peer.WriteAsync(Bulk(type) ? BulkText : Control, data, cancel);
                continue;
            }
            switch (data.Span[0])
            {
                case 1:
                    packets.Clear();
                    opus.Feed(data.Span[1..], packets.Add);
                    foreach (byte[] packet in packets) await peer.WriteAsync(Opus, packet, cancel);
                    break;
                case 3: case 4:
                    await peer.WriteAsync(BulkBinary, data, cancel);
                    break;
                case 5 when data.Span[1..].StartsWith("VDF1"u8):
                    await peer.WriteAsync(Display, data, cancel);
                    break;
                default:
                    throw new InvalidDataException("非办公媒体帧");
            }
        }
    }
}
