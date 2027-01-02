using System.Buffers.Binary;
using System.Diagnostics;
using System.Net;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using Aasc.Streamer.BrowserMedia;
using VirtualDesktopClient.Shared;
using static VirtualDesktopClient.Shared.OfficePeer;

internal static partial class OfficeLab
{
    // Linux 网络实验没有交互式 Windows 桌面。此端仅检查插件边界、分流、序号、分片和授权，
    // 实机入口另用同一客户端连接隔离 Windows 宿主，不在实机入口启动本测试端。
    private static async Task PluginFixtureAsync(HttpListenerContext request, string dir, string controller,
        string host, CancellationToken cancel)
    {
        try
        {
            using WebSocket socket = (await request.AcceptWebSocketAsync(null)).WebSocket;
            await ExpectAsync(socket, "session.challenge", cancel);
            string challenge = OriginalConnectionGrant.Encode(RandomNumberGenerator.GetBytes(32));
            await SignalAsync(socket,new {type="session.challenge.ready",data=challenge},cancel);
            var reply = await ExpectAsync(socket,"session.authenticate",cancel);
            using var validator = OriginalConnectionGrant.Load(Path.Combine(dir,"grant.pub"),host);
            Assert(reply.GetProperty("kind").GetString()=="relay.grant" &&
                validator.VerifyPluginScope(reply.GetProperty("token").GetString()!,controller,challenge,"media"),
                "插件未收到本次控制端的授权");
            await SignalAsync(socket,new {type="session.ready",protocol=2,office=true,audio=true,input=true},cancel);
            bool positioned=false;
            while(!cancel.IsCancellationRequested)
            {
                using var doc = JsonDocument.Parse(await OriginalWebSocket.Receive(socket,cancel));
                var message = doc.RootElement;
                string? id = message.TryGetProperty("id",out var value)?value.GetString():null;
                switch(OfficeRecord.MessageType(message))
                {
                    case "office.start":
                        await SignalAsync(socket,new{type="office.ready",id,data=message.GetProperty("kind").GetString()},cancel);
                        byte[] frame=OfficeWire.Pack(Guid.ParseExact(id!,"N"),1,32,32,true,
                            [new OfficeWire.Block(0,1,OfficeWire.Codec.Solid,[90,70,10,255])]).Single();
                        await socket.SendAsync(new ArraySegment<byte>([OfficeWire.Kind,..frame]),WebSocketMessageType.Binary,true,cancel);
                        break;
                    case "audio.start":
                        await SignalAsync(socket,new{type="audio.ready",sampleRate=48000,channels=2,bitsPerSample=16},cancel);
                        byte[] pcm = new byte[3841]; pcm[0]=1;
                        for(int i=0;i<10;i++)
                        {
                            await socket.SendAsync(pcm.AsMemory(),WebSocketMessageType.Binary,true,cancel);
                            await Task.Delay(20,cancel);
                        }
                        break;
                    case "clipboard.get":
                        await SignalAsync(socket,new{type="clipboard.text",id,data=new string('a',320000)},cancel);
                        break;
                    case "input.send":
                        switch(message.GetProperty("kind").GetString())
                        {
                            case "MouseMove": positioned=message.GetProperty("x").GetInt32()==21;break;
                            case "MouseDown": Assert(positioned,"按键早于坐标");break;
                            case "MouseUp": await SignalAsync(socket,new{type="lab.pointer"},cancel);break;
                        }
                        break;
                    case "session.ping": await SignalAsync(socket,new{type="session.pong",id},cancel);break;
                    case "display.resolution.status":
                        await SignalAsync(socket,new{type="display.resolution.current",id,data="{\"supported\":true,\"width\":1920,\"height\":1080}"},cancel);break;
                    case "window.crop":
                        await SignalAsync(socket,new{type="window.cropped",id},cancel);break;
                    case "window.resize":
                        await SignalAsync(socket,new{type="window.resized",id},cancel);break;
                }
            }
        }
        catch(Exception e) when(e is WebSocketException or IOException or OperationCanceledException) { }
        catch(Exception e){Console.Error.WriteLine("插件实验端异常 " + e.GetType().Name);}
    }

    // 只用于明确指定的隔离测试目录，不加载操作者自己的公网身份，不读写其剪贴板。
    internal static async Task LiveAsync(string dir)
    {
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(110));
        using var doc = JsonDocument.Parse(await File.ReadAllBytesAsync(Path.Combine(dir,"office-client.json"),deadline.Token));
        var config = doc.RootElement;
        string Field(string key) => config.GetProperty(key).GetString()!;
        using var cert = X509CertificateLoader.LoadPkcs12FromFile(Path.Combine(dir,"allowed.pfx"),
            File.ReadAllText(Path.Combine(dir,"password")).Trim(),RelayDirectoryClient.TlsKeyStorageFlags);
        var options = new PublicOfficeOptions(new Uri("wss://gateway.invalid:39962/original"),Field("gatewayPin"),cert,
            new Uri(Field("relay")),Field("pin"),Field("host"),Field("stun"),false,"isolated");
        for(int i=0;i<2;i++)await ExerciseAsync(options,false,"direct",null,deadline.Token);
    }

    private static async Task ExerciseAsync(PublicOfficeOptions options, bool lab, string mode,
        Func<Task>? revoke, CancellationToken cancel)
    {
        var elapsed = Stopwatch.StartNew();
        await using var client = new PluginSessionClient();
        var closed = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var frame = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var pointer = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var clipboard = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var audio = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var pong = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var resStatus = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var winCrop = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var winResize = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        Guid id = Guid.NewGuid();
        int fragments=0, pcm=0, width=0, height=0;
        client.Status = Console.WriteLine;
        client.Failed = e => { Console.WriteLine("closed " + e.GetType().Name); closed.TrySetResult(); };
        client.Audio = bytes => {pcm+=bytes.Length;if(pcm>=7680)audio.TrySetResult();};
        client.ExtraBinary = async (kind,bytes) =>
        {
            OfficeWire.Part part = OfficeWire.Unpack(bytes.ToArray());
            Assert(kind==5 && part.Stream==id,"画面会话不符");
            width=part.Width;height=part.Height;fragments++;
            if(!part.Final)return;
            await client.SendAsync(new{type="office.ack",id=id.ToString("N"),data=part.Sequence.ToString()});
            frame.TrySetResult();
        };
        client.Message = msg =>
        {
            switch(OfficeRecord.MessageType(msg))
            {
                case "office.failed": frame.TrySetException(new Exception("办公首屏失败"));break;
                case "audio.failed": audio.TrySetException(new Exception("办公音频失败"));break;
                case "session.pong" when msg.TryGetProperty("id",out var v) && v.GetString()=="lab-rtt": pong.TrySetResult();break;
                case "lab.pointer": pointer.TrySetResult();break;
                case "display.resolution.current" when msg.TryGetProperty("id",out var v) && v.GetString()=="lab-res": resStatus.TrySetResult();break;
                case "window.cropped" when msg.TryGetProperty("id",out var v) && v.GetString()=="lab-crop": winCrop.TrySetResult();break;
                case "window.resized" when msg.TryGetProperty("id",out var v) && v.GetString()=="lab-resize": winResize.TrySetResult();break;
                case "clipboard.text" when msg.GetProperty("data").GetString()==new string('a',320000):
                    clipboard.TrySetResult();break;
            }
        };
        await client.ConnectPublicOfficeAsync(options,cancel);
        long connected=elapsed.ElapsedMilliseconds;
        var path = client.OfficeRoute!;
        Assert(!lab || client.OfficeExtendedGateway,"新版公网办公网关应宣告 officeExtended");
        Assert(path.TurnTcp == (mode=="tcp") && path.Relayed == (mode!="direct") && (!lab||path.Relayed||path.Mapped>0 && !path.SameHost &&
            (path.Local!="host" || path.Remote!="host")),"候选路径错误");
        await client.SendAsync(new{type="office.start",id=id.ToString("N"),kind="balanced"});
        await frame.Task.WaitAsync(TimeSpan.FromSeconds(20),cancel);
        long first=elapsed.ElapsedMilliseconds-connected;
        long start=Stopwatch.GetTimestamp();
        await client.SendAsync(new{type="session.ping",id="lab-rtt"});
        await pong.Task.WaitAsync(TimeSpan.FromSeconds(6),cancel);
        double rtt=Stopwatch.GetElapsedTime(start).TotalMilliseconds;
        await client.SendAsync(new{type="audio.start"});
        await audio.Task.WaitAsync(TimeSpan.FromSeconds(8),cancel);
        if (lab)
        {
            await client.SendAsync(new{type="display.resolution.status",id="lab-res"});
            await client.SendAsync(new{type="window.crop",id="lab-crop"});
            await client.SendAsync(new{type="window.resize",id="lab-resize",target="win-1",width=800,height=600});
            await client.SendAsync(new{type="clipboard.get"});
            await client.SendAsync(new{type="input.send",kind="MouseMove",x=21,y=38});
            await client.SendAsync(new{type="input.send",kind="MouseDown",code=1});
            await client.SendAsync(new{type="input.send",kind="MouseUp",code=1});
            await Task.WhenAll(clipboard.Task,pointer.Task,resStatus.Task,winCrop.Task,winResize.Task).WaitAsync(TimeSpan.FromSeconds(7),cancel);
        }
        Console.WriteLine($"office {(lab?"lab":"Windows")} {path.Local}/{path.Remote} mapped={path.Mapped} connect={connected}ms first={first}ms rtt={rtt:F1}ms {width}x{height} parts={fragments} pcm={pcm} received={client.BytesReceived}");
        if (revoke!=null)
        {
            var watch=Stopwatch.StartNew();
            await revoke();
            await closed.Task.WaitAsync(TimeSpan.FromSeconds(12),cancel);
            Console.WriteLine("权限变更自动断开 " + watch.ElapsedMilliseconds + " ms");
        }
        else await client.StopMediaAsync().WaitAsync(cancel);
    }
}
