using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Security.Cryptography;

internal static class LocalChecks
{
    private static void Check(bool value)
    {
        if(!value)throw new InvalidOperationException("本地原协议连接状态不符");
    }
    private static async Task Cancelled(Task task,CancellationTokenSource stop)
    {
        stop.Cancel();
        try{await task;throw new InvalidOperationException("取消后任务仍返回成功");}
        catch(OperationCanceledException)when(stop.IsCancellationRequested){Check(task.IsCanceled);}
    }
    internal static async Task RunAsync(Assembly net,object token)
    {
        using var limit=new CancellationTokenSource(10000);
        using var request=new UdpClient(new IPEndPoint(IPAddress.Loopback,0));
        var identity=net.GetType("VirtualDesktop.Net.ComputerDiscoveryClient")!.GetField("_token",BindingFlags.Static|BindingFlags.NonPublic)!;
        var previous=identity.GetValue(null);
        using(var stop=new CancellationTokenSource()){
            int port=((IPEndPoint)request.Client.LocalEndPoint!).Port;
            var discovery=LocalDiscovery.FindAsync(net,IPAddress.Loopback,token,port,stop.Token);
            var arrival=await request.ReceiveAsync(limit.Token);
            Check(arrival.Buffer.Length>0&&IPAddress.IsLoopback(arrival.RemoteEndPoint.Address));
            Check(ReferenceEquals(previous,identity.GetValue(null)));
            await Cancelled(discovery,stop);
        }
        // 只在进程内等待本地稍后启动的监听。连接上以后不发送媒体、凭据或输入。
        using var aes=Aes.Create();
        IDisposable Channel()=> (IDisposable)Activator.CreateInstance(net.GetType("VirtualDesktop.Net.NetVideoClient")!,new IPEndPoint(IPAddress.IPv6Any,0))!;
        foreach(bool encrypted in new[]{true,false}){
            using var pending=new TcpListener(IPAddress.Loopback,0);
            pending.Server.Bind(new IPEndPoint(IPAddress.Loopback,0));
            int port=((IPEndPoint)pending.Server.LocalEndPoint!).Port;
            using var channel=Channel();
            var connecting=LocalPeer.ConnectAsync(channel,aes,IPAddress.Loopback,port,encrypted,limit.Token);
            await Task.Delay(85,limit.Token);
            Check(!connecting.IsCompleted);
            pending.Server.Listen(1);
            using var peer=await pending.Server.AcceptAsync(limit.Token);
            await connecting;
            Check(channel.GetType().GetProperty("Status")!.GetValue(channel)?.ToString()=="ConnectedToPeer");
        }
        // 本进程先占有但不监听，保证所有连接均在回环端口被拒绝。并发小组覆盖取消与内核拒绝同时返回。
        using var unused=new Socket(AddressFamily.InterNetwork,SocketType.Stream,ProtocolType.Tcp);
        unused.Bind(new IPEndPoint(IPAddress.Loopback,0));
        int closedPort=((IPEndPoint)unused.LocalEndPoint!).Port;
        async Task Race(int index)
        {
            using var stop=CancellationTokenSource.CreateLinkedTokenSource(limit.Token);
            using var channel=Channel();
            int wait=(index%4) switch {0=>-1,1=>0,2=>5,_=>35};
            if(wait<0)stop.Cancel();
            var connecting=LocalPeer.ConnectAsync(channel,aes,IPAddress.Loopback,closedPort,index%3==0,stop.Token);
            if(wait>0)await Task.Delay(wait,limit.Token);
            await Cancelled(connecting,stop);
            Check(channel.GetType().GetProperty("Status")!.GetValue(channel)?.ToString()!="ConnectedToPeer");
        }
        for(int group=0;group<8;group++)
            await Task.WhenAll(Enumerable.Range(group*8,8).Select(Race));
        limit.Token.ThrowIfCancellationRequested();
        Console.WriteLine("预取消、立即取消、5 ms 及 35 ms 取消共 64 次均未进入已连接");
        Console.WriteLine("回环临时端口发现、静态身份复原、取消、明文和加密通道延迟监听通过");
    }
}
