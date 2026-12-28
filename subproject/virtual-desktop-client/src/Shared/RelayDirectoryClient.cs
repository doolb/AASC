using System.Net.Http;
using System.Net.Security;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.Json;

namespace VirtualDesktopClient.Shared;

internal sealed record RelayEndpoint(string Address, int Port);
internal sealed record WakeHelper(string Id, string Name, bool Automatic);
internal sealed record RelayGatewayInfo(string Name, int Port, string Fingerprint);
internal sealed record RelayQrGrid(int Size, string[] Rows);
internal sealed record RelayJoinCreated(string RequestId, string PollSecret, string Code, string Role, string Name, int TtlSeconds, string ApproveUri, RelayQrGrid ApproveQrGrid, string ApproveQrSvg = "");
internal sealed record RelayJoinStatus(string Status, int RemainingSeconds, string? Account, string? Role, string? Name, string? BindUri, string? GrantPubPem = null);
internal sealed record RelayJoinApproved(bool Approved, string Account, string Role, string Name);
internal sealed record RelayAccountProfileInfo(string? Account, string Role, bool IsAdmin, string? DeviceRole)
{
    // 目录管理员证书和宿主证书均不能代替已绑定管理员的控制端。
    internal bool CanUseTurn => IsAdmin && DeviceRole == "controller" && !string.IsNullOrWhiteSpace(Account);
}
internal sealed record RelayAdminAccountSummary(string Account, string Role, bool Enabled, int RecoveryCodesRemaining, long UpdatedAt, int DeviceCount, int OnlineCount);
internal sealed record RelayRegisterInviteInfo(string InviteId, string IssuedBy, string? PresetAccount, long CreatedAt, long ExpiresAt);
internal sealed record RelayAdminDashboard(IReadOnlyList<RelayAdminAccountSummary> Accounts, IReadOnlyList<RelayRegisterInviteInfo> Invites,IReadOnlyList<RelayDevice> Devices);
internal sealed record RelayIssuedRegisterInvite(string InviteId, string Token, string IssuedBy, string? PresetAccount, long CreatedAt, long ExpiresAt);
internal sealed record RelayRegisterAccountResult(RelayDevice Device, string Account, string Role, IReadOnlyList<string> RecoveryCodes);
internal sealed record RelayDevice(string Id, string Name, string Role, bool Online, RelayEndpoint? Endpoint,string? Access=null,long? ExpiresAt=null,string[]? Scopes=null,bool ReverseOnline=false,RelayGatewayInfo? Gateway=null,long? LastSeen=null,string? Version=null,string? Owner=null,bool Manageable=false)
{
    // 刷新可能重建全部行或改变排序，不能依赖旧对象、名称或行号。
    internal static int SelectionIndex(RelayDevice[] hosts,string? selectedId)
    {
        int index=Array.FindIndex(hosts,h=>string.Equals(h.Id,selectedId,StringComparison.OrdinalIgnoreCase));
        return hosts.Length==0 ? -1 : Math.Max(0,index);
    }

    // 设备名称来自远端，只保留有限的 ASCII 前缀，禁止换行及完整设备标识进入日志。
    internal static string TargetTag(string name,string id)
    {
        string prefix=new(name.Take(Math.Min(4,name.Length/2)).Where(char.IsAsciiLetterOrDigit).ToArray());
        string shortId=id.Length>=8&&id.Take(8).All(Uri.IsHexDigit)?id[..8].ToLowerInvariant():"unknown";
        return $"hostName={prefix}*** hostId={shortId}";
    }
    public string AccessLabel=>Access switch {"directory"=>"仅目录","original.control"=>"原协议控制",_=>"需另行认证"};
    private string ScopeSummary=>Scopes is {Length:>0}?" · 权限["+string.Join(",",Scopes)+"]":"";
    // 只将仍在有效期内的条目作为连接候选，连接与操作的最终裁决仍由目录和宿主执行。
    internal bool Current(long now)=>ExpiresAt is null||(ExpiresAt>now&&ExpiresAt<=253402300799L);
    private string Deadline=>ExpiresAt is >0 and <=253402300799L
        ? $" · 有效至 {DateTimeOffset.FromUnixTimeSeconds(ExpiresAt.Value).ToLocalTime():yyyy-MM-dd HH:mm:ss zzz}":"";
    private string OnlineSummary=>ReverseOnline?"公网就绪":(Online?"在线":"离线");
    public string ActivitySummary =>
        "最近活跃 "+(LastSeen is >0 and <=253402300799999L
            ? DateTimeOffset.FromUnixTimeMilliseconds(LastSeen.Value).ToLocalTime().ToString("yyyy-MM-dd HH:mm:ss")
            : "未知")+" · 版本 "+(string.IsNullOrWhiteSpace(Version)?"未知":Version);
    public string Display => $"{Name} · {AccessLabel}{ScopeSummary}{Deadline} · {OnlineSummary} · {ActivitySummary}" + (Endpoint == null ? "" : $" · {(Endpoint.Address.Contains(':')?"["+Endpoint.Address+"]":Endpoint.Address)}:{Endpoint.Port}");
}

/// <summary>设备目录只提供连接候选；宿主控制认证仍由既有会话独立处理。</summary>
internal static class RelayDirectoryClient
{
    static RelayDirectoryClient() => Diagnostic("RelayDirectoryClient loaded");

    internal static void Diagnostic(string message)
    {
#if VD_SERVER
        // 无头宿主由自己的运行目录和日志策略管理，禁止在用户的客户端目录旁写入诊断信息。
        return;
#else
        try
        {
            string path=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"AASC","VDClient","logs","relay.log");
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            File.AppendAllText(path,$"{DateTimeOffset.Now:O} {message}{Environment.NewLine}");
        }
        catch(Exception) { }
#endif
    }
    internal static async Task<WakeHelper[]> WakeOptionsAsync(Uri url, string pin, X509Certificate2 cert, string target, CancellationToken token)
    {
        string id = Guid.NewGuid().ToString("N");
        var data = await RequestAsync(url, pin, cert, new { type = "device.wake.options", id, target }, id, token);
        return data.Deserialize<WakeHelper[]>(new JsonSerializerOptions { PropertyNameCaseInsensitive = true }) ?? [];
    }

    internal static async Task<string> WakeAsync(Uri url, string pin, X509Certificate2 cert, string target, string? helper, CancellationToken token)
    {
        string id = Guid.NewGuid().ToString("N");
        var data = await RequestAsync(url, pin, cert, new { type = "device.wake", id, target, helper }, id, token);
        return data.GetProperty("status").GetString() ?? "failed";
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

    // 已绑定控制端（手机 APK）经 mTLS 审批另一台新设备的短期入网申请，审批成功后由服务端签发一次性绑定令牌。
    public static async Task<RelayJoinApproved> ApproveJoinAsync(Uri url,string? serverFingerprint,X509Certificate2 certificate,string requestId,string code,CancellationToken token)
    {
        string normalizedReq=(requestId??"").Trim().ToLowerInvariant();
        string normalizedCode=(code??"").Trim();
        if(normalizedReq.Length!=32||!normalizedReq.All(Uri.IsHexDigit)||normalizedCode.Length!=4||!normalizedCode.All(char.IsAsciiDigit))
            throw new ArgumentException("入网申请编号或 4 位确认码无效");
        string id="client-approve-"+Guid.NewGuid().ToString("N");
        var data=await RequestAsync(url,serverFingerprint,certificate,new{type="device.join.approve",id,requestId=normalizedReq,code=normalizedCode},id,token);
        bool approved=data.TryGetProperty("approved",out var ap)&&ap.ValueKind==JsonValueKind.True;
        if(!approved)throw new IOException("服务端未确认入网审批");
        string account=data.TryGetProperty("account",out var a)&&a.ValueKind==JsonValueKind.String?a.GetString()??"":"";
        string role=data.TryGetProperty("role",out var r)&&r.ValueKind==JsonValueKind.String?r.GetString()??"controller":"controller";
        string name=data.TryGetProperty("name",out var n)&&n.ValueKind==JsonValueKind.String?n.GetString()??"":"";
        return new RelayJoinApproved(true,account,role,name);
    }

    // 已绑定控制端经 mTLS 从同账号目录中移除其他设备（如离线/废弃宿主机），服务端即时断开其连接与中转。
    public static async Task RemoveDeviceAsync(Uri url,string? serverFingerprint,X509Certificate2 certificate,string deviceId,CancellationToken token)
    {
        string normalized=(deviceId??"").Replace(":","",StringComparison.Ordinal).Trim().ToLowerInvariant();
        if(normalized.Length!=64||!normalized.All(Uri.IsHexDigit))throw new ArgumentException("设备指纹无效");
        string id="client-remove-"+Guid.NewGuid().ToString("N");
        await RequestAsync(url,serverFingerprint,certificate,new{type="device.remove",id,deviceId=normalized},id,token);
    }

    // 新设备向 Relay HTTPS /join/create 创建 3 分钟短期入网申请，返回审批二维码点阵与 4 位确认码。
    public static async Task<RelayJoinCreated> CreateJoinRequestAsync(Uri relayDevicesUrl,string? serverFingerprint,string role,string name,CancellationToken token)
    {
        string cleanRole=string.Equals(role,"host",StringComparison.OrdinalIgnoreCase)?"host":"controller";
        string cleanName=new string((name??"").Trim().Where(c=>!char.IsControl(c)).Take(64).ToArray());
        if(cleanName.Length==0)cleanName="MyDevice";
        Uri endpoint=DeriveHttpEndpoint(relayDevicesUrl,"/join/create");
        using var root=await PostJoinJsonAsync(endpoint,serverFingerprint,new{role=cleanRole,name=cleanName},token);
        var el=root.RootElement;
        string requestId=el.GetProperty("requestId").GetString()??"";
        string pollSecret=el.GetProperty("pollSecret").GetString()??"";
        string code=el.GetProperty("code").GetString()??"";
        string respRole=el.TryGetProperty("role",out var r)&&r.ValueKind==JsonValueKind.String?r.GetString()??cleanRole:cleanRole;
        string respName=el.TryGetProperty("name",out var n)&&n.ValueKind==JsonValueKind.String?n.GetString()??cleanName:cleanName;
        int ttl=el.TryGetProperty("ttlSeconds",out var t)&&t.TryGetInt32(out int sec)?sec:180;
        string approveUri=el.GetProperty("approveUri").GetString()??"";
        string approveQrSvg=el.TryGetProperty("approveQrSvg",out var svg)&&svg.ValueKind==JsonValueKind.String?svg.GetString()??"":"";
        var gridEl=el.GetProperty("approveQrGrid");
        int size=gridEl.GetProperty("size").GetInt32();
        string[] rows=gridEl.GetProperty("rows").EnumerateArray().Select(item=>item.GetString()??"").ToArray();
        if(requestId.Length!=32||pollSecret.Length<16||code.Length!=4||size<21||rows.Length!=size)
            throw new IOException("服务端返回的入网二维码数据无效");
        return new RelayJoinCreated(requestId,pollSecret,code,respRole,respName,ttl,approveUri,new RelayQrGrid(size,rows),approveQrSvg);
    }

    // 新设备轮询 Relay HTTPS /join/status；审批通过后服务端单次下发 aasc-bind://v1?...（及可选只读 grantPubPem）并立即销毁申请单。
    public static async Task<RelayJoinStatus> PollJoinStatusAsync(Uri relayDevicesUrl,string? serverFingerprint,string requestId,string pollSecret,CancellationToken token)
    {
        Uri endpoint=DeriveHttpEndpoint(relayDevicesUrl,"/join/status");
        using var root=await PostJoinJsonAsync(endpoint,serverFingerprint,new{requestId,pollSecret},token);
        var el=root.RootElement;
        string status=el.TryGetProperty("status",out var st)&&st.ValueKind==JsonValueKind.String?st.GetString()??"expired":"expired";
        int rem=el.TryGetProperty("remainingSeconds",out var rm)&&rm.TryGetInt32(out int s)?s:0;
        string? account=el.TryGetProperty("account",out var ac)&&ac.ValueKind==JsonValueKind.String?ac.GetString():null;
        string? role=el.TryGetProperty("role",out var rl)&&rl.ValueKind==JsonValueKind.String?rl.GetString():null;
        string? name=el.TryGetProperty("name",out var nm)&&nm.ValueKind==JsonValueKind.String?nm.GetString():null;
        string? bindUri=el.TryGetProperty("bindUri",out var bu)&&bu.ValueKind==JsonValueKind.String?bu.GetString():null;
        string? grantPubPem=el.TryGetProperty("grantPubPem",out var gp)&&gp.ValueKind==JsonValueKind.String?gp.GetString():null;
        return new RelayJoinStatus(status,rem,account,role,name,bindUri,grantPubPem);
    }

    // 将 wss://host[:port][/basePath]/devices 派生为同源 https://host[:port][/basePath]<targetSuffix>。
    internal static Uri DeriveHttpEndpoint(Uri devicesWssUrl,string targetSuffix)
    {
        if(!TryExtractBasePath(devicesWssUrl,"/devices",out string basePath))
            throw new ArgumentException("Relay 目录地址必须为 wss://地址[:端口][/前缀]/devices");
        var builder=new UriBuilder(devicesWssUrl)
        {
            Scheme="https",
            Path=basePath+targetSuffix
        };
        if(devicesWssUrl.IsDefaultPort)builder.Port=-1;
        return builder.Uri;
    }

    private static async Task<JsonDocument> PostJoinJsonAsync(Uri endpoint,string? serverFingerprint,object payload,CancellationToken token)
    {
        using var handler=new SocketsHttpHandler{AllowAutoRedirect=false};
        handler.SslOptions.RemoteCertificateValidationCallback=CertificateValidator(serverFingerprint);
        using var client=new HttpClient(handler){Timeout=TimeSpan.FromSeconds(12)};
        using var content=new StringContent(JsonSerializer.Serialize(payload),Encoding.UTF8,"application/json");
        using var response=await client.PostAsync(endpoint,content,token);
        string body=await response.Content.ReadAsStringAsync(token);
        if(body.Length>512*1024)throw new IOException("服务端入网接口响应过大");
        if(!response.IsSuccessStatusCode)
        {
            string code=TryReadErrorCode(body);
            throw new IOException(MapDirectoryError(code,$"服务端入网接口返回 {(int)response.StatusCode}"));
        }
        return JsonDocument.Parse(body);
    }

    private static string TryReadErrorCode(string jsonText)
    {
        try
        {
            using var doc=JsonDocument.Parse(jsonText);
            if(doc.RootElement.TryGetProperty("error",out var err)&&err.ValueKind==JsonValueKind.String)
                return err.GetString()??"";
        }
        catch { }
        return "";
    }

    private static string MapDirectoryError(string? code,string fallback) => code switch
    {
        "join_disabled" => "服务端未开启扫码审批入网，或尚未部署新版本 Relay",
        "join_not_found" => "入网申请不存在或已过期，请重新生成二维码",
        "join_code_mismatch" => "4 位确认码不匹配，请核对新设备屏幕后重试",
        "rate_limited" => "请求过于频繁，请稍后再试",
        "too_many_pending" => "当前等待审批的申请过多，请稍后再试",
        "invalid_role" => "设备角色无效",
        "forbidden" => "当前账号无权执行此操作（管理员角色仅可管理普通用户，且需由服务器 SSH 控制台授权）",
        "device_not_found" => "该公网电脑不存在或已被删除",
        "account_disabled" => "当前账号已停用",
        "invite_invalid" => "注册邀请码无效、已过期或已失效，请让管理员重新生成二维码",
        "account_exists" => "该账号名已存在，请更换其他账号名",
        "account_mismatch" => "输入的账号名与管理员邀请码指定的账号不一致",
        "weak_password" => "口令长度不足，请设置 10 至 128 位字符",
        "invalid_totp_secret" => "两步认证密钥格式无效",
        "totp_verification_failed" => "两步认证 6 位动态码校验失败，请检查设备系统时间是否准确",
        "account_not_found" => "目标账号不存在",
        "invite_not_found" => "该注册邀请不存在或已过期",
        "invalid_account" => "账号名格式无效（需 2~32 位小写字母、数字、点、下划线或连字符，且以字母或数字开头）",
        "identity_in_use" => "当前设备证书已绑定其他账号，请先解除绑定后再试",
        _ => fallback
    };

    internal static async Task<RelayRegisterAccountResult> RegisterWithInviteAsync(
        Uri directoryUrl,string? serverFingerprint,X509Certificate2 certificate,
        string inviteToken,string account,string password,string totpSecret,string totp,string name,CancellationToken token)
    {
        Uri enrollUrl=DeriveEndpoint(directoryUrl,"/devices","/enroll");
        string id=Guid.NewGuid().ToString("N");
        var data=await RequestPathAsync(enrollUrl,"/enroll",serverFingerprint,certificate,
            new{type="account.register",id,inviteToken,account,password,totpSecret,totp,name},id,token);
        var (device,owner)=ParseEnrollResult(data);
        string registeredAccount=data.TryGetProperty("account",out var a)&&a.ValueKind==JsonValueKind.String?a.GetString()??owner:owner;
        string role=data.TryGetProperty("role",out var r)&&r.ValueKind==JsonValueKind.String?r.GetString()??"user":"user";
        var recoveryCodes=new List<string>();
        if(data.TryGetProperty("recoveryCodes",out var rc)&&rc.ValueKind==JsonValueKind.Array)
        {
            foreach(var item in rc.EnumerateArray())
            {
                if(item.ValueKind==JsonValueKind.String&&!string.IsNullOrWhiteSpace(item.GetString()))
                    recoveryCodes.Add(item.GetString()!);
            }
        }
        return new RelayRegisterAccountResult(device,registeredAccount,role,recoveryCodes);
    }

    internal static async Task<RelayAccountProfileInfo> GetAccountProfileAsync(
        Uri directoryUrl,string? serverFingerprint,X509Certificate2 certificate,CancellationToken token)
    {
        string id=Guid.NewGuid().ToString("N");
        var data=await RequestAsync(directoryUrl,serverFingerprint,certificate,new{type="account.profile",id},id,token);
        string? account=data.TryGetProperty("account",out var a)&&a.ValueKind==JsonValueKind.String?a.GetString():null;
        string role=data.TryGetProperty("role",out var r)&&r.ValueKind==JsonValueKind.String?r.GetString()??"user":"user";
        bool isAdmin=data.TryGetProperty("isAdmin",out var adm)&&adm.ValueKind==JsonValueKind.True;
        string? deviceRole=data.TryGetProperty("deviceRole",out var dr)&&dr.ValueKind==JsonValueKind.String?dr.GetString():null;
        return new RelayAccountProfileInfo(account,role,isAdmin,deviceRole);
    }

    internal static async Task<RelayAdminDashboard> AdminListAccountsAsync(
        Uri directoryUrl,string? serverFingerprint,X509Certificate2 certificate,CancellationToken token)
    {
        string id=Guid.NewGuid().ToString("N");
        var data=await RequestAsync(directoryUrl,serverFingerprint,certificate,new{type="admin.account.list",id},id,token);
        var opts=new JsonSerializerOptions{PropertyNameCaseInsensitive=true};
        var accounts=data.TryGetProperty("accounts",out var aEl)
            ?JsonSerializer.Deserialize<List<RelayAdminAccountSummary>>(aEl,opts)??new()
            :new List<RelayAdminAccountSummary>();
        var invites=data.TryGetProperty("invites",out var iEl)
            ?JsonSerializer.Deserialize<List<RelayRegisterInviteInfo>>(iEl,opts)??new()
            :new List<RelayRegisterInviteInfo>();
        var devices=data.TryGetProperty("devices",out var rows)
            ? JsonSerializer.Deserialize<List<RelayDevice>>(rows,opts)??new() : new List<RelayDevice>();
        return new RelayAdminDashboard(accounts,invites,devices);
    }

    internal static async Task AdminDeviceAsync(Uri url,string pin,X509Certificate2 certificate,
        string deviceId,bool revoke,CancellationToken token)
    {
        string id=Guid.NewGuid().ToString("N");
        string type=revoke?"admin.device.revoke":"admin.device.kick";
        await RequestAsync(url,pin,certificate,new {type,id,deviceId},id,token);
    }

    internal static async Task AdminSetAccountEnabledAsync(
        Uri directoryUrl,string? serverFingerprint,X509Certificate2 certificate,string account,bool enabled,CancellationToken token)
    {
        string id=Guid.NewGuid().ToString("N");
        await RequestAsync(directoryUrl,serverFingerprint,certificate,
            new{type="admin.account.setEnabled",id,account,enabled},id,token);
    }

    internal static async Task<RelayIssuedRegisterInvite> AdminCreateInviteAsync(
        Uri directoryUrl,string? serverFingerprint,X509Certificate2 certificate,string? presetAccount,int ttlSeconds,CancellationToken token)
    {
        string id=Guid.NewGuid().ToString("N");
        var data=await RequestAsync(directoryUrl,serverFingerprint,certificate,
            new{type="admin.invite.create",id,presetAccount=string.IsNullOrWhiteSpace(presetAccount)?null:presetAccount.Trim().ToLowerInvariant(),ttlSeconds},id,token);
        return JsonSerializer.Deserialize<RelayIssuedRegisterInvite>(data,new JsonSerializerOptions{PropertyNameCaseInsensitive=true})
            ??throw new IOException("设备目录返回邀请格式无效");
    }

    internal static async Task AdminRevokeInviteAsync(
        Uri directoryUrl,string? serverFingerprint,X509Certificate2 certificate,string inviteId,CancellationToken token)
    {
        string id=Guid.NewGuid().ToString("N");
        await RequestAsync(directoryUrl,serverFingerprint,certificate,
            new{type="admin.invite.revoke",id,inviteId},id,token);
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
    /// Windows Schannel 使用可访问的用户密钥容器；Linux / Android 使用内存态密钥。
    /// </summary>
    internal static X509KeyStorageFlags TlsKeyStorageFlags =>
        OperatingSystem.IsWindows() ? X509KeyStorageFlags.UserKeySet : X509KeyStorageFlags.EphemeralKeySet;

    internal static ClientWebSocket CreateSocket(Uri url,string expectedPath,string? serverFingerprint,X509Certificate2 certificate)
    {
        if(!TryExtractBasePath(url,expectedPath,out _))throw new ArgumentException("需要有效的 WSS 地址和路径");
        var validator=CertificateValidator(serverFingerprint);
        var socket=new ClientWebSocket();
        // 保留系统代理设置。Windows 公网网络可能只能经系统代理访问 Relay；强制直连会
        // 进入另一条 TLS 路径并报告“没有识别提供给安全包的凭证”。
        // 版本只用于状态展示，身份和权限继续由双向 TLS 与目录校验。
        var assembly=typeof(RelayDirectoryClient).Assembly;
        string version=assembly.GetName().Version?.ToString()??"unknown";
        var build=System.Reflection.CustomAttributeExtensions.GetCustomAttribute<System.Reflection.AssemblyInformationalVersionAttribute>(assembly)?.InformationalVersion;
        if(build?.Split('+') is [var release,var revision] && revision.Length>=8 && revision.Take(8).All(Uri.IsHexDigit))
            version=release+"+"+revision[..8];
#if ANDROID
        version=global::Android.App.Application.Context.PackageManager?.GetPackageInfo(
            global::Android.App.Application.Context.PackageName!, (global::Android.Content.PM.PackageInfoFlags)0)?.VersionName??version;
#endif
        socket.Options.SetRequestHeader("X-VD-Version",version);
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
        Diagnostic($"start path={expectedPath} pin={(string.IsNullOrWhiteSpace(serverFingerprint)?"none":"configured")}");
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
        if(root.GetProperty("type").GetString()!="device.result" || root.GetProperty("id").GetString()!=id)
        {
            string? errCode=root.TryGetProperty("error",out var err)&&err.ValueKind==JsonValueKind.String?err.GetString():null;
            throw new IOException(MapDirectoryError(errCode,"设备目录拒绝请求"));
        }
        return root.GetProperty("data").Clone();
    }
}
