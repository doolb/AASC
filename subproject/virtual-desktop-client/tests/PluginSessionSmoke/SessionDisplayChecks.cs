using System.Text.Json;
using VirtualDesktopClient.Shared;

internal static class SessionDisplayChecks
{
    private static void Check(bool value){if(!value)throw new InvalidOperationException("临时副屏检查未通过");}
    internal static async Task Interop()
    {
        if(!Console.IsInputRedirected)throw new InvalidOperationException();
        using var doc=JsonDocument.Parse((await Console.In.ReadLineAsync())!);
        var data=doc.RootElement;
        await using var session=new PluginSessionClient();
        var displays=new SessionDisplayClient(session.SendAsync,()=>{},5000);
        session.Message=e=>displays.Receive(e);
        await session.ConnectAsync("127.0.0.1",data.GetProperty("port").GetInt32(),data.GetProperty("ticket").GetString()!,false);
        displays.Bind(ClientUi.Capability(session.Capabilities,"sessionDisplay"));
        Check(displays.Supported&&await displays.ExecuteAsync("status")&&displays.CanAdd);
        Check(!await displays.ExecuteAsync("add",721,1080)&&displays.CanAdd);
        Check(!await displays.ExecuteAsync("add",1920,1080,()=>Task.FromResult(false))&&!displays.Active);
        Check(await displays.ExecuteAsync("add",1920,1080)&&displays.Active&&!displays.CanAdd&&displays.Outputs.Contains("1920×1080"));
        var old=displays.Target;
        Check(await displays.ExecuteAsync("mode",1080,1920)&&displays.Target==old&&displays.Outputs.Contains("1080×1920"));
        Check(await displays.ExecuteAsync("end")&&!displays.Active&&displays.CanAdd);
        Check(!await displays.ExecuteAsync("end")&&!displays.Blocked);
        Console.WriteLine("VD_DISPLAY_NATIVE OK");
    }
    internal static async Task Run()
    {
        JsonElement sent=default;
        var displays=new SessionDisplayClient(o=>{sent=JsonSerializer.SerializeToElement(o);return Task.CompletedTask;},()=>{},120);
        Check(!await displays.ExecuteAsync("status")&&sent.ValueKind==JsonValueKind.Undefined);
        JsonElement Reply()=>JsonSerializer.SerializeToElement(new{type="monitor.session.current",id=sent.GetProperty("id").GetString(),
            data=JsonSerializer.Serialize(new{supported=true,outputs=new[]{new{valid=true,width=640,height=480}}})});
        displays.Bind(true);
        var first=displays.ExecuteAsync("status");var late=Reply();
        Check(displays.Blocked&&!await displays.ExecuteAsync("status"));
        displays.Bind(false);Check(!await first&&!displays.Busy);
        displays.Bind(true);
        var second=displays.ExecuteAsync("status");
        Check(displays.Receive(late)&&!second.IsCompleted&&!displays.CanAdd);
        Check(displays.Receive(Reply())&&await second&&displays.CanAdd);
        Check(!await displays.ExecuteAsync("add",640,480)&&displays.Blocked&&!displays.Known);
        Check(displays.Receive(Reply())&&!displays.CanAdd);
        var refresh=displays.ExecuteAsync("status");
        Check(displays.Receive(Reply())&&await refresh&&!displays.Blocked);
        var add=displays.ExecuteAsync("add",640,480);
        Check(displays.Receive(Reply())&&!await add&&displays.Blocked&&!displays.Known);
        displays.Bind(false);Check(!displays.Active&&!displays.Blocked&&displays.Outputs.Length==0);
        Console.WriteLine("原生副屏超时、伪成功、并发、断开和迟到应答保护通过");
    }
}
