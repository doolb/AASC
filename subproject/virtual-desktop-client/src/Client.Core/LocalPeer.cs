using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Security.Cryptography;

// 仅支持已核对的厂商版本；LAN 发起端复用原 NetClient 的临时 socket、AES 流和状态事件。
internal static class LocalPeer
{
    // 厂商程序集须是从独立文件加载的已审核版本。单文件内嵌且没有路径的版本直接拒绝。
    [System.Diagnostics.CodeAnalysis.UnconditionalSuppressMessage("SingleFile","IL3000",Justification="独立文件加载，空路径拒绝")]
    public static void Validate(Assembly net)
    {
        const string expected="afc3e72f4779c9d5279dc9c410e064c9b09d681a670984e0e5d6b795b05b3313";
        if(string.IsNullOrEmpty(net.Location)||Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(net.Location))).ToLowerInvariant()!=expected)throw new NotSupportedException("当前厂商 Net 程序集版本未通过同机适配审计");
    }
    public static async Task ConnectAsync(object channel,Aes aes,IPAddress target,int port,bool encrypted,CancellationToken cancel=default)
    {
        cancel.ThrowIfCancellationRequested();
        var net=channel.GetType().Assembly;Validate(net);
        var type=net.GetType("VirtualDesktop.Net.NetClient")!;
        const BindingFlags flags=BindingFlags.Instance|BindingFlags.NonPublic;
        var status=type.GetProperty("Status")!;
        void Status(string name)=>status.SetValue(channel,Enum.Parse(status.PropertyType,name));
        Status("ConnectingToPeer");
        var client=(TcpClient)type.GetField("_client",flags)!.GetValue(channel)!;
        using var timeout=CancellationTokenSource.CreateLinkedTokenSource(cancel);
        timeout.CancelAfter(12000);
        while(true) {
            timeout.Token.ThrowIfCancellationRequested();
            try { await client.ConnectAsync(target,port,timeout.Token); break; }
            catch(SocketException ex) {
                // 取消与端口拒绝可能同时到达。先按已生效的取消退出，避免异常筛选器漏接后报告为连接被拒。
                timeout.Token.ThrowIfCancellationRequested();
                if(ex.SocketErrorCode!=SocketError.ConnectionRefused)throw;
                // 原宿主握手后异步开始监听，只重试尚未建立的连接，不能重放协议操作。
                client.Dispose();
                await Task.Delay(5,timeout.Token);
                timeout.Token.ThrowIfCancellationRequested();
                var factory=type.GetMethod("CreateClient",BindingFlags.NonPublic|BindingFlags.Static)!;
                client=(TcpClient)factory.Invoke(null,new object?[]{new IPEndPoint(IPAddress.IPv6Any,0),null,false,false})!;
                type.GetField("_client",flags)!.SetValue(channel,client);
            }
        }
        timeout.Token.ThrowIfCancellationRequested();
        // 关闭 Nagle 算法，避免原协议输入与视频尾包在回环/局域网 TCP 发生 40–200 ms 延迟。
        client.NoDelay=true;
        Stream stream=client.GetStream();
        if(encrypted) {
            var constructor=net.GetType("VirtualDesktop.Net.AesStream")!.GetConstructor(BindingFlags.Public|BindingFlags.NonPublic|BindingFlags.Instance,null,new[]{typeof(Stream),typeof(Aes)},null)!;
            stream=(Stream)constructor.Invoke(new object[]{stream,aes});
        }
        type.GetField("_stream",flags)!.SetValue(channel,stream);
        Status("ConnectedToPeer");
    }
}
