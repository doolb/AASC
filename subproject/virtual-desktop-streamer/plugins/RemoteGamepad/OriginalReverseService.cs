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
        [DataMember(Name="enabled")] public bool Enabled {get;set;}
        [DataMember(Name="relayUrl")] public string? RelayUrl {get;set;}
        [DataMember(Name="relayFingerprint")] public string? RelayFingerprint {get;set;}
        [DataMember(Name="certificatePath")] public string? CertificatePath {get;set;}
        [DataMember(Name="certificatePasswordFile")] public string? CertificatePasswordFile {get;set;}
    }

    /// <summary>按本机配置管理反向信令代理，代理只能连接已配置的原协议网关。</summary>
    internal sealed class OriginalReverseService : IDisposable
    {
        private readonly Process process;
        private int disposed,connected;
        private OriginalReverseService(Process process){this.process=process;}
        internal bool Running {get{try{return !process.HasExited;}catch(InvalidOperationException){return false;}}}
        internal bool Connected=>Running && Volatile.Read(ref connected)!=0;

        internal static OriginalReverseService? Start(string directory,string executable,OriginalGatewayService? gateway)
        {
            string path=Path.Combine(directory,"original-relay.json");if(!File.Exists(path))return null;
            using var file=File.OpenRead(path);if(file.Length<1 || file.Length>32768)throw new InvalidDataException("invalid_reverse_config");
            var config=(OriginalReverseConfig?)new DataContractJsonSerializer(typeof(OriginalReverseConfig)).ReadObject(file)??throw new InvalidDataException("invalid_reverse_config");
            if(!config.Enabled)return null;
            if(gateway==null || !gateway.Running || !Uri.TryCreate(config.RelayUrl,UriKind.Absolute,out var relay) || relay.Scheme!="wss" || relay.AbsolutePath!="/rendezvous/host" || relay.Query.Length!=0 || relay.Fragment.Length!=0 || relay.UserInfo.Length!=0)throw new InvalidDataException("invalid_reverse_config");
            string pin=(config.RelayFingerprint??"").Replace(":","").Trim();if(pin.Length!=64 || pin.Any(c=>!Uri.IsHexDigit(c)))throw new InvalidDataException("invalid_reverse_config");
            string cert=RequireFile(config.CertificatePath),password=RequireFile(config.CertificatePasswordFile);
            string[] values={"--original-relay",relay.ToString(),pin,cert,password,gateway.Address,gateway.Port.ToString(System.Globalization.CultureInfo.InvariantCulture)};
            Process worker=LocalWorker.Start(executable,string.Join(" ",values.Select(LocalWorker.Quote)));
            try {
                Task<string?> ready=worker.StandardOutput.ReadLineAsync();
                if(Task.WhenAny(ready,Task.Delay(10000)).GetAwaiter().GetResult()!=ready || ready.GetAwaiter().GetResult()!="{\"type\":\"reverse.starting\"}" || worker.HasExited)throw new IOException("reverse_start_failed");
                var service=new OriginalReverseService(worker);
                _=Task.Run(async()=>{try{string? line;while((line=await worker.StandardOutput.ReadLineAsync().ConfigureAwait(false))!=null){if(line=="{\"type\":\"reverse.connected\"}")Interlocked.Exchange(ref service.connected,1);else if(line=="{\"type\":\"reverse.disconnected\"}")Interlocked.Exchange(ref service.connected,0);}}catch(Exception){}});
                return service;
            } catch {try{if(!worker.HasExited)worker.Kill();}catch(Exception){}LocalWorker.Stop(worker);throw;}
        }
        private static string RequireFile(string? value)
        {if(string.IsNullOrEmpty(value) || !Path.IsPathRooted(value!) || !File.Exists(value))throw new InvalidDataException("invalid_reverse_config");return value!;}
        public void Dispose()
        {if(Interlocked.Exchange(ref disposed,1)!=0)return;try{if(!process.HasExited)process.Kill();}catch(Exception){}LocalWorker.Stop(process);}
    }
}
