using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Threading;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    /// <summary>宿主机剪贴板文件条目描述（内部保留已校验的真实路径，绝不向客户端暴露宿主机路径）。</summary>
    internal sealed class ClipboardFileDescriptor
    {
        internal string Token { get; set; } = "";
        internal string Name { get; set; } = "";
        internal long Size { get; set; }
        internal string FullPath { get; set; } = "";
    }

    internal sealed class ClipboardFileSnapshot
    {
        internal long Sequence { get; set; }
        internal ClipboardFileDescriptor[] Files { get; set; } = Array.Empty<ClipboardFileDescriptor>();
    }

    /// <summary>
    /// Windows CF_HDROP 文件剪贴板受控桥接（兼容 net471 实机与 net10.0 跨平台自测）。
    /// 严格限定单文件与单批总计 &lt; 32 MiB、最多 8 个普通文件，拒绝目录、重解析点/符号链接与非法文件名。
    /// </summary>
    internal static class ClipboardFileBridge
    {
        internal const long MaxFileBytes = 32L * 1024 * 1024 - 1;
        internal const long MaxBatchBytes = 32L * 1024 * 1024 - 1;
        internal const int MaxFiles = 8;
        internal const int ChunkBytes = 64 * 1024;
        private static readonly object ClipboardLock = new object();

        // 单元测试 / Linux 集成验收注入替身；正式 Windows NET471 路径为空时走纯 Win32 P/Invoke CF_HDROP。
        internal static Func<string[]?>? TestReadDropList;
        internal static Action<string[]>? TestWriteDropList;
        internal static Func<long>? TestSequence;

        internal static bool Supported
        {
            get
            {
                if (TestReadDropList != null || TestWriteDropList != null) return true;
#if NET471
                return Environment.OSVersion.Platform == PlatformID.Win32NT;
#else
                return false;
#endif
            }
        }

#if NET471
        private const uint CF_HDROP = 15;
        private const uint GMEM_MOVEABLE = 0x0002;
        private const uint GMEM_ZEROINIT = 0x0040;
        private const int DROPEFFECT_COPY = 1;

        [StructLayout(LayoutKind.Sequential)]
        private struct DROPFILES
        {
            public uint pFiles;
            public int ptX;
            public int ptY;
            public int fNC;
            public int fWide;
        }

        [DllImport("user32.dll")]
        private static extern uint GetClipboardSequenceNumber();

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool OpenClipboard(IntPtr hWndNewOwner);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool CloseClipboard();

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool EmptyClipboard();

        [DllImport("user32.dll")]
        private static extern bool IsClipboardFormatAvailable(uint format);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern IntPtr GetClipboardData(uint uFormat);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern IntPtr SetClipboardData(uint uFormat, IntPtr hMem);

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern uint RegisterClipboardFormatW(string lpszFormat);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr GlobalAlloc(uint uFlags, UIntPtr dwBytes);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr GlobalLock(IntPtr hMem);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool GlobalUnlock(IntPtr hMem);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr GlobalFree(IntPtr hMem);

        [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
        private static extern uint DragQueryFileW(IntPtr hDrop, uint iFile, System.Text.StringBuilder? lpszFile, uint cch);
#endif

        internal static long ReadSequence()
        {
            if (TestSequence != null) return TestSequence();
#if NET471
            if (Environment.OSVersion.Platform == PlatformID.Win32NT) return GetClipboardSequenceNumber();
#endif
            return 0;
        }

        internal static ClipboardFileSnapshot? ReadIfChanged(long lastSequence, out long currentSequence)
        {
            currentSequence = 0;
            if (!Supported) return null;
            currentSequence = ReadSequence();
            if (currentSequence == 0 || currentSequence == lastSequence) return null;
            return ReadCurrent(currentSequence);
        }

        internal static ClipboardFileSnapshot? ReadCurrent(long? knownSequence = null)
        {
            if (!Supported) return null;
            long seq = knownSequence ?? ReadSequence();
            string[]? rawPaths = ReadRawDropList();
            if (rawPaths == null || rawPaths.Length == 0) return null;
            return ValidateDropList(rawPaths, seq);
        }

        /// <summary>校验一组路径是否全部为合法、非符号链接、单文件及总计严格小于 32 MiB 的普通文件。</summary>
        internal static ClipboardFileSnapshot? ValidateDropList(string[]? rawPaths, long sequence)
        {
            if (rawPaths == null || rawPaths.Length == 0 || rawPaths.Length > MaxFiles) return null;
            var descriptors = new List<ClipboardFileDescriptor>(rawPaths.Length);
            var seenNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            long total = 0;
            foreach (string raw in rawPaths)
            {
                if (string.IsNullOrWhiteSpace(raw) || !Path.IsPathRooted(raw)) return null;
                if (raw.StartsWith(@"\\", StringComparison.Ordinal) || raw.StartsWith("//", StringComparison.Ordinal)) return null;
                string full;
                try { full = Path.GetFullPath(raw); }
                catch (Exception) { return null; }
                if (!IsSafeRegularFile(full, out FileInfo? info) || info == null) return null;
                if (!SafeFileName(info.Name) || !seenNames.Add(info.Name)) return null;
                long len = info.Length;
                if (len < 0 || len > MaxFileBytes) return null;
                if (len > MaxBatchBytes - total) return null;
                total += len;
                descriptors.Add(new ClipboardFileDescriptor
                {
                    Token = NewToken(),
                    Name = info.Name,
                    Size = len,
                    FullPath = full
                });
            }
            if (descriptors.Count == 0) return null;
            return new ClipboardFileSnapshot { Sequence = sequence, Files = descriptors.ToArray() };
        }

        internal static bool SafeFileName(string? name)
        {
            if (string.IsNullOrEmpty(name) || name!.Length > 200 || name == "." || name == ".." ||
                name.EndsWith(".", StringComparison.Ordinal) || name.EndsWith(" ", StringComparison.Ordinal) ||
                name.Any(c => char.IsControl(c) || "<>:\"/\\|?*".Contains(c) || char.GetUnicodeCategory(c) == System.Globalization.UnicodeCategory.Format))
                return false;
            string stem = name.Split('.')[0].TrimEnd().ToUpperInvariant();
            if (stem is "CON" or "PRN" or "AUX" or "NUL" or "CLOCK$" or "CONIN$" or "CONOUT$") return false;
            return !(stem.Length == 4 && (stem.StartsWith("LPT", StringComparison.Ordinal) || stem.StartsWith("COM", StringComparison.Ordinal)) && "0123456789".Contains(stem[3]));
        }

        internal static bool IsSafeRegularFile(string fullPath, out FileInfo? info)
        {
            info = null;
            try
            {
                if (!File.Exists(fullPath)) return false;
                var candidate = new FileInfo(fullPath);
                const FileAttributes forbidden = FileAttributes.Directory | FileAttributes.ReparsePoint | FileAttributes.Device;
                if ((candidate.Attributes & forbidden) != 0) return false;
                info = candidate;
                return true;
            }
            catch (Exception) { return false; }
        }

        internal static long WriteDropList(string[] paths)
        {
            if (paths == null || paths.Length == 0 || paths.Length > MaxFiles)
                throw new ArgumentException("invalid_clipboard_files");
            if (TestWriteDropList != null)
            {
                TestWriteDropList(paths);
                return ReadSequence();
            }
#if NET471
            if (Environment.OSVersion.Platform != PlatformID.Win32NT)
                throw new PlatformNotSupportedException();
            lock (ClipboardLock)
            {
                int headerSize = Marshal.SizeOf(typeof(DROPFILES));
                var joined = new System.Text.StringBuilder();
                foreach (string p in paths)
                {
                    joined.Append(p).Append('\0');
                }
                joined.Append('\0');
                byte[] pathBytes = System.Text.Encoding.Unicode.GetBytes(joined.ToString());
                byte[] buffer = new byte[headerSize + pathBytes.Length];
                var header = new DROPFILES { pFiles = (uint)headerSize, fWide = 1 };
                IntPtr headerPtr = Marshal.AllocHGlobal(headerSize);
                try
                {
                    Marshal.StructureToPtr(header, headerPtr, false);
                    Marshal.Copy(headerPtr, buffer, 0, headerSize);
                }
                finally { Marshal.FreeHGlobal(headerPtr); }
                Buffer.BlockCopy(pathBytes, 0, buffer, headerSize, pathBytes.Length);

                bool opened = false;
                for (int attempt = 0; attempt < 8; attempt++)
                {
                    if (OpenClipboard(IntPtr.Zero)) { opened = true; break; }
                    Thread.Sleep(15);
                }
                if (!opened) throw new IOException("clipboard_busy");
                try
                {
                    if (!EmptyClipboard()) throw new IOException("clipboard_empty_failed");
                    IntPtr hDrop = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, (UIntPtr)buffer.Length);
                    if (hDrop == IntPtr.Zero) throw new OutOfMemoryException();
                    try
                    {
                        IntPtr ptr = GlobalLock(hDrop);
                        if (ptr == IntPtr.Zero) throw new IOException("clipboard_lock_failed");
                        try { Marshal.Copy(buffer, 0, ptr, buffer.Length); }
                        finally { GlobalUnlock(hDrop); }
                        if (SetClipboardData(CF_HDROP, hDrop) == IntPtr.Zero) throw new IOException("clipboard_set_failed");
                        hDrop = IntPtr.Zero; // 剪贴板已接管内存所有权
                    }
                    finally { if (hDrop != IntPtr.Zero) GlobalFree(hDrop); }

                    uint cfDropEffect = RegisterClipboardFormatW("Preferred DropEffect");
                    if (cfDropEffect != 0)
                    {
                        IntPtr hEffect = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, (UIntPtr)4);
                        if (hEffect != IntPtr.Zero)
                        {
                            try
                            {
                                IntPtr eptr = GlobalLock(hEffect);
                                if (eptr != IntPtr.Zero)
                                {
                                    try { Marshal.WriteInt32(eptr, DROPEFFECT_COPY); }
                                    finally { GlobalUnlock(hEffect); }
                                    if (SetClipboardData(cfDropEffect, hEffect) != IntPtr.Zero) hEffect = IntPtr.Zero;
                                }
                            }
                            finally { if (hEffect != IntPtr.Zero) GlobalFree(hEffect); }
                        }
                    }
                }
                finally { CloseClipboard(); }
                return ReadSequence();
            }
#else
            throw new PlatformNotSupportedException();
#endif
        }

        private static string[]? ReadRawDropList()
        {
            if (TestReadDropList != null) return TestReadDropList();
#if NET471
            if (Environment.OSVersion.Platform != PlatformID.Win32NT) return null;
            lock (ClipboardLock)
            {
                if (!IsClipboardFormatAvailable(CF_HDROP)) return null;
                bool opened = false;
                for (int attempt = 0; attempt < 6; attempt++)
                {
                    if (OpenClipboard(IntPtr.Zero)) { opened = true; break; }
                    Thread.Sleep(10);
                }
                if (!opened) return null;
                try
                {
                    IntPtr hDrop = GetClipboardData(CF_HDROP);
                    if (hDrop == IntPtr.Zero) return null;
                    uint count = DragQueryFileW(hDrop, 0xFFFFFFFFu, null, 0);
                    if (count == 0 || count > MaxFiles) return null;
                    string[] items = new string[count];
                    for (uint i = 0; i < count; i++)
                    {
                        uint len = DragQueryFileW(hDrop, i, null, 0);
                        if (len == 0 || len > 32767) return null;
                        var sb = new System.Text.StringBuilder((int)len + 2);
                        uint copied = DragQueryFileW(hDrop, i, sb, len + 1);
                        if (copied == 0) return null;
                        items[i] = sb.ToString();
                    }
                    return items;
                }
                finally { CloseClipboard(); }
            }
#else
            return null;
#endif
        }

        private static string NewToken()
        {
            byte[] bytes = new byte[16];
            using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(bytes);
            return BitConverter.ToString(bytes).Replace("-", "").ToLowerInvariant();
        }
    }

    /// <summary>单会话剪贴板文件传输管理器：隔离下载令牌与上传暂存目录，会话结束自动清理。</summary>
    internal sealed class ClipboardFileSession : IDisposable
    {
        private readonly object gate = new object();
        private readonly string root;
        private readonly RemoteAccess access;
        private readonly string dataDirectory;
        private readonly Queue<Dictionary<string, ClipboardFileDescriptor>> advertised = new Queue<Dictionary<string, ClipboardFileDescriptor>>();
        private readonly Dictionary<string, UploadJob> uploads = new Dictionary<string, UploadJob>(StringComparer.Ordinal);
        private readonly Dictionary<string, List<string>> completedBatches = new Dictionary<string, List<string>>(StringComparer.Ordinal);
        private readonly Dictionary<string, long> batchBytes = new Dictionary<string, long>(StringComparer.Ordinal);
        private bool disposed;

        private sealed class UploadJob : IDisposable
        {
            internal readonly string Id;
            internal readonly string BatchId;
            internal readonly string Name;
            internal readonly long Size;
            internal readonly string TempPath;
            internal readonly string FinalPath;
            internal readonly FileStream Stream;
            internal readonly SHA256 Digest;
            internal long Offset;

            internal UploadJob(string id, string batchId, string name, long size, string tempPath, string finalPath)
            {
                Id = id; BatchId = batchId; Name = name; Size = size; TempPath = tempPath; FinalPath = finalPath;
                Digest = SHA256.Create();
                try { Stream = new FileStream(tempPath, FileMode.CreateNew, FileAccess.Write, FileShare.None); }
                catch { Digest.Dispose(); throw; }
            }

            public void Dispose()
            {
                try { Stream.Dispose(); } catch (Exception) { }
                Digest.Dispose();
            }
        }

        internal ClipboardFileSession(string dataDirectory, RemoteAccess access)
        {
            this.dataDirectory = Path.GetFullPath(dataDirectory);
            this.access = access;
            root = Path.Combine(this.dataDirectory, "transfer", "clip-" + Guid.NewGuid().ToString("N"));
        }

        internal ClipboardFileItem[] RegisterSnapshot(ClipboardFileSnapshot snapshot)
        {
            var map = new Dictionary<string, ClipboardFileDescriptor>(StringComparer.Ordinal);
            var items = new ClipboardFileItem[snapshot.Files.Length];
            for (int i = 0; i < snapshot.Files.Length; i++)
            {
                var d = snapshot.Files[i];
                map[d.Token] = d;
                items[i] = new ClipboardFileItem { Token = d.Token, Name = d.Name, Size = d.Size };
            }
            lock (gate)
            {
                advertised.Enqueue(map);
                while (advertised.Count > 2) advertised.Dequeue();
            }
            return items;
        }

        internal RemoteReply ReadChunk(RemoteRequest request)
        {
            if (!access.Current(dataDirectory)) return Error(request.Id, "access_denied");
            string token = request.Transfer ?? "";
            long offset = request.FileOffset ?? 0;
            if (token.Length != 32 || offset < 0) return Error(request.Id, "clipboard_file_missing");
            ClipboardFileDescriptor? target = null;
            lock (gate)
            {
                foreach (var snap in advertised)
                {
                    if (snap.TryGetValue(token, out target)) break;
                }
            }
            if (target == null) return Error(request.Id, "clipboard_file_missing");
            if (!ClipboardFileBridge.IsSafeRegularFile(target.FullPath, out FileInfo? info) || info == null || info.Length != target.Size)
                return Error(request.Id, "clipboard_file_changed");
            if (offset > target.Size) return Error(request.Id, "clipboard_file_offset");
            try
            {
                int remaining = (int)Math.Min(ClipboardFileBridge.ChunkBytes, target.Size - offset);
                byte[] buffer = remaining > 0 ? new byte[remaining] : Array.Empty<byte>();
                int read = 0;
                if (remaining > 0)
                {
                    using (var fs = new FileStream(target.FullPath, FileMode.Open, FileAccess.Read, FileShare.Read))
                    {
                        fs.Seek(offset, SeekOrigin.Begin);
                        while (read < remaining)
                        {
                            int n = fs.Read(buffer, read, remaining - read);
                            if (n == 0) return Error(request.Id, "clipboard_file_changed");
                            read += n;
                        }
                    }
                }
                long nextOffset = offset + read;
                bool eof = nextOffset >= target.Size;
                string? hash = null;
                if (eof)
                {
                    using (var sha = SHA256.Create())
                    using (var fs = new FileStream(target.FullPath, FileMode.Open, FileAccess.Read, FileShare.Read))
                        hash = BitConverter.ToString(sha.ComputeHash(fs)).Replace("-", "").ToLowerInvariant();
                }
                return new RemoteReply
                {
                    Type = "clipboard.file.data",
                    Id = request.Id,
                    Data = read > 0 ? Convert.ToBase64String(buffer, 0, read) : "",
                    FileOffset = nextOffset,
                    Eof = eof,
                    FileHash = hash
                };
            }
            catch (Exception) { return Error(request.Id, "clipboard_file_read_failed"); }
        }

        internal RemoteReply BeginUpload(RemoteRequest request)
        {
            if (!access.Current(dataDirectory)) return Error(request.Id, "access_denied");
            string batchId = request.BatchId ?? "";
            if (!ValidId(batchId) || !ClipboardFileBridge.SafeFileName(request.FileName))
                return Error(request.Id, "clipboard_file_name");
            if (!request.FileSize.HasValue || request.FileSize.Value < 0 || request.FileSize.Value > ClipboardFileBridge.MaxFileBytes)
                return Error(request.Id, "clipboard_file_size");
            long size = request.FileSize.Value;
            string name = request.FileName!;
            lock (gate)
            {
                if (disposed) return Error(request.Id, "clipboard_file_closed");
                if (uploads.Count >= ClipboardFileBridge.MaxFiles) return Error(request.Id, "clipboard_file_slots");
                long existingBytes = batchBytes.TryGetValue(batchId, out long b) ? b : 0;
                int existingCount = (completedBatches.TryGetValue(batchId, out var list) ? list.Count : 0) +
                                    uploads.Values.Count(u => u.BatchId == batchId);
                if (existingCount >= ClipboardFileBridge.MaxFiles || size > ClipboardFileBridge.MaxBatchBytes - existingBytes)
                    return Error(request.Id, "clipboard_file_size");
                string batchDir = Path.Combine(root, batchId);
                Directory.CreateDirectory(batchDir);
                string finalPath = Path.Combine(batchDir, name);
                if (File.Exists(finalPath) || uploads.Values.Any(u => string.Equals(u.FinalPath, finalPath, StringComparison.OrdinalIgnoreCase)))
                    return Error(request.Id, "clipboard_file_exists");
                string transferId = Guid.NewGuid().ToString("N");
                string tempPath = Path.Combine(batchDir, transferId + ".part");
                var job = new UploadJob(transferId, batchId, name, size, tempPath, finalPath);
                uploads[transferId] = job;
                batchBytes[batchId] = existingBytes + size;
                return new RemoteReply
                {
                    Type = "clipboard.file.ready",
                    Id = request.Id,
                    File = new RemoteFileEntry { Name = name, Size = size, Offset = 0, Transfer = transferId }
                };
            }
        }

        internal RemoteReply WriteChunk(RemoteRequest request)
        {
            if (!access.Current(dataDirectory)) return Error(request.Id, "access_denied");
            string id = request.Transfer ?? "";
            lock (gate)
            {
                if (!uploads.TryGetValue(id, out var job)) return Error(request.Id, "clipboard_file_missing");
                if (request.FileOffset != job.Offset) return Error(request.Id, "clipboard_file_offset");
                long remaining = job.Size - job.Offset;
                if (remaining <= 0) return Error(request.Id, "clipboard_file_complete");
                if (string.IsNullOrEmpty(request.Data) || request.Data!.Length > 4 * ((ClipboardFileBridge.ChunkBytes + 2) / 3))
                    return Error(request.Id, "clipboard_file_chunk");
                byte[] chunk;
                try { chunk = Convert.FromBase64String(request.Data); }
                catch (FormatException) { return Error(request.Id, "clipboard_file_chunk"); }
                if (chunk.Length == 0 || chunk.Length > ClipboardFileBridge.ChunkBytes || chunk.Length > remaining)
                    return Error(request.Id, "clipboard_file_chunk");
                job.Stream.Write(chunk, 0, chunk.Length);
                job.Digest.TransformBlock(chunk, 0, chunk.Length, null, 0);
                job.Offset += chunk.Length;
                return new RemoteReply
                {
                    Type = "clipboard.file.ack",
                    Id = request.Id,
                    FileOffset = job.Offset
                };
            }
        }

        internal RemoteReply FinishUpload(RemoteRequest request)
        {
            if (!access.Current(dataDirectory)) return Error(request.Id, "access_denied");
            string id = request.Transfer ?? "";
            lock (gate)
            {
                if (!uploads.TryGetValue(id, out var job)) return Error(request.Id, "clipboard_file_missing");
                uploads.Remove(id);
                try
                {
                    if (request.FileOffset != job.Size || job.Offset != job.Size) return Error(request.Id, "clipboard_file_incomplete");
                    job.Digest.TransformFinalBlock(Array.Empty<byte>(), 0, 0);
                    string actualHash = BitConverter.ToString(job.Digest.Hash!).Replace("-", "").ToLowerInvariant();
                    if (!string.Equals(actualHash, request.FileHash, StringComparison.OrdinalIgnoreCase))
                        return Error(request.Id, "clipboard_file_hash");
                    job.Stream.Flush(true);
                    job.Stream.Dispose();
                    File.Move(job.TempPath, job.FinalPath);
                    if (!completedBatches.TryGetValue(job.BatchId, out var list))
                    {
                        list = new List<string>();
                        completedBatches[job.BatchId] = list;
                    }
                    list.Add(job.FinalPath);
                    return new RemoteReply { Type = "clipboard.file.done", Id = request.Id, FileHash = actualHash };
                }
                catch (Exception)
                {
                    try { if (File.Exists(job.TempPath)) File.Delete(job.TempPath); } catch (Exception) { }
                    return Error(request.Id, "clipboard_file_storage");
                }
                finally { job.Dispose(); }
            }
        }

        internal RemoteReply CommitBatch(RemoteRequest request, out long sequence)
        {
            sequence = 0;
            if (!access.Current(dataDirectory)) return Error(request.Id, "access_denied");
            string batchId = request.BatchId ?? "";
            string[] paths;
            lock (gate)
            {
                if (uploads.Values.Any(u => u.BatchId == batchId)) return Error(request.Id, "clipboard_file_incomplete");
                if (!completedBatches.TryGetValue(batchId, out var list) || list.Count == 0)
                    return Error(request.Id, "clipboard_file_missing");
                paths = list.ToArray();
            }
            try
            {
                sequence = ClipboardFileBridge.WriteDropList(paths);
                // 仅保留最近 2 个已提交批次，防止长会话临时文件堆积。
                PruneOldBatches(batchId);
                return new RemoteReply { Type = "clipboard.files.accepted", Id = request.Id, Sequence = sequence, Size = paths.Length };
            }
            catch (Exception) { return Error(request.Id, "clipboard_file_write_failed"); }
        }

        private void PruneOldBatches(string keepBatchId)
        {
            lock (gate)
            {
                foreach (string old in completedBatches.Keys.Where(k => k != keepBatchId).ToArray())
                {
                    completedBatches.Remove(old);
                    batchBytes.Remove(old);
                    try { string dir = Path.Combine(root, old); if (Directory.Exists(dir)) Directory.Delete(dir, true); }
                    catch (Exception) { }
                }
            }
        }

        private static bool ValidId(string value)
            => value.Length >= 4 && value.Length <= 40 && value.All(c => c == '-' || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9'));

        private static RemoteReply Error(string? id, string code)
            => new RemoteReply { Type = "operation.error", Id = id, Error = code };

        public void Dispose()
        {
            lock (gate)
            {
                if (disposed) return;
                disposed = true;
                foreach (var job in uploads.Values) job.Dispose();
                uploads.Clear();
                completedBatches.Clear();
                batchBytes.Clear();
                advertised.Clear();
            }
            try { if (Directory.Exists(root)) Directory.Delete(root, true); }
            catch (Exception) { }
        }
    }
}
