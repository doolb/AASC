using System.Text.Json;

namespace VirtualDesktopClient.Shared;

/// <summary>UI 线程持有的单连接副屏状态。只以宿主回读的归属和尺寸为准，超时不重发写请求。</summary>
internal sealed class SessionDisplayClient(Func<object,Task> send,Action changed,int timeoutMs=20000)
{
    private const string Prefix="vd-display-";
    private string? id;
    private TaskCompletionSource<JsonElement>? pending;
    private int epoch;
    private bool uncertain;
    internal bool Supported {get;private set;}
    internal bool Busy {get;private set;}
    internal bool Known {get;private set;}
    internal bool CanAdd {get;private set;}
    internal bool Active=>Target!=null;
    internal bool Blocked=>Busy||uncertain||Active&&!Known;
    internal string? Target {get;private set;}
    internal string Outputs {get;private set;}="";
    internal string Note {get;private set;}="";
    internal static bool Valid(int w,int h)=>w is >=640 and <=7680&&h is >=480 and <=4320&&w%2==0&&h%2==0;

    internal void Bind(bool supported)
    {
        epoch++;
        pending?.TrySetCanceled();pending=null;id=Target=null;
        Supported=supported;Busy=Known=CanAdd=uncertain=false;
        Outputs="";Note="请刷新实际显示器";changed();
    }
    private static string? Text(JsonElement e,string key)=>
        e.TryGetProperty(key,out var v)&&v.ValueKind==JsonValueKind.String?v.GetString():null;
    private static bool Flag(JsonElement e,string key)=>e.TryGetProperty(key,out var v)&&v.ValueKind==JsonValueKind.True;
    internal bool Receive(JsonElement reply)
    {
        if(reply.ValueKind!=JsonValueKind.Object||Text(reply,"id") is not {} key||!key.StartsWith(Prefix,StringComparison.Ordinal))return false;
        // 迟到的应答不能覆盖重连后的状态，也不应让普通错误处理再次弹窗。
        if(key==id&&Text(reply,"type") is "monitor.session.current" or "operation.error")pending?.TrySetResult(reply.Clone());
        return true;
    }

    private static string Explain(string? error)=>error switch{
        "unsupported"=>"宿主未提供虚拟显示服务",
        "access_denied"=>"没有显示权限",
        "monitor_busy"=>"另一连接正在控制显示器",
        "media_busy"=>"请先结束当前视频",
        "transfer_busy"=>"请先暂停未完成的文件",
        "monitor_last_output"=>"缺少其他可用显示器，保留当前拓扑",
        "vendor_monitor_exists"=>"已存在原厂虚拟屏，不能追加",
        "monitor_ownership_conflict"=>"副屏归属发生变化，已保留现场",
        "monitor_restore_pending"=>"恢复未确认，请核对宿主当前显示",
        "monitor_mode_unconfirmed"=>"驱动未实际应用尺寸",
        "invalid_monitor_size"=>"尺寸不在许可范围",
        "display_topology_changing"=>"显示器正在切换，请稍后重查",
        _=>"宿主未确认显示状态"
    };
    private bool Fail(string reason)
    {
        Known=CanAdd=false;Outputs="";Note=reason+"，请刷新后核对";return false;
    }
    private bool Render(JsonElement reply,string operation,int width,int height)
    {
        if(Text(reply,"type")=="operation.error")return Fail(Explain(Text(reply,"error")));
        using var doc=JsonDocument.Parse(Text(reply,"data")??"{}");
        var state=doc.RootElement;
        if(!Flag(state,"supported")||!state.TryGetProperty("outputs",out var outputs)||
           outputs.ValueKind!=JsonValueKind.Array||outputs.GetArrayLength()>128)return Fail(Explain("unsupported"));
        string? current=Text(reply,"displayTarget");
        if(string.IsNullOrEmpty(current))current=null;
        bool busy=Flag(reply,"displayBusy"),external=false,vendor=false,confirmed=false;
        int mine=0;
        var rows=new List<string>();
        foreach(var item in outputs.EnumerateArray()){
            bool valid=Flag(item,"valid"),virtualOutput=Flag(item,"vendorMonitor");
            bool own=current!=null&&Text(item,"target")==current&&virtualOutput&&Flag(item,"owned");
            int w=item.GetProperty("width").GetInt32(),h=item.GetProperty("height").GetInt32();
            if(own){mine++;confirmed=valid&&w==width&&h==height;}
            vendor|=virtualOutput;external|=valid&&!virtualOutput;
            var title=own?"本次副屏":Text(item,"name")??Text(item,"source")??"显示器";
            title=new string(title.Where(c=>!char.IsControl(c)).Take(96).ToArray());
            string hz=item.TryGetProperty("refreshRate",out var rate)&&rate.TryGetInt32(out int value)&&value>0?$" · {value} Hz":"";
            string label=Flag(item,"temporary")?" · 临时":virtualOutput?" · 原厂":"";
            rows.Add(title+" · "+(valid?$"{w}×{h}"+hz:"未启用")+label);
        }
        if(current!=null&&mine!=1||operation=="mode"&&Target!=current)return Fail(Explain("monitor_ownership_conflict"));
        if(operation is "add" or "mode"&&!confirmed)return Fail(Explain("monitor_mode_unconfirmed"));
        if(operation=="end"&&current!=null)return Fail(Explain("monitor_restore_pending"));
        Target=current;Known=true;uncertain=false;CanAdd=!busy&&external&&!vendor;
        Outputs=string.Join(Environment.NewLine,rows);
        Note=busy?Explain("monitor_busy"):Active?"本次副屏已启用，以列表实际尺寸为准":
            operation=="end"?"本次副屏已回收，列表已刷新":CanAdd?"可创建临时副屏":"没有可安全新增的副屏位置";
        return true;
    }

    internal async Task<bool> ExecuteAsync(string operation,int width=0,int height=0,Func<Task<bool>>? prepare=null)
    {
        if(!Supported||Busy||operation is not ("status" or "add" or "mode" or "end"))return false;
        bool change=operation!="status",size=operation is "add" or "mode";
        if(change&&(!Known||(operation=="add"?!CanAdd:!Active)))return false;
        if(size&&!Valid(width,height)){Note="请输入偶数宽高，宽 640–7680，高 480–4320";changed();return false;}
        int round=epoch;
        Busy=true;changed();
        try{
            if(prepare!=null&&!await prepare())return false;
            if(round!=epoch)return false;
            id=Prefix+Guid.NewGuid().ToString("N");
            var completion=pending=new(TaskCreationOptions.RunContinuationsAsynchronously);
            if(change)uncertain=true;
            Note="正在等待宿主确认…";changed();
            var sending=send(new{type="monitor.session."+operation,id,target=Target,width=size?width:0,height=size?height:0});
            // 发送和应答合用一份时限。断开时 Bind 会唤醒等待中的调用。
            using var timer=new CancellationTokenSource(timeoutMs);
            await sending.WaitAsync(timer.Token);
            var result=await completion.Task.WaitAsync(timer.Token);
            return round==epoch&&Render(result,operation,width,height);
        }
        catch(OperationCanceledException){return round==epoch&&Fail("宿主未及时确认");}
        catch(Exception){return round==epoch&&Fail("副屏操作未完成");}
        finally{if(round==epoch){pending=null;id=null;Busy=false;changed();}}
    }
}
