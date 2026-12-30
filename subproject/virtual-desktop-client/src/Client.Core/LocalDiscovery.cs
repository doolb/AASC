using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.Serialization;
using System.Security.Cryptography;
using System.Xml;

// 只表示在正式握手前收不到目标发现响应。不包装后续认证、解密、四通道错误和用户取消。
internal sealed class LocalDiscoveryUnavailableException : IOException
{
    internal LocalDiscoveryUnavailableException() : base("局域网原协议发现无响应") { }
}

// 同机宿主已经占用 38850；保留原发现消息与加密，只使用临时本地源端口接收响应。
internal static class LocalDiscovery
{
    internal static async Task<object> FindPreferredAsync(Assembly net, IPAddress address, object token, CancellationToken cancel)
    {
        try
        {
            return await FindAsync(net,address,token,cancel:cancel,quick:true) ?? throw new LocalDiscoveryUnavailableException();
        }
        catch (SocketException ex) when (!cancel.IsCancellationRequested && ex.SocketErrorCode is
            SocketError.NetworkUnreachable or SocketError.HostUnreachable or SocketError.NetworkDown or
            SocketError.ConnectionReset or SocketError.ConnectionRefused or SocketError.TimedOut)
        {
            throw new LocalDiscoveryUnavailableException();
        }
    }

    public static async Task<object?> FindAsync(Assembly net,IPAddress address,object token,int destinationPort=38850,CancellationToken cancel=default,bool quick=false)
    {
        LocalPeer.Validate(net);
        var type=net.GetType("VirtualDesktop.Net.ComputerDiscoveryClient")!;
        const BindingFlags flags=BindingFlags.NonPublic|BindingFlags.Static;
        cancel.ThrowIfCancellationRequested();
        var field=type.GetField("_token",flags)!;
        byte[] request;
        // 同一进程可并发发起发现，账号仅在构造本次原厂请求期间可见。
        lock(type){
            var previous=field.GetValue(null);
            try{field.SetValue(null,token);request=(byte[])type.GetMethod("CreateBroadcastMessage",flags)!.Invoke(null,null)!;}
            finally{field.SetValue(null,previous);}
        }
        var rsa=(RSACryptoServiceProvider)type.GetField("_rsa",flags)!.GetValue(null)!;
        // 显式绑定临时源端口（目标为回环时绑定 127.0.0.1:0），避免手机外网/多网卡路由异常以及 ReceiveAsync 早于首次发送时未绑定报错。
        using var socket=new UdpClient(new IPEndPoint(IPAddress.IsLoopback(address)?IPAddress.Loopback:IPAddress.Any,0));
        using var timeout=CancellationTokenSource.CreateLinkedTokenSource(cancel);
        timeout.CancelAfter(quick ? 1350 : 8000);
        using var stopSending=CancellationTokenSource.CreateLinkedTokenSource(timeout.Token);
        var destination=new IPEndPoint(address,destinationPort);
        await socket.SendAsync(request,destination,stopSending.Token);
        // 公网 TURN 高延迟或偶发丢包时在超时窗口内最多追加重发 2 次（共 3 次），收到合法响应后立即停止。
        Task sender=Task.Run(async()=>{
            try {
                for(int attempt=1;attempt<3&&!stopSending.IsCancellationRequested;attempt++) {
                    await Task.Delay(quick ? 450 : 1500,stopSending.Token);
                    await socket.SendAsync(request,destination,stopSending.Token);
                }
            } catch(OperationCanceledException) { }
        });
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
        } catch(OperationCanceledException) when(!cancel.IsCancellationRequested) { }
        finally {
            stopSending.Cancel();
            try { await sender; } catch(OperationCanceledException) { }
        }
        cancel.ThrowIfCancellationRequested();
        return null;
    }
}
