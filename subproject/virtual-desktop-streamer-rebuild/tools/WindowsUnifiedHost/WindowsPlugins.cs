using System.IO.Compression;
using System.Net;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using Aasc.Streamer.BrowserMedia;
using Aasc.Streamer.Plugin.RemoteGamepad;

namespace Aasc.WindowsUnifiedHost;

internal sealed record PluginPorts(int Management = 38890, int Gamepad = 38960, int Gateway = 38961);

/// <summary>配置、令牌和包只落在当前用户的独立目录。三项服务统一由 WPF 宿主负责启停。</summary>
internal sealed class WindowsPlugins(string root, PluginPorts ports, Action<string> log) : IAsyncDisposable
{
    private readonly CancellationTokenSource stop = new();
    private HostMediaHub? hub;
    private PluginManager? manager;
    private ManagementServer? management;
    private Task<int>? gateway;
    public Task Gateway => gateway ?? throw new InvalidOperationException("gateway_missing");
    public bool GatewayAuthenticated { get; private set; }
    public string[] Running => manager?.List().Where(p => p.Running).Select(p => p.Id).Order().ToArray() ?? [];

    public async Task StartAsync(PlatformOptions options, string[] accounts, CancellationToken cancel)
    {
        string tokenFile = Path.Combine(root, "admin-token.txt");
        string configFile = Path.Combine(root, "host.json");
        Storage.RejectLinks(tokenFile);
        Storage.RejectLinks(configFile);
        HostConfig config = File.Exists(configFile) ? Storage.Read<HostConfig>(configFile) : new();
        config.Enabled = true;
        config.ListenAddress = "127.0.0.1";
        config.Port = ports.Management;
        config.UseReservedLoopbackPrefix = true;
        HostAuthenticationSettings authentication = new(config, configFile, tokenFile);
        if (!File.Exists(tokenFile)) authentication.Set(Convert.ToHexString(RandomNumberGenerator.GetBytes(32)));
        if (!config.Authenticate("Bearer " + File.ReadAllText(tokenFile))) throw new InvalidDataException("admin_token_mismatch");
        config.Validate();
        hub = new(new WindowsPluginBackend(options, accounts, log), config, authentication);
        manager = new(root, () => new PluginRuntime(hub));
        string browser = Path.Combine(AppContext.BaseDirectory, "browser", "BrowserMedia.exe");
        if (!File.Exists(browser)) throw new FileNotFoundException("browser_media_missing");
        string remote = Path.Combine(root, "data", "remote-gamepad", "remote-gamepad.json");
        Storage.RejectLinks(remote);
        RemoteConfig settings = File.Exists(remote) ? Storage.Read<RemoteConfig>(remote) : new();
        settings.Port = ports.Gamepad;
        settings.Account = accounts[0];
        settings.BrowserMediaPath = browser;
        settings.FfmpegPath = options.Ffmpeg;
        Storage.Save(remote, Storage.Json(settings));

        // 保留管理端后续安装的版本。内置 DLL 只在创建配置时装载一次，不拷贝生产插件目录和配置。
        HashSet<string> installed = manager.List().Where(p => p.Installed).Select(p => p.Id).ToHashSet();
        if (!installed.Contains("gpu-encoder")) InstallGpu(manager);
        foreach ((string id, string name) in new[] { ("plugin-dashboard", "Dashboard"), ("remote-gamepad", "RemoteGamepad") })
        {
            if (installed.Contains(id)) continue;
            byte[] bytes = File.ReadAllBytes(Path.Combine(AppContext.BaseDirectory, "Aasc.Streamer.Plugin." + name + ".dll"));
            manager.Upload(id, bytes, Storage.Hash(bytes), config.MaxUploadBytes);
        }
        // 初装自动启用内置插件。以后仅恢复管理员保存的启用项，不让托盘重开或修改帧率改变插件选择。
        manager.Restore();
        foreach (string id in new[] { "gpu-encoder", "plugin-dashboard", "remote-gamepad" })
        {
            if (!installed.Contains(id)) manager.Enable(id);
            PluginStatus status = manager.List().Single(plugin => plugin.Id == id);
            if (status.Enabled && !status.Running) throw new InvalidOperationException("plugin_start_failed_" + id);
            log("plugin " + (status.Running ? "running " : "disabled ") + id);
        }
        if ((Running.Contains("gpu-encoder") && !HostVideoEncoders.DesktopAvailable) ||
            (Running.Contains("plugin-dashboard") && manager.GetPage("plugin-dashboard", "/") == null))
            throw new InvalidOperationException("plugin_capability_missing");
        management = new(config, manager, tokenFile);
        management.Start();
        if (Running.Contains("remote-gamepad"))
        {
            await StartGatewayAsync(tokenFile, cancel).ConfigureAwait(false);
            GatewayAuthenticated = true;
        }
        else
        {
            // 管理界面和原协议仍可使用，按用户选择保留网关关闭状态。
            gateway = WaitForShutdownAsync(stop.Token);
            log("gateway disabled by remote-gamepad setting");
        }
    }

    private static async Task<int> WaitForShutdownAsync(CancellationToken cancel)
    {
        try { await Task.Delay(Timeout.InfiniteTimeSpan, cancel).ConfigureAwait(false); }
        catch (OperationCanceledException) when (cancel.IsCancellationRequested) { }
        return 0;
    }

    private void InstallGpu(PluginManager plugins)
    {
        const string entry = "Aasc.Streamer.Plugin.GpuEncoder.dll";
        string native = Path.Combine(AppContext.BaseDirectory, "native");
        string shaders = Path.Combine(native, "shaders");
        Storage.RejectLinks(shaders);
        List<string> paths = [entry, "native/AascGpuEncoder.dll"];
        foreach (string file in Directory.EnumerateFiles(shaders).Order(StringComparer.Ordinal))
            if (Path.GetExtension(file).ToLowerInvariant() is ".hlsl" or ".h" or ".cso")
                paths.Add("native/shaders/" + Path.GetFileName(file));
        PackageFile[] files = paths.Select(relative =>
        {
            PluginPackageStore.ValidatePath(relative);
            string file = Path.Combine(AppContext.BaseDirectory, relative);
            Storage.RejectLinks(file);
            return new PackageFile { Path = relative, Bytes = new FileInfo(file).Length, Sha256 = PluginPackageStore.HashFile(file) };
        }).ToArray();
        PackageManifest manifest = new()
        {
            Format = 1, Id = "gpu-encoder", EntryAssembly = entry, Files = files,
            Version = "net10-" + Storage.Hash(Storage.Json(files))[..16]
        };
        string archive = Path.Combine(root, Guid.NewGuid().ToString("N") + ".zip");
        try
        {
            using (ZipArchive zip = ZipFile.Open(archive, ZipArchiveMode.Create))
            {
                foreach (PackageFile file in files) zip.CreateEntryFromFile(Path.Combine(AppContext.BaseDirectory, file.Path), file.Path);
                using Stream descriptor = zip.CreateEntry("plugin-package.json").Open();
                descriptor.Write(Storage.Json(manifest));
            }
            plugins.InstallPackage(manifest.Id, archive, PluginPackageStore.HashFile(archive));
        }
        finally { File.Delete(archive); }
    }

    private static byte[] IssueCertificate(string password, bool server)
    {
        using RSA key = RSA.Create(2048);
        CertificateRequest request = new("CN=AASC Desktop " + (server ? "Host" : "Controller"), key,
            HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
        request.CertificateExtensions.Add(new X509BasicConstraintsExtension(false, false, 0, true));
        request.CertificateExtensions.Add(new X509EnhancedKeyUsageExtension(
            new OidCollection { new(server ? "1.3.6.1.5.5.7.3.1" : "1.3.6.1.5.5.7.3.2") }, false));
        if (server)
        {
            SubjectAlternativeNameBuilder names = new();
            names.AddIpAddress(IPAddress.Loopback);
            request.CertificateExtensions.Add(names.Build());
        }
        using X509Certificate2 certificate = request.CreateSelfSigned(DateTimeOffset.UtcNow.AddMinutes(-5), DateTimeOffset.UtcNow.AddYears(1));
        return certificate.Export(X509ContentType.Pfx, password);
    }

    private async Task StartGatewayAsync(string tokenFile, CancellationToken cancel)
    {
        string serverPath = Path.Combine(root, "gateway.pfx");
        string clientPath = Path.Combine(root, "controller.pfx");
        string passPath = Path.Combine(root, "pfx-password.txt");
        foreach (string file in new[] { serverPath, clientPath, passPath }) Storage.RejectLinks(file);
        if (!File.Exists(passPath) && !File.Exists(serverPath) && !File.Exists(clientPath))
        {
            string secret = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
            Storage.Save(passPath, Encoding.UTF8.GetBytes(secret));
            Storage.Save(serverPath, IssueCertificate(secret, true));
            Storage.Save(clientPath, IssueCertificate(secret, false));
        }
        string password = File.ReadAllText(passPath);
        using X509Certificate2 server = X509CertificateLoader.LoadPkcs12FromFile(serverPath, password, X509KeyStorageFlags.EphemeralKeySet);
        using X509Certificate2 client = X509CertificateLoader.LoadPkcs12FromFile(clientPath, password, X509KeyStorageFlags.UserKeySet);
        string pin = client.GetCertHashString(HashAlgorithmName.SHA256);
        TaskCompletionSource listening = new(TaskCreationOptions.RunContinuationsAsynchronously);
        gateway = OriginalTlsGateway.Run(["original-gateway", "127.0.0.1", ports.Gateway.ToString(), ports.Gamepad.ToString(),
            serverPath, passPath, pin, tokenFile, "-"], stop.Token, () => listening.TrySetResult(),
            error => log("gateway session " + Program.Diagnostic(error)));
        using CancellationTokenSource timeout = CancellationTokenSource.CreateLinkedTokenSource(cancel, stop.Token);
        timeout.CancelAfter(TimeSpan.FromSeconds(12));
        if (await Task.WhenAny(gateway, listening.Task).WaitAsync(timeout.Token).ConfigureAwait(false) == gateway)
            throw new IOException("gateway_start_" + await gateway.ConfigureAwait(false));

        // 真实 mTLS 和插件鉴权都成功后才宣告就绪，避免把仅 TCP 监听误当作可用的原协议信令。
        using ClientWebSocket check = new();
        check.Options.Proxy = null;
        check.Options.ClientCertificates.Add(client);
        check.Options.RemoteCertificateValidationCallback = (_, certificate, _, _) =>
            certificate != null && CryptographicOperations.FixedTimeEquals(certificate.GetRawCertData(), server.RawData);
        await check.ConnectAsync(new Uri($"wss://127.0.0.1:{ports.Gateway}/original"), timeout.Token).ConfigureAwait(false);
        byte[] data = new byte[4096];
        int count = 0;
        ValueWebSocketReceiveResult result;
        do
        {
            result = await check.ReceiveAsync(data.AsMemory(count), timeout.Token).ConfigureAwait(false);
            count += result.Count;
            if (result.MessageType != WebSocketMessageType.Text || count >= data.Length) throw new InvalidDataException("gateway_invalid_frame");
        } while (!result.EndOfMessage);
        using JsonDocument hello = JsonDocument.Parse(data.AsMemory(0, count));
        if (hello.RootElement.GetProperty("type").GetString() != "gateway.ready" ||
            !hello.RootElement.GetProperty("pluginChannel").GetBoolean()) throw new IOException("gateway_not_ready");
        await check.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, null, timeout.Token).ConfigureAwait(false);
        log($"gateway.ready mTLS=true port={ports.Gateway} pluginChannel=true");
    }

    public async ValueTask DisposeAsync()
    {
        stop.Cancel();
        try { if (gateway != null) await gateway.ConfigureAwait(false); }
        finally
        {
            try { management?.Dispose(); }
            finally
            {
                try { manager?.Dispose(); }
                finally { hub?.Dispose(); stop.Dispose(); }
            }
        }
    }
}
