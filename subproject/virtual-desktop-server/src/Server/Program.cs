using System.Runtime.InteropServices;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using VirtualDesktop.Server.Config;
using VirtualDesktop.Server.Gateway;

namespace VirtualDesktop.Server;

internal static class Program
{
    internal static async Task<int> Main(string[] args)
    {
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
                vd-server lan-trust add|remove --pin SHA256
                vd-server lan-trust list
                vd-server status
                vd-server run
                所有命令均支持 --dir 目录，默认 ~/.config/aasc-vd-server/。口令、TOTP 和一次性绑定码按提示从标准输入读取。
                """);
            return 0;
        }
        using CancellationTokenSource stop = new();
        void Cancel(PosixSignalContext signal) { signal.Cancel = true; stop.Cancel(); }
        using var term = PosixSignalRegistration.Create(PosixSignal.SIGTERM, Cancel);
        using var interrupt = PosixSignalRegistration.Create(PosixSignal.SIGINT, Cancel);
        try
        {
            Arguments options = new(args);
            string root = options.Get("dir") ?? Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".config", "aasc-vd-server");
            using PrivateDirectory dir = new(root, options.Command == "setup");
            switch (options.Command)
            {
                case "setup": await Setup.ConfigureAsync(dir, options, stop.Token); break;
                case "lan-trust": Trust(dir, options); break;
                case "status": ShowStatus(dir); break;
                case "run": await ForwardGatewayHost.RunAsync(dir, stop.Token); break;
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
            Console.Error.WriteLine("vd-server 失败  " + reason);
            return 1;
        }
    }

    private static void Trust(PrivateDirectory dir, Arguments args)
    {
        using var writer = dir.Lock("config.lock");
        ServerConfig config = ServerConfig.Load(dir);
        HashSet<string> pins = config.Lan.AllowedControllerPins.Select(ServerConfig.NormalizePin).ToHashSet();
        if (args.Action == "list")
        {
            foreach (string value in pins.Order()) Console.WriteLine(value);
            return;
        }
        string pin = ServerConfig.NormalizePin(args.Get("pin"));
        bool changed = args.Action == "add" ? pins.Add(pin) : pins.Remove(pin);
        if (changed)
            (config with { Lan = config.Lan with { AllowedControllerPins = pins.Order().ToArray() } }).Save(dir);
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
        if (Command == "lan-trust") Action = args.ElementAtOrDefault(1);
        string[] allowed = Command switch
        {
            "setup" => ["lan-address", "lan-port", "lan-auth", "lan-enabled", "relay-enabled", "gateway-name",
                "gateway-port", "max-sessions", "loopback-only", "allowed-ports", "allowed-cidrs", "link-local-interface",
                "join", "account", "bind-uri-stdin", "name", "relay", "pin", "grant-pub", "allow-turn", "stun"],
            "lan-trust" when Action is "add" or "remove" => ["pin"],
            "lan-trust" when Action == "list" => [],
            "status" or "run" => [],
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
