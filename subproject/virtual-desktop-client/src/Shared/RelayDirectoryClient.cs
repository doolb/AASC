using System.Net.Security;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;

namespace VirtualDesktopClient.Shared;

internal sealed record RelayEndpoint(string Address, int Port);
internal sealed record RelayDevice(string Id, string Name, string Role, bool Online, RelayEndpoint? Endpoint)
{
    public string Display => $"{Name} · {(Online ? "在线" : "离线")}" + (Endpoint == null ? "" : $" · {Endpoint.Address}:{Endpoint.Port}");
}

/// <summary>设备目录只提供连接候选；宿主控制认证仍由既有会话独立处理。</summary>
internal static class RelayDirectoryClient
{
    public static async Task<RelayDevice[]> ListAsync(Uri url, string serverFingerprint, X509Certificate2 certificate, CancellationToken token)
    {
        var data=await RequestAsync(url,serverFingerprint,certificate,new{type="device.list",id="wpf-list"},"wpf-list",token);
        return JsonSerializer.Deserialize<RelayDevice[]>(data,new JsonSerializerOptions{PropertyNameCaseInsensitive=true})??[];
    }

    // 短期授权只在完成网关挑战后申请，不缓存、记录或写入普通设备配置。
    public static async Task<string> GrantAsync(Uri url,string serverFingerprint,X509Certificate2 certificate,string host,string challenge,CancellationToken token)
    {
        host=host.Replace(":","",StringComparison.Ordinal).ToLowerInvariant();
        if(host.Length!=64 || !host.All(Uri.IsHexDigit) || challenge.Length!=43 || !challenge.All(c=>char.IsAsciiLetterOrDigit(c)||c=='-'||c=='_'))throw new ArgumentException("设备身份或网关挑战无效");
        string id="wpf-grant-"+Guid.NewGuid().ToString("N");
        var data=await RequestAsync(url,serverFingerprint,certificate,new{type="device.connection.grant",id,host,challenge},id,token);
        if(!data.TryGetProperty("token",out var value) || value.ValueKind!=JsonValueKind.String)throw new IOException("设备目录未返回授权凭证");
        string result=value.GetString()??"";if(result.Length<1 || result.Length>4096)throw new IOException("设备目录授权凭证无效");return result;
    }

    internal static ClientWebSocket CreateSocket(Uri url,string expectedPath,string serverFingerprint,X509Certificate2 certificate)
    {
        if(url.Scheme!="wss"||url.AbsolutePath!=expectedPath||!string.IsNullOrEmpty(url.Query)||!string.IsNullOrEmpty(url.UserInfo)||!string.IsNullOrEmpty(url.Fragment))throw new ArgumentException("需要有效的 WSS 地址和路径");
        var validator=CertificateValidator(serverFingerprint);
        var socket=new ClientWebSocket();
        // 当前目录仅用于内网，避免系统代理接管本地设备认证流量。
        socket.Options.Proxy=null;
        socket.Options.ClientCertificates.Add(certificate);
        socket.Options.RemoteCertificateValidationCallback=validator;
        return socket;
    }

    internal static RemoteCertificateValidationCallback CertificateValidator(string serverFingerprint)
    {
        string normalized=serverFingerprint.Replace(":", "", StringComparison.Ordinal).Trim();
        if(normalized.Length!=64 || !normalized.All(Uri.IsHexDigit))throw new ArgumentException("请输入服务端证书的 SHA-256 指纹");
        byte[] expected=Convert.FromHexString(normalized);
        return (_, remote, _, errors)=>{
            if(remote==null || (errors&(SslPolicyErrors.RemoteCertificateNotAvailable|SslPolicyErrors.RemoteCertificateNameMismatch))!=0)return false;
            using var server=X509CertificateLoader.LoadCertificate(remote.GetRawCertData());
            byte[] actual=SHA256.HashData(server.RawData);
            return DateTime.UtcNow>=server.NotBefore.ToUniversalTime() && DateTime.UtcNow<=server.NotAfter.ToUniversalTime() && CryptographicOperations.FixedTimeEquals(expected,actual);
        };
    }

    private static async Task<JsonElement> RequestAsync(Uri url,string serverFingerprint,X509Certificate2 certificate,object message,string id,CancellationToken token)
    {
        using var socket=CreateSocket(url,"/devices",serverFingerprint,certificate);
        using var timeout=CancellationTokenSource.CreateLinkedTokenSource(token);
        timeout.CancelAfter(TimeSpan.FromSeconds(10));
        await socket.ConnectAsync(url,timeout.Token);
        var request=JsonSerializer.SerializeToUtf8Bytes(message);
        await socket.SendAsync(request,WebSocketMessageType.Text,true,timeout.Token);
        using var stream=new MemoryStream();
        byte[] buffer=new byte[4096];WebSocketReceiveResult part;
        do {
            part=await socket.ReceiveAsync(new ArraySegment<byte>(buffer),timeout.Token);
            if(part.MessageType!=WebSocketMessageType.Text || stream.Length+part.Count>1024*1024)throw new IOException("设备目录响应无效或过大");
            stream.Write(buffer,0,part.Count);
        } while(!part.EndOfMessage);
        using var json=JsonDocument.Parse(stream.ToArray());
        var root=json.RootElement;
        if(root.GetProperty("type").GetString()!="device.result" || root.GetProperty("id").GetString()!=id)throw new IOException("设备目录拒绝请求");
        return root.GetProperty("data").Clone();
    }
}
