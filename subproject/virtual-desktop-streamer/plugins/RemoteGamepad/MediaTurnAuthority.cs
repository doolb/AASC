using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Security.Cryptography;
using System.Text;
using VirtualDesktopClient.Shared;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    /// <summary>签发短期 REST 凭据。密钥只在插件内读入，不接受客户端指定的服务、密钥、用户名或有效期。</summary>
    internal sealed class MediaTurnAuthority
    {
        [DataContract]
        internal sealed class Config
        {
            [DataMember(Name="version",IsRequired=true)] public int Version {get;set;}
            [DataMember(Name="server",IsRequired=true)] public string Server {get;set;}="";
            [DataMember(Name="secret",IsRequired=true)] public string Secret {get;set;}="";
            [DataMember(Name="lifetime",IsRequired=true)] public int Lifetime {get;set;}
            [DataMember(Name="tcp")] public bool Tcp {get;set;}
        }
        private readonly string path,directory;
        private readonly object gate=new object();
        private readonly Dictionary<string,long> limits=new Dictionary<string,long>();
        private readonly Func<long> clock;
        internal MediaTurnAuthority(string directory,Func<long>? elapsed=null)
        {
            this.directory=directory;
            path=Path.Combine(directory,"media-turn.json");
            var timer=Stopwatch.StartNew();
            clock=elapsed??(()=>timer.ElapsedMilliseconds);
        }
        private Config? Read()
        {
            try{
                if((File.GetAttributes(path)&(FileAttributes.ReparsePoint|FileAttributes.Directory))!=0)return null;
                using var stream=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read|FileShare.Delete);
                if(stream.Length<1||stream.Length>4096)return null;
                var config=(Config)new DataContractJsonSerializer(typeof(Config)).ReadObject(stream)!;
                if(config==null||config.Version!=1||!MediaRelayInfo.Server(config.Server)||config.Lifetime<300||config.Lifetime>86400||
                    string.IsNullOrEmpty(config.Secret)||config.Secret.Length<32||config.Secret.Length>256||config.Secret.Any(c=>c<33||c>126))return null;
                return config;
            }catch(Exception){return null;}
        }
        private bool Admit(string user,string mode)
        {
            lock(gate){
                long current=clock();
                foreach(string old in limits.Where(item=>current-item.Value>=10000).Select(item=>item.Key).ToArray())limits.Remove(old);
                string key=user+"-"+mode;
                if(limits.Count>=64||limits.ContainsKey(key))return false;
                limits[key]=current;return true;
            }
        }
        internal Lease? Open(RemoteAccess access)
        {
            if(!access.Delegated("media.turn")||!access.Delegated("media"))return null;
            Config? cfg=Read();
            return cfg==null?null:new Lease(this,access,cfg);
        }
        internal sealed class Lease
        {
            private readonly MediaTurnAuthority source;
            private readonly RemoteAccess access;
            private readonly Config config;
            private MediaRelayInfo? reserved;
            private long issued;
            internal bool Tcp=>config.Tcp;
            internal Lease(MediaTurnAuthority source,RemoteAccess access,Config config)
            {this.source=source;this.access=access;this.config=config;}
            private bool Valid()
            {
                try{
                    var current=source.Read();
                    return current!=null&&current.Secret==config.Secret&&current.Server==config.Server&&current.Tcp==config.Tcp&&
                        current.Lifetime==config.Lifetime&&access.Current(source.directory);
                }catch(Exception){return false;}
            }
            private MediaRelayInfo Issue(string mode,string ticket,long expires)
            {
                string name=expires.ToString(System.Globalization.CultureInfo.InvariantCulture)+":"+Guid.NewGuid().ToString("N");
                using var hmac=new HMACSHA1(Encoding.ASCII.GetBytes(config.Secret));
                return new MediaRelayInfo{
                    urls=config.Server+"?transport="+mode,username=name,ticket=ticket,expiresAt=expires,
                    credential=Convert.ToBase64String(hmac.ComputeHash(Encoding.ASCII.GetBytes(name)))
                };
            }
            internal string? Reserve(RemoteRequest request,out MediaRelayInfo? client)
            {
                client=null;
                if(request.Type!="rtc.turn"||request.Kind is not ("udp" or "tcp")||request.Kind=="tcp"&&!Tcp||
                    string.IsNullOrEmpty(request.Id)||!request.Id!.StartsWith("relay-",StringComparison.Ordinal)||request.Id.Length>80)return "turn_invalid";
                if(!Valid())return "access_denied";
                long expires=Math.Min(DateTimeOffset.UtcNow.ToUnixTimeSeconds()+config.Lifetime,access.Profile!.ExpiresAt);
                if(expires-DateTimeOffset.UtcNow.ToUnixTimeSeconds()<30)return "turn_expiring";
                if(!source.Admit(access.Profile.TokenHash,request.Kind!))return "turn_frequent";
                string ticket=Guid.NewGuid().ToString("N");
                reserved=Issue(request.Kind!,ticket,expires);
                client=Issue(request.Kind!,ticket,expires);issued=source.clock();
                return null;
            }
            internal MediaRelayInfo? Consume(string ticket)
            {
                var result=reserved;
                if(result==null||result.ticket!=ticket)return null;
                reserved=null;
                return source.clock()-issued<25000&&Valid()&&result.expiresAt>DateTimeOffset.UtcNow.ToUnixTimeSeconds()?result:null;
            }
        }
    }
    public sealed partial class RemoteGamepadPlugin
    {
        private MediaTurnAuthority? mediaTurn;
        private static RemoteReply RelayReservation(MediaTurnAuthority.Lease? lease,RemoteRequest request)
        {
            MediaRelayInfo? info=null;
            var error=lease==null?"turn_unavailable":lease.Reserve(request,out info);
            return new RemoteReply{Type=error==null?"rtc.turn.ready":"operation.error",Id=request.Id,
                Data=info==null?null:Json(info),Error=error};
        }
    }
}
