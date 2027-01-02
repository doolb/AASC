using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using VirtualDesktopClient.Native;

namespace Aasc.Streamer.BrowserMedia;

// 本地文件是唯一的目标来源，不允许用公网参数补齐地址、调试设备或命令。
internal sealed record NativeConfig(NativeEndpoint[] Targets,string? Adb=null,string? Server=null,string? ServerSha256=null)
{
    private static readonly System.Collections.Concurrent.ConcurrentDictionary<int,byte> ProtectedPorts=new();
    internal static void Protect(int port)=>ProtectedPorts.TryAdd(port,0);
    internal static void Unprotect(int port)=>ProtectedPorts.TryRemove(port,out _);
    internal static bool Protected(int port)=>port is 5037 or 5555 || ProtectedPorts.ContainsKey(port);
    [JsonIgnore] internal bool HasPhones=>Targets.Any(t=>t.Protocol=="scrcpy");
    [JsonIgnore] internal string Source {get;private set;}="";
    [JsonIgnore] private byte[] Digest {get;set;}=[];
    private static readonly JsonSerializerOptions Options=new(JsonSerializerDefaults.Web){
        UnmappedMemberHandling=JsonUnmappedMemberHandling.Disallow, MaxDepth=8,
        AllowDuplicateProperties=false,NumberHandling=JsonNumberHandling.Strict};
    private static byte[] Read(string path)
    {
        using var file=File.OpenRead(path);
        if(file.Length is <2 or >65536)throw new InvalidDataException("native_config_size");
        byte[] data=new byte[file.Length];
        file.ReadExactly(data);
        return data;
    }
    internal static bool Hash(string? value)=>value is {Length:64} && value.All(Uri.IsHexDigit);
    internal static NativeConfig Load(string path)
    {
        if(!Path.IsPathFullyQualified(path))throw new InvalidDataException("native_config_path");
        byte[] source=Read(path);
        var config=JsonSerializer.Deserialize<NativeConfig>(source,Options)??throw new InvalidDataException();
        if(config.Targets is not {Length:<=64})throw new InvalidDataException("native_targets");
        var ids=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach(var endpoint in config.Targets)
        {
            if(endpoint==null || !ids.Add(endpoint.Id))throw new InvalidDataException("native_target_duplicate");
            endpoint.Validate();
            if(endpoint.Protocol=="scrcpy" && (string.IsNullOrEmpty(config.Adb) || !Path.IsPathFullyQualified(config.Adb) ||
                string.IsNullOrEmpty(config.Server) || !Path.IsPathFullyQualified(config.Server) || !Hash(config.ServerSha256)))
                throw new InvalidDataException("native_scrcpy_config");
        }
        foreach(var phone in config.Targets.Where(t=>t.Protocol=="scrcpy"))
        {
            if(!IPEndPoint.TryParse(phone.Serial!,out var debug) || debug.Port==0)continue;
            if(config.Targets.Any(t=>t.Address!=null && t.Port==debug.Port && IPAddress.Parse(t.Address).Equals(debug.Address)))
                throw new InvalidDataException("native_debug_endpoint");
        }
        config.Source=path;
        config.Digest=SHA256.HashData(source);
        return config;
    }
    internal void Check()
    {
        if(!SHA256.HashData(Read(Source)).AsSpan().SequenceEqual(Digest))
            throw new UnauthorizedAccessException("native_config_changed");
    }
    internal async Task WatchAsync(CancellationToken token)
    {
        while(true){await Task.Delay(750,token);Check();}
    }
}

internal sealed record NativeEndpoint(string Id,string Name,string Protocol,string[] Controllers,
    string? Address=null,int Port=0,string? Serial=null,string? DeviceSha256=null,
    string[]? Screens=null,bool Sdk=false,bool Mouse=false,bool DexMouse=false,bool Keyboard=false,
    bool Preview=false,bool Audio=false,bool UhidKeyboard=false,bool DexKeyboard=false)
{
    internal bool Allowed(string controller)=>Controllers.Contains(controller,StringComparer.OrdinalIgnoreCase);
    internal NativeTarget Public()=>new(Id,Name,Protocol,
        Address!=null && IPAddress.IsLoopback(IPAddress.Parse(Address)),Sdk||Mouse||DexMouse,Preview,Audio);

    internal void Validate()
    {
        if(Id is not {Length:>=1 and <=48} || Id.Any(c=>!char.IsAsciiLetterOrDigit(c) && c is not ('-' or '_')) ||
           string.IsNullOrWhiteSpace(Name) || Name.Length>64 || Name.Any(char.IsControl) ||
           Controllers is not {Length:<=64} || Controllers.Any(x=>!NativeConfig.Hash(x)))
            throw new InvalidDataException("native_target_policy");
        if(Protocol=="scrcpy")
        {
            if(Address!=null || Port!=0 || !NativeConfig.Hash(DeviceSha256) ||
                Serial is not {Length:>=1 and <=160} || Serial[0]=='-' ||
                Serial.Any(c=>!char.IsAsciiLetterOrDigit(c) && !":.-_[]".Contains(c)) ||
                Screens is not {Length:>=1 and <=3} || Screens.Any(s=>s is not ("phone" or "dex" or "external")) ||
                (Keyboard && !Sdk) || (UhidKeyboard && !Mouse) ||
                (DexKeyboard && (!Screens.Contains("dex") || !(Mouse || DexMouse))))throw new InvalidDataException("native_device_policy");
            return;
        }
        if(Protocol is not ("vnc" or "rdp") || !IPAddress.TryParse(Address,out var ip) || Port is <1 or >65535 || NativeConfig.Protected(Port) ||
            !Private(ip) || Serial!=null || Screens!=null || DeviceSha256!=null || Sdk || Mouse || DexMouse ||
            Keyboard || UhidKeyboard || DexKeyboard || Preview || Audio)throw new InvalidDataException("native_tcp_policy");
    }
    private static bool Private(IPAddress ip)
    {
        if(ip.IsIPv4MappedToIPv6)return false;
        if(IPAddress.IsLoopback(ip))return true;
        byte[] b=ip.GetAddressBytes();
        if(ip.AddressFamily==AddressFamily.InterNetworkV6)return ip.ScopeId==0 && (b[0]&0xfe)==0xfc;
        return b[0]==10 || (b[0]==172 && b[1] is >=16 and <=31) || (b[0]==192 && b[1]==168);
    }
}
