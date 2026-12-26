using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.Json;

namespace VirtualDesktopClient.Shared;

/// <summary>解析由 Relay CLI 生成的一次性扫码绑定 URI（aasc-bind://v1?...），绝不含口令或永久 2FA 密钥。</summary>
internal sealed record RelayBindUri(Uri Relay, string Pin, string Stun, string Token, string Role)
{
    internal static RelayBindUri Parse(string? raw)
    {
        string text = (raw ?? "").Trim();
        if (text.Length is < 24 or > 1024 || !text.StartsWith("aasc-bind://v1?", StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("无效的公网绑定二维码内容");
        string query = text["aasc-bind://v1?".Length..];
        var map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (string pair in query.Split('&', StringSplitOptions.RemoveEmptyEntries))
        {
            int eq = pair.IndexOf('=');
            if (eq <= 0) continue;
            string k = Uri.UnescapeDataString(pair[..eq]);
            string v = Uri.UnescapeDataString(pair[(eq + 1)..]);
            map[k] = v;
        }
        if (!map.TryGetValue("relay", out string? relayRaw) || !Uri.TryCreate(relayRaw, UriKind.Absolute, out var relay) ||
            !RelayDirectoryClient.TryExtractBasePath(relay, "/devices", out _))
            throw new ArgumentException("绑定码中的 Relay 地址无效");
        string pinRaw = map.TryGetValue("pin", out string? p) ? p.Trim() : "";
        string pin = NormalizeRelayPin(pinRaw, relay);
        if (!map.TryGetValue("token", out string? token) || token.Length is < 32 or > 128 ||
            !token.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_'))
            throw new ArgumentException("绑定码中的一次性令牌无效");
        string role = map.TryGetValue("role", out string? r) && !string.IsNullOrWhiteSpace(r) ? r.Trim().ToLowerInvariant() : "controller";
        if (role is not ("controller" or "host"))
            throw new ArgumentException("绑定码角色无效");
        string stun = map.TryGetValue("stun", out string? s) ? s.Trim() : "";
        if (stun.Length > 128 || stun.Any(char.IsControl) || stun.Any(char.IsWhiteSpace) ||
            (stun.Length > 0 && !stun.StartsWith("stun:", StringComparison.OrdinalIgnoreCase)))
            throw new ArgumentException("绑定码中的 STUN 地址无效");
        return new RelayBindUri(relay, pin, stun, token, role);
    }

    internal static string NormalizeRelayPin(string? raw, Uri relay)
    {
        string trimmed = (raw ?? "").Trim();
        if (trimmed.Equals("ca", StringComparison.OrdinalIgnoreCase) &&
            relay.HostNameType == UriHostNameType.Dns && relay.Host.Contains('.'))
            return "ca";
        string hex = trimmed.Replace(":", "", StringComparison.Ordinal);
        if (hex.Length != 64 || !hex.All(Uri.IsHexDigit))
            throw new ArgumentException("Relay 证书校验需填 ca（公网域名）或 64 位 SHA-256 指纹");
        return hex.ToLowerInvariant();
    }
}

/// <summary>解析由浏览器 /join 页或新设备生成的入网审批二维码（aasc-approve://v1?...），不含任何凭据或 4 位确认码（兼容旧码可选 code）。</summary>
internal sealed record RelayApproveUri(Uri Relay, string RequestId, string Role, string Name, string? Code = null)
{
    internal static RelayApproveUri Parse(string? raw)
    {
        string text = (raw ?? "").Trim();
        if (text.Length is < 24 or > 1024 || !text.StartsWith("aasc-approve://v1?", StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("无效的新设备入网审批二维码内容");
        string query = text["aasc-approve://v1?".Length..];
        var map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (string pair in query.Split('&', StringSplitOptions.RemoveEmptyEntries))
        {
            int eq = pair.IndexOf('=');
            if (eq <= 0) continue;
            string k = Uri.UnescapeDataString(pair[..eq]);
            string v = Uri.UnescapeDataString(pair[(eq + 1)..]);
            map[k] = v;
        }
        if (!map.TryGetValue("relay", out string? relayRaw) || !Uri.TryCreate(relayRaw, UriKind.Absolute, out var relay) ||
            !RelayDirectoryClient.TryExtractBasePath(relay, "/devices", out _))
            throw new ArgumentException("审批码中的 Relay 地址无效");
        if (!map.TryGetValue("req", out string? reqRaw) || reqRaw.Length != 32 || !reqRaw.All(Uri.IsHexDigit))
            throw new ArgumentException("审批码中的申请编号无效");
        string role = map.TryGetValue("role", out string? r) && !string.IsNullOrWhiteSpace(r) ? r.Trim().ToLowerInvariant() : "controller";
        if (role is not ("controller" or "host"))
            throw new ArgumentException("审批码中的设备角色无效");
        string? code = null;
        if (map.TryGetValue("code", out string? codeRaw) && !string.IsNullOrEmpty(codeRaw))
        {
            if (codeRaw.Length != 4 || !codeRaw.All(char.IsAsciiDigit))
                throw new ArgumentException("审批码中的 4 位确认码无效");
            code = codeRaw;
        }
        string rawName = map.TryGetValue("name", out string? n) ? n : "";
        string name = new string(rawName.Trim().Where(c => !char.IsControl(c)).Take(64).ToArray());
        if (name.Length == 0) name = "新设备";
        return new RelayApproveUri(relay, reqRaw.ToLowerInvariant(), role, name, code);
    }

    internal static bool SameRelayEndpoint(Uri a, Uri b)
        => string.Equals(a.Scheme, b.Scheme, StringComparison.OrdinalIgnoreCase)
        && string.Equals(a.Host, b.Host, StringComparison.OrdinalIgnoreCase)
        && a.Port == b.Port
        && string.Equals(a.AbsolutePath, b.AbsolutePath, StringComparison.Ordinal);
}

/// <summary>解析/生成由管理员 APK 签发的一次性普通用户注册邀请码（aasc-register-invite://v1?...）。</summary>
internal sealed record RelayRegisterInviteUri(Uri Relay, string Pin, string Stun, string Token, string? PresetAccount = null)
{
    internal const string Prefix = "aasc-register-invite://v1?";

    internal static RelayRegisterInviteUri Parse(string? raw)
    {
        string text = (raw ?? "").Trim();
        if (text.Length is < 24 or > 1024 || !text.StartsWith(Prefix, StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("无效的管理员注册邀请二维码内容");
        string query = text[Prefix.Length..];
        var map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (string pair in query.Split('&', StringSplitOptions.RemoveEmptyEntries))
        {
            int eq = pair.IndexOf('=');
            if (eq <= 0) continue;
            string k = Uri.UnescapeDataString(pair[..eq]);
            string v = Uri.UnescapeDataString(pair[(eq + 1)..]);
            map[k] = v;
        }
        if (!map.TryGetValue("relay", out string? relayRaw) || !Uri.TryCreate(relayRaw, UriKind.Absolute, out var relay) ||
            !RelayDirectoryClient.TryExtractBasePath(relay, "/devices", out _))
            throw new ArgumentException("注册邀请码中的 Relay 地址无效");
        string pinRaw = map.TryGetValue("pin", out string? p) ? p.Trim() : "";
        string pin = RelayBindUri.NormalizeRelayPin(pinRaw, relay);
        if (!map.TryGetValue("token", out string? token) || token.Length is < 32 or > 128 ||
            !token.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_'))
            throw new ArgumentException("注册邀请码中的一次性令牌无效");
        string stun = map.TryGetValue("stun", out string? s) ? s.Trim() : "";
        if (stun.Length > 128 || stun.Any(char.IsControl) || stun.Any(char.IsWhiteSpace) ||
            (stun.Length > 0 && !stun.StartsWith("stun:", StringComparison.OrdinalIgnoreCase)))
            throw new ArgumentException("注册邀请码中的 STUN 地址无效");
        string? preset = map.TryGetValue("account", out string? acct) && !string.IsNullOrWhiteSpace(acct)
            ? acct.Trim().ToLowerInvariant()
            : null;
        return new RelayRegisterInviteUri(relay, pin, stun, token, preset);
    }

    internal static string Format(Uri relay, string pin, string stun, string token, string? presetAccount = null)
    {
        var parts = new List<string>
        {
            "relay=" + Uri.EscapeDataString(relay.AbsoluteUri),
            "pin=" + Uri.EscapeDataString(pin),
            "token=" + Uri.EscapeDataString(token)
        };
        if (!string.IsNullOrWhiteSpace(stun))
            parts.Add("stun=" + Uri.EscapeDataString(stun.Trim()));
        if (!string.IsNullOrWhiteSpace(presetAccount))
            parts.Add("account=" + Uri.EscapeDataString(presetAccount.Trim().ToLowerInvariant()));
        return Prefix + string.Join("&", parts);
    }
}

internal enum GatewayTofuStatus { Trusted, FirstUse, Changed }

internal sealed record RelayAccountProfile(
    int Version,
    string RelayUrl,
    string RelayPin,
    string StunUrl,
    string Account,
    string DeviceId,
    string DeviceName,
    Dictionary<string, string>? PinnedGateways = null,
    bool AllowTurnFallback = false,
    string? TotpSecret = null);

/// <summary>本机公网身份与绑定状态管理：自动生成私有 ECDSA P-256 设备证书，严禁保存账号口令或 2FA 验证码。</summary>
internal sealed class RelayAccountStore
{
    internal const string DefaultPublicRelayHost = "c.aasc.us";
    internal const string DefaultPublicRelayUrl = "wss://c.aasc.us/vd-relay/devices";
    internal const string DefaultPublicStunUrl = "stun:c.aasc.us:443";
    // 默认公网 IPv4（443 自签证书）SHA-256 指纹：仅用于默认域名 c.aasc.us（ca）在 Windows 10 等不支持 TLS 1.3 环境握手失败时经 DNS 解析 IPv4 后受控回退。
    internal const string DefaultPublicRelayIpPin = "6ef44abbde5021a2e9be625177ec0801ca61ec1dd1e009a8f67b4c8978ca51b4";

    /// <summary>当默认公网域名 c.aasc.us（pin=ca）发生 TLS 握手失败时，通过 DNS 解析 IPv4 并返回配套固定指纹；非默认域名或非 ca 指纹绝不触发。</summary>
    internal static async Task<(Uri RelayUrl, string Pin)?> TryResolveDefaultPublicRelayIpEndpointAsync(
        Uri relayUri,
        string normalizedPin,
        CancellationToken token,
        Func<string, CancellationToken, Task<IPAddress[]>>? dnsResolver = null)
    {
        if (relayUri == null ||
            !string.Equals(relayUri.Host, DefaultPublicRelayHost, StringComparison.OrdinalIgnoreCase) ||
            !string.Equals(normalizedPin, "ca", StringComparison.OrdinalIgnoreCase))
        {
            return null;
        }
        IPAddress[] addresses;
        try
        {
            dnsResolver ??= static (host, ct) => Dns.GetHostAddressesAsync(host, ct);
            addresses = await dnsResolver(relayUri.Host, token).ConfigureAwait(false);
        }
        catch
        {
            return null;
        }
        IPAddress? ipv4 = addresses.FirstOrDefault(static a => a.AddressFamily == AddressFamily.InterNetwork);
        if (ipv4 == null) return null;
        var builder = new UriBuilder(relayUri) { Host = ipv4.ToString() };
        if (relayUri.IsDefaultPort) builder.Port = -1;
        return (builder.Uri, DefaultPublicRelayIpPin);
    }

    private readonly string directory;
    private readonly string profilePath;
    private readonly string pfxPath;
    private readonly string pwdPath;

    internal RelayAccountStore(string directory)
    {
        this.directory = Path.GetFullPath(directory);
        profilePath = Path.Combine(this.directory, "profile.json");
        pfxPath = Path.Combine(this.directory, "device.pfx");
        pwdPath = Path.Combine(this.directory, "device.pwd");
    }

    internal string CertificatePath => pfxPath;

    internal RelayAccountProfile? LoadProfile()
    {
        if (!File.Exists(profilePath)) return null;
        try
        {
            var info = new FileInfo(profilePath);
            if (info.Length is < 2 or > 65536) return null;
            var profile = JsonSerializer.Deserialize<RelayAccountProfile>(File.ReadAllBytes(profilePath),
                new JsonSerializerOptions { PropertyNameCaseInsensitive = true });
            if (profile == null || profile.Version != 1 || string.IsNullOrWhiteSpace(profile.RelayUrl) ||
                string.IsNullOrWhiteSpace(profile.Account) || string.IsNullOrWhiteSpace(profile.DeviceId))
                return null;
            if (!File.Exists(pfxPath) || !File.Exists(pwdPath)) return null;
            return profile;
        }
        catch { return null; }
    }

    internal (X509Certificate2 Certificate, string DeviceId) EnsureCertificate(string commonName = "aasc-vd-device")
    {
        Directory.CreateDirectory(directory);
        if (File.Exists(pfxPath) && File.Exists(pwdPath))
        {
            try
            {
                string pwd = File.ReadAllText(pwdPath, Encoding.UTF8).Trim();
                X509Certificate2 loaded = X509CertificateLoader.LoadPkcs12FromFile(pfxPath, pwd, RelayDirectoryClient.TlsKeyStorageFlags);
                if (loaded.HasPrivateKey && DateTime.UtcNow >= loaded.NotBefore.ToUniversalTime() &&
                    DateTime.UtcNow <= loaded.NotAfter.ToUniversalTime().AddDays(-1))
                {
                    string fp = Convert.ToHexString(SHA256.HashData(loaded.RawData)).ToLowerInvariant();
                    return (loaded, fp);
                }
                loaded.Dispose();
                throw new InvalidDataException("现有公网设备证书已过期或缺少私钥，请重新绑定公网 Relay");
            }
            catch (InvalidDataException) { throw; }
            catch (Exception error)
            {
                // 已有绑定身份不能因为一次加载异常而自动重生成；重生成会改变设备身份，
                // 也可能在 Windows 安全软件暂时锁定临时文件时反复触发拒绝访问。
                throw new InvalidDataException("现有公网设备证书无法加载，请关闭其他客户端后重试或重新绑定公网 Relay", error);
            }
        }
        return GenerateAndSaveCertificate(commonName);
    }

    private (X509Certificate2 Certificate, string DeviceId) GenerateAndSaveCertificate(string commonName)
    {
        Directory.CreateDirectory(directory);
        string safeCn = new string((commonName ?? "aasc-vd-device").Where(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_' or '.').Take(48).ToArray());
        if (safeCn.Length == 0) safeCn = "aasc-vd-device";
        using var ecdsa = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var req = new CertificateRequest("CN=" + safeCn, ecdsa, HashAlgorithmName.SHA256);
        req.CertificateExtensions.Add(new X509BasicConstraintsExtension(false, false, 0, false));
        req.CertificateExtensions.Add(new X509KeyUsageExtension(X509KeyUsageFlags.DigitalSignature, false));
        var now = DateTimeOffset.UtcNow;
        using var self = req.CreateSelfSigned(now.AddMinutes(-5), now.AddYears(10));
        string password = Convert.ToHexString(RandomNumberGenerator.GetBytes(24)).ToLowerInvariant();
        byte[] pfxBytes = self.Export(X509ContentType.Pfx, password);
        WritePrivateFile(pwdPath, Encoding.UTF8.GetBytes(password));
        WritePrivateFile(pfxPath, pfxBytes);
        var ephemeral = X509CertificateLoader.LoadPkcs12(pfxBytes, password, RelayDirectoryClient.TlsKeyStorageFlags);
        string fp = Convert.ToHexString(SHA256.HashData(ephemeral.RawData)).ToLowerInvariant();
        return (ephemeral, fp);
    }

    internal async Task<RelayAccountProfile> BindWithUriAsync(RelayBindUri bind, string deviceName, CancellationToken cancel)
    {
        string cleanName = NormalizeDeviceName(deviceName);
        var (cert, deviceId) = EnsureCertificate(cleanName);
        using (cert)
        {
            var (_, owner) = await RelayDirectoryClient.EnrollWithTokenAsync(
                bind.Relay, bind.Pin, cert, bind.Token, cleanName, bind.Role, cancel);
            var profile = new RelayAccountProfile(1, bind.Relay.AbsoluteUri, bind.Pin, bind.Stun, owner, deviceId, cleanName, new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase));
            SaveProfile(profile);
            return profile;
        }
    }

    internal async Task<RelayAccountProfile> BindWith2FaAsync(
        Uri relay, string relayPin, string stunUrl, string account, string password,
        string? totp, string? recoveryCode, string deviceName, CancellationToken cancel)
    {
        if (!RelayDirectoryClient.TryExtractBasePath(relay, "/devices", out _))
            throw new ArgumentException("Relay 目录地址必须为 wss://地址[:端口][/前缀]/devices");
        string pin = RelayBindUri.NormalizeRelayPin(relayPin, relay);
        string cleanName = NormalizeDeviceName(deviceName);
        var (cert, deviceId) = EnsureCertificate(cleanName);
        using (cert)
        {
            var (_, owner) = await RelayDirectoryClient.EnrollAsync(
                relay, pin, cert, account.Trim(), password, totp?.Trim(), cleanName, "controller", cancel, recoveryCode?.Trim());
            var profile = new RelayAccountProfile(1, relay.AbsoluteUri, pin, stunUrl.Trim(), owner, deviceId, cleanName, new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase));
            SaveProfile(profile);
            return profile;
        }
    }

    /// <summary>扫码消费管理员一次性注册邀请：自动生成 TOTP 密钥与本机 mTLS 证书，一步建号并绑定本机，可选在本机保存 2FA 密钥。</summary>
    internal async Task<(RelayAccountProfile Profile, IReadOnlyList<string> RecoveryCodes, string TotpSecret)> RegisterWithInviteAsync(
        RelayRegisterInviteUri invite, string account, string password, string deviceName,
        bool saveLocalTotp, string? customTotpSecret, CancellationToken cancel)
    {
        string cleanName = NormalizeDeviceName(deviceName);
        string totpSecret;
        if (!string.IsNullOrWhiteSpace(customTotpSecret))
        {
            if (!TotpUtility.TryParseSecretOrUri(customTotpSecret, out totpSecret))
                throw new ArgumentException("自定义两步认证密钥格式无效（需为 Base32 密钥或 otpauth:// 链接）");
        }
        else
        {
            totpSecret = TotpUtility.GenerateSecret();
        }
        string totpCode = TotpUtility.ComputeCode(totpSecret);
        var (cert, deviceId) = EnsureCertificate(cleanName);
        using (cert)
        {
            var result = await RelayDirectoryClient.RegisterWithInviteAsync(
                invite.Relay, invite.Pin, cert, invite.Token, account.Trim().ToLowerInvariant(),
                password, totpSecret, totpCode, cleanName, cancel);
            var profile = new RelayAccountProfile(
                1,
                invite.Relay.AbsoluteUri,
                invite.Pin,
                invite.Stun,
                result.Account,
                deviceId,
                cleanName,
                new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase),
                AllowTurnFallback: false,
                TotpSecret: saveLocalTotp ? totpSecret : null);
            SaveProfile(profile);
            return (profile, result.RecoveryCodes, totpSecret);
        }
    }

    /// <summary>在本机私密配置中保存或清除两步认证（TOTP）密钥，支持直接输入 Base32 密钥或 otpauth:// URI。</summary>
    internal RelayAccountProfile? SetTotpSecret(string? secretOrUri)
    {
        var profile = LoadProfile();
        if (profile == null) return null;
        string? normalized = null;
        if (!string.IsNullOrWhiteSpace(secretOrUri))
        {
            if (!TotpUtility.TryParseSecretOrUri(secretOrUri, out string parsed))
                throw new ArgumentException("无效的两步认证密钥或 otpauth:// 链接");
            normalized = parsed;
        }
        var updated = profile with { TotpSecret = normalized };
        SaveProfile(updated);
        return updated;
    }

    internal GatewayTofuStatus CheckGatewayTofu(string hostId, string gatewayFingerprint)
    {
        string h = hostId.Replace(":", "", StringComparison.Ordinal).ToLowerInvariant();
        string g = gatewayFingerprint.Replace(":", "", StringComparison.Ordinal).ToLowerInvariant();
        var profile = LoadProfile();
        if (profile?.PinnedGateways == null || !profile.PinnedGateways.TryGetValue(h, out string? existing))
            return GatewayTofuStatus.FirstUse;
        return string.Equals(existing, g, StringComparison.OrdinalIgnoreCase)
            ? GatewayTofuStatus.Trusted
            : GatewayTofuStatus.Changed;
    }

    internal void AcceptGatewayPin(string hostId, string gatewayFingerprint)
    {
        var profile = LoadProfile();
        if (profile == null) return;
        string h = hostId.Replace(":", "", StringComparison.Ordinal).ToLowerInvariant();
        string g = gatewayFingerprint.Replace(":", "", StringComparison.Ordinal).ToLowerInvariant();
        var map = new Dictionary<string, string>(profile.PinnedGateways ?? new(), StringComparer.OrdinalIgnoreCase)
        {
            [h] = g
        };
        SaveProfile(profile with { PinnedGateways = map });
    }

    /// <summary>持久化「是否允许回退 Relay/TURN 中转」偏好（默认 false，仅尝试 UDP 直达）。</summary>
    internal void SetAllowTurnFallback(bool allow)
    {
        var profile = LoadProfile();
        if (profile == null || profile.AllowTurnFallback == allow) return;
        SaveProfile(profile with { AllowTurnFallback = allow });
    }

    internal void Unbind()
    {
        foreach (string p in new[] { profilePath, pfxPath, pwdPath })
        {
            try { if (File.Exists(p)) File.Delete(p); } catch { }
        }
    }

    private void SaveProfile(RelayAccountProfile profile)
    {
        Directory.CreateDirectory(directory);
        byte[] data = JsonSerializer.SerializeToUtf8Bytes(profile, new JsonSerializerOptions { WriteIndented = true });
        WritePrivateFile(profilePath, data);
    }

    private static string NormalizeDeviceName(string? name)
    {
        string cleaned = new string((name ?? "").Trim().Where(c => !char.IsControl(c)).Take(64).ToArray());
        return cleaned.Length > 0 ? cleaned : "MyDevice";
    }

    private static void WritePrivateFile(string path, byte[] bytes)
    {
        // 绑定页可能被旧窗口和新窗口同时打开；跨进程串行写入，避免一个进程替换
        // device.pfx/device.pwd 时另一个进程的临时文件被系统拒绝或处于短暂锁定状态。
        using var mutex = new Mutex(false, @"Local\AASC-VDClient-RelayIdentity");
        bool locked = false;
        try
        {
            locked = mutex.WaitOne(TimeSpan.FromSeconds(5));
            if (!locked) throw new IOException("公网身份文件正在被另一个客户端实例写入，请关闭其他客户端后重试");
            Exception? last = null;
            for (int attempt = 0; attempt < 4; attempt++)
            {
                string tmp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
                try
                {
                    File.WriteAllBytes(tmp, bytes);
                    if (!OperatingSystem.IsWindows())
                    {
                        try { File.SetUnixFileMode(tmp, UnixFileMode.UserRead | UnixFileMode.UserWrite); } catch { }
                    }
                    File.Move(tmp, path, true);
                    return;
                }
                catch (Exception error) when (error is IOException or UnauthorizedAccessException)
                {
                    last = error;
                    try { if (File.Exists(tmp)) File.Delete(tmp); } catch { }
                    Thread.Sleep(75 * (attempt + 1));
                }
            }
            throw new IOException("无法写入公网身份文件，请确认客户端目录可写并关闭其他客户端实例", last);
        }
        finally { if (locked) mutex.ReleaseMutex(); }
    }
}
