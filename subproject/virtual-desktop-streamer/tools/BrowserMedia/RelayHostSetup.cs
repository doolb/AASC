using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.Json;
using VirtualDesktopClient.Shared;

namespace Aasc.Streamer.BrowserMedia;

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

        string fullDir = Path.GetFullPath(dir);
        Directory.CreateDirectory(fullDir);
        string hostName = opts.TryGetValue("name", out string? n) && !string.IsNullOrWhiteSpace(n) ? n.Trim() : Environment.MachineName;
        string gatewayName = opts.TryGetValue("gateway-name", out string? gn) && !string.IsNullOrWhiteSpace(gn) ? gn.Trim() : "gateway.local";
        int gatewayPort = opts.TryGetValue("gateway-port", out string? gp) && int.TryParse(gp, out int parsedPort) && parsedPort is >= 1024 and <= 65535 ? parsedPort : 38961;
        string listenAddress = opts.TryGetValue("listen", out string? la) && !string.IsNullOrWhiteSpace(la) ? la.Trim() : "127.0.0.1";

        Uri relayDevices;
        string relayPin;
        string? bindToken = null;
        if (opts.TryGetValue("bind-uri", out string? rawUri) && !string.IsNullOrWhiteSpace(rawUri))
        {
            var parsed = RelayBindUri.Parse(rawUri);
            if (parsed.Role != "host")
            {
                Console.Error.WriteLine("绑定失败：该一次性绑定码角色不是 host，请在服务器加 --role host 生成。");
                return 2;
            }
            relayDevices = parsed.Relay;
            relayPin = parsed.Pin;
            bindToken = parsed.Token;
        }
        else if (opts.TryGetValue("relay", out string? rawRelay) && Uri.TryCreate(rawRelay, UriKind.Absolute, out var rUri))
        {
            relayDevices = rUri;
            relayPin = RelayBindUri.NormalizeRelayPin(opts.TryGetValue("pin", out string? p) ? p : "ca", relayDevices);
        }
        else return Usage();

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
            using var cancel = new CancellationTokenSource(TimeSpan.FromSeconds(20));
            string owner;
            if (bindToken != null)
            {
                (_, owner) = await RelayDirectoryClient.EnrollWithTokenAsync(relayDevices, relayPin, hostCert, bindToken, hostName, "host", cancel.Token);
            }
            else
            {
                if (!opts.TryGetValue("account", out string? acct) || !opts.TryGetValue("password", out string? acctPwd) || !opts.TryGetValue("totp", out string? totp))
                    return Usage();
                (_, owner) = await RelayDirectoryClient.EnrollAsync(relayDevices, relayPin, hostCert, acct, acctPwd, totp, hostName, "host", cancel.Token);
            }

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

            Console.WriteLine($"宿主公网绑定完成！账号：{owner}，宿主名：{hostName}");
            Console.WriteLine($"  宿主设备指纹：{hostFp}");
            Console.WriteLine($"  网关证书指纹：{gwFp}（SAN={gatewayName}:{gatewayPort}）");
            Console.WriteLine($"  已写出：{gatewayConfigPath} 与 {relayConfigPath}");
            return 0;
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
