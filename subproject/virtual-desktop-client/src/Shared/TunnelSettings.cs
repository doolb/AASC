using System.Net;
using System.Net.Sockets;

namespace VirtualDesktopClient.Shared;

/// <summary>在读取设备证书之前固定并校验连接目标，异步操作不再读取表单。</summary>
internal sealed record TunnelSettings(Uri Gateway,string GatewayPin,Uri? Directory,string DirectoryPin,string HostId,string Stun,bool Reverse)
{
    internal static bool TryAddress(string? value,bool reverse,out IPAddress address,bool gateway=false)
    {
        // 仅反向信令经已认证的流连接，原厂发现将使用隧道创建的回环端点。
        address=IPAddress.Loopback;
        if(reverse)return true;
        if(!IPAddress.TryParse(value?.Trim(),out var parsed))return false;
        if(parsed.AddressFamily!=AddressFamily.InterNetwork&&(!gateway||!LocalV6(parsed)))return false;
        address=parsed;
        return true;
    }

    private static bool LocalV6(IPAddress ip)=>ip.AddressFamily==AddressFamily.InterNetworkV6&&ip.ScopeId==0&&
        (ip.Equals(IPAddress.IPv6Loopback)||(ip.GetAddressBytes()[0]&0xfe)==0xfc);

    internal static TunnelSettings Parse(IPAddress address,bool reverse,string? name,string? portText,string? gatewayPin,
        string? directoryUrl,string? directoryPin,string? hostId,string? stun)
    {
        if(!int.TryParse(portText,out int port)||port is <1024 or >65535)throw new ArgumentException("聚合网关端口应为 1024–65535");
        if(!reverse&&address.AddressFamily==AddressFamily.InterNetworkV6&&!LocalV6(address))
            throw new ArgumentException("聚合外层仅支持本机回环或 IPv6 ULA");
        string host=reverse?name?.Trim()??"":address.ToString();
        if(Uri.CheckHostName(host) is not (UriHostNameType.Dns or UriHostNameType.IPv4 or UriHostNameType.IPv6))
            throw new ArgumentException("请输入网关证书中的 DNS 名称或 IP 地址");
        var gateway=new UriBuilder("wss",host,port,"/original").Uri;
        string pin=Fingerprint(gatewayPin,"网关证书");
        string server=stun?.Trim()??"";
        bool useDirectory=reverse||!string.IsNullOrWhiteSpace(directoryUrl)||!string.IsNullOrWhiteSpace(directoryPin)||!string.IsNullOrWhiteSpace(hostId);
        if(!useDirectory)return new(gateway,pin,null,"","",server,false);
        if(!Uri.TryCreate(directoryUrl?.Trim(),UriKind.Absolute,out var relay)||relay==null||!RelayDirectoryClient.TryExtractBasePath(relay,"/devices",out _))
            throw new ArgumentException("Relay 目录必须使用 wss://地址[:端口][/前缀]/devices");
        string normalizedDirPin=DirectoryFingerprint(directoryPin,relay);
        return new(gateway,pin,relay,normalizedDirPin,Fingerprint(hostId,"宿主设备证书"),server,reverse);
    }

    private static string DirectoryFingerprint(string? text,Uri relay)
    {
        string trimmed=text?.Trim()??"";
        // 决策 3B：公网域名证书允许显式填写 "ca" 使用系统根 CA 校验；空值或纯 IP 地址仍要求 SHA-256 指纹防误降级。
        if(trimmed.Equals("ca",StringComparison.OrdinalIgnoreCase)&&relay.HostNameType==UriHostNameType.Dns&&relay.Host.Contains('.'))
            return "ca";
        return Fingerprint(text,"Relay 证书");
    }

    private static string Fingerprint(string? text,string label)
    {
        string pin=text?.Trim().Replace(":","",StringComparison.Ordinal)??"";
        if(pin.Length!=64||!pin.All(Uri.IsHexDigit))throw new ArgumentException($"请输入{label}的 SHA-256 指纹");
        return pin.ToLowerInvariant();
    }
}
