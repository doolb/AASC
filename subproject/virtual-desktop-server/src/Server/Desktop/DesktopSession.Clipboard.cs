using System.Security.Cryptography;
using System.Text;
using Aasc.Streamer.Plugin.RemoteGamepad;
using VirtualDesktop.Server.Platform;
using VirtualDesktopClient.Shared;

namespace VirtualDesktop.Server.Desktop;

internal sealed partial class DesktopSession
{
    private readonly SemaphoreSlim clipGate = new(1, 1);
    private string clipHash = "";
    private long sequence;
    private volatile bool subscribed;
    private Task? watcher;

    private static string Shareable(string? value)
    {
        if (value == null || value.Length > DesktopClipboard.TextLimit || value.Contains('\0') ||
            ClipboardImageTransfer.PrivateInvite(value) || value.TrimStart().StartsWith("aasc-bind://", StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("private_or_invalid_clipboard");
        return value;
    }

    private async Task ClipboardAsync(RemoteRequest request)
    {
        await clipGate.WaitAsync(Cancel);
        try
        {
            if (clipFiles != null && request.Type.StartsWith("clipboard.file", StringComparison.Ordinal))
            {
                await ReplyAsync(await clipFiles.ExecuteAsync(request, Cancel));
                return;
            }
            switch (request.Type)
            {
                case "clipboard.get": await ReadClipboardAsync(false, request.Id, false); return;
                case "clipboard.image.get": await ReadClipboardAsync(true, request.Id, false); return;
                case "clipboard.set":
                    await WriteClipboardAsync(Encoding.UTF8.GetBytes(Shareable(request.Data)), false, request.Id);
                    return;
                case "clipboard.image.binary" when request.BinaryData is { } bytes && ClipboardImageTransfer.HostCompatible(bytes):
                    await WriteClipboardAsync(bytes, true, request.Id);
                    return;
                case "clipboard.subscribe":
                    subscribed = request.Enabled == true;
                    if (subscribed && watcher == null) { watcher = WatchClipboardAsync(); background.Add(watcher); }
                    return;
                default: throw new InvalidDataException("unsupported_clipboard");
            }
        }
        finally { clipGate.Release(); }
    }

    private async Task WriteClipboardAsync(byte[] bytes, bool image, string? id)
    {
        await clipboard!.WriteAsync(bytes, image, Cancel);
        clipHash = Convert.ToHexString(SHA256.HashData(bytes));
        sequence++;
        await ReplyAsync(new { type = image ? "clipboard.image.accepted" : "clipboard.accepted", id, sequence, size = bytes.Length });
    }

    private async Task<bool> ReadClipboardAsync(bool image, string? id, bool automatic)
    {
        byte[] bytes = await clipboard!.ReadAsync(image, Cancel);
        if (image && !ClipboardImageTransfer.ValidHeader(bytes)) bytes = [];
        if (automatic && bytes.Length == 0) return false;
        string hash = Convert.ToHexString(SHA256.HashData(bytes));
        if (automatic && hash == clipHash) return true;
        string? text = image ? null : Shareable(new UTF8Encoding(false, true).GetString(bytes));
        clipHash = hash;
        sequence++;
        if (!image)
            await ReplyAsync(new { type = "clipboard.text", id, sequence, data = text });
        else
        {
            await ReplyAsync(new { type = "clipboard.image", id, sequence, size = bytes.Length });
            if (bytes.Length > 0) await BinaryAsync(4, bytes);
        }
        return true;
    }

    private async Task WatchClipboardAsync()
    {
        while (!Cancel.IsCancellationRequested)
        {
            await Task.Delay(1000, Cancel);
            if (!subscribed) continue;
            await clipGate.WaitAsync(Cancel);
            try
            {
                if (!subscribed) continue;
                if (clipFiles != null && grant.Has("files.read"))
                {
                    RemoteReply? notice = await clipFiles.ListAsync(null, true, Cancel);
                    if (notice != null) await ReplyAsync(notice);
                    if (clipFiles.HasDrop) continue;
                }
                if (!await ReadClipboardAsync(false, null, true))
                    await ReadClipboardAsync(true, null, true);
            }
            catch (Exception) when (!Cancel.IsCancellationRequested) { /* 其他应用锁住剪贴板或内容受保护，下一轮再读。 */ }
            finally { clipGate.Release(); }
        }
    }
}
