using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Security.AccessControl;
using System.Security.Principal;
using Microsoft.Win32.SafeHandles;

namespace VirtualDesktop.Server.Config;

/// <summary>
/// Windows 仅允许本机磁盘上的普通文件。逐级打开并持有禁止删除共享的目录句柄，
/// 避免校验后路径被替换。读锁与写锁分别使用共享读取和独占句柄。
/// </summary>
[SupportedOSPlatform("windows")]
internal sealed class WindowsPrivateDirectory : IDisposable
{
    private const uint OpenReparse = 0x00200000, BackupSemantics = 0x02000000;
    private const uint Read = 0x80000000, WriteAccess = 0x40000000, ReadAttributes = 0x80;
    private const uint Existing = 3, Exclusive = 1, OpenOrCreate = 4;
    private readonly string root;
    private readonly SecurityIdentifier owner;
    private readonly List<SafeFileHandle> parents = [];

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateFileW(string path, uint access, FileShare share, nint security,
        uint creation, uint flags, nint template);

    [StructLayout(LayoutKind.Sequential)]
    private struct SecurityAttributes { internal int Size; internal nint Descriptor; internal int Inherit; }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateFileW(string path, uint access, FileShare share, ref SecurityAttributes security,
        uint creation, uint flags, nint template);

    private SafeFileHandle CreateFile(string path, uint creation, out int error)
    {
        // 在创建瞬间限制访问。目录已有的继承规则不能扩大锁文件、口令或私钥的访问范围。
        FileSecurity security = new();
        security.SetOwner(owner);
        security.SetAccessRuleProtection(true, false);
        security.AddAccessRule(new FileSystemAccessRule(owner, FileSystemRights.FullControl, AccessControlType.Allow));
        GCHandle descriptor = GCHandle.Alloc(security.GetSecurityDescriptorBinaryForm(), GCHandleType.Pinned);
        try
        {
            SecurityAttributes attributes = new() { Size = Marshal.SizeOf<SecurityAttributes>(), Descriptor = descriptor.AddrOfPinnedObject() };
            SafeFileHandle file = CreateFileW(path, Read | WriteAccess, FileShare.None, ref attributes, creation, OpenReparse, 0);
            error = Marshal.GetLastPInvokeError();
            return file;
        }
        finally { descriptor.Free(); }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct FileIdentity
    {
        internal FileAttributes Attributes;
        internal System.Runtime.InteropServices.ComTypes.FILETIME Created, Accessed, Written;
        internal uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetFileInformationByHandle(SafeFileHandle handle, out FileIdentity information);

    internal WindowsPrivateDirectory(string path, bool create, bool external = false)
    {
        root = path;
        using WindowsIdentity current = WindowsIdentity.GetCurrent();
        owner = current.User ?? throw new IOException("invalid_windows_identity");
        string drive = Path.GetPathRoot(path) ?? "";
        if (drive.Length != 3 || !char.IsAsciiLetter(drive[0]) || !external && path.Length <= 3 ||
            new DriveInfo(drive).DriveType != DriveType.Fixed)
            throw new InvalidDataException("invalid_directory");
        try
        {
            string cursor = drive;
            foreach (string part in path[drive.Length..].Split(Path.DirectorySeparatorChar, StringSplitOptions.RemoveEmptyEntries))
            {
                cursor = Child(cursor, part);
                if (create && !Directory.Exists(cursor)) CreatePrivate(cursor);
                SafeFileHandle item = CreateFileW(cursor, ReadAttributes, FileShare.ReadWrite, 0,
                    Existing, OpenReparse | BackupSemantics, 0);
                parents.Add(item);
                CheckType(item, true);
            }
            if (!external) CheckDirectory();
        }
        catch { Dispose(); throw; }
    }

    private void CreatePrivate(string path)
    {
        DirectorySecurity security = new();
        security.SetOwner(owner);
        security.SetAccessRuleProtection(true, false);
        security.AddAccessRule(new FileSystemAccessRule(owner, FileSystemRights.FullControl,
            InheritanceFlags.ObjectInherit | InheritanceFlags.ContainerInherit, PropagationFlags.None, AccessControlType.Allow));
        new DirectoryInfo(path).Create(security);
    }

    private static void CheckType(SafeFileHandle handle, bool directory)
    {
        if (handle.IsInvalid || !GetFileInformationByHandle(handle, out FileIdentity info) ||
            (info.Attributes & (FileAttributes.ReparsePoint | FileAttributes.Device)) != 0 ||
            info.Attributes.HasFlag(FileAttributes.Directory) != directory || (!directory && info.Links != 1))
            throw new InvalidDataException("invalid_file_type");
    }

    private static string Child(string parent, string name)
    {
        if (name is "" or "." or ".." || name.TrimEnd(' ', '.') != name ||
            name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 || Path.GetFileName(name) != name || IsDeviceName(name))
            throw new InvalidDataException("invalid_filename");
        return Path.Combine(parent, name);
    }

    private static bool IsDeviceName(string name)
    {
        // Win32 也将 CON.txt、COM1 .log 一类带扩展名或空格的名称解析为保留设备。
        string stem = name.Split('.', 2)[0].TrimEnd(' ').ToUpperInvariant();
        if (stem is "CON" or "PRN" or "AUX" or "NUL" or "CONIN$" or "CONOUT$") return true;
        return stem.Length == 4 && (stem[..3] is "COM" or "LPT") && "0123456789¹²³".Contains(stem[3]);
    }

    private void CheckAcl(FileSystemSecurity security)
    {
        if (!owner.Equals(security.GetOwner(typeof(SecurityIdentifier))))
            throw new InvalidDataException("unsafe_owner");
        bool own = false;
        foreach (FileSystemAccessRule rule in security.GetAccessRules(true, true, typeof(SecurityIdentifier)))
        {
            if (rule.AccessControlType != AccessControlType.Allow) continue;
            SecurityIdentifier sid = (SecurityIdentifier)rule.IdentityReference;
            if (owner.Equals(sid)) { own = true; continue; }
            if (!sid.IsWellKnown(WellKnownSidType.LocalSystemSid) && !sid.IsWellKnown(WellKnownSidType.BuiltinAdministratorsSid))
                throw new InvalidDataException("unsafe_permissions");
        }
        if (!own) throw new InvalidDataException("unsafe_permissions");
    }

    private void CheckDirectory() => CheckAcl(new DirectoryInfo(root).GetAccessControl());
    private FileStream? Open(string name, uint creation = Existing, bool optional = false, bool external = false)
    {
        bool write = creation == Exclusive;
        SafeFileHandle file = write ? CreateFile(Child(root, name), creation, out _)
            : CreateFileW(Child(root, name), Read, FileShare.Read | FileShare.Delete, 0, creation, OpenReparse, 0);
        if (file.IsInvalid && optional && Marshal.GetLastPInvokeError() == 2) { file.Dispose(); return null; }
        FileStream? stream = null;
        try
        {
            CheckType(file, false);
            stream = new FileStream(file, write ? FileAccess.ReadWrite : FileAccess.Read);
            if (!external) CheckAcl(stream.GetAccessControl());
            return stream;
        }
        catch { stream?.Dispose(); file.Dispose(); throw; }
    }

    private static byte[] ReadBounded(FileStream stream, int limit)
    {
        if (stream.Length < 1 || stream.Length > limit) throw new InvalidDataException("invalid_file_size");
        byte[] result = new byte[(int)stream.Length];
        stream.ReadExactly(result);
        if (stream.ReadByte() != -1) throw new InvalidDataException("file_changed");
        return result;
    }

    internal static byte[] ImportPublicKey(string path)
    {
        string full = Path.GetFullPath(path);
        using WindowsPrivateDirectory dir = new(Path.GetDirectoryName(full)!, false, true);
        using FileStream file = dir.Open(Path.GetFileName(full), external: true)!;
        return ReadBounded(file, 16384);
    }

    internal static FileStream OpenSnapshot(string path)
    {
        using WindowsPrivateDirectory dir = new(Path.GetDirectoryName(path)!, false, true);
        return dir.Open(Path.GetFileName(path), external: true)!;
    }

    internal void DeleteTemporaryFile(string name)
    {
        CheckDirectory();
        using FileStream? previous = Open(name, optional: true);
        if (previous == null) return;
        previous.Dispose();
        File.Delete(Child(root, name));
    }

    internal byte[]? TryRead(string name, int limit)
    {
        CheckDirectory();
        using FileStream? input = Open(name, optional: true);
        return input == null ? null : ReadBounded(input, limit);
    }

    internal void Write(string name, ReadOnlySpan<byte> bytes)
    {
        CheckDirectory();
        using FileStream? previous = Open(name, optional: true);
        string temporary = ".write-" + Guid.NewGuid().ToString("N");
        using (FileStream file = Open(temporary, Exclusive)!)
        {
            try { file.Write(bytes); file.Flush(true); }
            catch { file.Dispose(); File.Delete(Child(root, temporary)); throw; }
        }
        // 部分驱动不允许替换仍持有共享读取句柄的文件。上级目录一直由禁止删除的句柄固定。
        previous?.Dispose();
        try { ReplaceFile(Child(root, temporary), Child(root, name)); }
        catch { File.Delete(Child(root, temporary)); throw; }
    }

    private static void ReplaceFile(string source, string target)
    {
        for (int attempt = 0; ; attempt++)
        {
            try { File.Move(source, target, true); return; }
            catch (Exception error) when (attempt < 4 && (error is UnauthorizedAccessException ||
                error is IOException && (error.HResult & 0xffff) is 32 or 33))
            {
                Thread.Sleep(10 << attempt);
            }
        }
    }

    internal SafeFileHandle? TryLock(string name)
    {
        CheckDirectory();
        SafeFileHandle file = CreateFile(Child(root, name), OpenOrCreate, out int error);
        if (file.IsInvalid && error == 32) { file.Dispose(); return null; }
        try
        {
            CheckType(file, false);
            CheckAcl(new FileInfo(Child(root, name)).GetAccessControl());
            return file;
        }
        catch { file.Dispose(); throw; }
    }

    public void Dispose()
    {
        foreach (SafeFileHandle file in parents) file.Dispose();
        parents.Clear();
    }
}
