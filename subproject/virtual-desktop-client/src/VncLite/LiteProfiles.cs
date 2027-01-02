using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Security.Cryptography;
using System.Text;

namespace VirtualDesktopClient.VncLite
{
    internal enum LiteVncSecurity { Certificate = 0, TlsVnc = 1, LocalTunnel = 2, Auto = 3 }

    [DataContract]
    internal sealed class LiteProfile
    {
        [DataMember] public string Id { get; set; } = Guid.NewGuid().ToString("N");
        [DataMember] public string Name { get; set; } = "";
        [DataMember] public string Host { get; set; } = "";
        [DataMember] public int Port { get; set; } = 5900;
        [DataMember] public int Security { get; set; } = (int)LiteVncSecurity.Auto;
        [DataMember] public bool Favorite { get; set; }
        [DataMember] public bool RememberPassword { get; set; }
        [DataMember] public string UpdatedUtc { get; set; } = DateTime.UtcNow.ToString("O");

        internal LiteVncSecurity SecurityMode => Enum.IsDefined(typeof(LiteVncSecurity), Security)
            ? (LiteVncSecurity)Security : LiteVncSecurity.Auto;

        internal string Label => (string.IsNullOrWhiteSpace(Name) ? Host : Name) + $" ({Host}:{Port})";

        public override string ToString() => (Favorite ? "★ " : "") + Label;

        internal LiteProfile Clone() => new LiteProfile
        {
            Id = Id, Name = Name, Host = Host, Port = Port, Security = Security,
            Favorite = Favorite, RememberPassword = RememberPassword, UpdatedUtc = UpdatedUtc
        };

        internal void Validate()
        {
            if (string.IsNullOrWhiteSpace(Id) || Name.Length > 80 || Name.Any(char.IsControl))
                throw new ArgumentException("设备信息无效");
            if (Port < 1 || Port > 65535) throw new ArgumentException("端口应为 1–65535");
            if (string.IsNullOrWhiteSpace(Host) || Host.Length > 253 || Uri.CheckHostName(Host) == UriHostNameType.Unknown)
                throw new ArgumentException("请输入有效的主机名或 IP 地址");
            if (SecurityMode == LiteVncSecurity.LocalTunnel &&
                (!System.Net.IPAddress.TryParse(Host, out var ip) || !System.Net.IPAddress.IsLoopback(ip)))
                throw new ArgumentException("传统 VncAuth 仅允许本机回环地址");
        }
    }

    internal static class LitePasswordStore
    {
        private static readonly UTF8Encoding Utf8 = new UTF8Encoding(false, true);

        internal static string KeyId(LiteProfile p)
        {
            string raw = $"{p.Id}|vnc|{p.Host.ToLowerInvariant()}|{p.Port}|{p.SecurityMode}";
            using var sha = SHA256.Create();
            return BitConverter.ToString(sha.ComputeHash(Utf8.GetBytes(raw))).Replace("-", "");
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct Credential
        {
            public uint Flags, Type;
            public string? TargetName, Comment;
            public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
            public uint Size;
            public IntPtr Blob;
            public uint Persist, Count;
            public IntPtr Attributes, Alias;
            public string? Username;
        }

        [DllImport("advapi32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
        private static extern bool CredReadW(string name, uint type, uint flags, out IntPtr value);
        [DllImport("advapi32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
        private static extern bool CredWriteW(ref Credential value, uint flags);
        [DllImport("advapi32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
        private static extern bool CredDeleteW(string name, uint type, uint flags);
        [DllImport("advapi32.dll", ExactSpelling = true)]
        private static extern void CredFree(IntPtr value);

        private static string Target(string id) => "AASC.VncLite/desktop/" + id;

        internal static string? Read(string id)
        {
            if (!CredReadW(Target(id), 1, 0, out IntPtr ptr))
            {
                if (Marshal.GetLastWin32Error() == 1168) return null;
                throw new IOException("Windows 凭据管理器读取失败");
            }
            byte[]? bytes = null;
            try
            {
                var record = Marshal.PtrToStructure<Credential>(ptr);
                if (record.Size == 0 || record.Size > 2048 || record.Blob == IntPtr.Zero) return null;
                bytes = new byte[record.Size];
                Marshal.Copy(record.Blob, bytes, 0, bytes.Length);
                return Utf8.GetString(bytes);
            }
            finally
            {
                if (bytes != null) Array.Clear(bytes, 0, bytes.Length);
                CredFree(ptr);
            }
        }

        internal static unsafe void Write(string id, string secret)
        {
            byte[] bytes = Utf8.GetBytes(secret);
            try
            {
                if (bytes.Length == 0 || bytes.Length > 2048) throw new IOException("密码长度超限");
                fixed (byte* ptr = bytes)
                {
                    var record = new Credential
                    {
                        Type = 1, TargetName = Target(id), Username = "VDVncLite", Persist = 2,
                        Size = (uint)bytes.Length, Blob = (IntPtr)ptr
                    };
                    if (!CredWriteW(ref record, 0)) throw new IOException("Windows 凭据管理器写入失败");
                }
            }
            finally { Array.Clear(bytes, 0, bytes.Length); }
        }

        internal static void Remove(string id)
        {
            if (!CredDeleteW(Target(id), 1, 0) && Marshal.GetLastWin32Error() != 1168)
                throw new IOException("Windows 凭据管理器清理失败");
        }
    }

    internal sealed class LiteProfileStore
    {
        private readonly string root;
        private readonly string file;
        private readonly object gate = new object();

        internal LiteProfileStore(string? directory = null)
        {
            root = directory ?? Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AASC", "VDVncLite");
            file = Path.Combine(root, "profiles.json");
        }

        internal string RootDirectory => root;

        internal LiteProfile[] Load()
        {
            lock (gate)
            {
                if (!File.Exists(file)) return Array.Empty<LiteProfile>();
                using var fs = File.OpenRead(file);
                var ser = new DataContractJsonSerializer(typeof(LiteProfile[]));
                return (ser.ReadObject(fs) as LiteProfile[]) ?? Array.Empty<LiteProfile>();
            }
        }

        internal string ResolvePassword(LiteProfile p, string typed)
        {
            if (!string.IsNullOrEmpty(typed) || !p.RememberPassword) return typed;
            var old = Load().FirstOrDefault(x => x.Id == p.Id && x.RememberPassword);
            string key = LitePasswordStore.KeyId(p);
            if (old == null || LitePasswordStore.KeyId(old) != key)
                throw new ArgumentException("请输入密码，目标或安全设置变更后不沿用原密码");
            return LitePasswordStore.Read(key) ?? throw new IOException("未找到本机保存的密码，请重新输入");
        }

        internal void Save(LiteProfile item, bool remove = false, string? connectedPassword = null)
        {
            lock (gate)
            {
                Directory.CreateDirectory(root);
                var previous = Load();
                var list = previous.Where(x => x.Id != item.Id).ToList();
                string? newKey = null;
                if (!remove)
                {
                    item.Validate();
                    var copy = item.Clone();
                    copy.UpdatedUtc = DateTime.UtcNow.ToString("O");
                    if (copy.RememberPassword)
                    {
                        string key = LitePasswordStore.KeyId(copy);
                        if (!string.IsNullOrEmpty(connectedPassword)) newKey = key;
                        else copy.RememberPassword = previous.Any(x => x.Id == copy.Id && x.RememberPassword && LitePasswordStore.KeyId(x) == key);
                    }
                    list.Add(copy);
                }
                var kept = list.OrderByDescending(x => x.Favorite)
                    .ThenByDescending(x => x.UpdatedUtc, StringComparer.Ordinal).Take(64).ToArray();
                var keepKeys = new HashSet<string>(kept.Where(x => x.RememberPassword).Select(LitePasswordStore.KeyId));
                var oldKeys = previous.Where(x => x.RememberPassword).Select(LitePasswordStore.KeyId).ToArray();

                if (newKey != null && keepKeys.Contains(newKey))
                    LitePasswordStore.Write(newKey, connectedPassword!);
                foreach (string stale in oldKeys.Where(k => !keepKeys.Contains(k)))
                    LitePasswordStore.Remove(stale);

                string tmp = file + ".tmp";
                using (var fs = File.Create(tmp))
                {
                    var ser = new DataContractJsonSerializer(typeof(LiteProfile[]));
                    ser.WriteObject(fs, kept);
                }
                if (File.Exists(file)) File.Delete(file);
                File.Move(tmp, file);
            }
        }

        internal void Forget(string id)
        {
            lock (gate)
            {
                var old = Load().FirstOrDefault(x => x.Id == id && x.RememberPassword);
                if (old == null) return;
                old.RememberPassword = false;
                Save(old);
            }
        }
    }
}
