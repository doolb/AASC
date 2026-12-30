using System.Net.WebSockets;
using System.Text.Json;
using Aasc.Streamer.Plugin.RemoteGamepad;

internal static class WindowCatalogChecks
{
    // 只在单测中提供可控的桌面快照。Win32 操作由独立交互窗口测试覆盖。
    internal sealed class Platform : IAppWindows
    {
        internal IReadOnlyList<DesktopWindow> Values = [Item(1,"窗口 A")];
        internal int Listed, Activated, Icons;
        internal bool Blocked;
        internal string? Reason;
        public IReadOnlyList<DesktopWindow> List() { Listed++;return Values; }
        internal string? TestIcon;
        internal Action? OnIcon;
        public string? Icon(DesktopWindow window) { Icons++;OnIcon?.Invoke();return TestIcon; }
        public Task<bool> ActivateAsync(DesktopWindow window,Func<bool> current,CancellationToken token)
        {
            if (!current()) throw new WindowFailure("access_denied");
            if (!Values.Any(window.SameWindow)) throw new WindowFailure("window_gone");
            if (Blocked) throw new WindowFailure("window_focus",Reason);
            Activated++;
            return Task.FromResult(true);
        }
    }

    private static DesktopWindow Item(int h,string name,uint pid=2) => new(new IntPtr(h),pid,3,"App",name);
    internal static string Id() => "wf-"+Guid.NewGuid().ToString("N");
    internal static async Task RunAsync(Action<bool,string> check)
    {
        await TaskbarChecks.RunAsync(check);
        // 平台状态判定不调用 user32，可在交叉编译机核对恢复时序。实机另查窗口句柄和画面。
        WindowsAppWindows.FocusStep Step(int active, bool iconic, bool asked=false, int target=2) =>
            WindowsAppWindows.NextFocusStep((IntPtr)1,(IntPtr)active,(IntPtr)2,(IntPtr)target,iconic,asked);
        check(Step(1,true)==WindowsAppWindows.FocusStep.Wait && Step(2,true)==WindowsAppWindows.FocusStep.Wait,
            "最小化恢复期间不提前请求前台或确认成功");
        check(Step(1,false)==WindowsAppWindows.FocusStep.Request && Step(0,false)==WindowsAppWindows.FocusStep.Request,
            "恢复可见后允许一次前台请求");
        check(Step(1,false,true)==WindowsAppWindows.FocusStep.Wait &&
            Step(2,false,true)==WindowsAppWindows.FocusStep.Confirm,"请求在途只等待实际前台");
        check(Step(3,false,false,3)==WindowsAppWindows.FocusStep.Confirm &&
            Step(2,false,false,3)==WindowsAppWindows.FocusStep.Request,"被禁用的根窗口不能替代前台弹窗");
        check(Step(4,false)==WindowsAppWindows.FocusStep.Interrupted &&
            Step(4,true)==WindowsAppWindows.FocusStep.Interrupted,"还原时前台已变为其他应用则停止请求");
        bool CanRestore(bool? accepted=false,int ms=75,int active=1,int target=2,bool ready=true,
            uint? initial=5,uint? latest=5) => WindowsAppWindows.CanRestoreAfterDenial(
                accepted,ms,(IntPtr)1,(IntPtr)active,(IntPtr)2,(IntPtr)target,ready,initial,latest);
        check(CanRestore() && !CanRestore(ms:74) && !CanRestore(null) && !CanRestore(true),
            "只在前台请求已拒绝且已给异步显示留出时间后允许补救");
        check(!CanRestore(active:0) && !CanRestore(active:2) && !CanRestore(active:3) &&
            !CanRestore(target:4) && !CanRestore(ready:false),"不对空前台、已切换、弹窗或未准备好的窗口补救");
        check(!CanRestore(initial:null,latest:null) && !CanRestore(latest:null) &&
            !CanRestore(latest:6) && !CanRestore(initial:uint.MaxValue,latest:0),"输入状态未知、更新或计时回绕均停止补救");
        RemoteAccess Grant(params string[] scopes) => new(new RemoteAccessProfile {
            Allow=scopes,ExpiresAt=DateTimeOffset.UtcNow.ToUnixTimeSeconds()+1000
        });
        RemoteRequest request=new(){Type="window.list",Id=Id()};
        check(!Grant("media","input","apps").HasTaskbarAutoHide &&
            !Grant("media","input","settings").HasTaskbarAutoHide &&
            Grant("media","input","apps","settings").HasTaskbarAutoHide && RemoteAccess.Account.HasTaskbarAutoHide,
            "任务栏需要完整窗口授权和设置权限，保留原有账号能力");
        foreach(string type in new[]{"window.list","window.activate","window.release"})
        {
            request.Type=type;
            check(!Grant("media","input").Allows(request)&&!Grant("apps","input").Allows(request)&&
                !Grant("apps","media").Allows(request),"窗口权限缺一不可 "+type);
            check(RemoteAccess.Account.Allows(request)&&RemoteAccess.Administrator.Allows(request)&&
                Grant("media","input","apps").Allows(request),"授权窗口动作 "+type);
            check(!RemoteGamepadPlugin.IsControlChannelAllowed(request,RemoteAccess.Administrator),
                "窗口操作只经插件会话 "+type);
        }
        Platform dense = new()
        {
            Values = Enumerable.Range(1,64).Select(i => Item(i, new string('窗',160))).ToArray(),
            TestIcon = Convert.ToBase64String(Enumerable.Repeat((byte)255,24*24*4).ToArray())
        };
        WindowCatalog large = new(dense, () => true);
        RemoteReply reply = await large.ExecuteAsync(new() { Id=Id(), Type="window.list" }, default);
        using (MemoryStream body = new MemoryStream())
        {
            new System.Runtime.Serialization.Json.DataContractJsonSerializer(typeof(RemoteReply)).WriteObject(body, reply);
            check(reply.Windows is { Length:64 } && reply.Windows.Any(w => w.Icon == null) &&
                body.Length < 256 * 1024, "64 个窗口的白色图标不撑破公网办公控制帧");
        }
        long tick=0;
        Platform slow = new()
        {
            Values=[Item(1,"One"),Item(2,"Two")],TestIcon=dense.TestIcon,
            OnIcon=()=>tick+=100
        };
        WindowCatalog deferred=new(slow,()=>true,()=>tick);
        RemoteReply before=await deferred.ExecuteAsync(new(){Id=Id(),Type="window.list"},default);
        tick+=500;
        RemoteReply after=await deferred.ExecuteAsync(new(){Id=Id(),Type="window.list",Revision=before.WindowRevision},default);
        check(before.Windows![0].Icon!=null && before.Windows[1].Icon==null &&
            after.WindowRevision!=before.WindowRevision && after.Windows![1].Id==before.Windows[1].Id &&
            after.Windows[0].Icon==null && after.Windows[1].Icon==dense.TestIcon && slow.Icons==2,
            "超时未读取的图标在下一轮补齐，标识与已发送图标保持不变");
        Platform platform=new();
        long time=0;
        bool current=true;
        WindowCatalog one=new(platform,()=>current,()=>time);
        Task<RemoteReply> List(string? revision=null) => one.ExecuteAsync(new() {
            Id=Id(),Type="window.list",Revision=revision
        },default);
        Task<RemoteReply> Activate(string id)
        {
            time+=150;
            return one.ExecuteAsync(new(){Type="window.activate",Id=Id(),Target=id},default);
        }
        check((await one.ExecuteAsync(new(){Type="window.list",Id="bad"},default)).Error=="window_invalid" &&
            (await List("123")).Error=="window_invalid" && platform.Listed==0,"拒绝无效的窗口请求和快照版本");
        RemoteReply first=await List();
        string id=first.Windows!.Single().Id;
        check(first.Type=="window.current"&&Guid.TryParseExact(id,"N",out _)&&platform.Icons==1,"列表仅暴露短期标识");
        check((await List()).Error=="window_busy"&&platform.Listed==1,"限制枚举频率");
        time+=500;
        RemoteReply same=await List(first.WindowRevision);
        check(same.Windows==null && same.WindowRevision==first.WindowRevision && platform.Icons==1,"未改动的清单不重复发送标题和图标");
        WindowCatalog two=new(platform,()=>true,()=>time);
        RemoteRequest invoke=new(){Id=Id(),Type="window.activate",Target=id};
        check((await two.ExecuteAsync(invoke,default)).Error=="window_gone" && platform.Activated==0,"跨会话目标无效");
        check((await Activate("0x111")).Error=="window_invalid","拒绝裸 HWND");
        check((await Activate(id)).Maximized==true&&platform.Activated==1,"仅激活已发布且有效的窗口");
        check((await one.ExecuteAsync(invoke,default)).Error=="window_busy","快速切换限速");
        platform.Blocked=true;
        check(await Activate(id) is {Error:"window_focus",Data:null},"旧平台前台阻止不误报成功");
        foreach (string reason in new[]{"interrupted","restore_timeout","rejected","unconfirmed"})
        {
            platform.Reason=reason;
            RemoteReply failed=await Activate(id);
            check(failed.Type=="operation.error" && failed.Error=="window_focus" && failed.Data==reason &&
                failed.Maximized==null,"保留前台错误码及固定原因 "+reason);
        }
        platform.Reason="unexpected-private-text";
        check((await Activate(id)).Data==null && new WindowFailure("access_denied","interrupted").FocusReason==null,
            "未约定的原因和其他错误不额外返回内容");
        platform.Blocked=false;
        platform.Values=[Item(1,"新标题\n\u202e"),Item(1,"重复"),Item(2,new string('字',159)+"😀")];
        time+=500;
        RemoteReply second=await List(first.WindowRevision);
        check(second.Windows is {Length:2} list&&list[0].Title=="新标题"&&list[0].Id==id&&
            list[1].Title.Length==159&&second.WindowRevision!=first.WindowRevision,"重命名保持入口、过滤控制字符及半个代理对");
        platform.Values=[Item(1,"另一进程",9)];
        check((await Activate(id)).Error=="window_gone","重新检查已复用的句柄");
        time+=500;
        string next=(await List()).Windows!.Single().Id;
        check(id!=next && (await Activate(id)).Error=="window_gone","已替换的窗口不接收历史操作");
        current=false;
        check((await Activate(next)).Error=="access_denied"&&platform.Activated==1,"撤销授权后不能改变前台");
        current=true;
        check((await Activate(next)).Error=="window_gone","拒绝后丢弃目录");
        platform.Values=Enumerable.Range(1,100).Select(i=>Item(i,"窗口"+i)).ToArray();
        time+=500;
        RemoteWindowItem[] items=(await List()).Windows!;
        check(items.Length==64&&items.Select(item=>item.Id).Distinct().Count()==64,"清单与标识数量受限");
        time+=16000;
        check((await Activate(items[0].Id)).Error=="window_gone","停止同步后标识过期");
        string last=(await List()).Windows![0].Id;
        check((await one.ExecuteAsync(new(){Type="window.release", Id=Id()},default)).Type=="window.released" &&
            (await Activate(last)).Error=="window_gone","停用融合后立即忘记映射");
        using CancellationTokenSource stop=new();stop.Cancel();
        bool cancelled=false;
        try {await one.ExecuteAsync(request,stop.Token);}catch(OperationCanceledException){cancelled=true;}
        check(cancelled,"取消的窗口请求不访问桌面");
    }
}

internal static partial class MediaChecks
{
    private static async Task CheckWindowSocket(int port,string token,WindowCatalogChecks.Platform platform,FakeBackend backend,Action<bool,string> check)
    {
        using CancellationTokenSource timeout=new(TimeSpan.FromSeconds(10));
        CancellationToken ct=timeout.Token;
        Uri endpoint=new("ws://127.0.0.1:"+port+"/session");
        // 同一个有效账号在缺少输入能力的宿主上不能枚举应用，即使显式构造列表消息。
        backend.InputAvailable=false;
        try
        {
            using ClientWebSocket readOnly=new();
            await readOnly.ConnectAsync(endpoint,ct);
            await Send(readOnly,new {type="session.authenticate",token,protocol=2},ct);
            check(!(await Receive(readOnly,ct)).TryGetProperty("windowSwitch",out _),"无宿主输入时不通告窗口切换");
            await Receive(readOnly,ct);
            await Receive(readOnly,ct);
            await Send(readOnly,new {type="window.list",id=WindowCatalogChecks.Id()},ct);
            JsonElement denied=await Receive(readOnly,ct);
            check(denied.GetProperty("error").GetString()=="window_unavailable"&&platform.Listed==0,
                "无输入能力时主动请求也无法读取窗口");
            await readOnly.CloseAsync(WebSocketCloseStatus.NormalClosure,"",ct);
        }
        finally {backend.InputAvailable=true;}
        using ClientWebSocket socket=new(),other=new(),legacy=new();
        await legacy.ConnectAsync(endpoint,ct);
        await Send(legacy,new {type="session.authenticate",token},ct);
        check(!(await Receive(legacy,ct)).TryGetProperty("windowSwitch",out _),"协议 1 不通告任务栏融合");
        foreach (ClientWebSocket peer in new[]{socket,other})
        {
            await peer.ConnectAsync(endpoint,ct);
            await Send(peer,new {type="session.authenticate",token,protocol=2},ct);
            check((await Receive(peer,ct)).GetProperty("windowSwitch").GetBoolean(),"认证插件通告融合能力");
            await Receive(peer,ct);await Receive(peer,ct);
        }
        check(platform.Listed==0,"能力协商不枚举窗口");
        string listId=WindowCatalogChecks.Id();
        await Send(socket,new {type="window.list",id=listId},ct);
        JsonElement current=await Receive(socket,ct);
        string target=current.GetProperty("windows")[0].GetProperty("id").GetString()!;
        check(current.GetProperty("id").GetString()==listId && current.GetProperty("windows")[0].GetProperty("title").GetString()=="窗口 A",
            "真实 WebSocket 回送会话窗口清单");
        await Send(other,new{type="window.activate",id=WindowCatalogChecks.Id(),target},ct);
        check((await Receive(other,ct)).GetProperty("error").GetString()=="window_gone","窗口清单没有广播给其他连接");
        await Send(socket,new{type="window.activate",id=WindowCatalogChecks.Id(),target},ct);
        check((await Receive(socket,ct)).GetProperty("maximized").GetBoolean()&&platform.Activated==1,"同一 WebSocket 收到最大化确认");
        await Send(socket,new{type="session.ping",id="after-windows"},ct);
        check((await Receive(socket,ct)).GetProperty("type").GetString()=="session.pong","窗口动作后保持原有会话");
        foreach(ClientWebSocket peer in new[]{legacy,other,socket})
            await peer.CloseAsync(WebSocketCloseStatus.NormalClosure,"",ct);
    }
}
