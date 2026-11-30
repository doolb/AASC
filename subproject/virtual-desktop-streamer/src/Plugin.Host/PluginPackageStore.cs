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
using Aasc.Streamer.Plugin.Sdk;

namespace Aasc.Streamer.Plugin.Host
{
    [DataContract]
    public sealed class PackageFile
    {
        [DataMember(Name="path")] public string Path { get; set; } = "";
        [DataMember(Name="bytes")] public long Bytes { get; set; }
        [DataMember(Name="sha256")] public string Sha256 { get; set; } = "";
    }
    [DataContract]
    public sealed class PackageManifest
    {
        [DataMember(Name="format")] public int Format { get; set; }
        [DataMember(Name="id")] public string Id { get; set; } = "";
        [DataMember(Name="version")] public string Version { get; set; } = "";
        [DataMember(Name="entryAssembly")] public string EntryAssembly { get; set; } = "";
        [DataMember(Name="files")] public PackageFile[] Files { get; set; } = new PackageFile[0];
    }
    [DataContract]
    public sealed class ActivePackage
    {
        [DataMember(Name="version")] public string Version { get; set; } = "";
        // 空串表示首次迁移前的单 DLL；null 表示没有可回滚版本。
        [DataMember(Name="previousVersion")] public string? PreviousVersion { get; set; }
    }

    /// <summary>版本内容只写一次，数据目录不参与解压；验证全部通过后才允许生命周期切换。</summary>
    public sealed class PluginPackageStore
    {
        public const long MaxArchiveBytes=512L*1024*1024;
        public const long MaxExpandedBytes=1024L*1024*1024;
        private readonly string plugins;
        public PluginPackageStore(string plugins) { this.plugins=plugins; }
        public static void ValidateVersion(string version)
        {
            if(version==null||!Regex.IsMatch(version,@"\A[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}\z")||version.EndsWith(".",StringComparison.Ordinal))
                throw new ArgumentException("无效插件版本");
            ValidatePath(version);
        }
        public static void ValidatePath(string path)
        {
            if(string.IsNullOrEmpty(path)||path.Length>180||!Regex.IsMatch(path,@"\A[A-Za-z0-9_+./-]+\z"))throw new ArgumentException("无效包内路径");
            foreach(string part in path.Split('/'))
                if(part.Length==0||part=="."||part==".."||part.EndsWith(".",StringComparison.Ordinal)||Regex.IsMatch(part,@"\A(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)",RegexOptions.IgnoreCase))
                    throw new ArgumentException("包内路径含保留名称或越界");
        }
        private string Root(string id) { Storage.ValidateId(id);string path=Path.Combine(plugins,id);Storage.RejectLinks(path);return path; }
        public string PointerPath(string id) => Path.Combine(Root(id),"current.json");
        public ActivePackage? Current(string id)
        {
            string path=PointerPath(id);
            if(!File.Exists(path))return null;
            ActivePackage active=Storage.Read<ActivePackage>(path);ValidateVersion(active.Version);
            if(!string.IsNullOrEmpty(active.PreviousVersion))ValidateVersion(active.PreviousVersion!);
            return active;
        }
        public string DirectoryFor(string id,string version)
        {
            ValidateVersion(version);string path=Path.Combine(Root(id),"versions",version);Storage.RejectLinks(path);return path;
        }
        public PackageManifest Read(string id,string version)
        {
            PackageManifest manifest=Storage.Read<PackageManifest>(Path.Combine(DirectoryFor(id,version),"plugin-package.json"));
            ValidateManifest(manifest,id);
            if(manifest.Version!=version)throw new InvalidDataException("版本目录与清单不一致");
            return manifest;
        }
        public string Entry(string id,string version) => Path.Combine(DirectoryFor(id,version),Read(id,version).EntryAssembly.Replace('/',Path.DirectorySeparatorChar));
        public static string HashFile(string path)
        {
            Storage.RejectLinks(path);
            using(FileStream stream=File.OpenRead(path))using(SHA256 sha=SHA256.Create())
                return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-","").ToLowerInvariant();
        }
        private static void ValidateManifest(PackageManifest manifest,string id)
        {
            if(manifest.Format!=1||manifest.Id!=id||manifest.Files==null||manifest.Files.Length==0||manifest.Files.Length>4096)throw new ArgumentException("插件清单无效");
            ValidateVersion(manifest.Version);ValidatePath(manifest.EntryAssembly);
            if(!manifest.EntryAssembly.EndsWith(".dll",StringComparison.OrdinalIgnoreCase))throw new ArgumentException("插件入口必须为 DLL");
            HashSet<string> paths=new HashSet<string>(StringComparer.OrdinalIgnoreCase);long total=0;
            foreach(PackageFile file in manifest.Files)
            {
                if(file==null)throw new ArgumentException("插件文件为空");
                ValidatePath(file.Path);
                if(!paths.Add(file.Path)||file.Path.Equals("plugin-package.json",StringComparison.OrdinalIgnoreCase)||file.Bytes<0||file.Bytes>MaxExpandedBytes||!Regex.IsMatch(file.Sha256??"",@"\A[0-9a-f]{64}\z"))throw new ArgumentException("文件清单冲突");
                string name=Path.GetFileName(file.Path);
                if(name.Equals("Aasc.Streamer.Plugin.Host.dll",StringComparison.OrdinalIgnoreCase)||name.Equals("Aasc.Streamer.Plugin.Sdk.dll",StringComparison.OrdinalIgnoreCase))throw new ArgumentException("包不能替换 Host/SDK");
                total=checked(total+file.Bytes);if(total>MaxExpandedBytes)throw new ArgumentException("插件展开体积超限");
            }
            if(!paths.Contains(manifest.EntryAssembly))throw new ArgumentException("清单缺少入口");
            foreach(string path in paths)
            {
                string parent=path;
                while(parent.Contains("/")){parent=parent.Substring(0,parent.LastIndexOf('/'));if(paths.Contains(parent))throw new ArgumentException("文件与目录冲突");}
            }
        }
        public void Verify(string id,string version)
        {
            PackageManifest manifest=Read(id,version);string directory=DirectoryFor(id,version);
            foreach(PackageFile file in manifest.Files)
            {
                string path=Path.Combine(directory,file.Path.Replace('/',Path.DirectorySeparatorChar));Storage.RejectLinks(path);
                if(new FileInfo(path).Length!=file.Bytes||HashFile(path)!=file.Sha256)throw new InvalidDataException("插件版本文件已改变");
            }
        }
        public PackageManifest Install(string id,string archivePath,string expectedHash)
        {
            Storage.ValidateId(id);Storage.RejectLinks(archivePath);
            if(new FileInfo(archivePath).Length>MaxArchiveBytes||HashFile(archivePath)!=expectedHash)throw new ArgumentException("插件包摘要或体积无效");
            Dictionary<string,uint> attributes=ReadZipAttributes(archivePath);
            using(FileStream source=File.OpenRead(archivePath))using(ZipArchive zip=new ZipArchive(source,ZipArchiveMode.Read))
            {
                if(zip.Entries.Count<2||zip.Entries.Count>4097)throw new ArgumentException("插件包文件数量无效");
                Dictionary<string,ZipArchiveEntry> entries=new Dictionary<string,ZipArchiveEntry>(StringComparer.OrdinalIgnoreCase);
                foreach(ZipArchiveEntry entry in zip.Entries)
                {
                    ValidatePath(entry.FullName);
                    uint external=attributes[entry.FullName];
                    uint kind=(external>>16)&0xf000;
                    if((kind!=0&&kind!=0x8000)||(external&0x410)!=0||entries.ContainsKey(entry.FullName))throw new ArgumentException("插件包包含链接、目录或重复文件");
                    entries.Add(entry.FullName,entry);
                }
                if(!entries.TryGetValue("plugin-package.json",out ZipArchiveEntry? descriptor)||descriptor.Length>1024*1024)throw new ArgumentException("插件包缺少清单");
                PackageManifest manifest;
                using(Stream input=descriptor.Open())manifest=(PackageManifest)new DataContractJsonSerializer(typeof(PackageManifest)).ReadObject(input)!;
                if(manifest==null)throw new ArgumentException("插件清单为空");ValidateManifest(manifest,id);
                if(entries.Count!=manifest.Files.Length+1)throw new ArgumentException("插件包含未声明文件");
                foreach(PackageFile file in manifest.Files)
                    if(!entries.TryGetValue(file.Path,out ZipArchiveEntry? entry)||entry.Length!=file.Bytes)throw new ArgumentException("插件包文件长度不匹配");
                string destination=DirectoryFor(id,manifest.Version);
                if(Directory.Exists(destination))
                {
                    PackageManifest existing=Read(id,manifest.Version);
                    if(Storage.Hash(Storage.Json(existing))!=Storage.Hash(Storage.Json(manifest)))throw new InvalidOperationException("同版本内容不可覆盖");
                    Verify(id,manifest.Version);return manifest;
                }
                // 暂存 ZIP 可位于另一磁盘；展开前检查目标卷，失败不停止正在运行的版本。
                string volume=Path.GetPathRoot(Path.GetFullPath(destination))!;
                if(new DriveInfo(volume).AvailableFreeSpace<manifest.Files.Sum(file=>file.Bytes)+64L*1024*1024)throw new IOException("插件目标卷空间不足");
                string staging=Path.Combine(Root(id),".staging-"+Guid.NewGuid().ToString("N"));Directory.CreateDirectory(staging);
                try
                {
                    foreach(PackageFile file in manifest.Files)
                    {
                        string path=Path.Combine(staging,file.Path.Replace('/',Path.DirectorySeparatorChar));Storage.RejectLinks(path);Directory.CreateDirectory(Path.GetDirectoryName(path)!);
                        using(Stream input=entries[file.Path].Open())using(FileStream output=new FileStream(path,FileMode.CreateNew,FileAccess.Write))
                        {
                            byte[] buffer=new byte[65536];long total=0;int read;
                            while((read=input.Read(buffer,0,buffer.Length))>0){total+=read;if(total>file.Bytes)throw new ArgumentException("解压长度超出声明");output.Write(buffer,0,read);}
                            if(total!=file.Bytes)throw new ArgumentException("插件文件被截断");output.Flush(true);
                        }
                        if(HashFile(path)!=file.Sha256)throw new ArgumentException("插件文件摘要错误");
                    }
                    string entryPath=Path.Combine(staging,manifest.EntryAssembly.Replace('/',Path.DirectorySeparatorChar));AssemblyName name=AssemblyName.GetAssemblyName(entryPath);
                    if(name.Name==typeof(PluginManager).Assembly.GetName().Name||name.Name==typeof(IStreamerPlugin).Assembly.GetName().Name)throw new ArgumentException("插件入口冒用宿主程序集");
                    Storage.Save(Path.Combine(staging,"plugin-package.json"),Storage.Json(manifest));
                    Directory.CreateDirectory(Path.GetDirectoryName(destination)!);Directory.Move(staging,destination);
                    return manifest;
                }
                finally { if(Directory.Exists(staging))DeleteStaging(staging); }
            }
        }
        // Framework 4.7.1 未公开 ExternalAttributes，直接读取标准 ZIP 中央目录拒绝链接。
        // 包大小和文件数均低于 ZIP64 阈值，因此不接受多卷、ZIP64 或附加尾部数据。
        private static Dictionary<string,uint> ReadZipAttributes(string path)
        {
            using(FileStream stream=File.OpenRead(path))using(BinaryReader reader=new BinaryReader(stream))
            {
                int length=(int)Math.Min(stream.Length,65557);stream.Position=stream.Length-length;byte[] tail=reader.ReadBytes(length);
                int end=-1;
                for(int i=length-22;i>=0;i--)if(BitConverter.ToUInt32(tail,i)==0x06054b50&&i+22+BitConverter.ToUInt16(tail,i+20)==length){end=i;break;}
                if(end<0||BitConverter.ToUInt32(tail,end+4)!=0)throw new ArgumentException("不支持多卷或损坏的ZIP");
                int count=BitConverter.ToUInt16(tail,end+10);
                long size=BitConverter.ToUInt32(tail,end+12),offset=BitConverter.ToUInt32(tail,end+16);
                if(count<2||count>4097||count!=BitConverter.ToUInt16(tail,end+8)||offset+size!=stream.Length-length+end)throw new ArgumentException("无效ZIP中央目录");
                stream.Position=offset;Dictionary<string,uint> result=new Dictionary<string,uint>(StringComparer.Ordinal);
                for(int i=0;i<count;i++)
                {
                    if(reader.ReadUInt32()!=0x02014b50)throw new ArgumentException("ZIP目录签名无效");
                    byte[] header=reader.ReadBytes(42);if(header.Length!=42)throw new ArgumentException("ZIP目录截断");
                    int nameLength=BitConverter.ToUInt16(header,24),extraLength=BitConverter.ToUInt16(header,26),commentLength=BitConverter.ToUInt16(header,28);
                    if((BitConverter.ToUInt16(header,4)&1)!=0||BitConverter.ToUInt16(header,30)!=0||nameLength>180)throw new ArgumentException("不接受加密或多卷ZIP");
                    byte[] name=reader.ReadBytes(nameLength);if(name.Length!=nameLength||name.Any(value=>value>127))throw new ArgumentException("ZIP文件名无效");
                    string key=System.Text.Encoding.ASCII.GetString(name);ValidatePath(key);
                    if(result.ContainsKey(key))throw new ArgumentException("ZIP文件重复");result.Add(key,BitConverter.ToUInt32(header,34));
                    stream.Position+=extraLength+commentLength;if(stream.Position>offset+size)throw new ArgumentException("ZIP目录越界");
                }
                if(stream.Position!=offset+size)throw new ArgumentException("ZIP目录长度不匹配");return result;
            }
        }
        private static void DeleteStaging(string directory)
        {
            Storage.RejectLinks(directory);
            foreach(string file in Directory.GetFiles(directory)){Storage.RejectLinks(file);File.Delete(file);}
            foreach(string child in Directory.GetDirectories(directory))DeleteStaging(child);
            Directory.Delete(directory);
        }
    }
}
