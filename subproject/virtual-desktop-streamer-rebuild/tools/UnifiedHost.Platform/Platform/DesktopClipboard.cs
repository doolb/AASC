using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using Aasc.Streamer.Plugin.Host;
using VirtualDesktopClient.Shared;

namespace VirtualDesktop.Server.Platform;

/// <summary>只在有 clipboard 权限时创建。手动读取和订阅都使用同样的长度与类型限制。</summary>
internal abstract partial class DesktopClipboard : IDisposable
{
    internal const int TextLimit = 262144;
    protected const int ImageLimit = ClipboardImageTransfer.Limit;
    internal static DesktopClipboard? TryOpen()
    {
        if (OperatingSystem.IsWindows()) return new WindowsClipboard();
        return File.Exists("/usr/bin/xclip") ? new X11Clipboard() : null;
    }

    internal abstract Task<byte[]> ReadAsync(bool image, CancellationToken cancel);
    internal abstract Task WriteAsync(byte[] data, bool image, CancellationToken cancel);
    public virtual void Dispose() { }

    private sealed partial class X11Clipboard : DesktopClipboard
    {
        private Process? selection;
        private static string[] Arguments(string target, bool read) =>
            ["-selection", "clipboard", read ? "-out" : "-in", "-quiet", "-target", target];

        internal override async Task<byte[]> ReadAsync(bool image, CancellationToken cancel)
        {
            using X11Connection connection = new(false);
            uint owner = connection.ClipboardOwner();
            if (owner == 0) return [];
            // 文件管理器可能同时提供路径文本。文件不能通过普通文本、图像观察器导出。
            string[] targets = await TargetsAsync(cancel);
            if (targets.Contains(FileTarget) || targets.Contains("x-special/gnome-copied-files") ||
                targets.Contains("application/x-kde-cutselection")) return [];
            string target = image ? "image/png" : "UTF8_STRING";
            if (!targets.Contains(target)) return [];
            byte[] bytes = await ReadTargetAsync(target, image ? ImageLimit : TextLimit * 4, cancel);
            return owner == connection.ClipboardOwner() ? bytes : [];
        }

        private static async Task<byte[]> ReadTargetAsync(string target, int max, CancellationToken cancel)
        {
            try
            {
                return await LocalProcess.ReadAsync("/usr/bin/xclip", Arguments(target, true), max, cancel, 3);
            }
            catch (IOException) { return []; }
        }

        internal override Task WriteAsync(byte[] data, bool image, CancellationToken cancel) =>
            WriteTargetAsync(image ? "image/png" : "UTF8_STRING", data, cancel);

        private async Task WriteTargetAsync(string target, byte[] data, CancellationToken cancel)
        {
            using X11Connection connection = new(false);
            uint previous = connection.ClipboardOwner();
            // xclip 在前台持有 selection，不能使用默认的双重派生模式遗留后台进程。
            Process next = LocalProcess.Start("/usr/bin/xclip", Arguments(target, false), true);
            try
            {
                using CancellationTokenSource limit = CancellationTokenSource.CreateLinkedTokenSource(cancel);
                limit.CancelAfter(TimeSpan.FromSeconds(6));
                using CancellationTokenRegistration terminate = limit.Token.Register(() => LocalProcess.Kill(next));
                await next.StandardInput.BaseStream.WriteAsync(data, limit.Token);
                next.StandardInput.Close();
                // 管道写完时 xclip 可能尚未接管 selection。机器繁忙时固定延时会让紧随其后的粘贴取到旧值。
                while (true)
                {
                    if (next.HasExited) throw new IOException("clipboard_write_failed");
                    uint owner = connection.ClipboardOwner();
                    if (owner != 0 && owner != previous)
                    {
                        byte[] copy = await ReadTargetAsync(target, Math.Max(1, data.Length), limit.Token);
                        if (copy.AsSpan().SequenceEqual(data) && !next.HasExited && connection.ClipboardOwner() == owner) break;
                    }
                    await Task.Delay(25, limit.Token);
                }
                Dispose();
                selection = next;
            }
            catch { LocalProcess.Kill(next); next.Dispose(); throw; }
        }

        public override void Dispose()
        {
            Process? old = Interlocked.Exchange(ref selection, null);
            if (old == null) return;
            LocalProcess.Kill(old);
            old.Dispose();
        }
    }

    private sealed partial class WindowsClipboard : DesktopClipboard
    {
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern uint RegisterClipboardFormatW(string name);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern nint CreateWindowExW(uint style, string name,
            string text, uint windowStyle, int x, int y, int w, int h, nint parent, nint menu, nint module, nint param);
        [DllImport("user32.dll")] private static extern bool DestroyWindow(nint window);
        [DllImport("user32.dll")] private static extern bool OpenClipboard(nint window);
        [DllImport("user32.dll")] private static extern bool EmptyClipboard();
        [DllImport("user32.dll")] private static extern bool CloseClipboard();
        [DllImport("user32.dll")] private static extern nint GetClipboardData(uint format);
        [DllImport("user32.dll")] private static extern nint SetClipboardData(uint format, nint data);
        [DllImport("kernel32.dll")] private static extern nint GlobalAlloc(uint flags, nuint size);
        [DllImport("kernel32.dll")] private static extern nint GlobalLock(nint memory);
        [DllImport("kernel32.dll")] private static extern bool GlobalUnlock(nint memory);
        [DllImport("kernel32.dll")] private static extern nuint GlobalSize(nint memory);
        [DllImport("kernel32.dll")] private static extern nint GlobalFree(nint memory);
        [DllImport("user32.dll")] private static extern bool IsClipboardFormatAvailable(uint format);
        private const uint Dib = 8, DibV5 = 17, UnicodeText = 13;
        private const int DibLimit = 64 * 1024 * 1024;

        private static byte[] ReadFormat(uint format, int maximum)
        {
            if (format == 0 || !IsClipboardFormatAvailable(format)) return [];
            nint handle = GetClipboardData(format);
            if (handle == 0) return [];
            nuint length = GlobalSize(handle);
            if (length > (nuint)maximum) throw new InvalidDataException("clipboard_too_large");
            nint pointer = GlobalLock(handle);
            if (pointer == 0) throw new IOException("clipboard_busy");
            try
            {
                byte[] data = new byte[(int)length];
                Marshal.Copy(pointer, data, 0, data.Length);
                return data;
            }
            finally { GlobalUnlock(handle); }
        }

        internal override Task<byte[]> ReadAsync(bool image, CancellationToken cancel)
        {
            cancel.ThrowIfCancellationRequested();
            if (!OpenClipboard(0)) throw new IOException("clipboard_busy");
            byte[] bytes;
            try
            {
                if (IsClipboardFormatAvailable(DropFiles)) return Task.FromResult(Array.Empty<byte>());
                if (!image)
                {
                    bytes = ReadFormat(UnicodeText, (TextLimit + 1) * 2);
                    string text = Encoding.Unicode.GetString(bytes);
                    int end = text.IndexOf('\0');
                    return Task.FromResult(Encoding.UTF8.GetBytes(end < 0 ? text : text[..end]));
                }
                bytes = ReadFormat(RegisterClipboardFormatW("PNG"), ImageLimit);
                if (ClipboardImageCodec.IsValidPng(bytes)) return Task.FromResult(bytes);
                bytes = ReadFormat(IsClipboardFormatAvailable(Dib) ? Dib : DibV5, DibLimit);
            }
            finally { CloseClipboard(); }
            // 先释放系统剪贴板，再在本地做可能较慢的截图编码。
            cancel.ThrowIfCancellationRequested();
            return Task.FromResult(bytes.Length == 0 ? Array.Empty<byte>() : ClipboardImageCodec.EncodeDibToPng(bytes));
        }

        internal override Task WriteAsync(byte[] data, bool image, CancellationToken cancel)
        {
            cancel.ThrowIfCancellationRequested();
            if (!image) return Put(UnicodeText, Encoding.Unicode.GetBytes(Encoding.UTF8.GetString(data) + "\0"));
            byte[] dib = ClipboardImageCodec.DecodePngToDib(data);
            cancel.ThrowIfCancellationRequested();
            return Put(RegisterClipboardFormatW("PNG"), data, dib);
        }

        private static nint Allocate(byte[] data)
        {
            nint memory = GlobalAlloc(0x42, (nuint)data.Length);
            if (memory == 0) throw new IOException("clipboard_busy");
            try
            {
                nint pointer = GlobalLock(memory);
                if (pointer == 0) throw new IOException("clipboard_busy");
                try { Marshal.Copy(data, 0, pointer, data.Length); }
                finally { GlobalUnlock(memory); }
                return memory;
            }
            catch { GlobalFree(memory); throw; }
        }

        private static Task Put(uint format, byte[] data, byte[]? bitmap = null)
        {
            if (format == 0) throw new IOException("clipboard_busy");
            nint owner = CreateWindowExW(0, "STATIC", "", 0, 0, 0, 0, 0, -3, 0, 0, 0);
            if (owner == 0) throw new IOException("clipboard_busy");
            nint handle = 0, dib = 0;
            try
            {
                // 转码、分配都在清空前完成。SetClipboardData 成功后内存归系统管理。
                handle = Allocate(data);
                if (bitmap != null) dib = Allocate(bitmap);
                if (!OpenClipboard(owner)) throw new IOException("clipboard_busy");
                try
                {
                    if (!EmptyClipboard() || SetClipboardData(format, handle) == 0) throw new IOException("clipboard_write_failed");
                    handle = 0;
                    if (dib != 0 && SetClipboardData(Dib, dib) == 0) throw new IOException("clipboard_write_failed");
                    dib = 0;
                }
                finally { CloseClipboard(); }
                return Task.CompletedTask;
            }
            finally
            {
                if (handle != 0) GlobalFree(handle);
                if (dib != 0) GlobalFree(dib);
                DestroyWindow(owner);
            }
        }
    }
}
