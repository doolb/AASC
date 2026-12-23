using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using VirtualDesktopClient.Shared;

internal static class DeviceLibraryChecks
{
    internal static async Task Run()
    {
        static void Verify(bool ok,string name){if(!ok)throw new Exception(name);}
        var path=Path.Combine(Path.GetTempPath(),"vd-devices-"+Guid.NewGuid().ToString("N")+".json");
        using var portTest=new TcpListener(IPAddress.Loopback,0);
        portTest.Start();int port=((IPEndPoint)portTest.LocalEndpoint).Port;portTest.Stop();
        using var listener=new HttpListener();
        listener.Prefixes.Add($"http://127.0.0.1:{port}/");listener.Start();
        var device=new SavedDevice("127.0.0.1",port,"本机","12:34:56:78:90:ab",true).Validated();
        using var list=new DeviceList(path);
        try{
            list.Load();list.Commit(list.Book.Store(device));
            list.Commit(list.Book.Store(device with {Address="::ffff:127.0.0.1",Name="已重命名"}));
            Verify(list.Book.Items.Length==1&&list.Book.Items[0].Name=="已重命名","双栈同一目标去重");
            device=list.Book.Items.Single();
            var server=Task.Run(async()=>{
                var context=await listener.GetContextAsync().WaitAsync(TimeSpan.FromSeconds(5));
                Verify(context.Request.RawUrl=="/session","仅检查固定路径");
                using var ws=(await context.AcceptWebSocketAsync(null)).WebSocket;
                var result=await ws.ReceiveAsync(new ArraySegment<byte>(new byte[4096]),CancellationToken.None).WaitAsync(TimeSpan.FromSeconds(4));
                Verify(result.MessageType==WebSocketMessageType.Close,"插件可达性检查发出了凭证或业务数据");
            });
            Verify(await list.CheckAsync(device)&&list.State(device)==DeviceState.Reachable,"握手后可达状态");
            await server;
            // 在握手未完成时取消后，不得把上一个状态覆盖为离线。
            var canceled=list.CheckAsync(device);
            var pending=await listener.GetContextAsync().WaitAsync(TimeSpan.FromSeconds(5));
            list.StopCheck();pending.Response.Abort();
            Verify(!await canceled&&list.State(device)==DeviceState.Reachable,"取消状态检查");
            listener.Stop();
            Verify(await list.CheckAsync(device)&&list.State(device)==DeviceState.Unavailable,"离线或不可达");
            list.Commit(list.Book.ToggleFavorite(device.Id));
            list.Connected(new SavedDevice("127.0.0.1",port,"临时名"));
            var saved=DeviceLibrary.Load(path).Items.Single();
            Verify(saved.Favorite&&saved.Partner&&saved.Name=="已重命名"&&saved.LastConnected>0&&saved.Mac.EndsWith("AB"),"元数据和最近状态");
            Verify(list.List("重命",true).Single().Id==device.Id&&list.State(saved)==DeviceState.Connected,"过滤与收藏");
            try{list.Commit(list.Book.Delete(saved.Id));throw new Exception("允许删除当前连接");}catch(InvalidOperationException){}
            list.Disconnect();list.Commit(list.Book.Delete(saved.Id));Verify(DeviceLibrary.Load(path).Items.Length==0,"删除后重开");
            var book=DeviceLibrary.Empty;
            for(int i=1;i<=32;i++)book=book.Store(device with {Port=i});
            try{book.Store(device with {Port=33});throw new Exception("没有设备上限");}catch(InvalidOperationException){}
            foreach(var address in new[]{"http://invalid","0.0.0.0","255.255.255.255","::","224.0.0.251","127.0.0.1/a"}){
                try{book.Store(device with {Address=address});throw new Exception("无效地址被接纳");}catch(ArgumentException){}
            }
            File.WriteAllText(path,"{}");
            using var broken=new DeviceList(path);
            try{broken.Load();throw new Exception("损坏库被接纳");}catch(InvalidDataException){}
            try{broken.Commit(book);throw new Exception("损坏库被覆盖");}catch(IOException){}
            Verify(File.ReadAllText(path)=="{}","损坏库被写入");
        }finally{if(File.Exists(path))File.Delete(path);}
        Console.WriteLine("本机设备去重、收藏、伙伴、无凭证可达性、取消、离线、删除保护及文件边界通过");
    }
}
