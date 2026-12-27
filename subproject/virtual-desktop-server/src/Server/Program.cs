using System.Runtime.InteropServices;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using VirtualDesktop.Server.Config;
using VirtualDesktop.Server.Gateway;
using VirtualDesktop.Server.Platform;

namespace VirtualDesktop.Server;

internal static class Program
{
    internal static async Task<int> Main(string[] args)
    {
        if (OperatingSystem.IsWindows())
        {
            // 远程终端、脚本和文件的接收端按 UTF-8 读取。只包装本进程重定向的句柄，
            // 避免本机代码页把入网确认提示替换成问号，不修改共享控制台的输入输出代码页。
            static StreamWriter Redirected(Stream stream) => new(stream, new System.Text.UTF8Encoding(false))
                { AutoFlush = true };
            if (Console.IsOutputRedirected) Console.SetOut(Redirected(Console.OpenStandardOutput()));
            if (Console.IsErrorRedirected) Console.SetError(Redirected(Console.OpenStandardError()));
        }
        if (args.Length == 0 || args[0] is "help" or "-h" or "--help")
        {
            Console.WriteLine("""
                vd-server setup --lan-address IP [--lan-port 38961] [--lan-auth pins|relayGrant]
                vd-server setup --join [--relay WSS] [--pin ca|SHA256] [--name NAME]
                vd-server setup --bind-uri-stdin --grant-pub FILE [--name NAME]
                vd-server setup --relay WSS --pin ca|SHA256 --account NAME --grant-pub FILE
                vd-server setup [--lan-enabled true|false] [--relay-enabled true|false]
                                [--gateway-name NAME] [--gateway-port 38961] [--link-local-interface IFACE]
                vd-server setup [--allow-turn true|false] [--max-sessions 1..4] [--stun URL]
                                [--loopback-only true|false] [--allowed-cidrs CIDR,...] [--allowed-ports PORT,...]
                vd-server setup [--desktop true|false] [--desktop-scopes media,input,...] [--ffmpeg 绝对路径]
                                [--encoder auto|libx264|h264_nvenc|h264_qsv|h264_amf|h264_vaapi] [--monitor 序号]
                                [--fps 5..60] [--bitrate-kbps 256..50000] [--max-width 320..7680] [--audio true|false]
                vd-server desktop-trust add|remove --pin SHA256
                vd-server desktop-trust list
                vd-server setup [--require-consent true|false] [--clipboard-files true|false] [--session-display true|false]
                vd-server setup [--virtual-output DUMMY1]
                vd-server consent list
                vd-server consent allow|deny|end --id REQUEST_ID
                vd-server receive-mobile --lan-address IP [--lan-port 38962]
                vd-server lan-trust add|remove --pin SHA256
                vd-server lan-trust list
                vd-server status
                vd-server doctor
                vd-server run [--panel true|false]
                所有命令支持 --dir。默认 Linux ~/.config/aasc-vd-server/，Windows %LOCALAPPDATA%\AASC\vd-server。
                口令、TOTP 和一次性绑定码按提示从标准输入读取。桌面默认关闭，转发信任与桌面信任独立。
                """);
            return 0;
        }
        using CancellationTokenSource stop = new();
        void Cancel(PosixSignalContext signal) { signal.Cancel = true; stop.Cancel(); }
        using PosixSignalRegistration? term = OperatingSystem.IsLinux() ? PosixSignalRegistration.Create(PosixSignal.SIGTERM, Cancel) : null;
        void OnCancel(object? sender, ConsoleCancelEventArgs e) { e.Cancel = true; stop.Cancel(); }
        Console.CancelKeyPress += OnCancel;
        try
        {
            Arguments options = new(args);
            string root = options.Get("dir") ?? (OperatingSystem.IsWindows()
                ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AASC", "vd-server")
                : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".config", "aasc-vd-server"));
            using PrivateDirectory dir = new(root, options.Command is "setup" or "receive-mobile");
            switch (options.Command)
            {
                case "setup": await Setup.ConfigureAsync(dir, options, stop.Token); break;
                case "lan-trust": case "desktop-trust": Trust(dir, options); break;
                case "consent": Desktop.DesktopConsent.Command(dir, options); break;
                case "receive-mobile": await MobileReceiver.RunAsync(dir, options, stop.Token); break;
                case "status":
                    DesktopScreen.Initialize();
                    ShowStatus(dir);
                    break;
                case "doctor":
                    object report = await DesktopDoctor.InspectAsync(dir, ServerConfig.Load(dir).Desktop, stop.Token);
                    Console.WriteLine(JsonSerializer.Serialize(report, ServerConfig.Json));
                    break;
                case "run":
                    DesktopScreen.Initialize();
                    await ForwardGatewayHost.RunAsync(dir, stop.Token, panel: options.Bool("panel", false));
                    break;
            }
            return 0;
        }
        catch (OperationCanceledException) when (stop.IsCancellationRequested) { return 0; }
        catch (Exception error)
        {
            // 远端异常可能带有地址、身份或完整响应，只呈现本地可识别的错误码。
            string reason = error is InvalidDataException or InvalidOperationException or IOException &&
                error.Message.Length is > 0 and <= 64 && error.Message.All(c => char.IsAsciiLetterLower(c) || c is '_' or '.')
                ? error.Message : error.GetType().Name;
            if (error is System.Security.Cryptography.CryptographicException)
                reason += $" 0x{error.HResult:X8} {error.TargetSite?.DeclaringType?.Name}.{error.TargetSite?.Name}";
            Console.Error.WriteLine("vd-server 失败  " + reason);
            return 1;
        }
        finally { Console.CancelKeyPress -= OnCancel; }
    }

    private static void Trust(PrivateDirectory dir, Arguments args)
    {
        using var writer = dir.Lock("config.lock");
        ServerConfig config = ServerConfig.Load(dir);
        bool desktop = args.Command == "desktop-trust";
        string[] existing = desktop ? config.Desktop.AllowedControllerPins : config.Lan.AllowedControllerPins;
        HashSet<string> pins = existing.Select(ServerConfig.NormalizePin).ToHashSet();
        if (args.Action == "list")
        {
            foreach (string value in pins.Order()) Console.WriteLine(value);
            return;
        }
        string pin = ServerConfig.NormalizePin(args.Get("pin"));
        bool changed = args.Action == "add" ? pins.Add(pin) : pins.Remove(pin);
        if (changed)
        {
            string[] updated = pins.Order().ToArray();
            ServerConfig next = desktop
                ? config with { Desktop = config.Desktop with { AllowedControllerPins = updated } }
                : config with { Lan = config.Lan with { AllowedControllerPins = updated } };
            next.Save(dir);
        }
        Console.WriteLine($"静态信任数量  {pins.Count}");
    }

    private static void ShowStatus(PrivateDirectory dir)
    {
        ServerConfig config = ServerConfig.Load(dir);
        using X509Certificate2 cert = new Identities(dir).Gateway(config.GatewayName);
        using var idle = dir.TryLock("run.lock");
        ServiceStatus? status = null;
        if (idle == null && dir.TryRead("status.json") is { } bytes)
        {
            ServiceStatus? current = JsonSerializer.Deserialize<ServiceStatus>(bytes, ServerConfig.Json);
            if (current != null && DateTimeOffset.UtcNow - current.Updated < TimeSpan.FromSeconds(30))
                status = current;
        }
        Console.WriteLine(JsonSerializer.Serialize(new
        {
            running = idle == null,
            gatewayFingerprint = Identities.Fingerprint(cert),
            lan = new { config.Lan.Enabled, config.Lan.Address, config.Lan.Port, config.Lan.Auth, trusted = config.Lan.AllowedControllerPins.Length },
            relay = new { config.Relay.Enabled, config.Relay.HostId, config.Relay.AllowTurn },
            desktop = config.Desktop.Status(),
            config.MaxSessions, config.ForwardPolicy, status
        }, ServerConfig.Json));
    }
}

internal sealed class Arguments
{
    internal string Command { get; }
    internal string? Action { get; }
    private readonly Dictionary<string, string> options = [];

    internal Arguments(string[] args)
    {
        Command = args[0];
        if (Command is "lan-trust" or "desktop-trust" or "consent") Action = args.ElementAtOrDefault(1);
        string[] allowed = Command switch
        {
            "setup" => ["lan-address", "lan-port", "lan-auth", "lan-enabled", "relay-enabled", "gateway-name",
                "gateway-port", "max-sessions", "loopback-only", "allowed-ports", "allowed-cidrs", "link-local-interface",
                "join", "account", "bind-uri-stdin", "name", "relay", "pin", "grant-pub", "allow-turn", "stun",
                "desktop", "desktop-scopes", "ffmpeg", "encoder", "monitor", "fps", "bitrate-kbps", "max-width", "audio", "require-consent", "clipboard-files", "session-display", "virtual-output"],
            "lan-trust" or "desktop-trust" when Action is "add" or "remove" => ["pin"],
            "lan-trust" or "desktop-trust" or "consent" when Action == "list" => [],
            "consent" when Action is "allow" or "deny" or "end" => ["id"],
            "receive-mobile" => ["lan-address", "lan-port"],
            "run" => ["panel"],
            "status" or "doctor" => [],
            _ => throw new InvalidDataException("invalid_command")
        };
        for (int i = Action == null ? 1 : 2; i < args.Length; i++)
        {
            if (!args[i].StartsWith("--", StringComparison.Ordinal)) throw new InvalidDataException("invalid_option");
            string key = args[i][2..];
            if (key != "dir" && !allowed.Contains(key)) throw new InvalidDataException("unknown_option");
            string value = key is "join" or "bind-uri-stdin" ? "true" :
                ++i < args.Length && !args[i].StartsWith("--", StringComparison.Ordinal)
                    ? args[i] : throw new InvalidDataException("missing_value");
            if (!options.TryAdd(key, value)) throw new InvalidDataException("duplicate_option");
        }
    }

    internal bool Has(string key) => options.ContainsKey(key);
    internal string? Get(string key) => options.GetValueOrDefault(key);
    internal int Number(string key, int fallback) => Get(key) is string value ? ParseNumber(value) : fallback;
    internal static int ParseNumber(string value) =>
        int.TryParse(value, out int result) ? result : throw new InvalidDataException("invalid_number");
    internal bool Bool(string key, bool fallback) => Get(key) switch
    {
        null => fallback,
        "true" => true,
        "false" => false,
        _ => throw new InvalidDataException("invalid_boolean")
    };
}
