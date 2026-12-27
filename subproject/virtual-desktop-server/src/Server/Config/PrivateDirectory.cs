using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace VirtualDesktop.Server.Config;

/// <summary>
/// 以已打开的专用目录为锚点。逐层禁止跟随链接，检查已打开的文件本身，
/// 避免“先按路径判断、再按路径读取”之间替换链接。Windows 使用独立的 ACL 与句柄实现。
/// </summary>
internal sealed class PrivateDirectory : IDisposable
{
    private const int Create = 0x40, Exclusive = 0x80, NonBlock = 0x800, CloseOnExec = 0x80000;
    private const int NotFound = 2, Exists = 17, WouldBlock = 11;
    private const uint DirMode = 0x1c0, FileModeBits = 0x180; // 0700、0600，创建瞬间就限制权限。
    private static readonly int DirectoryFlag = RuntimeInformation.ProcessArchitecture == Architecture.Arm64 ? 1 << 14 : 1 << 16;
    private static readonly int NoFollow = DirectoryFlag << 1;
    private readonly SafeFileHandle root;
    private readonly WindowsPrivateDirectory? windows;
    internal string FullPath { get; }
    private int Descriptor => (int)root.DangerousGetHandle();

    // Linux 的 statx 布局在两种目标架构相同，传统 stat 的结构偏移则不同。
    [StructLayout(LayoutKind.Explicit, Size = 256)]
    private struct Status
    {
        [FieldOffset(0)] internal uint Mask;
        [FieldOffset(16)] internal uint Links;
        [FieldOffset(20)] internal uint Owner;
        [FieldOffset(28)] internal ushort Mode;
        [FieldOffset(40)] internal ulong Size;
    }

    [DllImport("libc", SetLastError = true)] private static extern int openat(int dir, string path, int flags, uint mode);
    [DllImport("libc", SetLastError = true)] private static extern int mkdirat(int dir, string path, uint mode);
    [DllImport("libc", SetLastError = true)] private static extern int renameat(int from, string name, int to, string target);
    [DllImport("libc", SetLastError = true)] private static extern int unlinkat(int dir, string name, int flags);
    [DllImport("libc", SetLastError = true)] private static extern int statx(SafeFileHandle fd, string path, int flags, uint mask, out Status status);
    [DllImport("libc", SetLastError = true)] private static extern int flock(SafeFileHandle fd, int flags);
    [DllImport("libc", SetLastError = true)] private static extern int fsync(SafeFileHandle fd);
    [DllImport("libc")] private static extern uint geteuid();

    internal PrivateDirectory(string path, bool create = false)
    {
        if (OperatingSystem.IsWindows())
        {
            FullPath = Path.TrimEndingDirectorySeparator(Path.GetFullPath(path));
            windows = new WindowsPrivateDirectory(FullPath, create);
            root = new SafeFileHandle();
            return;
        }
        if (!OperatingSystem.IsLinux() || RuntimeInformation.ProcessArchitecture is not (Architecture.X64 or Architecture.Arm64))
            throw new PlatformNotSupportedException();
        FullPath = Path.GetFullPath(path);
        if (FullPath == "/") throw new InvalidDataException("invalid_directory");
        root = Walk(FullPath, create);
        try { Check(root, directory: true); }
        catch { root.Dispose(); throw; }
    }

    private static SafeFileHandle Walk(string path, bool create)
    {
        int flags = NoFollow | DirectoryFlag | CloseOnExec;
        int fd = openat(-100, "/", flags, 0);
        if (fd < 0) throw new IOException("directory_open_failed");
        SafeFileHandle current = new(fd, true);
        try
        {
            foreach (string part in path.Split('/', StringSplitOptions.RemoveEmptyEntries))
            {
                int parent = (int)current.DangerousGetHandle();
                int next = openat(parent, part, flags, 0);
                if (next < 0 && create && Marshal.GetLastPInvokeError() == NotFound)
                {
                    if (mkdirat(parent, part, DirMode) != 0 && Marshal.GetLastPInvokeError() != Exists)
                        throw new IOException("directory_create_failed");
                    next = openat(parent, part, flags, 0);
                }
                if (next < 0) throw new IOException("invalid_directory_component");
                current.Dispose();
                current = new SafeFileHandle(next, true);
            }
            return current;
        }
        catch { current.Dispose(); throw; }
    }

    private static Status Check(SafeFileHandle file, bool directory = false, bool external = false)
    {
        const uint fields = 0x20f; // 类型、权限、硬链接数、UID、长度。
        if (statx(file, "", 0x1000, fields, out Status status) != 0 || (status.Mask & fields) != fields)
            throw new IOException("stat_failed");
        if ((status.Mode & 0xf000) != (directory ? 0x4000 : 0x8000) || (!directory && status.Links != 1))
            throw new InvalidDataException("invalid_file_type");
        if (!external && (status.Owner != geteuid() || (status.Mode & 0xfff) != (directory ? DirMode : FileModeBits)))
            throw new InvalidDataException("unsafe_permissions");
        return status;
    }

    private static SafeFileHandle? Open(int dir, string name, int flags = 0, bool optional = false, bool external = false)
    {
        if (name is "" or "." or ".." || name.Contains('/') || name.Contains('\0'))
            throw new InvalidDataException("invalid_filename");
        int fd = openat(dir, name, flags | NoFollow | CloseOnExec | NonBlock, FileModeBits);
        if (fd < 0)
        {
            if (optional && Marshal.GetLastPInvokeError() == NotFound) return null;
            throw new IOException("private_file_unavailable");
        }
        SafeFileHandle file = new(fd, true);
        try { Check(file, external: external); return file; }
        catch { file.Dispose(); throw; }
    }

    private static byte[] ReadBounded(SafeFileHandle file, int limit)
    {
        using FileStream input = new(file, FileAccess.Read);
        if (input.Length < 1 || input.Length > limit) throw new InvalidDataException("invalid_file_size");
        byte[] bytes = new byte[(int)input.Length];
        input.ReadExactly(bytes);
        if (input.ReadByte() != -1) throw new InvalidDataException("file_changed");
        return bytes;
    }

    internal static byte[] ImportPublicKey(string path)
    {
        if (OperatingSystem.IsWindows()) return WindowsPrivateDirectory.ImportPublicKey(path);
        string source = Path.GetFullPath(path);
        using SafeFileHandle parent = Walk(Path.GetDirectoryName(source)!, false);
        using SafeFileHandle file = Open((int)parent.DangerousGetHandle(), Path.GetFileName(source), external: true)!;
        return ReadBounded(file, 16384);
    }

    // 只读快照沿用配置导入时逐级拒绝符号链接的检查，不会按客户端发送的字符串打开宿主文件。
    internal static FileStream OpenSnapshot(string path)
    {
        if (OperatingSystem.IsWindows()) return WindowsPrivateDirectory.OpenSnapshot(path);
        using SafeFileHandle parent = Walk(Path.GetDirectoryName(path)!, false);
        SafeFileHandle file = Open((int)parent.DangerousGetHandle(), Path.GetFileName(path), external: true)!;
        try { return new FileStream(file, FileAccess.Read); }
        catch { file.Dispose(); throw; }
    }

    internal void DeleteTemporaryFile(string name)
    {
        if (OperatingSystem.IsWindows()) { windows!.DeleteTemporaryFile(name); return; }
        Check(root, directory: true);
        using SafeFileHandle? file = Open(Descriptor, name, optional: true);
        if (file != null && unlinkat(Descriptor, name, 0) != 0) throw new IOException("cleanup_failed");
    }

    internal byte[]? TryRead(string name, int limit = 65536)
    {
        if (OperatingSystem.IsWindows()) return windows!.TryRead(name, limit);
        Check(root, directory: true);
        using SafeFileHandle? file = Open(Descriptor, name, optional: true);
        return file == null ? null : ReadBounded(file, limit);
    }

    internal byte[] Read(string name, int limit = 65536) =>
        TryRead(name, limit) ?? throw new InvalidDataException("missing_" + name);

    internal void Write(string name, ReadOnlySpan<byte> bytes)
    {
        if (OperatingSystem.IsWindows()) { windows!.Write(name, bytes); return; }
        Check(root, directory: true);
        using SafeFileHandle? previous = Open(Descriptor, name, optional: true);
        string temporary = ".write-" + Guid.NewGuid().ToString("N");
        using SafeFileHandle file = Open(Descriptor, temporary, 1 | Create | Exclusive)!;
        try
        {
            RandomAccess.Write(file, bytes, 0);
            if (fsync(file) != 0 || renameat(Descriptor, temporary, Descriptor, name) != 0 || fsync(root) != 0)
                throw new IOException("atomic_write_failed");
        }
        catch { unlinkat(Descriptor, temporary, 0); throw; }
    }

    // 锁文件本身不参与替换，进程被强制结束时内核自动释放持有的锁。
    internal SafeFileHandle? TryLock(string name)
    {
        if (OperatingSystem.IsWindows()) return windows!.TryLock(name);
        SafeFileHandle file = Open(Descriptor, name, 2 | Create)!;
        if (flock(file, 2 | 4) == 0) return file;
        int error = Marshal.GetLastPInvokeError();
        file.Dispose();
        if (error == WouldBlock) return null;
        throw new IOException("lock_failed");
    }

    internal SafeFileHandle Lock(string name) => TryLock(name) ?? throw new InvalidOperationException("directory_busy");
    public void Dispose()
    {
        if (OperatingSystem.IsWindows()) windows!.Dispose();
        root.Dispose();
    }
}
