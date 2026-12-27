using System.Buffers.Binary;
using System.Runtime.InteropServices;
using System.Text;

namespace VirtualDesktop.Server.Platform;

internal abstract partial class DesktopClipboard
{
    internal abstract Task<string[]> ReadFilesAsync(CancellationToken cancel);
    internal abstract Task WriteFilesAsync(string[] paths, CancellationToken cancel);
    internal abstract uint Choice { get; }

    internal static string[] DecodeFileUris(byte[] raw)
    {
        List<string> files = [];
        foreach (string line in new UTF8Encoding(false, true).GetString(raw).Split('\n'))
        {
            string value = line.TrimEnd('\r');
            if (value.Length == 0 || value.StartsWith('#')) continue;
            if (files.Count >= 8 || !value.StartsWith("file:///", StringComparison.OrdinalIgnoreCase) ||
                !Uri.TryCreate(value, UriKind.Absolute, out Uri? uri) || !uri.IsFile || uri.Host != "" ||
                !string.IsNullOrEmpty(uri.Query) || !string.IsNullOrEmpty(uri.Fragment) ||
                uri.LocalPath.Any(char.IsControl) || !uri.LocalPath.StartsWith('/') || uri.LocalPath.StartsWith("//", StringComparison.Ordinal))
                throw new InvalidDataException("clipboard_file_name");
            files.Add(uri.LocalPath);
        }
        return files.ToArray();
    }

    internal static byte[] EncodeDropFiles(string[] paths)
    {
        // Windows DROPFILES，起始偏移 20 字节，fWide=TRUE，UTF-16 路径清单以两个空字符结束。
        string names = string.Join('\0', paths) + "\0\0";
        byte[] data = new byte[20 + Encoding.Unicode.GetByteCount(names)];
        BinaryPrimitives.WriteUInt32LittleEndian(data, 20);
        BinaryPrimitives.WriteInt32LittleEndian(data.AsSpan(16), 1);
        Encoding.Unicode.GetBytes(names, data.AsSpan(20));
        return data;
    }

    private sealed partial class X11Clipboard
    {
        private const string FileTarget = "text/uri-list";
        internal override uint Choice
        {
            get { using X11Connection x11 = new(false); return x11.ClipboardOwner(); }
        }
        private static async Task<string[]> TargetsAsync(CancellationToken cancel)
        {
            byte[] targets = await ReadTargetAsync("TARGETS", 32768, cancel);
            return Encoding.ASCII.GetString(targets).Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        }

        internal override async Task<string[]> ReadFilesAsync(CancellationToken cancel)
        {
            // 只能使用应用显式发布的 URI 列表。普通文本即使长得像 file:// 也不能变成可下载的文件。
            using X11Connection connection = new(false);
            uint owner = connection.ClipboardOwner();
            if (owner == 0) return [];
            string[] targets = await TargetsAsync(cancel);
            if (!targets.Contains(FileTarget)) return [];
            byte[] data = await ReadTargetAsync(FileTarget, 131072, cancel);
            if (owner != connection.ClipboardOwner()) throw new InvalidDataException("clipboard_file_changed");
            return DecodeFileUris(data);
        }

        internal override Task WriteFilesAsync(string[] paths, CancellationToken cancel)
        {
            string list = string.Join("\r\n", paths.Select(path => new Uri(path).AbsoluteUri)) + "\r\n";
            return WriteTargetAsync(FileTarget, Encoding.UTF8.GetBytes(list), cancel);
        }
    }

    private sealed partial class WindowsClipboard
    {
        private const uint DropFiles = 15;
        [DllImport("user32.dll")] private static extern uint GetClipboardSequenceNumber();
        internal override uint Choice => GetClipboardSequenceNumber();
        [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
        private static extern uint DragQueryFileW(nint drop, uint index, StringBuilder? path, uint length);

        internal override Task<string[]> ReadFilesAsync(CancellationToken cancel)
        {
            cancel.ThrowIfCancellationRequested();
            if (!OpenClipboard(0)) throw new IOException("clipboard_busy");
            try
            {
                nint drop = GetClipboardData(DropFiles);
                if (drop == 0) return Task.FromResult(Array.Empty<string>());
                uint count = DragQueryFileW(drop, uint.MaxValue, null, 0);
                if (count > 8) throw new InvalidDataException("clipboard_file_size");
                string[] result = new string[count];
                for (uint i = 0; i < count; i++)
                {
                    uint length = DragQueryFileW(drop, i, null, 0);
                    if (length is < 1 or > 32767) throw new InvalidDataException("clipboard_file_name");
                    StringBuilder name = new((int)length + 1);
                    if (DragQueryFileW(drop, i, name, length + 1) != length) throw new IOException("clipboard_file_changed");
                    result[i] = name.ToString();
                }
                return Task.FromResult(result);
            }
            finally { CloseClipboard(); }
        }

        internal override Task WriteFilesAsync(string[] paths, CancellationToken cancel)
        {
            cancel.ThrowIfCancellationRequested();
            return Put(DropFiles, EncodeDropFiles(paths));
        }
    }
}
