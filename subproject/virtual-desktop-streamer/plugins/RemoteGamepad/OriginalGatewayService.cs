using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    [DataContract]
    internal sealed class OriginalGatewayConfig
    {
        [DataMember(Name="enabled")] public bool Enabled { get; set; }
        [DataMember(Name="listenAddress")] public string? ListenAddress { get; set; }
        [DataMember(Name="port")] public int Port { get; set; }
        [DataMember(Name="certificatePath")] public string? CertificatePath { get; set; }
        [DataMember(Name="certificatePasswordFile")] public string? CertificatePasswordFile { get; set; }
        [DataMember(Name="controllerFingerprints")] public string? ControllerFingerprints { get; set; }
        [DataMember(Name="pluginTokenFile")] public string? PluginTokenFile { get; set; }
        [DataMember(Name="allowedOrigin")] public string? AllowedOrigin { get; set; }
        [DataMember(Name="relayGrantPublicKeyFile")] public string? RelayGrantPublicKeyFile { get; set; }
        [DataMember(Name="hostDeviceId")] public string? HostDeviceId { get; set; }
    }

    /// <summary>仅按本地管理员配置托管信令网关，不读取或记录证书密码及宿主令牌。</summary>
    internal sealed class OriginalGatewayService : IDisposable
    {
        private readonly Process process;
        private int disposed;
        internal string Address {get;}
        internal int Port {get;}
        private OriginalGatewayService(Process process,string address,int port){this.process=process;Address=address;Port=port;}
        internal bool Running {get{try{return !process.HasExited;}catch(InvalidOperationException){return false;}}}

        internal static OriginalGatewayService? Start(string directory,string executable,int pluginPort)
        {
            string path=Path.Combine(directory,"original-gateway.json");
            if(!File.Exists(path))return null;
            using var file=File.OpenRead(path);
            if(file.Length<1 || file.Length>32768)throw new InvalidDataException("invalid_gateway_config");
            var config=(OriginalGatewayConfig?)new DataContractJsonSerializer(typeof(OriginalGatewayConfig)).ReadObject(file)??throw new InvalidDataException("invalid_gateway_config");
            if(!config.Enabled)return null;
            if(string.IsNullOrEmpty(config.ListenAddress) || !RemoteGamepadPlugin.IsLocalOriginalBind(config.ListenAddress!) || config.Port<1024 || config.Port>65535 || config.Port==pluginPort)throw new InvalidDataException("invalid_gateway_config");
            string cert=RequireFile(config.CertificatePath),password=RequireFile(config.CertificatePasswordFile),token=RequireFile(config.PluginTokenFile);
            string[] pins=(config.ControllerFingerprints??"").Split(',');
            if(pins.Length==0 || pins.Length>64 || pins.Any(pin=>{string hex=pin.Replace(":","").Trim();return hex.Length!=64 || hex.Any(c=>!Uri.IsHexDigit(c));}))throw new InvalidDataException("invalid_gateway_config");
            string origin=config.AllowedOrigin??"-";
            if(origin!="-" && (!Uri.TryCreate(origin,UriKind.Absolute,out var uri) || uri.Scheme!="https" || uri.GetLeftPart(UriPartial.Authority)!=origin))throw new InvalidDataException("invalid_gateway_config");
            var values=new System.Collections.Generic.List<string>{"--original-gateway",config.ListenAddress!,config.Port.ToString(System.Globalization.CultureInfo.InvariantCulture),pluginPort.ToString(System.Globalization.CultureInfo.InvariantCulture),cert,password,string.Join(",",pins),token,origin};
            if(config.RelayGrantPublicKeyFile!=null || config.HostDeviceId!=null){
                string publicKey=RequireFile(config.RelayGrantPublicKeyFile);string host=(config.HostDeviceId??"").Replace(":","").Trim().ToLowerInvariant();
                if(host.Length!=64 || host.Any(c=>!Uri.IsHexDigit(c)))throw new InvalidDataException("invalid_gateway_config");
                values.Add(publicKey);values.Add(host);
            }
            string arguments=string.Join(" ",values.Select(LocalWorker.Quote));
            Process worker=LocalWorker.Start(executable,arguments);
            try {
                Task<string?> ready=worker.StandardOutput.ReadLineAsync();
                if(Task.WhenAny(ready,Task.Delay(10000)).GetAwaiter().GetResult()!=ready || ready.GetAwaiter().GetResult()!="{\"type\":\"gateway.listening\"}" || worker.HasExited)throw new IOException("gateway_start_failed");
                _=Task.Run(async()=>{try{while(await worker.StandardOutput.ReadLineAsync().ConfigureAwait(false)!=null){}}catch(Exception){}});
                return new OriginalGatewayService(worker,config.ListenAddress!,config.Port);
            } catch {try{if(!worker.HasExited)worker.Kill();}catch(Exception){}LocalWorker.Stop(worker);throw;}
        }
        private static string RequireFile(string? value)
        {if(string.IsNullOrEmpty(value) || !Path.IsPathRooted(value!) || !File.Exists(value))throw new InvalidDataException("invalid_gateway_config");return value!;}
        public void Dispose()
        {if(Interlocked.Exchange(ref disposed,1)!=0)return;try{if(!process.HasExited)process.Kill();}catch(Exception){}LocalWorker.Stop(process);}
    }
}
