using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.WebSockets;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    [DataContract]
    internal sealed class RemoteAccessProfile
    {
        [DataMember(Name="id",IsRequired=true)] public string Id {get;set;}="";
        [DataMember(Name="tokenSha256",IsRequired=true)] public string TokenHash {get;set;}="";
        [DataMember(Name="requireConsent",EmitDefaultValue=false)] public bool RequireConsent {get;set;}
        [DataMember(Name="expiresAt",IsRequired=true)] public long ExpiresAt {get;set;}
        [DataMember(Name="allow",IsRequired=true)] public string[] Allow {get;set;}=Array.Empty<string>();
    }

    /// <summary>本地管理员的委派列表。仅授权普通插件操作，不能通过控制会话编辑策略文件。</summary>
    [DataContract]
    internal sealed class RemoteAccessPolicy
    {
        [DataMember(Name="version",IsRequired=true)] public int Version {get;set;}
        [DataMember(Name="allowLegacy")] public bool AllowLegacy {get;set;}
        [DataMember(Name="profiles",IsRequired=true)] public RemoteAccessProfile[] Profiles {get;set;}=Array.Empty<RemoteAccessProfile>();
        internal static readonly string[] Scopes={"media","input","input.touch","clipboard","telemetry","display","settings","power","files.read","files.write","port.forward","apps","wake","media.turn","annotate","workstation.lock","audio.mute"};

#if !VD_SERVER
        private static string Hash(string token)
        {
            using var sha=SHA256.Create();
            return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(token))).Replace("-","").ToLowerInvariant();
        }
        private static bool Match(string stored,string actual)
        {
            if(stored.Length!=64||actual.Length!=64)return false;
            int diff=0;
            for(int i=0;i<64;i++)diff|=stored[i]^actual[i];
            return diff==0;
        }
        private static bool Safe(char ch)=>(ch>='a'&&ch<='z')||(ch>='A'&&ch<='Z')||(ch>='0'&&ch<='9')||ch=='-'||ch=='_';
        internal static RemoteAccessPolicy? Read(string directory)
        {
            string path=Path.Combine(directory,"remote-access.json");
            try{
                if((File.GetAttributes(path)&(FileAttributes.ReparsePoint|FileAttributes.Directory))!=0)
                    throw new InvalidDataException("invalid_access_file");
                using var stream=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read|FileShare.Delete);
                if(stream.Length<1||stream.Length>65536)throw new InvalidDataException("invalid_access_file");
                var config=(RemoteAccessPolicy?)new DataContractJsonSerializer(typeof(RemoteAccessPolicy)).ReadObject(stream);
                if(config==null||config.Version!=1||config.Profiles==null||config.Profiles.Length>64)
                    throw new InvalidDataException("invalid_access_policy");
                var ids=new HashSet<string>(StringComparer.Ordinal);
                var hashes=new HashSet<string>(StringComparer.Ordinal);
                foreach(var entry in config.Profiles){
                    if(entry==null||string.IsNullOrEmpty(entry.Id)||entry.Id.Length>48||!entry.Id.All(Safe)||!ids.Add(entry.Id)||
                        entry.TokenHash==null||entry.TokenHash.Length!=64||!entry.TokenHash.All(Uri.IsHexDigit)||
                        entry.TokenHash!=entry.TokenHash.ToLowerInvariant()||!hashes.Add(entry.TokenHash)||
                        entry.ExpiresAt<=0||entry.ExpiresAt>253402300799L||entry.Allow==null||entry.Allow.Length==0||
                        entry.Allow.Distinct().Count()!=entry.Allow.Length||entry.Allow.Except(Scopes).Any())
                        throw new InvalidDataException("invalid_access_profile");
                }
                return config;
            }catch(FileNotFoundException){return null;}
        }

        internal static RemoteAccess? Authenticate(string directory,RemoteRequest first,bool loopback,bool bearer,Func<string,bool> checkAccount,string? relayChallenge=null,bool requireRelayGrant=false)
        {
            if(first.Type!="session.authenticate")return null;
            // 专用隧道端口强制要求 Relay 短期插件凭证，绝不放行回环免认证、管理令牌或账号认证。
            if(requireRelayGrant)
                return first.Kind=="relay.grant"&&relayChallenge!=null?RelayPluginGrant.Authenticate(directory,first,relayChallenge):null;
            // Relay 短期插件凭证与旧回环/账号/管理令牌严格隔离：任何校验失败都不得回退到免认证路径。
            if(first.Kind=="relay.grant"||relayChallenge!=null)
                return RelayPluginGrant.Authenticate(directory,first,relayChallenge);
            string supplied=first.Token??"";
            // 独立管理令牌保留原有长度语义。保留字头仅对委派有效，不让失效凭证回退到回环例外。
            if(bearer)return RemoteAccess.Administrator;
            bool delegated=supplied.StartsWith("vda1.",StringComparison.Ordinal);
            RemoteAccessPolicy? policy;
            try{policy=Read(directory);}catch(Exception){return null;}
            if(delegated){
                if(first.Protocol!=2||policy==null||supplied.Length!=48||!supplied.Skip(5).All(Safe))return null;
                string digest=Hash(supplied);
                var profile=policy.Profiles.FirstOrDefault(item=>Match(item.TokenHash,digest));
                return profile!=null&&profile.ExpiresAt>DateTimeOffset.UtcNow.ToUnixTimeSeconds()?new RemoteAccess(profile):null;
            }
            if(policy!=null&&!policy.AllowLegacy)return null;
            bool account=!loopback&&!string.IsNullOrWhiteSpace(supplied)&&checkAccount(supplied);
            return loopback?RemoteAccess.Local:account?RemoteAccess.Account:null;
        }
#endif
    }

    /// <summary>每个会话固定自己的权限快照。媒体和输入是独立授权，原协议、改令牌均不接受委派。</summary>
    internal sealed class RemoteAccess
    {
        internal static readonly RemoteAccess Administrator=new RemoteAccess(true,false);
        internal static readonly RemoteAccess Local=new RemoteAccess(false,true);
        internal static readonly RemoteAccess Account=new RemoteAccess(false,false);
        internal readonly RemoteAccessProfile? Profile;
        internal readonly string? RelayControllerId;
        internal readonly bool DynamicRelayGrant;
        internal readonly bool Admin,LocalAccess;
        private RemoteAccess(bool admin,bool local){Admin=admin;LocalAccess=local;}
        internal RemoteAccess(RemoteAccessProfile profile){Profile=profile;}
        private RemoteAccess(RemoteAccessProfile profile,string relayControllerId,bool dynamicRelay){Profile=profile;RelayControllerId=relayControllerId;DynamicRelayGrant=dynamicRelay;}
        internal static RemoteAccess FromRelayGrant(string controllerId,string[] scopes,long expiresAt,bool requireConsent,bool dynamicRelay=false)
            => new RemoteAccess(new RemoteAccessProfile{Id="relay-"+controllerId.Substring(0,12),TokenHash=controllerId,Allow=scopes,ExpiresAt=expiresAt,RequireConsent=requireConsent},controllerId,dynamicRelay);
        internal bool Has(string scope)=>Profile==null||Profile.Allow.Contains(scope);
        internal bool Delegated(string scope)=>Profile!=null&&Has(scope);
        internal bool HasTablet=>Delegated("media")&&Delegated("input")&&Delegated("input.touch");
        internal bool HasAnnotations=>Delegated("media")&&Delegated("annotate");
        internal bool HasSecurity=>Assisted&&(Delegated("workstation.lock")||Delegated("audio.mute"));
        internal bool HasShortcuts=>Delegated("apps")||Delegated("wake");
        // 仅切换已打开的应用。委派用户必须同时获得画面、输入及应用权限，避免只读会话枚举窗口标题。
        internal bool HasWindowSwitch=>Has("media")&&Has("input")&&Has("apps");
#if !VD_SERVER
        // 自动隐藏属于当前 Windows 用户的外壳设置，只有窗口授权不足以改变它。
        internal bool HasTaskbarAutoHide=>HasWindowSwitch&&Has("settings");
#endif
        internal bool Assisted=>Profile?.RequireConsent==true;
        internal bool Expired=>Profile!=null&&Profile.ExpiresAt<=DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        internal bool Allows(RemoteRequest request)
        {
            if(Expired)return false;
            switch(request.Type){
                case "office.start":case "office.ack":case "office.sync":return Has("media");
                case "window.list":case "window.activate":case "window.release":
                case "window.resize":case "window.crop":return HasWindowSwitch;
                case "annotation.open":case "annotation.join":case "annotation.leave":
                case "annotation.stroke":case "annotation.clear":return HasAnnotations;
                case "security.status":return HasSecurity;
                case "security.lock":case "security.arm":case "security.disarm":return Assisted&&Delegated("workstation.lock");
                case "security.mute":case "security.restore":return Assisted&&Delegated("audio.mute");
                case "shortcut.list":return HasShortcuts;
                case "shortcut.launch":return Delegated("apps");
                case "shortcut.wake":return Delegated("wake");
                case "file.list":case "file.get":case "file.read":return Delegated("files.read");
                case "file.put":case "file.write":return Delegated("files.write");
                case "file.finish":case "file.cancel":case "file.pause":case "file.resume":return Delegated("files.read")||Delegated("files.write");
                case "session.ping": case "input.release":return true;
                case "input.touch":return HasTablet;
                case "input.pen":return Has("input");
                case "input.send":return Has("input");
                case "clipboard.get":case "clipboard.set":case "clipboard.subscribe":
                case "clipboard.image.get":case "clipboard.image.binary":return Has("clipboard");
                case "clipboard.files.get":case "clipboard.file.read":return Has("clipboard")&&Has("files.read");
                case "clipboard.file.put":case "clipboard.file.write":case "clipboard.file.finish":case "clipboard.files.commit":return Has("clipboard")&&Has("files.write");
                case "rtc.turn":return Delegated("media.turn")&&Delegated("media");
                case "video.start":case "video.stop":case "audio.start":case "audio.stop":case "desktop.snapshot":
                case "rtc.offer":case "rtc.ice":case "rtc.stop":case "rtc.feedback":case "native.encoder.status":
                    return Has("media");
                case "rtc.original.offer":case "rtc.original.ice":case "rtc.original.stop":return Profile==null;
                case "telemetry.start":return Has("telemetry");
                case "monitor.session.status":case "monitor.session.add":case "monitor.session.mode":case "monitor.session.end":
                    return Delegated("display");
                case "monitor.status":case "monitor.ensure":case "monitor.add":case "monitor.remove":case "monitor.mode":
                case "display.resolution.status":case "display.resolution.match":case "display.resolution.restore":
                    return Has("display");
                case "power.sleep":return Has("power");
                case "config.set":
                    switch(request.Scope){
                        case "access.shortcuts":return HasShortcuts;
                        case "host.auth":return Admin||LocalAccess;
                        case "input.pointerMode":return Has("input");
                        case "display.virtual":case "desktop.x11Display":case "desktop.monitor":return Has("display");
                        case null:case "":return Has("power");
                        default:return Has("settings");
                    }
                default:return Profile==null;
            }
        }

#if VD_SERVER
        // 独立宿主没有插件的策略文件。每次文件分块仍须复查本连接的 mTLS 授权与 watch 生命期。
        private Func<bool>? desktopCurrent;
        internal static RemoteAccess FromDesktop(string controllerId,string[] scopes,Func<bool> current,bool requireConsent=false)
        {
            if(controllerId.Length!=64||!controllerId.All(Uri.IsHexDigit))throw new InvalidDataException("invalid_controller");
            RemoteAccess access=FromRelayGrant(controllerId,scopes,long.MaxValue,requireConsent);
            access.Profile!.Id="vd-"+controllerId.Substring(0,40).ToLowerInvariant();
            access.desktopCurrent=current;
            return access;
        }
#endif
        internal bool Current(string directory)
        {
#if VD_SERVER
            return desktopCurrent!=null&&desktopCurrent();
#else
            if(Admin)return true;
            if(RelayControllerId!=null)
                return !Expired&&Profile!=null&&RelayPluginGrant.StillAllowed(directory,RelayControllerId,Profile.Allow,Profile.RequireConsent,DynamicRelayGrant);
            var policy=RemoteAccessPolicy.Read(directory);
            if(Profile==null)return policy==null||policy.AllowLegacy;
            var stored=policy?.Profiles.SingleOrDefault(p=>p.Id==Profile.Id);
            return !Expired&&stored!=null&&stored.TokenHash==Profile.TokenHash&&stored.ExpiresAt==Profile.ExpiresAt&&
                stored.RequireConsent==Profile.RequireConsent&&stored.Allow.SequenceEqual(Profile.Allow);
#endif
        }

        internal async Task WatchAsync(string directory,WebSocket socket,CancellationTokenSource lifetime)
        {
            if(Admin)return;
            try{
                while(!lifetime.IsCancellationRequested){
                    await Task.Delay(1000,lifetime.Token).ConfigureAwait(false);
                    if(!Current(directory))break;
                }
            }catch(OperationCanceledException)when(lifetime.IsCancellationRequested){return;}
            catch(Exception){ /* 目录不可读或文件写入不完整时终止授权，不保留旧权限。 */ }
            if(!lifetime.IsCancellationRequested){
                lifetime.Cancel();
                try{socket.Abort();}catch(ObjectDisposedException){}
            }
        }
    }
}
