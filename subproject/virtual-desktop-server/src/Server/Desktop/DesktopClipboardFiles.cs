using System.Security.Cryptography;
using Aasc.Streamer.Plugin.RemoteGamepad;
using VirtualDesktop.Server.Config;
using VirtualDesktop.Server.Platform;

namespace VirtualDesktop.Server.Desktop;

/// <summary>文件剪贴板独立于收发箱。只在已授权的桌面连接内处理，序列号、文件令牌和暂存均不跨连接。</summary>
internal sealed class DesktopClipboardFiles(string directory, DesktopClipboard clipboard, Func<bool> current) : IDisposable
{
    internal const int Limit = 32 * 1024 * 1024 - 1;
    private const int Chunk = 64 * 1024;
    private readonly List<Snapshot> downloads = [];
    private Batch? staging, published;
    private Incoming? incoming;
    private long sequence;
    private uint choice;
    private long verifiedAt;
    internal bool HasDrop => downloads.Count != 0;

    private sealed record Snapshot(string Path, FileStream File, long Size, DateTime Modified)
    {
        internal readonly string Token = Guid.NewGuid().ToString("N");
        internal bool Changed => File.Length != Size || System.IO.File.GetLastWriteTimeUtc(File.SafeFileHandle) != Modified;
    }

    private sealed class Incoming(string name, int size)
    {
        internal readonly string Token = Guid.NewGuid().ToString("N"), Name = name;
        internal readonly int Size = size;
        internal readonly MemoryStream Data = new();
    }

    private sealed class Batch(string directory, string id) : IDisposable
    {
        internal readonly string Id = id;
        internal readonly PrivateDirectory Folder = new(Path.Combine(directory, "clip-" + Guid.NewGuid().ToString("N")), true);
        internal readonly List<string> Names = [];
        internal int Size;

        public void Dispose()
        {
            // 不按远端 batchId 构造路径，不递归删除。只移除本会话已验证、已落盘的文件。
            foreach (string name in Names)
                try { Folder.DeleteTemporaryFile(name); }
                catch (Exception) { Console.Error.WriteLine("临时剪贴板文件未能清理。"); }
            Folder.Dispose();
            try { Directory.Delete(Folder.FullPath, false); }
            catch (Exception) { Console.Error.WriteLine("临时剪贴板目录未能清理。"); }
        }
    }

    private void CheckAccess()
    {
        if (!current()) throw new InvalidDataException("access_denied");
    }

    private void Forget()
    {
        foreach (Snapshot item in downloads) item.File.Dispose();
        downloads.Clear();
        choice = 0;
        verifiedAt = 0;
    }

    private void CheckPath(string path)
    {
        StringComparison comparison = OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;
        if (path.Length > 32767 || !Path.IsPathFullyQualified(path) || path.StartsWith(@"\\", StringComparison.Ordinal) ||
            path.StartsWith("//", StringComparison.Ordinal) || path.Any(char.IsControl) ||
            !Path.GetFullPath(path).Equals(path, comparison) ||
            path.StartsWith(Path.TrimEndingDirectorySeparator(directory) + Path.DirectorySeparatorChar, comparison) ||
            !FileTransferSession.NameAllowed(Path.GetFileName(path)))
            throw new InvalidDataException("clipboard_file_name");
        if (OperatingSystem.IsLinux() && (path.StartsWith("/proc/", comparison) || path.StartsWith("/sys/", comparison) ||
            path.StartsWith("/dev/", comparison))) throw new InvalidDataException("clipboard_file_name");
    }

    internal async Task<RemoteReply?> ListAsync(string? id, bool changedOnly, CancellationToken cancel)
    {
        CheckAccess();
        string[] paths;
        uint selected;
        try
        {
            selected = clipboard.Choice;
            paths = await clipboard.ReadFilesAsync(cancel);
            if (selected != clipboard.Choice || selected == 0 && paths.Length != 0)
                throw new InvalidDataException("clipboard_file_changed");
        }
        catch { Forget(); throw; }
        CheckAccess();
        // 只回传目录之外的明示文件。本次自己推送的文件不能在另一端形成自动回传循环。
        if (published != null && paths.SequenceEqual(published.Names.Select(name => Path.Combine(published.Folder.FullPath, name))))
            paths = [];
        if ((paths.Length == 0 || selected == choice) && downloads.Select(d => d.Path).SequenceEqual(paths) && downloads.All(d => !d.Changed))
            return changedOnly ? null : ListReply(id);
        Forget();
        sequence++;
        HashSet<string> names = new(StringComparer.OrdinalIgnoreCase);
        long remaining = Limit;
        try
        {
            if (paths.Length > 8) throw new InvalidDataException("clipboard_file_size");
            foreach (string path in paths)
            {
                CheckPath(path);
                if (!names.Add(Path.GetFileName(path))) throw new InvalidDataException("clipboard_file_name");
                FileStream opened = PrivateDirectory.OpenSnapshot(path);
                try
                {
                    long size = opened.Length;
                    if (size < 0 || size > remaining) throw new InvalidDataException("clipboard_file_size");
                    remaining -= size;
                    downloads.Add(new(path, opened, size, File.GetLastWriteTimeUtc(opened.SafeFileHandle)));
                }
                catch { opened.Dispose(); throw; }
            }
            if (paths.Length != 0)
            {
                if (selected != clipboard.Choice) throw new InvalidDataException("clipboard_file_changed");
                choice = selected;
                verifiedAt = Environment.TickCount64;
            }
            return ListReply(id);
        }
        catch { Forget(); throw; }
    }

    private RemoteReply ListReply(string? id) => new()
    {
        Type = "clipboard.files", Id = id, Sequence = sequence,
        ClipboardFileItems = downloads.Select(item => new ClipboardFileItem
            { Token = item.Token, Name = Path.GetFileName(item.Path), Size = item.Size }).ToArray()
    };

    private async Task<RemoteReply> ReadAsync(RemoteRequest request, CancellationToken cancel)
    {
        Snapshot file = downloads.SingleOrDefault(item => item.Token == request.Transfer) ??
            throw new InvalidDataException("clipboard_file_missing");
        long offset = request.FileOffset ?? 0;
        if (offset < 0 || offset > file.Size) throw new InvalidDataException("clipboard_file_offset");
        await ValidateSelectionAsync(file, offset == 0, cancel);
        byte[] data = new byte[(int)Math.Min(file.Size - offset, Chunk)];
        file.File.Position = offset;
        await file.File.ReadExactlyAsync(data, cancel);
        long next = offset + data.Length;
        string? hash = null;
        if (next == file.Size)
        {
            file.File.Position = 0;
            hash = Convert.ToHexStringLower(await SHA256.HashDataAsync(file.File, cancel));
        }
        CheckAccess();
        await ValidateSelectionAsync(file, false, cancel);
        return new() { Type = "clipboard.file.data", Id = request.Id, Data = Convert.ToBase64String(data),
            FileOffset = next, Eof = next == file.Size, FileHash = hash };
    }

    private async Task ValidateSelectionAsync(Snapshot file, bool first, CancellationToken cancel)
    {
        try
        {
            if (file.Changed || choice == 0 || clipboard.Choice != choice)
                throw new InvalidDataException("clipboard_file_changed");
            // 同一个 X11 窗口可重用 selection。首块及跨时间片的请求还要复查 URI，避免每块都派生 xclip。
            if (first || Environment.TickCount64 - verifiedAt >= 500)
            {
                string[] paths = await clipboard.ReadFilesAsync(cancel);
                if (!paths.SequenceEqual(downloads.Select(item => item.Path)) || clipboard.Choice != choice)
                    throw new InvalidDataException("clipboard_file_changed");
                verifiedAt = Environment.TickCount64;
            }
            CheckAccess();
        }
        catch { Forget(); throw; }
    }

    private RemoteReply Begin(RemoteRequest request)
    {
        if (request.BatchId is not { Length: >= 4 and <= 40 } batch || !batch.All(c => char.IsAsciiLetterOrDigit(c) || c == '-') ||
            !FileTransferSession.NameAllowed(request.FileName)) throw new InvalidDataException("clipboard_file_name");
        if (request.FileSize is not (>= 0 and <= Limit)) throw new InvalidDataException("clipboard_file_size");
        if (staging == null || staging.Id != batch)
        {
            staging?.Dispose();
            staging = null;
            ClearUpload();
            staging = new(directory, batch);
        }
        if (incoming != null) throw new InvalidDataException("clipboard_file_incomplete");
        if (staging.Names.Count >= 8 || request.FileSize.Value > Limit - staging.Size)
            throw new InvalidDataException("clipboard_file_size");
        if (staging.Names.Contains(request.FileName!, StringComparer.OrdinalIgnoreCase))
            throw new InvalidDataException("clipboard_file_exists");
        incoming = new(request.FileName!, (int)request.FileSize.Value);
        return new() { Type = "clipboard.file.ready", Id = request.Id,
            File = new() { Name = incoming.Name, Transfer = incoming.Token, Size = incoming.Size } };
    }

    private RemoteReply Write(RemoteRequest request)
    {
        Incoming job = incoming ?? throw new InvalidDataException("clipboard_file_missing");
        if (request.Transfer != job.Token || request.FileOffset != job.Data.Length || request.Data is not { Length: > 0 and <= 87384 })
            throw new InvalidDataException("clipboard_file_offset");
        byte[] data = Convert.FromBase64String(request.Data);
        if (data.Length is < 1 or > Chunk || data.Length > job.Size - job.Data.Length)
            throw new InvalidDataException("clipboard_file_size");
        job.Data.Write(data);
        return new() { Type = "clipboard.file.ack", Id = request.Id, FileOffset = job.Data.Length };
    }

    private RemoteReply Finish(RemoteRequest request)
    {
        Incoming job = incoming ?? throw new InvalidDataException("clipboard_file_missing");
        if (request.Transfer != job.Token || request.FileOffset != job.Size || job.Data.Length != job.Size || staging == null)
            throw new InvalidDataException("clipboard_file_incomplete");
        try
        {
            ReadOnlySpan<byte> data = job.Data.GetBuffer().AsSpan(0, job.Size);
            string sha = Convert.ToHexStringLower(SHA256.HashData(data));
            if (!sha.Equals(request.FileHash, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("clipboard_file_hash");
            CheckAccess();
            staging.Folder.Write(job.Name, data);
            staging.Names.Add(job.Name);
            staging.Size += job.Size;
            return new() { Type = "clipboard.file.done", Id = request.Id, FileHash = sha };
        }
        finally { ClearUpload(); }
    }

    private async Task<RemoteReply> CommitAsync(RemoteRequest request, CancellationToken cancel)
    {
        if (incoming != null || staging == null || staging.Id != request.BatchId || staging.Names.Count == 0)
            throw new InvalidDataException("clipboard_file_incomplete");
        string[] files = staging.Names.Select(name => Path.Combine(staging.Folder.FullPath, name)).ToArray();
        CheckAccess();
        await clipboard.WriteFilesAsync(files, cancel);
        Forget();
        published?.Dispose();
        published = staging;
        staging = null;
        return new() { Type = "clipboard.files.accepted", Id = request.Id, Sequence = ++sequence, Size = files.Length };
    }

    internal async Task<RemoteReply> ExecuteAsync(RemoteRequest request, CancellationToken cancel)
    {
        CheckAccess();
        return request.Type switch
        {
            "clipboard.files.get" => (await ListAsync(request.Id, false, cancel))!,
            "clipboard.file.read" => await ReadAsync(request, cancel),
            "clipboard.file.put" => Begin(request),
            "clipboard.file.write" => Write(request),
            "clipboard.file.finish" => Finish(request),
            "clipboard.files.commit" => await CommitAsync(request, cancel),
            _ => throw new InvalidDataException("unsupported_clipboard")
        };
    }

    private void ClearUpload()
    {
        if (incoming == null) return;
        CryptographicOperations.ZeroMemory(incoming.Data.GetBuffer().AsSpan(0, (int)incoming.Data.Length));
        incoming.Data.Dispose();
        incoming = null;
    }

    public void Dispose()
    {
        Forget();
        ClearUpload();
        staging?.Dispose();
        published?.Dispose();
    }
}
