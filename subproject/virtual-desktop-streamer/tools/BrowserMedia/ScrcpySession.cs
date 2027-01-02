using VirtualDesktopClient.Native;

namespace Aasc.Streamer.BrowserMedia;

// 两种网关共用输入状态机和媒体会话。平台层只提供受限设备能力，禁止让客户端提交 shell 文本。
internal sealed record PhonePolicy(string Id,string[] Screens,bool Sdk,bool Mouse,bool DexMouse,
    bool Keyboard,bool UhidKeyboard,bool DexKeyboard);

internal interface IPhoneSource
{
    string TargetId {get;}
    Task<ScrcpyDisplays> Inspect(CancellationToken token);
    Task Dex(int display,bool tap,int x,int y,CancellationToken token);
    IPhoneKeys CreateKeys(int display);
    Task<IPhoneMedia> StartServer(CaptureDisplay display,bool preview,bool audio,string mode,
        int maxSize,int fps,int bitrate,CancellationToken token);
}

internal interface IPhoneKeys
{
    bool Active {get;}
    Task Open(CancellationToken token);
    Task Key(int code,bool down,CancellationToken token);
    Task Close();
}

internal interface IPhoneMedia:IAsyncDisposable
{
    Stream Video {get;}
    Stream? Audio {get;}
    Stream? Control {get;}
}

internal sealed class NativeFailure(string code):IOException(code)
{
    internal string Code=>Message;
}

internal static class ScrcpySession
{
    internal static async Task<bool> Run(IPhoneSource device,NativeLink link,NativeNotice request,ScrcpyDisplays topology,
        CaptureDisplay main,CaptureDisplay? preview,Guid id,CancellationToken token)
    {
        using var live=CancellationTokenSource.CreateLinkedTokenSource(token);
        var ct=live.Token;
        using var previewLifetime=CancellationTokenSource.CreateLinkedTokenSource(ct);
        string mode=request.Mode!;
        await using var server=await device.StartServer(main,false,request.Audio,mode,request.MaxSize,request.Fps,request.Bitrate,ct);
        await using var router=new ScrcpyInput(device,link,id,main,mode,server.Control);
        await link.SendAsync(new("opened",device.TargetId,"scrcpy",Revision:topology.Revision,Screen:main.Id,
            Preview:preview?.Id,Mode:mode,Audio:request.Audio,Stream:id.ToString("N"),Keyboard:mode=="sdk" && main.Keyboard),ct);

        async Task Refresh()
        {
            while(true)
            {
                await Task.Delay(900,ct);
                long started=Environment.TickCount64;
                var current=await device.Inspect(ct);
                if(preview!=null && !preview.SameRoute(current.Displays.SingleOrDefault(d=>d.Id==preview.Id)))
                    previewLifetime.Cancel();
                await router.Update(current.Find(main.Id,PhoneModes.Pointer(mode)),started,ct);
            }
        }
        bool another=false;
        async Task Stop()
        {
            var call=await link.ReadAsync(ct);
            if(call.Type!="stop" || call.Stream!=id.ToString("N") || call.Code is not (null or "switch"))
                throw new InvalidDataException();
            another=call.Code=="switch";
        }
        async Task Preview()
        {
            if(preview==null)return;
            // 第二路编码器不一定能同时启动。预览失败只报告该路，不打断主画面。
            try
            {
                await using var second=await device.StartServer(preview,true,false,"view",Math.Min(1024,request.MaxSize),
                    Math.Min(15,request.Fps),Math.Min(2000000,request.Bitrate),previewLifetime.Token);
                await ScrcpyWire.Forward(second.Video,link.Preview,false,null,previewLifetime.Token);
            }
            catch(Exception)when(!ct.IsCancellationRequested)
            {
                await link.SendAsync(new("preview.closed",Stream:id.ToString("N")),ct);
            }
        }
        async Task Audio()
        {
            try{await ScrcpyWire.Forward(server.Audio!,link.Audio,true,null,ct);}
            catch(Exception)when(!ct.IsCancellationRequested){throw new NativeFailure("audio");}
        }
        async Task Deadline()
        {
            await Task.Delay(15000,ct);
            if(!router.Active)throw new NativeFailure("timeout");
            await Task.Delay(Timeout.Infinite,ct);
        }
        var tasks=new List<Task>{
            ScrcpyWire.Forward(server.Video,link.Video,false,header=>router.Resize(header,ct),ct),
            router.Listen(ct),Refresh(),Stop(),Deadline()};
        if(server.Audio!=null)tasks.Add(Audio());
        if(server.Control!=null)tasks.Add(DrainDeviceMessages(server.Control,ct));
        var previewTask=Preview();
        try{await await Task.WhenAny(tasks);}
        finally
        {
            live.Cancel();
            // 停止读写后先抬起按键，再并行回收主屏和预览的独立进程与映射。
            // 外层 await using 覆盖初始化失败，由各自的 DisposeAsync 保证只清理一次。
            try{await Task.WhenAll(tasks);}catch(Exception){}
            await router.DisposeAsync();
            var closing=server.DisposeAsync();
            try{await previewTask;}catch(Exception){}
            await closing;
        }
        return another;
    }

    private static async Task DrainDeviceMessages(Stream stream,CancellationToken token)
    {
        // 剪贴板自动同步已关闭，且不发送剪贴板请求。上游只可能回传当前 UHID 设备的有界报告。
        byte[] head=new byte[5];
        while(true)
        {
            await stream.ReadExactlyAsync(head,token);
            if(head[0]!=2)throw new InvalidDataException();
            int size=System.Buffers.Binary.BinaryPrimitives.ReadUInt16BigEndian(head.AsSpan(3));
            if(size>4096)throw new InvalidDataException();
            await stream.ReadExactlyAsync(new byte[size],token);
        }
    }
}
