using System.Collections.Concurrent;
using System.Collections.Specialized;
using System.IO;
using System.Security.Cryptography;
using System.Text.Json;
using System.Windows;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient;

/// <summary>
/// WPF 双向 &lt; 32 MiB 剪贴板文件复制粘贴（Ctrl+C / Ctrl+V）：
/// 切入 WPF 时按需上传本机 CF_HDROP 并写入远端剪贴板；远端复制文件先收轻量元数据，切出 WPF 回本机或点击拉取时下载并写入本机 CF_HDROP，零公网流量浪费。
/// </summary>
public partial class NativeVideoWindow
{
    private const long MaxClipboardFileBytes = 32L * 1024 * 1024 - 1;
    private const int MaxClipboardFiles = 8;
    private const int ClipboardFileChunk = 65536;

    private sealed record RemoteClipboardFileEntry(string Token, string Name, long Size);
    private sealed record RemoteClipboardFileBatch(long Sequence, RemoteClipboardFileEntry[] Files);

    private bool clipboardFilesSupported;
    private bool clipboardFileRead, clipboardFileWrite;

    private void SetClipboardFileCapabilities(JsonElement message)
    {
        clipboardFilesSupported = ClientUi.Capability(message, "clipboardFiles");
        // 旧插件只报告一个总开关。独立宿主分别授予收、发，缺少权限时不读取本机文件。
        clipboardFileRead = clipboardFilesSupported && (!message.TryGetProperty("clipboardFileRead", out JsonElement read) ||
            read.ValueKind == JsonValueKind.True);
        clipboardFileWrite = clipboardFilesSupported && (!message.TryGetProperty("clipboardFileWrite", out JsonElement write) ||
            write.ValueKind == JsonValueKind.True);
    }
    private RemoteClipboardFileBatch? pendingRemoteClipFiles;
    private string? lastSyncedClipFilesKey;
    private long lastPulledRemoteClipFileSeq = -1;
    private long lastUploadedRemoteClipFileSeq = -1;
    private readonly SemaphoreSlim clipFileGate = new(1, 1);
    private readonly ConcurrentDictionary<string, TaskCompletionSource<JsonElement>> clipFileRpcs = new(StringComparer.Ordinal);
    private CancellationTokenSource? clipFileCts;

    private void ResetClipboardFilesState()
    {
        clipboardFilesSupported = clipboardFileRead = clipboardFileWrite = false;
        pendingRemoteClipFiles = null;
        lastSyncedClipFilesKey = null;
        lastPulledRemoteClipFileSeq = -1;
        lastUploadedRemoteClipFileSeq = -1;
        var cts = Interlocked.Exchange(ref clipFileCts, null);
        if (cts != null) { try { cts.Cancel(); } catch { } cts.Dispose(); }
        foreach (var kv in clipFileRpcs)
        {
            if (clipFileRpcs.TryRemove(kv.Key, out var tcs)) tcs.TrySetCanceled();
        }
    }

    private bool TryRouteClipboardFileMessage(JsonElement message)
    {
        if (message.TryGetProperty("id", out var idEl) && idEl.ValueKind == JsonValueKind.String &&
            idEl.GetString() is { } id && id.StartsWith("cfile-", StringComparison.Ordinal))
        {
            if (clipFileRpcs.TryRemove(id, out var tcs)) tcs.TrySetResult(message.Clone());
            return true;
        }
        if (message.TryGetProperty("type", out var typeEl) && typeEl.ValueKind == JsonValueKind.String &&
            typeEl.GetString() == "clipboard.files")
        {
            HandleRemoteClipboardFilesNotice(message);
            return true;
        }
        return false;
    }

    private void HandleRemoteClipboardFilesNotice(JsonElement message)
    {
        if (SuppressClipboardForSmallWindow || !clipboardFileRead) return;
        long seq = message.TryGetProperty("sequence", out var s) && s.TryGetInt64(out long sv) ? sv : 0;
        if (seq > 0 && seq == lastUploadedRemoteClipFileSeq) return;
        var entries = ParseClipboardFileItems(message);
        if (entries.Length == 0)
        {
            pendingRemoteClipFiles = null;
            return;
        }
        pendingRemoteClipFiles = new RemoteClipboardFileBatch(seq, entries);
        long totalKb = Math.Max(1, entries.Sum(e => e.Size) / 1024);
        ClipboardStatus.Text = $"远端已复制 {entries.Length} 个文件（{totalKb} KB），切回本机桌面或点击「拉取远端文件」后可直接 Ctrl+V 粘贴";
        AddLog($"远端剪贴板就绪：{entries.Length} 个文件（{totalKb} KB）");
        // 默认在远控窗口内不自动后台预下载；但若通知到达时用户已经切出 WPF 窗口（消除 300ms 轮询竞态），立即按需拉取到本机剪贴板。
        if (!IsActive && syncClipboard && seq != lastPulledRemoteClipFileSeq)
            _ = PullRemoteClipboardFilesAsync(manual: false);
    }

    private static RemoteClipboardFileEntry[] ParseClipboardFileItems(JsonElement message)
    {
        if (!message.TryGetProperty("clipboardFileItems", out var arr) || arr.ValueKind != JsonValueKind.Array)
            return [];
        var list = new List<RemoteClipboardFileEntry>();
        foreach (var item in arr.EnumerateArray())
        {
            string token = item.TryGetProperty("token", out var t) ? t.GetString() ?? "" : "";
            string name = item.TryGetProperty("name", out var n) ? n.GetString() ?? "" : "";
            long size = item.TryGetProperty("size", out var sz) && sz.TryGetInt64(out long v) ? v : -1;
            if (token.Length == 32 && !string.IsNullOrWhiteSpace(name) && size >= 0 && size <= MaxClipboardFileBytes)
                list.Add(new RemoteClipboardFileEntry(token, name, size));
        }
        return list.ToArray();
    }

    private async Task<JsonElement> SendClipboardFileRpcAsync(object payload, string id, CancellationToken cancel)
    {
        var tcs = new TaskCompletionSource<JsonElement>(TaskCreationOptions.RunContinuationsAsynchronously);
        clipFileRpcs[id] = tcs;
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        timeout.CancelAfter(TimeSpan.FromSeconds(25));
        try
        {
            await SendPluginControlRawAsync(payload).WaitAsync(timeout.Token);
            return await tcs.Task.WaitAsync(timeout.Token);
        }
        finally { clipFileRpcs.TryRemove(id, out _); }
    }

    private Task SendPluginControlRawAsync(object payload)
    {
        if (session != null && !session.Direct && sessionReady) return session.SendAsync(payload);
        if (auxPlugin != null && auxPluginReady) return auxPlugin.SendAsync(payload);
        throw new IOException("辅助插件会话未就绪");
    }

    private async void PullClipboardFilesClick(object sender, RoutedEventArgs e)
        => await PullRemoteClipboardFilesAsync(manual: true);

    private async void PushClipboardFilesClick(object sender, RoutedEventArgs e)
        => await SyncLocalClipboardFilesToHostAsync(manual: true);

    private async Task SyncLocalClipboardFilesToHostAsync(bool manual)
    {
        if (SuppressClipboardForSmallWindow || !clipboardFileWrite || isWritingLocalClipboard) return;
        if (!manual && !syncClipboard) return;
        var (files, key, skipReason) = ReadLocalClipboardFiles();
        if (files == null)
        {
            if (skipReason != null && (manual || syncClipboard)) ClipboardStatus.Text = skipReason;
            else if (manual) ClipboardStatus.Text = "本机剪贴板没有可发送的普通文件（需单文件与总计均 < 32 MiB）";
            return;
        }
        if (!manual && key == lastSyncedClipFilesKey) return;

        if (!await clipFileGate.WaitAsync(0)) return;
        var cts = new CancellationTokenSource();
        var prev = Interlocked.Exchange(ref clipFileCts, cts);
        if (prev != null) { try { prev.Cancel(); } catch { } prev.Dispose(); }
        try
        {
            string batchId = "cb-" + Guid.NewGuid().ToString("N")[..16];
            long totalBytes = files.Sum(f => f.Length);
            long sentBytes = 0;
            ClipboardStatus.Text = $"正在同步 {files.Count} 个剪贴板文件到宿主（{Math.Max(1, totalBytes / 1024)} KB）…";

            byte[] buffer = new byte[ClipboardFileChunk];
            foreach (var info in files)
            {
                cts.Token.ThrowIfCancellationRequested();
                string putId = "cfile-" + Guid.NewGuid().ToString("N");
                var putReply = await SendClipboardFileRpcAsync(new
                {
                    type = "clipboard.file.put",
                    id = putId,
                    batchId,
                    fileName = info.Name,
                    fileSize = info.Length
                }, putId, cts.Token);
                if (putReply.GetProperty("type").GetString() != "clipboard.file.ready")
                    throw new IOException(putReply.TryGetProperty("error", out var err) ? err.GetString() ?? "put_failed" : "put_failed");
                string transferId = putReply.GetProperty("file").GetProperty("transfer").GetString()!;

                using var sha = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
                long offset = 0;
                using (var fs = new FileStream(info.FullName, FileMode.Open, FileAccess.Read, FileShare.Read))
                {
                    while (offset < info.Length)
                    {
                        cts.Token.ThrowIfCancellationRequested();
                        int want = (int)Math.Min(ClipboardFileChunk, info.Length - offset);
                        int n = await fs.ReadAsync(buffer.AsMemory(0, want), cts.Token);
                        if (n <= 0) throw new IOException("本地文件长度变化");
                        string writeId = "cfile-" + Guid.NewGuid().ToString("N");
                        var ack = await SendClipboardFileRpcAsync(new
                        {
                            type = "clipboard.file.write",
                            id = writeId,
                            transfer = transferId,
                            fileOffset = offset,
                            data = Convert.ToBase64String(buffer, 0, n)
                        }, writeId, cts.Token);
                        if (ack.GetProperty("type").GetString() != "clipboard.file.ack")
                            throw new IOException(ack.TryGetProperty("error", out var err) ? err.GetString() ?? "write_failed" : "write_failed");
                        sha.AppendData(buffer, 0, n);
                        offset += n;
                        sentBytes += n;
                    }
                }
                string hash = Convert.ToHexString(sha.GetHashAndReset()).ToLowerInvariant();
                string finId = "cfile-" + Guid.NewGuid().ToString("N");
                var finReply = await SendClipboardFileRpcAsync(new
                {
                    type = "clipboard.file.finish",
                    id = finId,
                    transfer = transferId,
                    fileOffset = offset,
                    fileHash = hash
                }, finId, cts.Token);
                if (finReply.GetProperty("type").GetString() != "clipboard.file.done")
                    throw new IOException(finReply.TryGetProperty("error", out var err) ? err.GetString() ?? "finish_failed" : "finish_failed");
            }

            string commitId = "cfile-" + Guid.NewGuid().ToString("N");
            var commitReply = await SendClipboardFileRpcAsync(new
            {
                type = "clipboard.files.commit",
                id = commitId,
                batchId
            }, commitId, cts.Token);
            if (commitReply.GetProperty("type").GetString() != "clipboard.files.accepted")
                throw new IOException(commitReply.TryGetProperty("error", out var err) ? err.GetString() ?? "commit_failed" : "commit_failed");
            if (commitReply.TryGetProperty("sequence", out var cseq) && cseq.TryGetInt64(out long cseqVal) && cseqVal > 0)
                lastUploadedRemoteClipFileSeq = cseqVal;

            lastSyncedClipFilesKey = key;
            ClipboardStatus.Text = $"已同步 {files.Count} 个文件到宿主剪贴板（{Math.Max(1, sentBytes / 1024)} KB），远端可直接 Ctrl+V 粘贴";
            AddLog($"已发送 {files.Count} 个剪贴板文件到远端（{Math.Max(1, sentBytes / 1024)} KB）");
        }
        catch (OperationCanceledException) { }
        catch (Exception ex)
        {
            ClipboardStatus.Text = "剪贴板文件同步失败：" + ex.GetBaseException().Message;
        }
        finally { clipFileGate.Release(); }
    }

    private async Task PullRemoteClipboardFilesAsync(bool manual)
    {
        if (SuppressClipboardForSmallWindow || !clipboardFileRead || isWritingLocalClipboard) return;
        if (!manual && !syncClipboard) return;
        if (!manual && pendingRemoteClipFiles != null &&
            (pendingRemoteClipFiles.Sequence == lastPulledRemoteClipFileSeq ||
             (pendingRemoteClipFiles.Sequence > 0 && pendingRemoteClipFiles.Sequence == lastUploadedRemoteClipFileSeq)))
            return;

        if (!await clipFileGate.WaitAsync(0)) return;
        var cts = new CancellationTokenSource();
        var prev = Interlocked.Exchange(ref clipFileCts, cts);
        if (prev != null) { try { prev.Cancel(); } catch { } prev.Dispose(); }
        try
        {
            RemoteClipboardFileBatch? batch = pendingRemoteClipFiles;
            // 手动点击或切出窗口时尚未收到 300ms 轮询通知时，发一次轻量元数据探测（不预传文件内容），彻底消除快切窗口竞态。
            if (manual || batch == null)
            {
                string getId = "cfile-" + Guid.NewGuid().ToString("N");
                var getReply = await SendClipboardFileRpcAsync(new { type = "clipboard.files.get", id = getId }, getId, cts.Token);
                if (getReply.GetProperty("type").GetString() != "clipboard.files")
                    throw new IOException(getReply.TryGetProperty("error", out var err) ? err.GetString() ?? "read_failed" : "read_failed");
                long seq = getReply.TryGetProperty("sequence", out var s) && s.TryGetInt64(out long sv) ? sv : 0;
                var items = ParseClipboardFileItems(getReply);
                batch = items.Length == 0 ? null : new RemoteClipboardFileBatch(seq, items);
                if (!manual && batch != null &&
                    (batch.Sequence == lastPulledRemoteClipFileSeq ||
                     (batch.Sequence > 0 && batch.Sequence == lastUploadedRemoteClipFileSeq)))
                    return;
            }
            if (batch == null || batch.Files.Length == 0)
            {
                if (manual) ClipboardStatus.Text = "宿主剪贴板暂无可拉取的普通文件（需 < 32 MiB）";
                return;
            }

            long totalBytes = batch.Files.Sum(f => f.Size);
            ClipboardStatus.Text = $"正在拉取远端 {batch.Files.Length} 个剪贴板文件（{Math.Max(1, totalBytes / 1024)} KB）…";

            string clipRoot = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AASC", "VDClient", "clip-files");
            Directory.CreateDirectory(clipRoot);
            PruneLocalClipFileDirs(clipRoot);
            string batchDir = Path.Combine(clipRoot, DateTime.UtcNow.ToString("yyyyMMddHHmmss") + "-" + Guid.NewGuid().ToString("N")[..8]);
            Directory.CreateDirectory(batchDir);

            var localPaths = new StringCollection();
            var localInfos = new List<FileInfo>();
            foreach (var item in batch.Files)
            {
                cts.Token.ThrowIfCancellationRequested();
                string safeName = Path.GetFileName(item.Name);
                if (string.IsNullOrWhiteSpace(safeName) || safeName != item.Name) throw new IOException("远端文件名无效");
                string targetPath = Path.Combine(batchDir, safeName);
                long offset = 0;
                using var sha = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
                using (var fs = new FileStream(targetPath, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    while (true)
                    {
                        cts.Token.ThrowIfCancellationRequested();
                        string readId = "cfile-" + Guid.NewGuid().ToString("N");
                        var reply = await SendClipboardFileRpcAsync(new
                        {
                            type = "clipboard.file.read",
                            id = readId,
                            transfer = item.Token,
                            fileOffset = offset
                        }, readId, cts.Token);
                        if (reply.GetProperty("type").GetString() != "clipboard.file.data")
                            throw new IOException(reply.TryGetProperty("error", out var err) ? err.GetString() ?? "read_failed" : "read_failed");
                        string b64 = reply.TryGetProperty("data", out var d) ? d.GetString() ?? "" : "";
                        if (b64.Length > 0)
                        {
                            byte[] chunk = Convert.FromBase64String(b64);
                            await fs.WriteAsync(chunk, cts.Token);
                            sha.AppendData(chunk);
                            offset += chunk.Length;
                        }
                        bool eof = reply.TryGetProperty("eof", out var eofEl) && eofEl.ValueKind == JsonValueKind.True;
                        if (eof)
                        {
                            string expectedHash = reply.TryGetProperty("fileHash", out var h) ? h.GetString() ?? "" : "";
                            string actualHash = Convert.ToHexString(sha.GetHashAndReset()).ToLowerInvariant();
                            if (offset != item.Size || !string.Equals(expectedHash, actualHash, StringComparison.OrdinalIgnoreCase))
                                throw new IOException("剪贴板文件摘要校验失败");
                            break;
                        }
                        if (offset > MaxClipboardFileBytes) throw new IOException("远端文件超过 32 MiB 限制");
                    }
                }
                localPaths.Add(targetPath);
                localInfos.Add(new FileInfo(targetPath));
            }

            if (SetLocalClipboardFiles(localPaths))
            {
                lastPulledRemoteClipFileSeq = batch.Sequence;
                pendingRemoteClipFiles = null;
                lastSyncedClipFilesKey = BuildLocalFilesKey(localInfos);
                ClipboardStatus.Text = $"已拉取 {localPaths.Count} 个远端文件到本机剪贴板（{Math.Max(1, totalBytes / 1024)} KB），本机可直接 Ctrl+V 粘贴";
                AddLog($"已拉取远端剪贴板文件：{localPaths.Count} 个（{Math.Max(1, totalBytes / 1024)} KB）");
            }
            else
            {
                ClipboardStatus.Text = "写入本机文件剪贴板失败";
                AddLog("写入本机文件剪贴板失败");
            }
        }
        catch (OperationCanceledException) { }
        catch (Exception ex)
        {
            ClipboardStatus.Text = "拉取远端剪贴板文件失败：" + ex.GetBaseException().Message;
            AddLog("拉取远端剪贴板文件失败：" + ex.GetBaseException().Message);
        }
        finally { clipFileGate.Release(); }
    }

    private static (List<FileInfo>? Files, string? Key, string? SkipReason) ReadLocalClipboardFiles()
    {
        StringCollection? drop = null;
        for (int attempt = 0; attempt < 5; attempt++)
        {
            try
            {
                if (!Clipboard.ContainsFileDropList()) return (null, null, null);
                drop = Clipboard.GetFileDropList();
                break;
            }
            catch (System.Runtime.InteropServices.COMException) { Thread.Sleep(10); }
            catch (Exception) { return (null, null, null); }
        }
        if (drop == null || drop.Count == 0) return (null, null, null);
        if (drop.Count > MaxClipboardFiles)
            return (null, null, $"剪贴板含 {drop.Count} 个文件（上限 {MaxClipboardFiles} 个），请改用收发文件面板");
        var files = new List<FileInfo>(drop.Count);
        var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        long total = 0;
        foreach (string? raw in drop)
        {
            if (string.IsNullOrWhiteSpace(raw) || !File.Exists(raw))
                return (null, null, "剪贴板包含文件夹或不可读项，自动复制粘贴仅支持普通文件");
            var info = new FileInfo(raw);
            const FileAttributes forbidden = FileAttributes.Directory | FileAttributes.ReparsePoint | FileAttributes.Device;
            if ((info.Attributes & forbidden) != 0)
                return (null, null, "剪贴板包含文件夹或符号链接，已跳过自动同步");
            if (!names.Add(info.Name))
                return (null, null, "剪贴板包含同名文件，已跳过自动同步");
            if (info.Length > MaxClipboardFileBytes || total + info.Length > MaxClipboardFileBytes)
                return (null, null, "剪贴板文件达到或超过 32 MiB 上限，请改用「收发文件」面板发送");
            total += info.Length;
            files.Add(info);
        }
        return (files, BuildLocalFilesKey(files), null);
    }

    private static string BuildLocalFilesKey(List<FileInfo> files)
        => string.Join("|", files.Select(f => $"{f.FullName}:{f.Length}:{f.LastWriteTimeUtc.Ticks}"));

    private bool SetLocalClipboardFiles(StringCollection paths)
    {
        isWritingLocalClipboard = true;
        try
        {
            for (int attempt = 0; attempt < 8; attempt++)
            {
                try
                {
                    var data = new DataObject();
                    data.SetFileDropList(paths);
                    // 附带 Windows 资源管理器标准 Preferred DropEffect = DROPEFFECT_COPY(1)，确保所有应用稳定接受 Ctrl+V 粘贴。
                    data.SetData("Preferred DropEffect", new MemoryStream(BitConverter.GetBytes(1)));
                    Clipboard.SetDataObject(data, true);
                    lastWrittenLocalClipboardSeq = GetClipboardSequenceNumber();
                    return true;
                }
                catch (System.Runtime.InteropServices.COMException) { Thread.Sleep(20); }
                catch (Exception) { return false; }
            }
            return false;
        }
        finally { isWritingLocalClipboard = false; }
    }

    private static void PruneLocalClipFileDirs(string root)
    {
        try
        {
            var dirs = new DirectoryInfo(root).GetDirectories().OrderByDescending(d => d.CreationTimeUtc).Skip(2).ToArray();
            foreach (var dir in dirs)
            {
                try { dir.Delete(true); } catch { }
            }
        }
        catch { }
    }
}
