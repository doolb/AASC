using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Security.Cryptography;

// 仅支持已核对的厂商版本；LAN 发起端复用原 NetClient 的临时 socket、AES 流和状态事件。
internal static class LocalPeer
{
    public static void Validate(Assembly net)
    {
        const string expected="afc3e72f4779c9d5279dc9c410e064c9b09d681a670984e0e5d6b795b05b3313";
        if(Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(net.Location))).ToLowerInvariant()!=expected)throw new NotSupportedException("当前厂商 Net 程序集版本未通过同机适配审计");
    }
    public static async Task ConnectAsync(object channel,Aes aes,IPAddress target,int port,bool encrypted)
    {
        var net=channel.GetType().Assembly;Validate(net);
        var type=net.GetType("VirtualDesktop.Net.NetClient")!;
        const BindingFlags flags=BindingFlags.Instance|BindingFlags.NonPublic;
        var status=type.GetProperty("Status")!;
        void Status(string name)=>status.SetValue(channel,Enum.Parse(status.PropertyType,name));
        Status("ConnectingToPeer");
        var client=(TcpClient)type.GetField("_client",flags)!.GetValue(channel)!;
        using var timeout=new CancellationTokenSource(12000);
        while(true) {
            try { await client.ConnectAsync(target,port,timeout.Token); break; }
            catch(SocketException ex) when(ex.SocketErrorCode==SocketError.ConnectionRefused&&!timeout.IsCancellationRequested) {
                // TCP 监听由原宿主握手后异步创建；只重试尚未建立的连接，不能重放协议操作。
                client.Dispose();
                await Task.Delay(5,timeout.Token);
                var factory=type.GetMethod("CreateClient",BindingFlags.NonPublic|BindingFlags.Static)!;
                client=(TcpClient)factory.Invoke(null,new object?[]{new IPEndPoint(IPAddress.IPv6Any,0),null,false,false})!;
                type.GetField("_client",flags)!.SetValue(channel,client);
            }
        }
        Stream stream=client.GetStream();
        if(encrypted) {
            var constructor=net.GetType("VirtualDesktop.Net.AesStream")!.GetConstructor(BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Instance,null,new[]{typeof(Stream),typeof(Aes)},null)!;
            stream=(Stream)constructor.Invoke(new object[]{stream,aes});
        }
        type.GetField("_stream",flags)!.SetValue(channel,stream);
        Status("ConnectedToPeer");
    }
}
