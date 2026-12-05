using System;
using System.IO;
using System.Runtime.Serialization.Json;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Runtime.InteropServices;
using System.ComponentModel;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace Aasc.Streamer.Plugin.Host
{
    public static class Storage
    {
        // 仅在宿主入口解析用户选择的根目录；后续读写继续检查实际目录内的链接。
        // 首次启动可能尚未创建末级目录，先解析存在的祖先，再补回缺失路径段。
        public static string ResolveRoot(string path)
        {
            string existing = Path.GetFullPath(path);
            var missing = new System.Collections.Generic.Stack<string>();
            while (!Directory.Exists(existing))
            {
                if (File.Exists(existing)) throw new IOException("插件根路径包含普通文件");
                string? parent = Path.GetDirectoryName(existing);
                if (string.IsNullOrEmpty(parent)) throw new DirectoryNotFoundException(existing);
                missing.Push(Path.GetFileName(existing));
                existing = parent;
            }
            string resolved;
            if (Environment.OSVersion.Platform == PlatformID.Win32NT)
            {
                // 不使用 OPEN_REPARSE_POINT，令系统跟随目录联接；共享删除避免占用用户目录。
                using (SafeFileHandle handle = CreateFile(existing, 0, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero))
                {
                    if (handle.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
                    var buffer = new StringBuilder(32768);
                    uint length = GetFinalPathNameByHandle(handle, buffer, (uint)buffer.Capacity, 0);
                    if (length == 0) throw new Win32Exception(Marshal.GetLastWin32Error());
                    if (length >= buffer.Capacity) throw new PathTooLongException();
                    resolved = buffer.ToString();
                    if (resolved.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase)) resolved = @"\\" + resolved.Substring(8);
                    else if (resolved.StartsWith(@"\\?\", StringComparison.Ordinal)) resolved = resolved.Substring(4);
                }
            }
            else
            {
                IntPtr result = RealPath(existing, IntPtr.Zero);
                if (result == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
                try { resolved = Marshal.PtrToStringAnsi(result) ?? throw new IOException("无法解析插件根目录"); }
                finally { Free(result); }
            }
            foreach (string segment in missing) resolved = Path.Combine(resolved, segment);
            RejectLinks(resolved);
            return resolved;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern SafeFileHandle CreateFile(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern uint GetFinalPathNameByHandle(SafeFileHandle handle, StringBuilder path, uint length, uint flags);
        [DllImport("libc", EntryPoint = "realpath", SetLastError = true)]
        private static extern IntPtr RealPath(string path, IntPtr buffer);
        [DllImport("libc", EntryPoint = "free")]
        private static extern void Free(IntPtr buffer);

        public static string Hash(byte[] bytes)
        {
            using (SHA256 sha = SHA256.Create())
                return BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-", "").ToLowerInvariant();
        }

        public static void ValidateId(string id)
        {
            if (id == null || !Regex.IsMatch(id, @"\A[a-z][a-z0-9-]{0,63}\z"))
                throw new ArgumentException("插件 ID 必须以小写字母开头，只含小写字母、数字和短横线，最多 64 字符");
        }

        public static void RejectLinks(string path)
        {
            // 检查全部祖先，防止通过用户目录、插件目录或最终文件的链接写入其他位置。
            string? current = Path.GetFullPath(path);
            while (!string.IsNullOrEmpty(current))
            {
                try
                {
                    if ((File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0)
                        throw new IOException("拒绝符号链接或重解析点");
                }
                catch (FileNotFoundException) { }
                catch (DirectoryNotFoundException) { }
                current = Path.GetDirectoryName(current);
            }
        }

        public static T Read<T>(string path) where T : class
        {
            RejectLinks(path);
            using (FileStream stream = File.OpenRead(path))
                return (T)(new DataContractJsonSerializer(typeof(T)).ReadObject(stream)
                    ?? throw new InvalidDataException("空 JSON 文件"));
        }

        public static byte[] Json(object value)
        {
            using (MemoryStream stream = new MemoryStream())
            {
                new DataContractJsonSerializer(value.GetType()).WriteObject(stream, value);
                return stream.ToArray();
            }
        }

        public static void Save(string path, byte[] bytes)
        {
            RejectLinks(path);
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            string temporary = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                using (FileStream stream = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    stream.Write(bytes, 0, bytes.Length);
                    stream.Flush(true);
                }
                // 临时文件位于同一目录，替换操作不能暴露半写入的 DLL 或清单。
                if (File.Exists(path)) File.Replace(temporary, path, null);
                else File.Move(temporary, path);
            }
            finally { if (File.Exists(temporary)) File.Delete(temporary); }
        }
    }
}
