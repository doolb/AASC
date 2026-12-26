using System.Buffers.Binary;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;

namespace VirtualDesktop.Server.Config;

internal sealed record ForwardPolicyOptions
{
    public bool LoopbackOnly { get; init; }
    public string[]? AllowedCidrs { get; init; }
    public int[]? AllowedPorts { get; init; }
    public string? LinkLocalInterface { get; init; }
}

/// <summary>原协议守卫已经归一化 IP 后再求交集，任何本机配置都不能放宽 Phase 4B。</summary>
internal sealed class ForwardPolicy
{
    private static readonly IPAddress MetadataV6 = IPAddress.Parse("fd00:ec2::254");
    private readonly bool loopbackOnly;
    private readonly IPNetwork[]? networks;
    private readonly HashSet<int>? ports;
    private readonly HashSet<uint> broadcasts = [];
    private readonly HashSet<IPEndPoint> listeners = [];
    private readonly int? linkScope;

    internal ForwardPolicy(ServerConfig config)
    {
        ForwardPolicyOptions options = config.ForwardPolicy;
        loopbackOnly = options.LoopbackOnly;
        ports = options.AllowedPorts?.ToHashSet();
        if (ports?.Any(p => p is < 1 or > 65535) == true) throw new InvalidDataException("invalid_allowed_ports");
        networks = options.AllowedCidrs?.Select(raw =>
        {
            if (!IPNetwork.TryParse(raw, out IPNetwork network) || network.BaseAddress.IsIPv4MappedToIPv6 ||
                (network.BaseAddress.AddressFamily == AddressFamily.InterNetworkV6 && network.BaseAddress.ScopeId != 0))
                throw new InvalidDataException("invalid_allowed_cidrs");
            return network;
        }).ToArray();
        if (config.Lan.Enabled) listeners.Add(new IPEndPoint(IPAddress.Parse(config.Lan.Address), config.Lan.Port));
        if (config.Relay.Enabled) listeners.Add(new IPEndPoint(IPAddress.Loopback, config.GatewayPort));

        foreach (NetworkInterface adapter in NetworkInterface.GetAllNetworkInterfaces())
        {
            IPInterfaceProperties properties = adapter.GetIPProperties();
            if (adapter.Name == options.LinkLocalInterface && adapter.Supports(NetworkInterfaceComponent.IPv6))
                linkScope = properties.GetIPv6Properties().Index;
            foreach (UnicastIPAddressInformation local in properties.UnicastAddresses)
            {
                if (local.Address.AddressFamily != AddressFamily.InterNetwork || local.PrefixLength is < 1 or > 30) continue;
                uint ip = BinaryPrimitives.ReadUInt32BigEndian(local.Address.GetAddressBytes());
                broadcasts.Add(ip | (uint.MaxValue >> local.PrefixLength));
            }
        }
        if (options.LinkLocalInterface != null && linkScope is not > 0)
            throw new InvalidDataException("invalid_link_local_interface");
    }

    internal IPAddress? Restrict(IPAddress address, int port, bool udp)
    {
        if (loopbackOnly && !IPAddress.IsLoopback(address)) return null;
        if (ports != null && !ports.Contains(port)) return null;
        if (networks != null && !networks.Any(network => network.Contains(address))) return null;
        if (!udp && listeners.Contains(new IPEndPoint(address, port))) return null;
        if (address.AddressFamily == AddressFamily.InterNetwork)
            return broadcasts.Contains(BinaryPrimitives.ReadUInt32BigEndian(address.GetAddressBytes())) ? null : address;

        // IPv6 zone 只能由宿主选择，带 zone 的 ULA/回环不能借此改变端点比较结果。
        if (!address.IsIPv6LinkLocal)
            return address.ScopeId != 0 || address.Equals(MetadataV6) ? null : address;
        if (linkScope == null || (address.ScopeId != 0 && address.ScopeId != linkScope)) return null;
        return new IPAddress(address.GetAddressBytes(), linkScope.Value);
    }
}
