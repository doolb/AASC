using System.Net;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using Aasc.Streamer.Plugin.RemoteGamepad;
using VirtualDesktopClient.Shared;

namespace VirtualDesktop.Server.Config;

internal sealed record LanOptions
{
    public bool Enabled { get; init; }
    public string Address { get; init; } = "";
    public int Port { get; init; } = 38961;
    public string Auth { get; init; } = "pins";
    public string[] AllowedControllerPins { get; init; } = [];
}

internal sealed record RelayOptions
{
    public bool Enabled { get; init; }
    public string DevicesUrl { get; init; } = "";
    public string Pin { get; init; } = "";
    public string Stun { get; init; } = "";
    public bool AllowTurn { get; init; }
    public string HostId { get; init; } = "";
    public string Name { get; init; } = "";

    internal Uri Endpoint(string path) => RelayDirectoryClient.DeriveEndpoint(new Uri(DevicesUrl), "/devices", path);
}

internal sealed record ServerConfig
{
    public int Version { get; init; } = 1;
    public LanOptions Lan { get; init; } = new();
    public RelayOptions Relay { get; init; } = new();
    public string GatewayName { get; init; } = "gateway.local";
    public int GatewayPort { get; init; } = 38961;
    public int MaxSessions { get; init; } = 2;
    public ForwardPolicyOptions ForwardPolicy { get; init; } = new();
    public DesktopOptions Desktop { get; init; } = new();

    // 配置错误不得静默退回宽松策略。拒绝拼错或重复字段，尤其是目标名单。
    internal static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
        RespectNullableAnnotations = true,
        AllowDuplicateProperties = false,
        WriteIndented = true
    };

    internal bool NeedsDirectory => Relay.Enabled || (Lan.Enabled && Lan.Auth == "relayGrant");
    internal static ServerConfig Load(PrivateDirectory dir, bool allowNew = false)
    {
        byte[]? raw = dir.TryRead("server.json");
        if (allowNew && raw == null) return new();
        ServerConfig config = Parse(raw);
        config.Validate();
        return config;
    }

    internal static ServerConfig Parse(byte[]? raw) =>
        raw == null ? throw new InvalidDataException("setup_required") :
        JsonSerializer.Deserialize<ServerConfig>(raw, Json) ?? throw new InvalidDataException("invalid_config");

    internal void Save(PrivateDirectory dir)
    {
        Validate();
        _ = new ForwardPolicy(this);
        dir.Write("server.json", JsonSerializer.SerializeToUtf8Bytes(this, Json));
    }

    internal static string NormalizePin(string? pin)
    {
        string value = (pin ?? "").Trim().Replace(":", "").ToLowerInvariant();
        if (value.Length != 64 || !value.All(Uri.IsHexDigit)) throw new InvalidDataException("invalid_pin");
        return value;
    }

    internal static bool Local(IPAddress ip) => OriginalNetwork.Local(ip) && !ip.GetAddressBytes().AsSpan().StartsWith(new byte[] { 169, 254 });

    internal void Validate(bool enrolling = false)
    {
        Desktop.Validate();
        if (Version != 1 || MaxSessions is < 1 or > 4 || GatewayPort is < 1024 or > 65535 ||
            GatewayName.Length is < 1 or > 128 || Uri.CheckHostName(GatewayName) != UriHostNameType.Dns ||
            !GatewayName.All(c => char.IsAsciiLetterOrDigit(c) || c is '.' or '-'))
            throw new InvalidDataException("invalid_gateway_config");
        if (Lan.Auth is not ("pins" or "relayGrant") || Lan.Port is < 1024 or > 65535 ||
            Lan.AllowedControllerPins.Length > 64 || Lan.AllowedControllerPins.Select(NormalizePin).Distinct().Count() != Lan.AllowedControllerPins.Length)
            throw new InvalidDataException("invalid_lan_config");
        if (Lan.Enabled)
        {
            if (!IPAddress.TryParse(Lan.Address, out IPAddress? ip) || !Local(ip))
                throw new InvalidDataException("invalid_lan_address");
            if (Relay.Enabled && ip.Equals(IPAddress.Loopback) && Lan.Port == GatewayPort)
                throw new InvalidDataException("listener_conflict");
        }
        ValidateStun(Relay.Stun);
        if (enrolling || !NeedsDirectory) return;
        if (!Uri.TryCreate(Relay.DevicesUrl, UriKind.Absolute, out Uri? devices) ||
            !RelayDirectoryClient.TryExtractBasePath(devices, "/devices", out _) ||
            RelayBindUri.NormalizeRelayPin(Relay.Pin, devices) != Relay.Pin || NormalizePin(Relay.HostId) != Relay.HostId)
            throw new InvalidDataException("invalid_relay_config");
    }

    internal static void ValidateStun(string stun)
    {
        if (stun.Length == 0) return;
        if (stun.Length > 128 || !stun.StartsWith("stun:", StringComparison.Ordinal) || stun.Any(char.IsWhiteSpace) ||
            !Uri.TryCreate("udp://" + stun[5..], UriKind.Absolute, out Uri? endpoint) || endpoint.Port < 1 ||
            endpoint.UserInfo != "" || endpoint.AbsolutePath != "/" || endpoint.Query != "" || endpoint.Fragment != "")
            throw new InvalidDataException("invalid_stun");
    }

    internal bool Trusted(ReadOnlySpan<byte> hash) => MatchesPin(Lan.AllowedControllerPins, hash);

    internal static bool MatchesPin(string[] pins, ReadOnlySpan<byte> hash)
    {
        bool accepted = false;
        foreach (string pin in pins)
            accepted |= CryptographicOperations.FixedTimeEquals(hash, Convert.FromHexString(NormalizePin(pin)));
        return accepted;
    }
}
