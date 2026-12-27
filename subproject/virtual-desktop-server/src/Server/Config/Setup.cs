using System.Security.Cryptography.X509Certificates;
using System.Text;
using VirtualDesktopClient.Shared;

namespace VirtualDesktop.Server.Config;

internal static class Setup
{
    internal static async Task ConfigureAsync(PrivateDirectory dir, Arguments args, CancellationToken cancel)
    {
        using var exclusive = dir.Lock("config.lock");
        using var stopped = dir.Lock("run.lock");
        bool first = dir.TryRead("server.json") == null;
        ServerConfig config = ServerConfig.Load(dir, allowNew: true);
        LanOptions lan = config.Lan with
        {
            Enabled = args.Bool("lan-enabled", args.Has("lan-address") || config.Lan.Enabled),
            Address = args.Get("lan-address") ?? config.Lan.Address,
            Port = args.Number("lan-port", config.Lan.Port),
            Auth = args.Get("lan-auth") ?? config.Lan.Auth
        };
        config = config with
        {
            Lan = lan,
            Desktop = config.Desktop.Configure(args),
            GatewayName = args.Get("gateway-name") ?? config.GatewayName,
            GatewayPort = args.Number("gateway-port", config.GatewayPort),
            MaxSessions = args.Number("max-sessions", config.MaxSessions),
            ForwardPolicy = config.ForwardPolicy with
            {
                LoopbackOnly = args.Bool("loopback-only", config.ForwardPolicy.LoopbackOnly),
                AllowedPorts = args.Get("allowed-ports")?.Split(',').Select(Arguments.ParseNumber).ToArray()
                    ?? config.ForwardPolicy.AllowedPorts,
                AllowedCidrs = args.Get("allowed-cidrs")?.Split(',') ?? config.ForwardPolicy.AllowedCidrs,
                LinkLocalInterface = args.Get("link-local-interface") ?? config.ForwardPolicy.LinkLocalInterface
            }
        };
        int enrollMethods = new[] { "join", "account", "bind-uri-stdin" }.Count(args.Has);
        if (enrollMethods > 1 || (enrollMethods == 0 && new[] { "relay", "pin", "grant-pub", "name" }.Any(args.Has)))
            throw new InvalidDataException("choose_one_enrollment_method");

        RelayOptions relay = config.Relay with
        {
            Enabled = args.Bool("relay-enabled", enrollMethods != 0 || config.Relay.Enabled),
            AllowTurn = args.Bool("allow-turn", config.Relay.AllowTurn),
            Stun = args.Get("stun") ?? config.Relay.Stun
        };
        if (!relay.Enabled && !lan.Enabled) throw new InvalidDataException("no_listener");
        // 消费一次性入网令牌之前先检查本地策略、端口、网关身份，避免无效配置产生孤立设备。
        config = config with { Relay = relay };
        config.Validate(enrolling: enrollMethods == 1);
        _ = new ForwardPolicy(config);
        Identities identities = new(dir);
        using X509Certificate2 gateway = identities.Gateway(config.GatewayName, first);
        if (enrollMethods == 1)
            relay = await EnrollAsync(identities, relay, args, cancel);
        config = config with { Relay = relay };
        config.Validate();
        if (config.NeedsDirectory)
        {
            using X509Certificate2 host = identities.Host(relay.HostId);
            using var grants = identities.Grants(relay.HostId);
        }
        config.Save(dir);
        if (args.Has("monitor") && dir.TryRead("desktop-settings.json") != null)
        {
            // 本机显式选择优先于之前控制端保存的显示器，保留其余画质选项。
            using Desktop.DesktopHost desktopHost = new(dir, config.Desktop);
            Desktop.DesktopPreferences updated = desktopHost.Read()
                with { Monitor = config.Desktop.Monitor };
            dir.Write("desktop-settings.json", System.Text.Json.JsonSerializer.SerializeToUtf8Bytes(updated, ServerConfig.Json));
        }
        Console.WriteLine($"网关 SHA-256  {Identities.Fingerprint(gateway)}");
        if (config.Desktop.Enabled)
            Console.WriteLine($"独立桌面已启用  {string.Join(",", config.Desktop.Scopes)}。离线桌面证书需单独执行 desktop-trust add。");
        if (config.NeedsDirectory) Console.WriteLine($"宿主 ID  {relay.HostId}");
        Console.WriteLine(config.ForwardPolicy.LoopbackOnly
            ? "转发范围为回环，受本机名单限制。"
            : "转发范围含回环与私网，受本机名单限制。请核对同账号授权与本地信任。");
    }

    private static async Task<RelayOptions> EnrollAsync(Identities identities, RelayOptions previous, Arguments args, CancellationToken cancel)
    {
        string name = args.Get("name") ?? Environment.MachineName;
        if (name.Length is < 1 or > 64 || name.Any(char.IsControl)) throw new InvalidDataException("invalid_name");
        RelayBindUri? bind = args.Has("bind-uri-stdin") ? RelayBindUri.Parse(await ReadSecretAsync("宿主绑定码", cancel)) : null;
        Uri devices = new(args.Get("relay") ?? bind?.Relay.AbsoluteUri ?? RelayAccountStore.DefaultPublicRelayUrl);
        if (!RelayDirectoryClient.TryExtractBasePath(devices, "/devices", out _)) throw new InvalidDataException("invalid_relay");
        string pin = RelayBindUri.NormalizeRelayPin(args.Get("pin") ?? bind?.Pin ?? "ca", devices);
        if (previous.HostId.Length > 0 && (new Uri(previous.DevicesUrl) != devices || previous.Pin != pin))
            throw new InvalidDataException("relay_identity_changed");

        string? pem = null;
        string? account = args.Get("account")?.Trim().ToLowerInvariant();
        if (args.Has("join"))
        {
            RelayJoinStatus approval = await JoinAsync(devices, pin, name, cancel);
            bind = RelayBindUri.Parse(approval.BindUri);
            pem = approval.GrantPubPem;
            account = approval.Account;
        }
        if (bind != null && (bind.Role != "host" || bind.Relay != devices || bind.Pin != pin))
            throw new InvalidDataException("invalid_host_bind");
        string stun = args.Get("stun") ?? bind?.Stun ?? previous.Stun;
        if (stun == "" && !args.Has("stun") && devices == new Uri(RelayAccountStore.DefaultPublicRelayUrl))
            stun = RelayAccountStore.DefaultPublicStunUrl;
        ServerConfig.ValidateStun(stun);
        identities.PrepareGrantKey(args.Get("grant-pub"), pem);
        using X509Certificate2 host = identities.Host(previous.HostId, previous.HostId.Length == 0);
        string id = Identities.Fingerprint(host);
        using var verified = identities.Grants(id);
        var result = bind != null
            ? await RelayDirectoryClient.EnrollWithTokenAsync(devices, pin, host, bind.Token, name, "host", cancel)
            : await RelayDirectoryClient.EnrollAsync(devices, pin, host, account!,
                await ReadSecretAsync("账号口令", cancel), await ReadSecretAsync("TOTP", cancel), name, "host", cancel);
        if (result.Device.Id != id || result.Device.Role != "host" || string.IsNullOrEmpty(result.Owner) ||
            (account != null && !string.Equals(result.Owner, account, StringComparison.OrdinalIgnoreCase)))
            throw new InvalidDataException("enrollment_mismatch");
        return previous with { DevicesUrl = devices.AbsoluteUri, Pin = pin, HostId = id, Name = name, Stun = stun };
    }

    private static async Task<RelayJoinStatus> JoinAsync(Uri devices, string pin, string name, CancellationToken cancel)
    {
        RelayJoinCreated request = await RelayDirectoryClient.CreateJoinRequestAsync(devices, pin, "host", name, cancel);
        if (request.Role != "host" || request.RequestId.Length != 32 || !request.RequestId.All(Uri.IsHexDigit) || request.ApproveQrGrid.Size > 177 || !request.Code.All(char.IsAsciiDigit))
            throw new InvalidDataException("invalid_join_response");
        // 二维码只包含审批信息。令牌和轮询密钥绝不写入终端或日志。
        RelayQrGrid grid = request.ApproveQrGrid;
        if (grid.Rows.Any(row => row.Length != grid.Size || row.Any(c => c is not ('0' or '1'))))
            throw new InvalidDataException("invalid_qr_grid");
        Console.WriteLine("请用已入网的手机审批宿主申请");
        bool Dark(int x, int y) => x >= 0 && y >= 0 && x < grid.Size && y < grid.Size && grid.Rows[y][x] == '1';
        for (int y = -4; y < grid.Size + 4; y += 2)
        {
            StringBuilder line = new();
            for (int x = -4; x < grid.Size + 4; x++)
                line.Append((Dark(x, y), Dark(x, y + 1)) switch { (true, true) => ' ', (true, false) => '▄', (false, true) => '▀', _ => '█' });
            Console.WriteLine(line);
        }
        Console.WriteLine($"申请编号  {request.RequestId}");
        Console.WriteLine($"确认码  {request.Code}");
        using var ttl = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        ttl.CancelAfter(TimeSpan.FromSeconds(Math.Clamp(request.TtlSeconds, 1, 180)));
        while (true)
        {
            await Task.Delay(2000, ttl.Token);
            RelayJoinStatus result = await RelayDirectoryClient.PollJoinStatusAsync(devices, pin, request.RequestId, request.PollSecret, ttl.Token);
            if (result.Status == "pending") continue;
            if (result.Status != "approved" || result.Role != "host" || string.IsNullOrEmpty(result.Account))
                throw new InvalidDataException("join_not_approved");
            return result;
        }
    }

    private static async Task<string> ReadSecretAsync(string prompt, CancellationToken cancel)
    {
        if (Console.IsInputRedirected)
        {
            string? line = await Console.In.ReadLineAsync(cancel);
            return line is { Length: > 0 and <= 4096 } ? line : throw new InvalidDataException("invalid_secret");
        }
        Console.Error.Write(prompt + "（输入隐藏） ");
        StringBuilder result = new();
        while (result.Length <= 4096)
        {
            cancel.ThrowIfCancellationRequested();
            if (!Console.KeyAvailable) { await Task.Delay(50, cancel); continue; }
            ConsoleKeyInfo key = Console.ReadKey(intercept: true);
            if (key.Key == ConsoleKey.Enter) { Console.Error.WriteLine(); return result.ToString(); }
            if (key.Key == ConsoleKey.Backspace && result.Length != 0) result.Length--;
            if (!char.IsControl(key.KeyChar)) result.Append(key.KeyChar);
        }
        throw new InvalidDataException("invalid_secret");
    }
}
