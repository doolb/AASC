using System.Collections.Concurrent;
using VirtualDesktopClient.Native;

namespace Aasc.Streamer.BrowserMedia;

internal static class ScrcpyGateway
{
    private static readonly ConcurrentDictionary<string,byte> Leases=new(StringComparer.OrdinalIgnoreCase);

    internal static async Task ServeAsync(NativeConfig config,NativeEndpoint target,NativeLink link,
        NativeNotice inspect,string controller,CancellationToken token)
    {
        if(inspect.Type!="displays")throw new InvalidDataException();
        var device=new ScrcpyDevice(config,target);
        var topology=await device.Stable(token);
        await link.SendAsync(new("displays",target.Id,"scrcpy",Screens:topology.Displays.Select(x=>x.Screen).ToArray(),
            Revision:topology.Revision,Audio:topology.Api>=30 && target.Audio,Preview:target.Preview?"available":null),token);
        using var select=CancellationTokenSource.CreateLinkedTokenSource(token);
        select.CancelAfter(TimeSpan.FromMinutes(5));
        var request=await link.ReadAsync(select.Token);
        if(request.Type=="stop")return;
        if(request.Type!="open" || request.Protocol!="scrcpy" || request.Target!=target.Id ||
            request.Revision!=topology.Revision)throw new NativeFailure("topology");
        if(request.MaxSize is <320 or >4096 || request.Fps is <1 or >120 || request.Bitrate is <250000 or >50000000)
            throw new InvalidDataException();
        if(request.Audio && (!target.Audio || topology.Api<30))throw new NativeFailure("audio");
        if(request.Preview!=null && (!target.Preview || request.Preview==request.Screen))throw new UnauthorizedAccessException();
        // 上轮网络断开时，本地编码器可能仍在退出。只等它主动释放，绝不抢占。
        for(int n=0;!Leases.TryAdd(target.DeviceSha256!,0);n++)
        {
            if(n==15)throw new NativeFailure("busy");
            await Task.Delay(100,token);
        }
        Guid id=Guid.NewGuid();
        try
        {
            var fresh=await device.Stable(token);
            if(fresh.Revision!=topology.Revision)throw new NativeFailure("topology");
            var main=fresh.Find(request.Screen,request.Mode);
            var preview=request.Preview==null?null:fresh.Find(request.Preview,"view");
            config.Check();
            using var share=new NativeShare(config.Source,target,controller,token);
            await ScrcpySession.Run(device,link,request,fresh,main,preview,id,share.Token);
        }
        finally{Leases.TryRemove(target.DeviceSha256!,out _);}
        if(device.CleanupIncomplete)throw new NativeFailure("cleanup");
        // 只有本轮进程、本轮映射及租约均已释放时才确认切屏。
        using var closing=CancellationTokenSource.CreateLinkedTokenSource(token);
        closing.CancelAfter(2500);
        try
        {
            await link.SendAsync(new("closed",Stream:id.ToString("N")),closing.Token);
            var ack=await link.ReadAsync(closing.Token);
            if(ack.Type!="ack" || ack.Stream!=id.ToString("N"))throw new InvalidDataException("手机释放确认不符");
        }
        catch(OperationCanceledException)when(closing.IsCancellationRequested){}
    }
}
