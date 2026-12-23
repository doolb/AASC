using System.Text.Json;
using VirtualDesktopClient.Sessions;
using VirtualDesktopClient.Shared;

// 复用正式接收器、插件会话和共享触摸状态机。仅在隔离替身宿主上执行。
internal sealed class TabletTest
{
    private readonly TaskCompletionSource<JsonElement> ready=new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly TaskCompletionSource stale=new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly TaskCompletionSource done=new(TaskCreationOptions.RunContinuationsAsynchronously);
    private int accepted;
    internal void Receive(JsonElement message)
    {
        string? type=message.GetProperty("type").GetString();
        if(type=="video.ready"){ready.TrySetResult(message);return;}
        if(!message.TryGetProperty("id",out var id)||id.ValueKind!=JsonValueKind.String)return;
        if(id.GetString()=="old-tablet"&&type=="operation.error"&&message.GetProperty("error").GetString()=="touch_unavailable")
            stale.TrySetResult();
        if(id.GetString()?.StartsWith("tablet-",StringComparison.Ordinal)!=true)return;
        if(type=="operation.error")done.TrySetException(new InvalidOperationException("有效触点被拒绝"));
        if(type=="input.accepted"&&++accepted==4)done.TrySetResult();
    }
    internal async Task Run(PluginRemoteSession session)
    {
        var sent=new List<object>();var input=new TabletInput(sent.Add);
        input.Bind(default);
        if(input.Enable()||input.Down(1,.1,.1)||sent.Count!=0)throw new InvalidDataException("未协商即投递");
        input.Bind(await ready.Task.WaitAsync(TimeSpan.FromSeconds(8)));
        if(!input.Enable()||input.Down(9,-.5,.25)||!input.Down(9,.25,.5)||!input.Down(42,.75,.5))
            throw new InvalidDataException("授权或画面边界异常");
        input.Move(9,-.1,.3);input.Move(42,1.1,.7);input.Flush();
        var move=JsonSerializer.SerializeToElement(sent[^1]).GetProperty("contacts");
        if(move.GetArrayLength()!=6||move[1].GetInt32()!=0||move[4].GetInt32()!=65535)
            throw new InvalidDataException("出界移动未限制在画面内");
        input.Up(9);input.Up(42);input.Down(0,.1,.3);input.Reset();
        if(input.Pressed||input.Enabled||sent.Count!=7)throw new InvalidDataException("触点状态或帧数异常");
        await session.SendAsync(sent[0]);
        // 旧画面的取消帧应被拒绝，不能清除同连接正在进行的新手势。
        await session.SendAsync(new{type="input.touch",id="old-tablet",tabletStream=new string('0',32),kind="cancel",contacts=Array.Empty<int>()});
        await stale.Task.WaitAsync(TimeSpan.FromSeconds(5));
        foreach(var command in sent.Skip(1))await session.SendAsync(command);
        await done.Task.WaitAsync(TimeSpan.FromSeconds(5));
        input.Reset(true);
        if(input.Enable())throw new InvalidDataException("退出后重复启用");
    }
}
