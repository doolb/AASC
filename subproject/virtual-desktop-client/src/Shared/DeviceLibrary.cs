using System.Net.Http;
using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace VirtualDesktopClient.Shared;

/// <summary>设备库只标识目标，不包含凭证和权限。IP 相同而端口不同的插件仍然是不同目标。</summary>
internal sealed record SavedDevice(string Address,int Port,string Name,string Mac="",bool Partner=false,bool Favorite=false,long LastConnected=0)
{
    [JsonIgnore] internal string Id=>Address+"|"+Port;
    [JsonIgnore] internal string Endpoint=>(Address.Contains(':')?"["+Address+"]":Address)+":"+Port;
    [JsonIgnore] internal string Description=>(Favorite?"★ ":"")+Name+(Partner?" · 伙伴":"")+" · "+Endpoint;
    [JsonIgnore] internal string Details=>Description+(Mac.Length==0?"":"\n唤醒地址 "+Mac)+"\n"+
        (LastConnected==0?"尚无成功连接":"最近连接 "+DateTimeOffset.FromUnixTimeSeconds(LastConnected).ToLocalTime().ToString("yyyy-MM-dd HH:mm"));
    internal SavedDevice Validated()
    {
        if(!IPAddress.TryParse(Address?.Trim(),out var ip)||Port is <1 or >65535||
           ip.Equals(IPAddress.Any)||ip.Equals(IPAddress.IPv6Any)||ip.Equals(IPAddress.Broadcast)||ip.IsIPv6Multicast||
           ip.AddressFamily==AddressFamily.InterNetwork&&ip.GetAddressBytes()[0]>=224)
            throw new ArgumentException("请填写有效目标 IP 和插件端口");
        if(ip.IsIPv4MappedToIPv6)return (this with {Address=ip.MapToIPv4().ToString()}).Validated();
        string name=Name?.Trim()??"";
        if(name.Length==0)name=ip.ToString();
        if(name.Length>64||name.Any(c=>char.IsControl(c)||c is >= '\u202a' and <= '\u202e' or >= '\u2066' and <= '\u2069'))
            throw new ArgumentException("设备名称最多 64 个可见字符");
        string mac=Mac?.Trim()??"";
        if(mac.Length!=0){
            string compact=mac.Replace("-","").Replace(":","");
            if(compact.Length!=12||!compact.All(Uri.IsHexDigit))throw new ArgumentException("MAC 地址应为 6 组十六进制数字");
            mac=string.Join(":",Enumerable.Range(0,6).Select(i=>compact.Substring(i*2,2).ToUpperInvariant()));
        }
        if(LastConnected is <0 or >253402300799)throw new ArgumentException("设备时间无效");
        return this with {Name=name,Address=ip.ToString(),Mac=mac};
    }
}

internal sealed record DeviceLibrary(int Version,SavedDevice[] Items)
{
    internal const int MaxBytes=128*1024,Limit=32;
    internal static DeviceLibrary Empty=>new(1,[]);
    private static readonly JsonSerializerOptions Schema=new(){UnmappedMemberHandling=JsonUnmappedMemberHandling.Disallow,MaxDepth=5};
    private DeviceLibrary Validated()
    {
        if(Version!=1||Items==null||Items.Length>Limit||Items.Any(item=>item==null))throw new InvalidDataException("设备库版本或数量无效");
        var items=Items.Select(d=>d.Validated()).ToArray();
        if(items.Select(d=>d.Id).Distinct().Count()!=items.Length)throw new InvalidDataException("设备库包含重复目标");
        return new(1,items);
    }
    internal static DeviceLibrary Load(string path)
    {
        if(!File.Exists(path))return Empty;
        if(new FileInfo(path).Length is <1 or >MaxBytes)throw new InvalidDataException("设备库大小无效");
        var data=File.ReadAllBytes(path);
        if(data.Length>MaxBytes)throw new InvalidDataException("设备库过大");
        return (JsonSerializer.Deserialize<DeviceLibrary>(data,Schema)??throw new InvalidDataException()).Validated();
    }
    internal void Save(string path)
    {
        var data=JsonSerializer.SerializeToUtf8Bytes(Validated(),Schema);
        if(data.Length>MaxBytes)throw new InvalidDataException("设备库过大");
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        string temp=path+"."+Guid.NewGuid().ToString("N")+".tmp";
        try{File.WriteAllBytes(temp,data);File.Move(temp,path,true);}
        finally{if(File.Exists(temp))File.Delete(temp);}
    }
    internal DeviceLibrary Store(SavedDevice value,bool remember=false)
    {
        var device=value.Validated();
        int index=Array.FindIndex(Items,d=>d.Id==device.Id);
        if(index<0&&Items.Length>=Limit)throw new InvalidOperationException("最多保存 32 台设备，请先移除不需要的记录");
        SavedDevice? old=index>=0?Items[index]:null;
        if(remember)device=(old??device) with {LastConnected=DateTimeOffset.UtcNow.ToUnixTimeSeconds()};
        else if(old!=null)device=device with {LastConnected=old.LastConnected,Favorite=old.Favorite};
        return new(1,[..Items.Where(d=>d.Id!=device.Id),device]);
    }
    internal DeviceLibrary ToggleFavorite(string id)=>new(1,Items.Select(d=>d.Id==id?d with {Favorite=!d.Favorite}:d).ToArray());
    internal DeviceLibrary Delete(string id)=>new(1,Items.Where(d=>d.Id!=id).ToArray());
}

internal enum DeviceState { Connected,Reachable,Unknown,Unavailable }

/// <summary>仅在用户请求时检查一台已保存的插件。握手后不做认证、不开媒体、不跟随其他目标。</summary>
internal sealed class DeviceList(string path):IDisposable
{
    internal DeviceLibrary Book {get;private set;}=DeviceLibrary.Empty;
    internal string? Active {get;private set;}
    private bool readable;
    private CancellationTokenSource? check;
    private readonly Dictionary<string,(bool Ok,long Until)> cached=[];
    internal static readonly string[] Labels=["已连接","插件可达 · 待认证","尚未检查","离线或不可达"];
    internal void Load(){Book=DeviceLibrary.Load(path);readable=true;}
    internal void Commit(DeviceLibrary next)
    {
        if(!readable)throw new IOException("设备库无法读取，已保护原文件");
        if(Active!=null&&Book.Items.Any(d=>d.Id==Active)&&!next.Items.Any(d=>d.Id==Active))
            throw new InvalidOperationException("请先断开当前设备");
        next.Save(path);Book=next;
        foreach(string id in cached.Keys.Where(id=>!next.Items.Any(d=>d.Id==id)).ToArray())cached.Remove(id);
        StopCheck();
    }
    internal void Connected(SavedDevice current)
    {
        current=current.Validated();Active=current.Id;
        Commit(Book.Store(current,true));
    }
    internal void Disconnect(){Active=null;StopCheck();}
    internal DeviceState State(SavedDevice device)
    {
        if(device.Id==Active)return DeviceState.Connected;
        if(!cached.TryGetValue(device.Id,out var result)||result.Until<=Environment.TickCount64)return DeviceState.Unknown;
        return result.Ok?DeviceState.Reachable:DeviceState.Unavailable;
    }
    internal IEnumerable<SavedDevice> List(string filter="",bool favorites=false)
    {
        string query=filter.Trim();
        // 按一次快照排序，避免枚举期间恰好越过缓存过期时间改变比较结果。
        return Book.Items.Where(d=>(!favorites||d.Favorite)&&d.Description.Contains(query,StringComparison.OrdinalIgnoreCase))
            .OrderBy(State).ThenByDescending(d=>d.Favorite).ThenByDescending(d=>d.LastConnected).ThenBy(d=>d.Name).ToArray();
    }
    internal async Task<bool> CheckAsync(SavedDevice target, bool quick=false)
    {
        if(!Book.Items.Contains(target))throw new InvalidOperationException("请先保存当前设备");
        StopCheck();
        if(target.Id==Active)return true;
        using var timeout=check=new CancellationTokenSource(quick ? 1100 : 3000);
        using var socket=new ClientWebSocket();
        socket.Options.Proxy=null;
        bool ok=false;
        try{
            using var transport=new SocketsHttpHandler{AllowAutoRedirect=false,UseProxy=false};
            using var http=new HttpMessageInvoker(transport);
            await socket.ConnectAsync(new UriBuilder("ws",target.Address,target.Port,"session").Uri,http,timeout.Token);
            ok=socket.State==WebSocketState.Open;
            if(ok)await socket.CloseOutputAsync(WebSocketCloseStatus.NormalClosure,"",timeout.Token);
        }catch(Exception e)when(e is WebSocketException or IOException or OperationCanceledException or HttpRequestException or SocketException){ }
        catch{if(ReferenceEquals(check,timeout))check=null;throw;}
        finally{socket.Abort();}
        if(!ReferenceEquals(check,timeout))return false;
        check=null;cached[target.Id]=(ok,Environment.TickCount64+60000);return true;
    }
    internal void StopCheck(){var previous=check;check=null;previous?.Cancel();}
    public void Dispose()=>StopCheck();
}
