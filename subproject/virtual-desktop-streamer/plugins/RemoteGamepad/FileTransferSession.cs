using System;
using System.IO;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.Serialization;
using System.Security.Cryptography;
using System.Text;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    [DataContract]
    public sealed class RemoteFileEntry
    {
        [DataMember(Name="name")] public string Name {get;set;}="";
        [DataMember(Name="size")] public long Size {get;set;}
        [DataMember(Name="stamp")] public long Stamp {get;set;}
        [DataMember(Name="offset")] public long Offset {get;set;}
        [DataMember(Name="transfer",EmitDefaultValue=false)] public string? Transfer {get;set;}
        [DataMember(Name="sha256",EmitDefaultValue=false)] public string? Hash {get;set;}
    }

    /// <summary>插件会话串行接收请求。所有流均绑定本次委派和这条连接，不以客户端提供的路径或摘要定位文件。</summary>
    internal sealed class FileTransferSession : IDisposable
    {
        internal const int Chunk=64*1024;
        internal const long Limit=256L*1024*1024;
        private const long Quota=1024L*1024*1024,Reserve=16L*1024*1024;
        private readonly RemoteAccess access;
        private readonly string directory,root;
        private readonly Dictionary<string,Job> tasks=new Dictionary<string,Job>();
        // 跨会话原子预留未写部分，避免多个慢上传同时通过容量检查。锁内不等待网络。
        private static readonly object gate=new object();
        private static readonly HashSet<Job> reservations=new HashSet<Job>();
        internal bool Running=>tasks.Values.Any(job=>!job.Paused);
        internal static bool Conflicts(RemoteRequest r)=>r.Type is "video.start" or "office.start" or "rtc.offer" or "rtc.original.offer"
            or "monitor.session.add" or "monitor.session.mode" or "monitor.add" or "monitor.remove" or "monitor.ensure" or "monitor.mode" || r.Type=="config.set"&&r.Scope=="display.virtual";

        private sealed class Failure:Exception {internal Failure(string code):base(code){}}
        private sealed class Job
        {
            internal readonly RemoteFileEntry Entry;
            internal readonly FileStream Stream;
            internal readonly SHA256 Digest;
            internal readonly string Target;
            internal readonly string? Temporary;
            internal bool Paused;
            internal Job(RemoteFileEntry entry,string target,string? temporary)
            {
                Entry=entry;Target=target;Temporary=temporary;
                Digest=SHA256.Create();
                try{
                    Stream=temporary==null?new FileStream(target,FileMode.Open,FileAccess.Read,FileShare.Read):
                        new FileStream(temporary,FileMode.CreateNew,FileAccess.Write,FileShare.None);
                }catch{Digest.Dispose();throw;}
            }
        }
        internal FileTransferSession(string dataDirectory,RemoteAccess grant)
        {
            directory=Path.GetFullPath(dataDirectory);
            access=grant;
            var p=grant.Profile??throw new InvalidOperationException();
            // 隔离目录名禁止出现冒号等 Windows 非法路径字符，并兼容 Relay 短期授权的 64 位设备指纹前缀。
            string safeId=p.Id.Replace(':','-');
            string hashSource=p.TokenHash.Length>=16?p.TokenHash:(grant.RelayControllerId??"0000000000000000");
            root=Path.Combine(directory,"transfer","user-"+safeId+"-"+hashSource.Substring(0,16));
        }
        // 每次访问先从本地磁盘根逐层检查重解析点。目录只由受信任宿主管理，客户端没有创建子目录的接口。
        private static void Folder(string path,bool create)
        {
            if(path.StartsWith(@"\\",StringComparison.Ordinal)||path.StartsWith("//",StringComparison.Ordinal))throw new Failure("file_path");
            var parent=Directory.GetParent(path);
            if(parent!=null)Folder(parent.FullName,create);
            if(create&&!Directory.Exists(path))Directory.CreateDirectory(path);
            var attr=File.GetAttributes(path);
            if((attr&(FileAttributes.Directory|FileAttributes.ReparsePoint))!=FileAttributes.Directory)throw new Failure("file_path");
        }
        private static bool Regular(FileInfo file)=>(file.Attributes&(FileAttributes.ReparsePoint|FileAttributes.Directory|FileAttributes.Device))==0;
        internal static bool NameAllowed(string? name)
        {
            if(string.IsNullOrEmpty(name)||name!.Length>128||name.Trim()!=name||name[0]=='.'||name.EndsWith(".",StringComparison.Ordinal)||
               name.Any(c=>char.IsControl(c)||"<>:\"/\\|?*".Contains(c)||char.GetUnicodeCategory(c)==System.Globalization.UnicodeCategory.Format))return false;
            try{if(!name.IsNormalized()||new UTF8Encoding(false,true).GetByteCount(name)>220)return false;}
            catch(ArgumentException){return false;}
            string stem=name.Split('.')[0].TrimEnd().ToUpperInvariant();
            if(stem is "CON" or "PRN" or "AUX" or "NUL" or "CLOCK$" or "CONIN$" or "CONOUT$")return false;
            return !(stem.Length==4&&(stem.StartsWith("LPT",StringComparison.Ordinal)||stem.StartsWith("COM",StringComparison.Ordinal))&&"0123456789¹²³".Contains(stem[3]));
        }
        private string GetFolder(string kind)
        {
            string path=Path.Combine(root,kind);
            Folder(path,true);
            return path;
        }
        private static long Stamp(FileInfo file)=>new DateTimeOffset(file.LastWriteTimeUtc).ToUnixTimeMilliseconds();
        private static RemoteFileEntry Describe(FileInfo item)=>new RemoteFileEntry{Name=item.Name,Size=item.Length,Stamp=Stamp(item)};
        private RemoteFileEntry[] List()
        {
            return new DirectoryInfo(GetFolder("outbox")).EnumerateFiles().Take(512)
                .Where(f=>Regular(f)&&NameAllowed(f.Name)&&f.Length<=Limit)
                .Take(128).Select(Describe).OrderBy(f=>f.Name,StringComparer.Ordinal).ToArray();
        }
        private void Space(string inbox,string staging,long requested)
        {
            long used=0;
            int count=0;
            foreach(string folder in new[]{inbox,staging}){
                foreach(var file in new DirectoryInfo(folder).EnumerateFileSystemInfos()){
                    if(++count>=1024||!(file is FileInfo item)||!Regular(item))throw new Failure("file_quota");
                    if(reservations.Any(job=>job.Temporary==item.FullName))continue;
                    if(item.Length>Quota-used)throw new Failure("file_quota");
                    used+=item.Length;
                }
            }
            long required=requested;
            foreach(var other in reservations.Where(x=>x.Temporary!=null)){
                if(Path.GetDirectoryName(other.Temporary!)==staging)used+=other.Entry.Size;
                // 其他凭证在同一文件系统也计入安全余量，宁可保守拒绝，也不挤占宿主的保留空间。
                required+=other.Entry.Size;
            }
            if(used+requested>Quota)throw new Failure("file_quota");
            if(!HasSpace(new DriveInfo(Path.GetPathRoot(root)!).AvailableFreeSpace,required))throw new Failure("file_space");
        }

        internal static bool HasSpace(long available,long required)=>required>=0&&available>=Reserve&&available-Reserve>=required;
        private RemoteFileEntry Start(RemoteRequest r,bool busy)
        {
            if(busy)throw new Failure("media_busy");
            if(Running)throw new Failure("transfer_busy");
            if(!NameAllowed(r.FileName))throw new Failure("file_name");
            if(!r.FileSize.HasValue||r.FileSize<0||r.FileSize>Limit)throw new Failure("file_size");
            string name=r.FileName!,id=Guid.NewGuid().ToString("N");
            lock(gate){
                if(tasks.Count>=8||reservations.Count>=32)throw new Failure("file_slots");
                Job job;
                if(r.Type=="file.put"){
                    string inbox=GetFolder("inbox"),staging=GetFolder("staging");
                    string target=Path.Combine(inbox,name);
                    if(File.Exists(target)||Directory.Exists(target)||reservations.Any(j=>string.Equals(j.Target,target,StringComparison.OrdinalIgnoreCase)))
                        throw new Failure("file_exists");
                    Space(inbox,staging,r.FileSize.Value);
                    job=new Job(new RemoteFileEntry{Name=name,Size=r.FileSize.Value},target,Path.Combine(staging,id+".part"));
                }else{
                    var source=new FileInfo(Path.Combine(GetFolder("outbox"),name));
                    if(!source.Exists||!Regular(source))throw new Failure("file_missing");
                    if(Stamp(source)!=r.FileStamp||source.Length!=r.FileSize)throw new Failure("file_changed");
                    job=new Job(Describe(source),source.FullName,null);
                }
                job.Entry.Transfer=id;
                tasks.Add(id,job);
                reservations.Add(job);
                return job.Entry;
            }
        }

        private void End(Job job)
        {
            tasks.Remove(job.Entry.Transfer!);
            lock(gate){
                try{job.Stream.Dispose();}catch(IOException){}
                job.Digest.Dispose();
                reservations.Remove(job);
                if(job.Temporary!=null){
                    try{
                        Folder(Path.GetDirectoryName(job.Temporary)!,false);
                        var item=new FileInfo(job.Temporary);
                        if(item.Exists&&Regular(item))item.Delete();
                    }catch(Exception){ /* 目录被本地更改时拒绝跨目录清理，残留仍计入配额。 */ }
                }
            }
        }
        public void Dispose(){foreach(var job in tasks.Values.ToArray())End(job);}

        private void ConfirmGrant()
        {
            if(!access.Current(directory))throw new Failure("access_denied");
        }

        private void Process(Job job,RemoteRequest r,bool busy,RemoteReply reply)
        {
            var f=job.Entry;
            reply.File=f;
            if(r.Type=="file.cancel"){End(job);return;}
            if(r.FileOffset!=f.Offset)throw new Failure("file_offset");
            if(r.Type=="file.pause"){job.Paused=true;return;}
            if(r.Type=="file.resume"){
                if(busy)throw new Failure("media_busy");
                if(job.Paused&&Running)throw new Failure("transfer_busy");
                job.Paused=false;return;
            }
            if(job.Paused)throw new Failure("file_paused");
            bool upload=job.Temporary!=null;
            if(r.Type=="file.finish"){
                try{
                    if(f.Offset!=f.Size)throw new Failure("file_incomplete");
                    job.Digest.TransformFinalBlock(Array.Empty<byte>(),0,0);
                    f.Hash=BitConverter.ToString(job.Digest.Hash!).Replace("-","").ToLowerInvariant();
                    if(f.Hash!=r.FileHash)throw new Failure("file_hash");
                    if(upload){
                        lock(gate){
                            job.Stream.Flush(true);
                            job.Stream.Dispose();
                            Folder(Path.GetDirectoryName(job.Temporary!)!,false);
                            Folder(Path.GetDirectoryName(job.Target)!,false);
                            var item=new FileInfo(job.Temporary!);
                            if(!Regular(item)||item.Length!=f.Size)throw new Failure("file_changed");
                            ConfirmGrant();
                            // File.Move 在目标存在时失败。即使检查后本地新增同名文件也不会覆盖。
                            File.Move(job.Temporary!,job.Target);
                        }
                    }
                }finally{End(job);}
                return;
            }
            if(r.Type!=(upload?"file.write":"file.read"))throw new Failure("file_direction");
            int available=(int)Math.Min(Chunk,f.Size-f.Offset);
            if(available<=0)throw new Failure("file_complete");
            byte[] bytes;
            int count;
            if(upload){
                if(string.IsNullOrEmpty(r.Data)||r.Data!.Length>4*((Chunk+2)/3))throw new Failure("file_chunk");
                try{bytes=Convert.FromBase64String(r.Data);}catch(FormatException){throw new Failure("file_chunk");}
                count=bytes.Length;
                if(count==0||count>available)throw new Failure("file_chunk");
                job.Stream.Write(bytes,0,count);
            }else{
                bytes=new byte[available];
                count=job.Stream.Read(bytes,0,available);
                if(count==0)throw new Failure("file_changed");
                reply.Data=Convert.ToBase64String(bytes,0,count);
            }
            job.Digest.TransformBlock(bytes,0,count,null,0);
            f.Offset+=count;
        }
        internal RemoteReply Execute(RemoteRequest r,bool busy)
        {
            var reply=new RemoteReply{Type="file.result",Id=r.Id};
            Job? job=null;
            try{
                if(string.IsNullOrEmpty(r.Id)||r.Id!.Length>80||!r.Id.StartsWith("file-",StringComparison.Ordinal)||
                    !r.Id.All(c=>c=='-'||char.IsLetterOrDigit(c)))throw new Failure("file_id");
                if(!access.Allows(r))throw new Failure("access_denied");
                ConfirmGrant();
                switch(r.Type){
                    case "file.list":reply.FileEntries=List();break;
                    case "file.get":case "file.put":reply.File=Start(r,busy);break;
                    default:
                        if(!tasks.TryGetValue(r.Transfer??"",out job))throw new Failure("file_missing");
                        Process(job,r,busy,reply);break;
                }
                return reply;
            }catch(Failure error){
                if(error.Message=="file_changed"&&job!=null&&tasks.ContainsKey(job.Entry.Transfer!))End(job);
                return new RemoteReply{Type="file.error",Id=r.Id,Error=error.Message};
            }catch(Exception ex){
                if(job!=null&&tasks.ContainsKey(job.Entry.Transfer!))End(job);
                return new RemoteReply{Type="file.error",Id=r.Id,Error=ex is UnauthorizedAccessException?"file_permission":"file_storage"};
            }
        }
    }
}
