using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Threading;
using System.Threading.Tasks;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    [DataContract]
    internal sealed class OriginalReverseConfig
    {
        [DataMember(Name="allowTurn")] public bool AllowTurn {get;set;}
        [DataMember(Name="enabled")] public bool Enabled {get;set;}
        [DataMember(Name="relayUrl")] public string? RelayUrl {get;set;}
        [DataMember(Name="relayFingerprint")] public string? RelayFingerprint {get;set;}
        [DataMember(Name="certificatePath")] public string? CertificatePath {get;set;}
        [DataMember(Name="certificatePasswordFile")] public string? CertificatePasswordFile {get;set;}
        [DataMember(Name="gatewayName")] public string? GatewayName {get;set;}
        [DataMember(Name="gatewayFingerprint")] public string? GatewayFingerprint {get;set;}
        [DataMember(Name="stunServer")] public string? StunServer {get;set;}
    }

    /// <summary>按本机配置管理反向信令代理，代理只能连接已配置的原协议网关。</summary>
    internal sealed class OriginalReverseService : IDisposable
    {
        private readonly WorkerProcess process;
        private int disposed,connected;
        internal string? TurnConfigPath { get; }
        /// <summary>由管理员反向 Relay 配置显式指定或从 relayUrl 派生的公网 STUN 地址，供跨网 NAT 打洞使用。</summary>
        internal string StunServer { get; }
        private OriginalReverseService(WorkerProcess process,string? turnConfig,string stunServer){this.process=process;TurnConfigPath=turnConfig;StunServer=stunServer;}
        internal bool Running {get{try{return !process.HasExited;}catch(InvalidOperationException){return false;}}}
        internal bool Connected=>Running && Volatile.Read(ref connected)!=0;

        internal static OriginalReverseService? Start(string directory,string executable,OriginalGatewayService? gateway)
        {
            string path=Path.Combine(directory,"original-relay.json");if(!File.Exists(path))return null;
            using var file=File.OpenRead(path);if(file.Length<1 || file.Length>32768)throw new InvalidDataException("invalid_reverse_config");
            var config=(OriginalReverseConfig?)new DataContractJsonSerializer(typeof(OriginalReverseConfig)).ReadObject(file)??throw new InvalidDataException("invalid_reverse_config");
            if(!config.Enabled)return null;
            if(gateway==null || !gateway.Running || !Uri.TryCreate(config.RelayUrl,UriKind.Absolute,out var relay) || !IsValidRelayHostUrl(relay))throw new InvalidDataException("invalid_reverse_config");
            string pin=NormalizeRelayPin(config.RelayFingerprint,relay);
            string stunServer=ResolveStunServer(config.StunServer,relay);
            string cert=RequireFile(config.CertificatePath),password=RequireFile(config.CertificatePasswordFile);
            var values=new System.Collections.Generic.List<string>{"--original-relay",relay.ToString(),pin,cert,password,gateway.Address,gateway.Port.ToString(System.Globalization.CultureInfo.InvariantCulture)};
            string gwName=(config.GatewayName??"").Trim();
            string gwPin=(config.GatewayFingerprint??"").Replace(":","").Trim();
            if(gwName.Length>0 && gwPin.Length==64 && gwPin.All(c=>Uri.IsHexDigit(c))){
                values.Add(gwName);values.Add(gwPin.ToLowerInvariant());
            }
            WorkerProcess worker=LocalWorker.Start(executable,string.Join(" ",values.Select(LocalWorker.Quote)));
            try {
                Task<string?> ready=worker.StandardOutput.ReadLineAsync();
                if(Task.WhenAny(ready,Task.Delay(10000)).GetAwaiter().GetResult()!=ready || ready.GetAwaiter().GetResult()!="{\"type\":\"reverse.starting\"}" || worker.HasExited)throw new IOException("reverse_start_failed");
                var service=new OriginalReverseService(worker,config.AllowTurn?Path.GetFullPath(path):null,stunServer);
                _=Task.Run(async()=>{try{string? line;while((line=await worker.StandardOutput.ReadLineAsync().ConfigureAwait(false))!=null){if(line=="{\"type\":\"reverse.connected\"}")Interlocked.Exchange(ref service.connected,1);else if(line=="{\"type\":\"reverse.disconnected\"}")Interlocked.Exchange(ref service.connected,0);}}catch(Exception){}});
                return service;
            } catch {try{if(!worker.HasExited)worker.Kill();}catch(Exception){}LocalWorker.Stop(worker);throw;}
        }
        private static bool IsValidRelayHostUrl(Uri relay)
        {
            if(relay.Scheme!="wss" || relay.Port<1 || relay.Query.Length!=0 || relay.Fragment.Length!=0 || relay.UserInfo.Length!=0 || relay.OriginalString.IndexOf("..",StringComparison.Ordinal)>=0)return false;
            const string suffix="/rendezvous/host";
            if(!relay.AbsolutePath.EndsWith(suffix,StringComparison.Ordinal))return false;
            string prefix=relay.AbsolutePath.Substring(0,relay.AbsolutePath.Length-suffix.Length);
            if(prefix.Length==0)return true;
            if(prefix.Length<2 || prefix.Length>33 || prefix[0]!='/')return false;
            char first=prefix[1];
            if(!((first>='a' && first<='z') || (first>='0' && first<='9')))return false;
            for(int i=2;i<prefix.Length;i++){
                char c=prefix[i];
                if(!((c>='a' && c<='z') || (c>='0' && c<='9') || c=='-' || c=='_'))return false;
            }
            return true;
        }
        private static string NormalizeRelayPin(string? raw,Uri relay)
        {
            string trimmed=(raw??"").Trim();
            // 决策 3B：公网域名支持显式 "ca" 使用系统根 CA 校验；内网或 IP 仍要求 64 位 SHA-256 指纹。
            if(string.Equals(trimmed,"ca",StringComparison.OrdinalIgnoreCase) && relay.HostNameType==UriHostNameType.Dns && relay.Host.IndexOf('.')>0)
                return "ca";
            string pin=trimmed.Replace(":","");
            if(pin.Length!=64 || pin.Any(c=>!Uri.IsHexDigit(c)))throw new InvalidDataException("invalid_reverse_config");
            return pin.ToLowerInvariant();
        }
        internal static string ResolveStunServer(string? configured,Uri relay)
        {
            string trimmed=(configured??"").Trim();
            if(trimmed.Length>0)return NormalizeRelayStun(trimmed);
            return NormalizeRelayStun("stun:"+relay.Host+":"+relay.Port.ToString(System.Globalization.CultureInfo.InvariantCulture));
        }
        /// <summary>仅校验来自管理员本机 original-relay.json 的 STUN 地址（允许公网 IP 或域名），不放宽远端可写配置的私网限制。</summary>
        internal static string NormalizeRelayStun(string? value)
        {
            string trimmed=(value??"").Trim();
            if(trimmed.Length==0)return "";
            if(trimmed.Length>128 || trimmed.Any(c=>char.IsWhiteSpace(c) || char.IsControl(c)) || !trimmed.StartsWith("stun:",StringComparison.OrdinalIgnoreCase))
                throw new ArgumentException("invalid_stun_server");
            string authority=trimmed.Substring(5);
            if(!Uri.TryCreate("udp://"+authority,UriKind.Absolute,out var parsed) ||
               parsed.Port<1 || parsed.Port>65535 ||
               !string.IsNullOrEmpty(parsed.UserInfo) || parsed.AbsolutePath!="/" ||
               !string.IsNullOrEmpty(parsed.Query) || !string.IsNullOrEmpty(parsed.Fragment) ||
               (parsed.HostNameType!=UriHostNameType.IPv4 && parsed.HostNameType!=UriHostNameType.IPv6 && parsed.HostNameType!=UriHostNameType.Dns))
                throw new ArgumentException("invalid_stun_server");
            return "stun:"+parsed.Host+":"+parsed.Port.ToString(System.Globalization.CultureInfo.InvariantCulture);
        }
        private static string RequireFile(string? value)
        {if(string.IsNullOrEmpty(value) || !Path.IsPathRooted(value!) || !File.Exists(value))throw new InvalidDataException("invalid_reverse_config");return value!;}
        public void Dispose()
        {if(Interlocked.Exchange(ref disposed,1)!=0)return;try{if(!process.HasExited)process.Kill();}catch(Exception){}LocalWorker.Stop(process);}
    }
}
