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
