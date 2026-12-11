using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.Serialization;
using System.Security.Cryptography;
using System.Xml;

// 同机宿主已经占用 38850；保留原发现消息与加密，只使用临时本地源端口接收响应。
internal static class LocalDiscovery
{
    public static async Task<object?> FindAsync(Assembly net,IPAddress address,object token,int destinationPort=38850)
    {
        LocalPeer.Validate(net);
        var type=net.GetType("VirtualDesktop.Net.ComputerDiscoveryClient")!;
        const BindingFlags flags=BindingFlags.NonPublic|BindingFlags.Static;
        type.GetField("_token",flags)!.SetValue(null,token);
        var request=(byte[])type.GetMethod("CreateBroadcastMessage",flags)!.Invoke(null,null)!;
        var rsa=(RSACryptoServiceProvider)type.GetField("_rsa",flags)!.GetValue(null)!;
        using var socket=new UdpClient(AddressFamily.InterNetwork);
        await socket.SendAsync(request,new IPEndPoint(address,destinationPort));
        using var timeout=new CancellationTokenSource(5000);
        try {
            while(!timeout.IsCancellationRequested) {
                var response=await socket.ReceiveAsync(timeout.Token);
                if(!response.RemoteEndPoint.Address.Equals(address)||response.Buffer.Length<=128)continue;
                var key=rsa.Decrypt(response.Buffer.AsSpan(0,128).ToArray(),true);
                if(key.Length<48)continue;
                using var aes=Aes.Create();aes.Padding=PaddingMode.None;aes.Key=key.AsSpan(0,32).ToArray();aes.IV=key.AsSpan(32,16).ToArray();
                using var transform=aes.CreateDecryptor();
                var streamType=net.GetType("VirtualDesktop.Net.AesStream")!;
                var constructor=streamType.GetConstructor(BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Instance,null,new[]{typeof(Stream),typeof(ICryptoTransform)},null)!;
                using var memory=new MemoryStream(response.Buffer,128,response.Buffer.Length-128);
                using var stream=(Stream)constructor.Invoke(new object[]{memory,transform});
                using var xml=XmlReader.Create(stream,new XmlReaderSettings{DtdProcessing=DtdProcessing.Prohibit,XmlResolver=null});
                var serializer=(DataContractSerializer)type.GetField("ComputerSerializer",flags)!.GetValue(null)!;
                var computer=serializer.ReadObject(xml)!;computer.GetType().GetProperty("UdpEndPoint")!.SetValue(computer,response.RemoteEndPoint);return computer;
            }
        } catch(OperationCanceledException) { }
        return null;
    }
}
