#nullable enable
using System.Net;
using System.Net.Sockets;
using System.Text.RegularExpressions;

namespace VirtualDesktopClient.Shared;

public static class WakeOnLan
{
    public static byte[] Packet(string mac)
    {
        if(!Regex.IsMatch(mac, "^([0-9a-fA-F]{2}[:-]){5}[0-9a-fA-F]{2}$"))throw new ArgumentException("MAC 地址格式无效");
        byte[] address=Convert.FromHexString(mac.Replace(":", "").Replace("-", ""));
        var packet=new byte[102];Array.Fill(packet,(byte)255,0,6);
        for(int n=0;n<16;n++)Array.Copy(address,0,packet,6+n*6,6);
        return packet;
    }
    public static async Task SendAsync(string mac)
    {
        using var udp=new UdpClient { EnableBroadcast=true };
        await udp.SendAsync(Packet(mac),new IPEndPoint(IPAddress.Broadcast,9));
    }
}

/// <summary>反向宿主只接受网段标识和目标 MAC。广播地址、源地址和端口全部由本机决定。</summary>
internal sealed record WakeAdapter(string Lan, string Mac, IPAddress Local, IPAddress Broadcast)
{
    internal static WakeAdapter? Create(IPAddress local, int prefix, IPAddress gateway, string mac)
    {
        if (local.AddressFamily != AddressFamily.InterNetwork || gateway.AddressFamily != AddressFamily.InterNetwork ||
            prefix is < 8 or > 30 || !Regex.IsMatch(mac, "^[0-9A-F][02468ACE](:[0-9A-F]{2}){5}$") || mac == "00:00:00:00:00:00")
            return null;
        byte[] ip = local.GetAddressBytes();
        int privateBits = ip[0] switch { 10 => 8, 172 when ip[1] is >= 16 and <= 31 => 12, 192 when ip[1] == 168 => 16, _ => 33 };
        if (prefix < privateBits) return null;
        uint mask = uint.MaxValue << (32 - prefix);
        uint address = System.Buffers.Binary.BinaryPrimitives.ReadUInt32BigEndian(ip);
        uint router = System.Buffers.Binary.BinaryPrimitives.ReadUInt32BigEndian(gateway.GetAddressBytes());
        uint network = address & mask;
        uint broadcast = network | ~mask;
        if ((router & mask) != network || router == network || router == broadcast || address == network || address == broadcast) return null;
        // 只向目录报告网段与网关的匹配摘要，不上报局域网 IP 或接受远程指定的 UDP 地址。
        byte[] key = new byte[9];
        System.Buffers.Binary.BinaryPrimitives.WriteUInt32BigEndian(key, network);
        key[4] = (byte)prefix;
        gateway.GetAddressBytes().CopyTo(key, 5);
        string lan = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(key)).ToLowerInvariant();
        System.Buffers.Binary.BinaryPrimitives.WriteUInt32BigEndian(ip, broadcast);
        return new(lan, mac, local, new IPAddress(ip));
    }

    internal static WakeAdapter[] Current()
    {
        var result = new List<WakeAdapter>();
        try
        {
            foreach (var nic in System.Net.NetworkInformation.NetworkInterface.GetAllNetworkInterfaces())
            {
                try
                {
                    if (nic.OperationalStatus != System.Net.NetworkInformation.OperationalStatus.Up ||
                        nic.NetworkInterfaceType is not (System.Net.NetworkInformation.NetworkInterfaceType.Ethernet or
                            System.Net.NetworkInformation.NetworkInterfaceType.Wireless80211)) continue;
                    string mac = BitConverter.ToString(nic.GetPhysicalAddress().GetAddressBytes()).Replace('-', ':');
                    var props = nic.GetIPProperties();
                    foreach (var local in props.UnicastAddresses.Where(a => a.Address.AddressFamily == AddressFamily.InterNetwork))
                    foreach (var gateway in props.GatewayAddresses)
                    {
                        var adapter = Create(local.Address, local.PrefixLength, gateway.Address, mac);
                        if (adapter != null && !result.Any(a => a.Lan == adapter.Lan && a.Mac == mac)) result.Add(adapter);
                        if (result.Count == 8) return result.ToArray();
                    }
                }
                catch (Exception) { /* 网卡热插拔时继续检查其他网卡。 */ }
            }
        }
        catch (Exception) { /* 无法读取网卡不影响已有反向服务。 */ }
        return result.ToArray();
    }

    internal async Task SendAsync(string target, CancellationToken cancel)
    {
        byte[] packet = WakeOnLan.Packet(target);
        if ((packet[6] & 1) != 0 || packet.Skip(6).All(b => b == 0)) throw new ArgumentException("唤醒目标无效");
        using var socket = new UdpClient(new IPEndPoint(Local, 0)) { EnableBroadcast = true };
        for (int i = 0; i < 3; i++)
        {
            if (i != 0) await Task.Delay(150, cancel);
            await socket.SendAsync(packet.AsMemory(), new IPEndPoint(Broadcast, 9), cancel);
        }
    }
}
