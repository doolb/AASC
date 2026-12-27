using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using VirtualDesktop.Server.Desktop;
using VirtualDesktop.Server.Platform;
using VirtualDesktopClient.Shared;

namespace ServerTests;

internal static partial class Suite
{
    private static async Task ClipboardFileTestsAsync(DesktopProbe probe, string root, string folder, CancellationToken cancel)
    {
        Reject(() => DesktopClipboard.DecodeFileUris("file://host/share/a.txt"u8.ToArray()), "远程文件地址");
        Reject(() => DesktopClipboard.DecodeFileUris("https://example.invalid/"u8.ToArray()), "网络地址");
        byte[] drop = DesktopClipboard.EncodeDropFiles([@"C:\临时\图 1.png", @"C:\temp\a.bin"]);
        Check(drop[0] == 20 && drop[16] == 1 &&
            Encoding.Unicode.GetString(drop, 20, drop.Length - 20) == "C:\\临时\\图 1.png\0C:\\temp\\a.bin\0\0", "Windows DROPFILES 编码");
        using DesktopClipboard local = DesktopClipboard.TryOpen()!;
        PluginSessionClient session = probe.Session;
        async Task<JsonElement> Rpc(object packet, string type, string id)
        {
            await session.SendAsync(packet);
            return await probe.ExpectAsync(type, id, cancel);
        }

        string path = Path.Combine(root, "中文 %样本.bin");
        byte[] source = RandomNumberGenerator.GetBytes(70663);
        await File.WriteAllBytesAsync(path, source, cancel);
        await local.WriteAsync(Encoding.UTF8.GetBytes(new Uri(path).AbsoluteUri), false, cancel);
        JsonElement empty = await Rpc(new { type = "clipboard.files.get", id = "cfile-empty" }, "clipboard.files", "cfile-empty");
        Check(empty.GetProperty("clipboardFileItems").GetArrayLength() == 0, "普通文本不应被识别为文件");
        string link = Path.Combine(root, "link.bin");
        File.CreateSymbolicLink(link, path);
        await local.WriteFilesAsync([link], cancel);
        await Rpc(new { type = "clipboard.files.get", id = "cfile-link" }, "operation.error", "cfile-link");
        await local.WriteFilesAsync([Path.Combine(folder, "server.json")], cancel);
        await Rpc(new { type = "clipboard.files.get", id = "cfile-private" }, "operation.error", "cfile-private");
        await local.WriteFilesAsync([path], cancel);
        Check((await local.ReadFilesAsync(cancel)).SequenceEqual([path]), "X11 URI 往返");
        JsonElement noPaths = await Rpc(new { type = "clipboard.get", id = "cfile-hidden" }, "clipboard.text", "cfile-hidden");
        Check(noPaths.GetProperty("data").GetString() == "", "文件不能通过普通文本同步泄露路径");
        JsonElement view = await Rpc(new { type = "clipboard.files.get", id = "cfile-list" }, "clipboard.files", "cfile-list");
        JsonElement entry = view.GetProperty("clipboardFileItems")[0];
        Check(entry.GetProperty("name").GetString() == Path.GetFileName(path) && !view.GetRawText().Contains(root), "文件路径应脱敏");
        string token = entry.GetProperty("token").GetString()!;
        using MemoryStream result = new();
        string digest = Convert.ToHexStringLower(SHA256.HashData(source));
        for (int index = 0; index < 2; index++)
        {
            string id = "cfile-get-" + index;
            JsonElement reply = await Rpc(new { type = "clipboard.file.read", id, transfer = token, fileOffset = result.Length },
                "clipboard.file.data", id);
            result.Write(reply.GetProperty("data").GetBytesFromBase64());
            if (index > 0) Check(reply.GetProperty("fileHash").GetString() == digest, "下载摘要");
        }
        Check(result.ToArray().SequenceEqual(source), "文件剪贴板分块下载");
        await local.WriteAsync("其他内容"u8.ToArray(), false, cancel);
        await Rpc(new { type = "clipboard.file.read", id = "cfile-stale", transfer = token, fileOffset = 0 },
            "operation.error", "cfile-stale");
        const string batchId = "cb-20261227";
        await Rpc(new { type = "clipboard.file.put", id = "cfile-bad", fileName = "../拒绝.txt", fileSize = 0, batchId },
            "operation.error", "cfile-bad");
        await Rpc(new { type = "clipboard.file.put", id = "cfile-big", fileName = "a", fileSize = DesktopClipboardFiles.Limit + 1, batchId },
            "operation.error", "cfile-big");
        JsonElement ready = await Rpc(new { type = "clipboard.file.put", id = "cfile-put", fileName = "receiver.bin",
            fileSize = source.Length, batchId }, "clipboard.file.ready", "cfile-put");
        string transfer = ready.GetProperty("file").GetProperty("transfer").GetString()!;
        await Rpc(new { type = "clipboard.files.commit", batchId, id = "cfile-early" }, "operation.error", "cfile-early");
        for (int offset = 0; offset < source.Length; offset += 65536)
        {
            string id = "cfile-send-" + offset;
            string data = Convert.ToBase64String(source, offset, Math.Min(source.Length - offset, 65536));
            await Rpc(new { type = "clipboard.file.write", id, transfer, fileOffset = offset, data }, "clipboard.file.ack", id);
        }
        await Rpc(new { type = "clipboard.file.finish", transfer, id = "cfile-finish", fileOffset = source.Length, fileHash = digest },
            "clipboard.file.done", "cfile-finish");
        await Rpc(new { type = "clipboard.files.commit", batchId, id = "cfile-commit" }, "clipboard.files.accepted", "cfile-commit");
        string[] pasted = await local.ReadFilesAsync(cancel);
        Check(pasted.Length == 1 && pasted[0].StartsWith(folder + "/clip-", StringComparison.Ordinal) &&
            Path.GetFileName(pasted[0]) == "receiver.bin" && File.ReadAllBytes(pasted[0]).SequenceEqual(source), "粘贴暂存文件");
        await Rpc(new { type = "clipboard.file.read", id = "cfile-expired", transfer = token, fileOffset = 0 },
            "operation.error", "cfile-expired");
        Console.WriteLine("通过  D14 X11 文件剪贴板双向分块、摘要、令牌、私有文件与链接拒绝、Windows 文件列表编码");
    }
}
