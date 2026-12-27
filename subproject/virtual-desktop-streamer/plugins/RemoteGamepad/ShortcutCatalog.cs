using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Threading;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    [DataContract]
    internal sealed class ShortcutFile
    {
        [DataMember(Name="version",IsRequired=true)] public int Version {get;set;}
        [DataMember(Name="items",IsRequired=true)] public ShortcutTarget[] Items {get;set;}=Array.Empty<ShortcutTarget>();
    }
    [DataContract]
    internal sealed class ShortcutTarget
    {
        [DataMember(Name="id",IsRequired=true)] public string Id {get;set;}="";
        [DataMember(Name="title",IsRequired=true)] public string Title {get;set;}="";
        [DataMember(Name="kind",IsRequired=true)] public string Kind {get;set;}="";
        [DataMember(Name="profiles",IsRequired=true)] public string[] Profiles {get;set;}=Array.Empty<string>();
        [DataMember(Name="executable")] public string? Executable {get;set;}
        [DataMember(Name="sha256")] public string? Digest {get;set;}
        [DataMember(Name="mac")] public string? Mac {get;set;}
    }
    // 只能序列化这个投影，避免将管理员指定的路径、硬件地址或其他人的授予范围传到前端。
    [DataContract]
    internal sealed class ShortcutInfo
    {
        [DataMember(Name="id")] public string Id {get;set;}="";
        [DataMember(Name="title")] public string Title {get;set;}="";
        [DataMember(Name="kind")] public string Kind {get;set;}="";
        [DataMember(Name="available")] public bool Available {get;set;}
    }
    [DataContract]
    internal sealed class ShortcutState
    {
        [DataMember(Name="items")] public ShortcutInfo[] Items {get;set;}=Array.Empty<ShortcutInfo>();
        [DataMember(Name="selected")] public string[] Selected {get;set;}=Array.Empty<string>();
        [DataMember(Name="revision")] public string Revision {get;set;}="";
        [DataMember(Name="busy")] public bool Busy {get;set;}
    }
    internal sealed class ShortcutFailure:Exception
    {
        internal ShortcutFailure(string code):base(code){}
    }

    /// <summary>可用目标由宿主在程序外登记，远端请求只能引用授权列表里的 id，不能指定进程参数和网络地址。</summary>
    internal sealed class ShortcutCatalog
    {
        private readonly string directory;
        private readonly byte[] nonce=new byte[32];
        private readonly Dictionary<string,long> previous=new Dictionary<string,long>();
        private readonly Stopwatch timer=Stopwatch.StartNew();
        private readonly Action<ShortcutTarget>? simulate;
        private readonly object gate=new object();
        internal ShortcutCatalog(string path,Action<ShortcutTarget>? test=null)
        {
            directory=path;simulate=test;
            using var rng=RandomNumberGenerator.Create();rng.GetBytes(nonce);
        }
        private static T Decode<T>(byte[] bytes)
        {
            using var stream=new MemoryStream(bytes);
            return (T)new DataContractJsonSerializer(typeof(T)).ReadObject(stream)!;
        }
        private static bool Safe(string id)=>!string.IsNullOrEmpty(id)&&id.Length<=48&&
            id.All(c=>c is >= 'a' and <= 'z' or >= 'A' and <= 'Z' or >= '0' and <= '9' or '_' or '-');
        private static byte[] Read(string path)
        {
#if VD_SERVER
            using VirtualDesktop.Server.Config.PrivateDirectory parent=new(Path.GetDirectoryName(path)!);
            return parent.TryRead(Path.GetFileName(path))??Array.Empty<byte>();
#else
            try{
                if((File.GetAttributes(path)&(FileAttributes.ReparsePoint|FileAttributes.Directory))!=0)throw new ShortcutFailure("shortcut_config");
                using var stream=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read|FileShare.Delete);
                if(stream.Length<1||stream.Length>65536)throw new ShortcutFailure("shortcut_config");
                using var memory=new MemoryStream();
                stream.CopyTo(memory);return memory.ToArray();
            }catch(FileNotFoundException){return Array.Empty<byte>();}
#endif
        }
        private static bool Check(ShortcutTarget item)
        {
            if(item==null||!Safe(item.Id)||string.IsNullOrWhiteSpace(item.Title)||item.Title.Length>64||item.Title!=item.Title.Trim()||
               item.Title.Any(c=>char.IsControl(c)||char.GetUnicodeCategory(c)==System.Globalization.UnicodeCategory.Format)||
               item.Profiles==null||item.Profiles.Length==0||item.Profiles.Length>64||!item.Profiles.All(Safe))return false;
            if(item.Kind=="wake"){
                if(item.Executable!=null||item.Digest!=null||string.IsNullOrEmpty(item.Mac))return false;
                Packet(item.Mac!);return true;
            }
            return item.Kind=="app"&&item.Mac==null&&item.Digest?.Length==64&&item.Digest.All(Uri.IsHexDigit)&&
                !string.IsNullOrWhiteSpace(item.Executable)&&item.Executable!.Length<=240&&
#if VD_SERVER
                (OperatingSystem.IsLinux()?Path.IsPathFullyQualified(item.Executable):item.Executable.EndsWith(".exe",StringComparison.OrdinalIgnoreCase));
#else
                item.Executable.EndsWith(".exe",StringComparison.OrdinalIgnoreCase);
#endif
        }
        private static void Save(string path,string[] selected)
        {
#if VD_SERVER
            using VirtualDesktop.Server.Config.PrivateDirectory parent=new(Path.GetDirectoryName(path)!);
            parent.Write(Path.GetFileName(path),System.Text.Json.JsonSerializer.SerializeToUtf8Bytes(selected));
#else
            string temp=path+"."+Guid.NewGuid().ToString("N")+".tmp";
            try{
                using(var stream=new FileStream(temp,FileMode.CreateNew,FileAccess.Write,FileShare.None)){
                    new DataContractJsonSerializer(typeof(string[])).WriteObject(stream,selected);
                    stream.Flush(true);
                }
                if(File.Exists(path))File.Replace(temp,path,null);else File.Move(temp,path);
            }finally{if(File.Exists(temp))File.Delete(temp);}
#endif
        }
        private string Revision(byte[] source,string[] selected,string identity)
        {
            // 内存随机密钥隔离目录摘要，重启后必须刷新。本机 MAC 等低熵字段不会作为公开指纹返回。
            using var hmac=new HMACSHA256(nonce);
            byte[] data=source.Concat(Encoding.UTF8.GetBytes("\n"+identity+"\n"+string.Join(",",selected))).ToArray();
            return BitConverter.ToString(hmac.ComputeHash(data)).Replace("-","").ToLowerInvariant();
        }
        private static bool CanLaunch()
        {
#if VD_SERVER
            if(OperatingSystem.IsLinux())return VirtualDesktop.Server.Platform.LinuxDesktopActions.CanLaunch;
#endif
#if NETFRAMEWORK
            if(Environment.OSVersion.Platform!=PlatformID.Win32NT||!Environment.UserInteractive)return false;
#else
            if(!OperatingSystem.IsWindows()||!Environment.UserInteractive)return false;
#endif
            using var process=Process.GetCurrentProcess();
            using var identity=WindowsIdentity.GetCurrent();
            return process.SessionId>0&&!identity.IsSystem&&!new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator);
        }
        private static void RunApplication(ShortcutTarget item,Func<bool> current)
        {
            if(!CanLaunch())throw new ShortcutFailure("shortcut_platform");
#if VD_SERVER
            if(OperatingSystem.IsLinux()){VirtualDesktop.Server.Platform.LinuxDesktopActions.Launch(item,current);return;}
#endif
            string path=item.Executable!;
            if(path.Length<7||path[1]!=':'||path[2]!='\\'||!char.IsLetter(path[0])||path.IndexOf(':',2)>=0||
                Path.GetFullPath(path)!=path||new DriveInfo(path.Substring(0,3)).DriveType!=DriveType.Fixed)
                throw new ShortcutFailure("shortcut_path");
            for(var parent=Directory.GetParent(path);parent!=null;parent=parent.Parent)
                if((parent.Attributes&FileAttributes.ReparsePoint)!=0)throw new ShortcutFailure("shortcut_path");
            if((File.GetAttributes(path)&(FileAttributes.ReparsePoint|FileAttributes.Directory))!=0)throw new ShortcutFailure("shortcut_path");
            using var file=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read);
            if(file.Length<=0||file.Length>512L*1024*1024)throw new ShortcutFailure("shortcut_changed");
            using var sha=SHA256.Create();
            string hash=BitConverter.ToString(sha.ComputeHash(file)).Replace("-","");
            if(!hash.Equals(item.Digest,StringComparison.OrdinalIgnoreCase))throw new ShortcutFailure("shortcut_changed");
            if(!current())throw new ShortcutFailure("access_denied");
            using var launched=Process.Start(new ProcessStartInfo(path){UseShellExecute=false,WorkingDirectory=Path.GetDirectoryName(path)!});
            if(launched==null)throw new ShortcutFailure("shortcut_unavailable");
        }
        internal static byte[] Packet(string mac)
        {
            var parts=mac.Replace('-',':').Split(':');
            if(parts.Length!=6||parts.Any(x=>x.Length!=2||!x.All(Uri.IsHexDigit)))throw new ShortcutFailure("shortcut_config");
            var address=parts.Select(x=>Convert.ToByte(x,16)).ToArray();
            if((address[0]&1)!=0||address.All(b=>b==0))throw new ShortcutFailure("shortcut_config");
            var bytes=new byte[102];
            for(int i=0;i<6;i++)bytes[i]=255;
            for(int n=0;n<16;n++)Array.Copy(address,0,bytes,6+n*6,6);
            return bytes;
        }
        private static void Wake(ShortcutTarget item)
        {
            using var udp=new UdpClient(AddressFamily.InterNetwork){EnableBroadcast=true};
            byte[] bytes=Packet(item.Mac!);
            if(udp.Send(bytes,bytes.Length,new IPEndPoint(IPAddress.Broadcast,9))!=bytes.Length)
                throw new ShortcutFailure("shortcut_unavailable");
        }

        internal ShortcutState Execute(RemoteAccess access,RemoteRequest request,Func<bool> busy,CancellationToken token)
        {
            lock(gate){
                if(!access.HasShortcuts||!access.Allows(request)||!access.Current(directory))throw new ShortcutFailure("access_denied");
                var profile=access.Profile!;
                string policyPath=Path.Combine(directory,"remote-shortcuts.json");
                var bytes=Read(policyPath);
                var file=bytes.Length==0?new ShortcutFile{Version=1}:Decode<ShortcutFile>(bytes);
                if(file==null||file.Version!=1||file.Items==null||file.Items.Length>64||!file.Items.All(Check)||
                   file.Items.Select(x=>x.Id).Distinct(StringComparer.Ordinal).Count()!=file.Items.Length)throw new ShortcutFailure("shortcut_config");
                var visible=file.Items.Where(item=>item.Profiles.Contains(profile.Id)&&access.Delegated(item.Kind=="app"?"apps":"wake"))
                    .ToDictionary(item=>item.Id,StringComparer.Ordinal);
                string prefs=Path.Combine(directory,"quick-"+profile.Id+"-"+profile.TokenHash.Substring(0,16)+".json");
                var saved=Read(prefs);
                string[] selected=saved.Length==0?Array.Empty<string>():Decode<string[]>(saved);
                if(selected==null||selected.Length>16||!selected.All(Safe)||selected.Distinct().Count()!=selected.Length)
                    throw new ShortcutFailure("shortcut_config");
                selected=selected.Where(visible.ContainsKey).ToArray();
                bool IsCurrent()=>!token.IsCancellationRequested&&access.Current(directory)&&Read(policyPath).SequenceEqual(bytes);
                if(request.Type!="shortcut.list"&&request.Revision!=Revision(bytes,selected,profile.TokenHash))
                    throw new ShortcutFailure("shortcut_stale");
                switch(request.Type){
                    case "shortcut.list":break;
                    case "config.set":
                        if(request.Scope!="access.shortcuts"||string.IsNullOrEmpty(request.Data)||request.Data!.Length>2048)
                            throw new ShortcutFailure("shortcut_invalid");
                        string[] wanted=Decode<string[]>(Encoding.UTF8.GetBytes(request.Data));
                        if(wanted==null||wanted.Length>16||wanted.Distinct().Count()!=wanted.Length||
                            wanted.Any(id=>!Safe(id)||!visible.ContainsKey(id)))throw new ShortcutFailure("shortcut_invalid");
                        if(busy())throw new ShortcutFailure("shortcut_busy");
                        if(!IsCurrent())throw new ShortcutFailure("access_denied");
                        Save(prefs,wanted);selected=wanted;break;
                    case "shortcut.launch":case "shortcut.wake":
                        if(!visible.TryGetValue(request.Target??"",out var target)||!selected.Contains(target.Id)||
                            target.Kind!=(request.Type=="shortcut.launch"?"app":"wake"))throw new ShortcutFailure("access_denied");
                        if(target.Kind=="app"&&busy())throw new ShortcutFailure("shortcut_busy");
                        if(previous.TryGetValue(target.Id,out long last)&&timer.ElapsedMilliseconds-last<10000)throw new ShortcutFailure("shortcut_frequent");
                        if(!IsCurrent())throw new ShortcutFailure("access_denied");
                        previous[target.Id]=timer.ElapsedMilliseconds;
                        if(simulate!=null){simulate(target);break;}
                        if(target.Kind=="wake"){Wake(target);break;}
                        RunApplication(target,()=>IsCurrent()&&!busy());break;
                    default:throw new ShortcutFailure("access_denied");
                }
                bool launch=simulate!=null||CanLaunch();
                return new ShortcutState{
                    Revision=Revision(bytes,selected,profile.TokenHash),Selected=selected,Busy=busy(),
                    Items=visible.Values.Select(i=>new ShortcutInfo{Id=i.Id,Title=i.Title,Kind=i.Kind,Available=i.Kind=="wake"||launch}).ToArray()
                };
            }
        }
    }
}
