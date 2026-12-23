using System.Net.Security;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;

namespace VirtualDesktopClient.Shared;

internal sealed record RelayEndpoint(string Address, int Port);
internal sealed record RelayGatewayInfo(string Name, int Port, string Fingerprint);
internal sealed record RelayDevice(string Id, string Name, string Role, bool Online, RelayEndpoint? Endpoint,string? Access=null,long? ExpiresAt=null,string[]? Scopes=null,bool ReverseOnline=false,RelayGatewayInfo? Gateway=null)
{
    public string AccessLabel=>Access switch {"directory"=>"仅目录","original.control"=>"原协议控制",_=>"需另行认证"};
    private string ScopeSummary=>Scopes is {Length:>0}?" · 权限["+string.Join(",",Scopes)+"]":"";
    // 只将仍在有效期内的条目作为连接候选，连接与操作的最终裁决仍由目录和宿主执行。
    internal bool Current(long now)=>ExpiresAt is null||(ExpiresAt>now&&ExpiresAt<=253402300799L);
    private string Deadline=>ExpiresAt is >0 and <=253402300799L
        ? $" · 有效至 {DateTimeOffset.FromUnixTimeSeconds(ExpiresAt.Value).ToLocalTime():yyyy-MM-dd HH:mm:ss zzz}":"";
    private string OnlineSummary=>ReverseOnline?"公网就绪":(Online?"在线":"离线");
    public string Display => $"{Name} · {AccessLabel}{ScopeSummary}{Deadline} · {OnlineSummary}" + (Endpoint == null ? "" : $" · {(Endpoint.Address.Contains(':')?"["+Endpoint.Address+"]":Endpoint.Address)}:{Endpoint.Port}");
}

/// <summary>设备目录只提供连接候选；宿主控制认证仍由既有会话独立处理。</summary>
internal static class RelayDirectoryClient
{
    static RelayDirectoryClient() => Diagnostic("RelayDirectoryClient loaded");

    private static void Diagnostic(string message)
    {
        try
        {
            string path=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"AASC","VDClient","logs","relay.log");
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            File.AppendAllText(path,$"{DateTimeOffset.Now:O} {message}{Environment.NewLine}");
        }
        catch(Exception) { }
    }
    public static async Task<RelayDevice[]> ListAsync(Uri url, string serverFingerprint, X509Certificate2 certificate, CancellationToken token)
    {
        var data=await RequestAsync(url,serverFingerprint,certificate,new{type="device.list",id="wpf-list"},"wpf-list",token);
        var devices=JsonSerializer.Deserialize<RelayDevice[]>(data,new JsonSerializerOptions{PropertyNameCaseInsensitive=true})??[];
        long now=DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        return devices.Where(device=>device.Current(now)).ToArray();
    }

    // 短期授权只在完成网关挑战后申请，不缓存、记录或写入普通设备配置。
    public static Task<string> GrantAsync(Uri url,string serverFingerprint,X509Certificate2 certificate,string host,string challenge,CancellationToken token)
        =>RequestGrantAsync(url,serverFingerprint,certificate,host,challenge,"original.control",token);

    // 申请插件细粒度业务短期凭证，仅包含目录授予的 scopes 且有效期不超过 30 秒。
    public static Task<string> GrantPluginAsync(Uri url,string serverFingerprint,X509Certificate2 certificate,string host,string challenge,CancellationToken token)
        =>RequestGrantAsync(url,serverFingerprint,certificate,host,challenge,"plugin.session",token);

    private static async Task<string> RequestGrantAsync(Uri url,string serverFingerprint,X509Certificate2 certificate,string host,string challenge,string purpose,CancellationToken token)
    {
        host=host.Replace(":","",StringComparison.Ordinal).ToLowerInvariant();
        if(host.Length!=64 || !host.All(Uri.IsHexDigit) || challenge.Length!=43 || !challenge.All(c=>char.IsAsciiLetterOrDigit(c)||c=='-'||c=='_'))throw new ArgumentException("设备身份或网关挑战无效");
        string id="wpf-grant-"+Guid.NewGuid().ToString("N");
        var data=await RequestAsync(url,serverFingerprint,certificate,new{type="device.connection.grant",id,host,challenge,purpose},id,token);
        if(!data.TryGetProperty("token",out var value) || value.ValueKind!=JsonValueKind.String)throw new IOException("设备目录未返回授权凭证");
        string result=value.GetString()??"";if(result.Length<1 || result.Length>4096)throw new IOException("设备目录授权凭证无效");return result;
    }

    // 首次 2FA 绑定设备到指定账号（mTLS 证明持有本机私钥 + 账号口令与 TOTP/恢复码）；凭据不落盘。
    public static async Task<(RelayDevice Device,string Owner)> EnrollAsync(Uri url,string? serverFingerprint,X509Certificate2 certificate,string account,string password,string? totp,string name,string role,CancellationToken token,string? recoveryCode=null)
    {
        Uri enrollUrl=TryExtractBasePath(url,"/devices",out _)?DeriveEndpoint(url,"/devices","/enroll"):url;
        string id="client-enroll-"+Guid.NewGuid().ToString("N");
        var data=await RequestPathAsync(enrollUrl,"/enroll",serverFingerprint,certificate,new{type="device.enroll",id,account,password,totp,recoveryCode,name,role},id,token);
        return ParseEnrollResult(data);
    }

    // 通过服务器 CLI 生成的一次性短期扫码令牌绑定本机设备（不含口令与 TOTP 密钥，消费后立即作废）。
    public static async Task<(RelayDevice Device,string Owner)> EnrollWithTokenAsync(Uri url,string? serverFingerprint,X509Certificate2 certificate,string enrollToken,string name,string role,CancellationToken token)
    {
        Uri enrollUrl=TryExtractBasePath(url,"/devices",out _)?DeriveEndpoint(url,"/devices","/enroll"):url;
        string id="client-bind-"+Guid.NewGuid().ToString("N");
        var data=await RequestPathAsync(enrollUrl,"/enroll",serverFingerprint,certificate,new{type="device.enroll",id,enrollToken,name,role},id,token);
        return ParseEnrollResult(data);
    }

    private static (RelayDevice Device,string Owner) ParseEnrollResult(JsonElement data)
    {
        if(!data.TryGetProperty("device",out var deviceEl))throw new IOException("设备目录未返回已绑定设备信息");
        var device=JsonSerializer.Deserialize<RelayDevice>(deviceEl,new JsonSerializerOptions{PropertyNameCaseInsensitive=true})
            ??throw new IOException("设备目录返回格式无效");
        string owner=data.TryGetProperty("owner",out var o)&&o.ValueKind==JsonValueKind.String?o.GetString()??"":"";
        return (device,owner);
    }

    // 校验 Relay WSS 地址及可选单段反向代理路径前缀（如 /vd-relay），拒绝多段路径、路径穿越或非法字符。
    internal static bool TryExtractBasePath(Uri? url,string suffix,out string basePath)
    {
        basePath="";
        if(url==null||!url.IsAbsoluteUri||url.Scheme!="wss"||url.Port<1||!string.IsNullOrEmpty(url.Query)||
            !string.IsNullOrEmpty(url.UserInfo)||!string.IsNullOrEmpty(url.Fragment)||
            url.OriginalString.Contains("..",StringComparison.Ordinal))return false;
        if(!url.AbsolutePath.EndsWith(suffix,StringComparison.Ordinal))return false;
        string prefix=url.AbsolutePath[..^suffix.Length];
        if(prefix.Length==0)return true;
        if(prefix.Length is <2 or >33||prefix[0]!='/'||!(char.IsAsciiLetterLower(prefix[1])||char.IsAsciiDigit(prefix[1])))return false;
        for(int i=2;i<prefix.Length;i++){
            char c=prefix[i];
            if(!(char.IsAsciiLetterLower(c)||char.IsAsciiDigit(c)||c=='-'||c=='_'))return false;
        }
        basePath=prefix;
        return true;
    }

    // 在保留主机、端口与同域名反代路径前缀（如 /vd-relay）的前提下，派生同源 Relay 子端点。
    internal static Uri DeriveEndpoint(Uri source,string knownSuffix,string targetSuffix)
    {
        if(!TryExtractBasePath(source,knownSuffix,out string basePath))throw new ArgumentException("需要有效的 WSS 地址和路径");
        var builder=new UriBuilder(source){Path=basePath+targetSuffix};
        if(source.IsDefaultPort)builder.Port=-1;
        return builder.Uri;
    }

    /// <summary>
    /// 跨平台加载 TLS 双向认证或网关服务端 PKCS#12 证书时使用的密钥存储标志。
    /// Windows Schannel 对客户端 mTLS 需要可访问的用户密钥容器，使用 UserKeySet + PersistKeySet；
    /// Linux / Android 使用内存态 EphemeralKeySet。
    /// </summary>
    internal static X509KeyStorageFlags TlsKeyStorageFlags =>
        OperatingSystem.IsWindows() ? X509KeyStorageFlags.UserKeySet | X509KeyStorageFlags.PersistKeySet : X509KeyStorageFlags.EphemeralKeySet;

    internal static ClientWebSocket CreateSocket(Uri url,string expectedPath,string? serverFingerprint,X509Certificate2 certificate)
    {
        if(!TryExtractBasePath(url,expectedPath,out _))throw new ArgumentException("需要有效的 WSS 地址和路径");
        var validator=CertificateValidator(serverFingerprint);
        var socket=new ClientWebSocket();
        // 当前目录仅用于内网或显式公网直连，避免系统代理拦截设备 mTLS 流量。
        socket.Options.Proxy=null;
        socket.Options.ClientCertificates.Add(certificate);
        socket.Options.RemoteCertificateValidationCallback=validator;
        return socket;
    }

    internal static RemoteCertificateValidationCallback CertificateValidator(string? serverFingerprint)
    {
        string normalized=(serverFingerprint??"").Replace(":", "", StringComparison.Ordinal).Trim();
        // 决策 3B：留空或显式 "ca" 时使用系统根 CA 链与主机名严格校验（支持公网域名证书如 c.aasc.us）；64 位 hex 时固定叶证书 SHA-256 指纹。
        if(normalized.Length==0||normalized.Equals("ca",StringComparison.OrdinalIgnoreCase)){
            return (_, remote, _, errors)=>remote!=null && errors==SslPolicyErrors.None;
        }
        if(normalized.Length!=64 || !normalized.All(Uri.IsHexDigit))throw new ArgumentException("请输入服务端证书的 SHA-256 指纹，或填写 ca 使用公网 CA 证书");
        byte[] expected=Convert.FromHexString(normalized);
        return (_, remote, _, errors)=>{
            // 已填写叶证书 SHA-256 指纹时，指纹就是显式信任锚点；公网 Relay 绑定码
            // 可能使用 IP 地址，而证书 SAN 只包含域名，此时必须允许 NameMismatch，
            // 否则 Windows Schannel 会在进入 mTLS 前错误报告“没有识别提供给安全包的凭证”。
            if(remote==null || (errors&SslPolicyErrors.RemoteCertificateNotAvailable)!=0)return false;
            using var server=X509CertificateLoader.LoadCertificate(remote.GetRawCertData());
            byte[] actual=SHA256.HashData(server.RawData);
            return DateTime.UtcNow>=server.NotBefore.ToUniversalTime() && DateTime.UtcNow<=server.NotAfter.ToUniversalTime() && CryptographicOperations.FixedTimeEquals(expected,actual);
        };
    }

    private static Task<JsonElement> RequestAsync(Uri url,string? serverFingerprint,X509Certificate2 certificate,object message,string id,CancellationToken token)
        =>RequestPathAsync(url,"/devices",serverFingerprint,certificate,message,id,token);

    private static async Task<JsonElement> RequestPathAsync(Uri url,string expectedPath,string? serverFingerprint,X509Certificate2 certificate,object message,string id,CancellationToken token)
    {
        Diagnostic($"start path={expectedPath} certPrivate={certificate.HasPrivateKey} certSubject={certificate.Subject} pin={(string.IsNullOrWhiteSpace(serverFingerprint)?"none":"configured")}");
        using var socket=CreateSocket(url,expectedPath,serverFingerprint,certificate);
        using var timeout=CancellationTokenSource.CreateLinkedTokenSource(token);
        timeout.CancelAfter(TimeSpan.FromSeconds(10));
        // 目录、授权和续验共用一个上限。超时不重发同一个挑战，也不能覆盖外层主动取消。
        string stage="建立连接";
        using var stream=new MemoryStream();
        try {
            await socket.ConnectAsync(url,timeout.Token);
            Diagnostic("websocket connected");
            stage="发送请求";
            var request=JsonSerializer.SerializeToUtf8Bytes(message);
            await socket.SendAsync(request,WebSocketMessageType.Text,true,timeout.Token);
            stage="等待响应";
            byte[] buffer=new byte[4096];WebSocketReceiveResult part;
            do {
                part=await socket.ReceiveAsync(new ArraySegment<byte>(buffer),timeout.Token);
                if(part.MessageType!=WebSocketMessageType.Text || stream.Length+part.Count>1024*1024)throw new IOException("设备目录响应无效或过大");
                stream.Write(buffer,0,part.Count);
            } while(!part.EndOfMessage);
        } catch(Exception error) when(timeout.IsCancellationRequested&&!token.IsCancellationRequested&&
            error is OperationCanceledException or WebSocketException or IOException) {
            Diagnostic($"timeout stage={stage} error={error.GetType().Name}");
            throw new TimeoutException("设备目录"+stage+"超时");
        }
        catch(Exception error)
        {
            Diagnostic($"failure stage={stage} error={error.GetType().Name} base={error.GetBaseException().GetType().Name}");
            throw;
        }
        using var json=JsonDocument.Parse(stream.ToArray());
        var root=json.RootElement;
        if(root.GetProperty("type").GetString()!="device.result" || root.GetProperty("id").GetString()!=id)throw new IOException("设备目录拒绝请求");
        return root.GetProperty("data").Clone();
    }
}
