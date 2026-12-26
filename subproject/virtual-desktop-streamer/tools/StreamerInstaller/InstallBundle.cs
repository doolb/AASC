using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Security.Cryptography;
using System.Text.RegularExpressions;

namespace Aasc.Streamer.Installer
{
    /// <summary>资源整体和每个文件分别校验。相同的运行库在包中仅储存一份，按清单还原到各组件。</summary>
    internal static class InstallBundle
    {
        internal const string OriginalName = "VirtualDesktop.Streamer.Setup.exe";
        internal const string OriginalSha256 = "1f979dd7eee4ca7112057e511d804eecc5e9ae6e51876e72ddec881de424d1c3";

        [DataContract]
        private sealed class Index
        {
            [DataMember(Name = "schema")] public int Schema { get; set; }
            [DataMember(Name = "version")] public string Version { get; set; } = "";
            [DataMember(Name = "files")] public Entry[] Files { get; set; } = Array.Empty<Entry>();
        }

        [DataContract]
        private sealed class Entry
        {
            [DataMember(Name = "path")] public string Path { get; set; } = "";
            [DataMember(Name = "sha256")] public string Hash { get; set; } = "";
            [DataMember(Name = "bytes")] public long Size { get; set; }
        }

        internal static void Open(string? destination, Action<int> progress)
        {
            Assembly app = typeof(InstallBundle).Assembly;
            string? digest = app.GetCustomAttributes<AssemblyMetadataAttribute>()
                .SingleOrDefault(item => item.Key == "PayloadSha256")?.Value;
            using (Stream zip = app.GetManifestResourceStream("Aasc.Streamer.Setup.zip")
                ?? throw new InvalidDataException("安装资源缺失，请使用完整的安装 EXE。"))
                Read(zip, digest, destination, progress);
        }

        // 临时目录必须由提权进程独占创建。验证模式不接触磁盘，便于在交付前检查最终 EXE。
        internal static void Read(Stream zip, string? digest, string? destination, Action<int> progress)
        {
            using (SHA256 sha = SHA256.Create())
                if (Hex(sha.ComputeHash(zip)) != digest)
                    throw new InvalidDataException("安装包校验失败，请重新获取完整文件。");
            zip.Position = 0;
            using (ZipArchive archive = new ZipArchive(zip, ZipArchiveMode.Read, true))
            {
                ZipArchiveEntry? metadata = archive.GetEntry("installer.json");
                if (metadata == null || metadata.Length > 2 * 1024 * 1024)
                    throw new InvalidDataException("安装清单缺失或无效。");
                Index index;
                using (Stream input = metadata.Open())
                    index = (Index)new DataContractJsonSerializer(typeof(Index)).ReadObject(input)!;
                if (index.Schema != 1 || !Regex.IsMatch(index.Version, @"\A[0-9a-f]{12}\z") ||
                    index.Files.Length > 4096 || index.Files.Sum(f => f.Size) > 1024L * 1024 * 1024)
                    throw new InvalidDataException("安装清单版本或大小无效。");
                HashSet<string> paths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                HashSet<string> blobs = new HashSet<string>(StringComparer.Ordinal);
                foreach (Entry item in index.Files)
                {
                    if (!paths.Add(item.Path) || !Regex.IsMatch(item.Hash, @"\A[0-9a-f]{64}\z") ||
                        item.Size < 0 || !ValidPath(item.Path) || archive.GetEntry(item.Hash)?.Length != item.Size)
                        throw new InvalidDataException("安装清单含重复、无效或缺失的文件。");
                    blobs.Add(item.Hash);
                }
                if (archive.Entries.Count != blobs.Count + 1 ||
                    !index.Files.Any(f => f.Path == OriginalName && f.Hash == OriginalSha256) ||
                    !paths.Contains("install-windows.ps1") || !paths.Contains("patch-manifest.json"))
                    throw new InvalidDataException("安装资源与指定的 Streamer 版本不匹配。");

                long total = index.Files.Sum(f => f.Size);
                long done = 0;
                int previous = -1;
                foreach (Entry item in index.Files)
                {
                    string? path = destination == null ? null : Path.Combine(destination, item.Path.Replace('/', Path.DirectorySeparatorChar));
                    if (path != null) Directory.CreateDirectory(Path.GetDirectoryName(path)!);
                    using (Stream source = archive.GetEntry(item.Hash)!.Open())
                    using (Stream output = path == null ? Stream.Null : new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                    using (SHA256 sha = SHA256.Create())
                    using (CryptoStream checkedOutput = new CryptoStream(output, sha, CryptoStreamMode.Write))
                    {
                        source.CopyTo(checkedOutput, 128 * 1024);
                        checkedOutput.FlushFinalBlock();
                        if (Hex(sha.Hash!) != item.Hash) throw new InvalidDataException("安装文件损坏：" + item.Path);
                    }
                    int percent = (int)((done += item.Size) * 100 / total);
                    if (percent != previous) progress(previous = percent);
                }
                if (destination != null)
                    using (Stream source = metadata.Open())
                    using (Stream target = new FileStream(Path.Combine(destination, "installer.json"), FileMode.CreateNew, FileAccess.Write))
                        source.CopyTo(target);
            }
        }

        internal static bool ValidPath(string entry) =>
            entry.Length > 0 && entry.Length < 220 && entry.Split('/').All(segment =>
                Regex.IsMatch(segment, @"\A[A-Za-z0-9_+.-]+\z") && !segment.EndsWith(".") &&
                !Regex.IsMatch(segment, @"\A(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)", RegexOptions.IgnoreCase));

        internal static string Hex(byte[] bytes) => BitConverter.ToString(bytes).Replace("-", "").ToLowerInvariant();
    }
}
