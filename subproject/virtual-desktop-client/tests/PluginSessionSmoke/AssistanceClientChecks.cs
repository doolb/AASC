using System.Text.Json;
using VirtualDesktopClient.Shared;

internal static class AssistanceClientChecks
{
    internal static async Task Run()
    {
        if(!Console.IsInputRedirected)throw new InvalidOperationException();
        using var doc=JsonDocument.Parse((await Console.In.ReadLineAsync())!);
        int port=doc.RootElement.GetProperty("port").GetInt32();
        string token=doc.RootElement.GetProperty("ticket").GetString()!;
        await using var session=new PluginSessionClient();
        bool waiting=false;
        var closed=new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        session.Failed=_=>closed.TrySetResult();
        session.Status=text=>{
            if(!text.Contains("等待宿主同意"))return;
            if(session.Ready||session.Files!=null)throw new InvalidDataException("等待期间已允许操作");
            waiting=true;
        };
        await session.ConnectAsync("127.0.0.1",port,token,false);
        if(!waiting||!session.Ready||session.Files is not {Read:true,Write:false}||
            !ClientUi.Capability(session.Capabilities,"assisted")||!ClientUi.Controllers(session.Capabilities).Contains("1 人"))
            throw new InvalidDataException("协助授权或人数异常");
        Console.WriteLine("VD_ASSISTANCE_READY 1");await Console.Out.FlushAsync();
        await closed.Task.WaitAsync(TimeSpan.FromSeconds(30));
    }
}
