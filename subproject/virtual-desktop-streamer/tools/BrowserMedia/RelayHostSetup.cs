using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.Json;
using VirtualDesktopClient.Shared;

namespace Aasc.Streamer.BrowserMedia;

internal sealed record RelayHostSetupResult(string Owner, string HostName, string HostDeviceId, string GatewayFingerprint, string GatewayConfigPath, string RelayConfigPath);

/// <summary>宿主一键公网绑定向导：自动生成 host.pfx / gateway.pfx、完成 /enroll 绑定并写出 original-gateway.json 与 original-relay.json。</summary>
internal static class RelayHostSetup
{
    internal static async Task<int> Run(string[] args)
    {
        var opts = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        for (int i = 1; i + 1 < args.Length; i += 2)
        {
            if (!args[i].StartsWith("--", StringComparison.Ordinal)) return Usage();
            opts[args[i][2..]] = args[i + 1];
        }
        if (!opts.TryGetValue("dir", out string? dir) || string.IsNullOrWhiteSpace(dir) ||
            !opts.TryGetValue("grant-pub", out string? grantPub) || !File.Exists(grantPub) ||
            !opts.TryGetValue("plugin-token", out string? pluginToken) || !File.Exists(pluginToken))
            return Usage();

        string hostName = opts.TryGetValue("name", out string? n) && !string.IsNullOrWhiteSpace(n) ? n.Trim() : Environment.MachineName;
        string gatewayName = opts.TryGetValue("gateway-name", out string? gn) && !string.IsNullOrWhiteSpace(gn) ? gn.Trim() : "gateway.local";
        int gatewayPort = opts.TryGetValue("gateway-port", out string? gp) && int.TryParse(gp, out int parsedPort) && parsedPort is >= 1024 and <= 65535 ? parsedPort : 38961;
        string listenAddress = opts.TryGetValue("listen", out string? la) && !string.IsNullOrWhiteSpace(la) ? la.Trim() : "127.0.0.1";

        RelayHostSetupResult result;
        if (opts.TryGetValue("bind-uri", out string? rawUri) && !string.IsNullOrWhiteSpace(rawUri))
        {
            try
            {
                result = await SetupWithBindUriAsync(dir, grantPub, pluginToken, rawUri, hostName, gatewayName, gatewayPort, listenAddress);
            }
            catch (ArgumentException ex)
            {
                Console.Error.WriteLine("绑定失败：" + ex.Message);
                return 2;
            }
        }
        else if (opts.TryGetValue("relay", out string? rawRelay) && Uri.TryCreate(rawRelay, UriKind.Absolute, out var rUri))
        {
            if (!opts.TryGetValue("account", out string? acct) || !opts.TryGetValue("password", out string? acctPwd) || !opts.TryGetValue("totp", out string? totp))
                return Usage();
            string relayPin = RelayBindUri.NormalizeRelayPin(opts.TryGetValue("pin", out string? p) ? p : "ca", rUri);
            result = await SetupCoreAsync(dir, grantPub, pluginToken, rUri, relayPin, hostName, gatewayName, gatewayPort, listenAddress,
                (cert, cancel) => RelayDirectoryClient.EnrollAsync(rUri, relayPin, cert, acct, acctPwd, totp, hostName, "host", cancel), default);
        }
        else return Usage();

        Console.WriteLine($"宿主公网绑定完成！账号：{result.Owner}，宿主名：{result.HostName}");
        Console.WriteLine($"  宿主设备指纹：{result.HostDeviceId}");
        Console.WriteLine($"  网关证书指纹：{result.GatewayFingerprint}（SAN={gatewayName}:{gatewayPort}）");
        Console.WriteLine($"  已写出：{result.GatewayConfigPath} 与 {result.RelayConfigPath}");
        return 0;
    }

    internal static Task<RelayHostSetupResult> SetupWithBindUriAsync(
        string dir, string grantPubPath, string pluginTokenPath, string rawBindUri,
        string hostName, string gatewayName = "gateway.local", int gatewayPort = 38961,
        string listenAddress = "127.0.0.1", CancellationToken cancel = default)
    {
        var parsed = RelayBindUri.Parse(rawBindUri);
        if (parsed.Role != "host")
            throw new ArgumentException("该一次性绑定码角色不是 host，请使用宿主机角色重新生成");
        string cleanHost = string.IsNullOrWhiteSpace(hostName) ? Environment.MachineName : hostName.Trim();
        return SetupCoreAsync(dir, grantPubPath, pluginTokenPath, parsed.Relay, parsed.Pin, cleanHost, gatewayName, gatewayPort, listenAddress,
            (cert, ct) => RelayDirectoryClient.EnrollWithTokenAsync(parsed.Relay, parsed.Pin, cert, parsed.Token, cleanHost, "host", ct), cancel);
    }

    /// <summary>校验 Relay 下发的只读授权公钥 PEM（RSA 2048–4096 SPKI）并原子写入宿主机数据目录。</summary>
    internal static string WriteValidatedGrantPubPem(string dir, string pem)
    {
        string text = (pem ?? "").Trim();
        if (text.Length is < 200 or > 4096 ||
            !text.StartsWith("-----BEGIN PUBLIC KEY-----", StringComparison.Ordinal) ||
            !text.EndsWith("-----END PUBLIC KEY-----", StringComparison.Ordinal))
            throw new InvalidDataException("服务端返回的授权公钥 PEM 格式无效");
        using var rsa = RSA.Create();
        rsa.ImportFromPem(text);
        if (rsa.KeySize is < 2048 or > 4096)
            throw new InvalidDataException("服务端返回的授权公钥长度不在安全范围内");
        string fullDir = Path.GetFullPath(dir);
        Directory.CreateDirectory(fullDir);
        string target = Path.Combine(fullDir, "grant.pub.pem");
        WritePrivate(target, Encoding.UTF8.GetBytes(text + "\n"));
        return target;
    }

    private static async Task<RelayHostSetupResult> SetupCoreAsync(
        string dir, string grantPub, string pluginToken, Uri relayDevices, string relayPin,
        string hostName, string gatewayName, int gatewayPort, string listenAddress,
        Func<X509Certificate2, CancellationToken, Task<(RelayDevice Device, string Owner)>> enrollAsync,
        CancellationToken outerCancel)
    {
        string fullDir = Path.GetFullPath(dir);
        Directory.CreateDirectory(fullDir);
        string pwdPath = Path.Combine(fullDir, "relay-cert.pwd");
        string hostPfxPath = Path.Combine(fullDir, "host.pfx");
        string gatewayPfxPath = Path.Combine(fullDir, "gateway.pfx");
        string password = Convert.ToHexString(RandomNumberGenerator.GetBytes(24)).ToLowerInvariant();
        WritePrivate(pwdPath, Encoding.UTF8.GetBytes(password));

        var (hostCert, hostFp) = CreateSelfSignedPfx(hostPfxPath, password, "CN=" + hostName, null);
        var (gwCert, gwFp) = CreateSelfSignedPfx(gatewayPfxPath, password, "CN=" + gatewayName, gatewayName);
        gwCert.Dispose();

        using (hostCert)
        {
            using var linked = CancellationTokenSource.CreateLinkedTokenSource(outerCancel);
            linked.CancelAfter(TimeSpan.FromSeconds(20));
            var (_, owner) = await enrollAsync(hostCert, linked.Token);

            Uri relayHostUrl = RelayDirectoryClient.DeriveEndpoint(relayDevices, "/devices", "/rendezvous/host");
            string relayConfigPath = Path.Combine(fullDir, "original-relay.json");
            string gatewayConfigPath = Path.Combine(fullDir, "original-gateway.json");
            var jsonOpts = new JsonSerializerOptions { WriteIndented = true };

            var relayConfig = new
            {
                enabled = true,
                allowTurn = true,
                relayUrl = relayHostUrl.AbsoluteUri,
                relayFingerprint = relayPin,
                certificatePath = hostPfxPath,
                certificatePasswordFile = pwdPath,
                gatewayName,
                gatewayFingerprint = gwFp
            };
            WritePrivate(relayConfigPath, JsonSerializer.SerializeToUtf8Bytes(relayConfig, jsonOpts));

            var gatewayConfig = new
            {
                enabled = true,
                listenAddress,
                port = gatewayPort,
                certificatePath = gatewayPfxPath,
                certificatePasswordFile = pwdPath,
                controllerFingerprints = "relay",
                pluginTokenFile = Path.GetFullPath(pluginToken),
                allowedOrigin = "-",
                relayGrantPublicKeyFile = Path.GetFullPath(grantPub),
                relayWatchFile = relayConfigPath,
                hostDeviceId = hostFp
            };
            WritePrivate(gatewayConfigPath, JsonSerializer.SerializeToUtf8Bytes(gatewayConfig, jsonOpts));

            return new RelayHostSetupResult(owner, hostName, hostFp, gwFp, gatewayConfigPath, relayConfigPath);
        }
    }

    private static (X509Certificate2 Cert, string Fingerprint) CreateSelfSignedPfx(string pfxPath, string password, string subject, string? sanDns)
    {
        using var ecdsa = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var req = new CertificateRequest(subject, ecdsa, HashAlgorithmName.SHA256);
        req.CertificateExtensions.Add(new X509BasicConstraintsExtension(false, false, 0, false));
        req.CertificateExtensions.Add(new X509KeyUsageExtension(X509KeyUsageFlags.DigitalSignature, false));
        if (!string.IsNullOrEmpty(sanDns))
        {
            var san = new SubjectAlternativeNameBuilder();
            san.AddDnsName(sanDns);
            req.CertificateExtensions.Add(san.Build());
        }
        var now = DateTimeOffset.UtcNow;
        using var cert = req.CreateSelfSigned(now.AddMinutes(-5), now.AddYears(10));
        byte[] pfx = cert.Export(X509ContentType.Pfx, password);
        WritePrivate(pfxPath, pfx);
        var loaded = X509CertificateLoader.LoadPkcs12(pfx, password, RelayDirectoryClient.TlsKeyStorageFlags);
        string fp = Convert.ToHexString(SHA256.HashData(loaded.RawData)).ToLowerInvariant();
        return (loaded, fp);
    }

    private static void WritePrivate(string path, byte[] data)
    {
        File.WriteAllBytes(path, data);
        if (!OperatingSystem.IsWindows())
        {
            try { File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite); } catch { }
        }
    }

    private static int Usage()
    {
        Console.Error.WriteLine("用法：BrowserMedia --setup-relay --dir <插件数据目录> --grant-pub <grant.pub.pem> --plugin-token <token文件> (--bind-uri \"aasc-bind://v1?...\" | --relay wss://.../devices --pin ca --account <账号> --password <口令> --totp <6位码>) [--name 宿主名] [--gateway-name gateway.local] [--gateway-port 38961]");
        return 2;
    }
}
