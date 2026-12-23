using System.Text.Json;
using System.Text.Json.Serialization;

namespace VirtualDesktopClient.Shared;

internal record QuickChoice(
    [property:JsonPropertyName("id")]string Id,
    [property:JsonPropertyName("title")]string Title,
    [property:JsonPropertyName("kind")]string Kind,
    [property:JsonPropertyName("available")]bool Available)
{
    public string Label=>Title+(Kind=="wake"?" · 辅助唤醒":" · 应用")+(Available?"":" · 当前宿主不可用");
}
internal record QuickState(
    [property:JsonPropertyName("items")] QuickChoice[] Items,
    [property:JsonPropertyName("selected")] string[] Selected,
    [property:JsonPropertyName("revision")] string Revision,
    [property:JsonPropertyName("busy")] bool Busy);

/// <summary>三端使用同一宿主顺序，原生端共享编辑逻辑。只保留 id 和展示信息，不处理应用路径或局域网硬件地址。</summary>
internal sealed class ShortcutEditor
{
    private readonly Action<object> send;
    private readonly Action redraw;
    private QuickState? state;
    private List<string>? draft;
    private string? pending;
    private string action="";
    private bool stale;
    internal string Hint {get;private set;}="";
    internal bool Enabled {get;private set;}
    internal bool Waiting=>pending!=null;
    internal bool Editing=>draft!=null;
    internal bool Dirty=>draft!=null&&state!=null&&!draft.SequenceEqual(state.Selected);
    internal bool CanEdit=>state!=null&&!Waiting&&!state.Busy;
    internal bool CanSave=>CanEdit&&Dirty&&!stale;
    internal ShortcutEditor(Action<object> send,Action redraw){this.send=send;this.redraw=redraw;}
    internal void Reset(bool enabled)
    {
        Enabled=enabled;state=null;pending=null;draft=null;stale=false;
        Hint=enabled?"正在读取宿主快捷目录":"请连接支持快捷操作的插件并配置独立授权";
        redraw();
    }
    internal QuickChoice[] Selected{
        get{
            if(state==null)return [];
            IEnumerable<string> order=draft is null?state.Selected:draft;
            return order.Select(id=>state.Items.First(item=>item.Id==id)).ToArray();
        }
    }
    internal IEnumerable<QuickChoice> Search(string keyword)
    {
        if(state==null||draft==null)return [];
        return state.Items.Where(item=>!draft.Contains(item.Id)&&item.Title.Contains(keyword.Trim(),StringComparison.OrdinalIgnoreCase));
    }
    internal void Edit()
    {
        if(!CanEdit||Editing)return;
        draft=new List<string>(state!.Selected);Hint="选择目标并排序，保存后才生效";redraw();
    }
    internal void Change(string id,int position)
    {
        if(!Editing||!CanEdit||stale||state==null||!state.Items.Any(item=>item.Id==id))return;
        if(!draft!.Contains(id)&&draft.Count>=16){Hint="最多添加 16 个快捷目标";redraw();return;}
        draft.Remove(id);
        if(position>=0)draft.Insert(Math.Min(position,draft.Count),id);
        redraw();
    }
    internal void Discard()
    {
        if(Waiting)return;
        draft=null;stale=false;Request("shortcut.list");
    }
    internal void Save(){if(CanSave)Request("config.set");}
    internal void Start(QuickChoice item)
    {
        if(Editing||Waiting||!item.Available||!Selected.Contains(item))return;
        Request(item.Kind=="wake"?"shortcut.wake":"shortcut.launch",item.Id);
    }
    private async void Request(string type,string? target=null)
    {
        if(!Enabled||Waiting)return;
        string id=pending="quick-"+Guid.NewGuid().ToString("N");action=type;
        Hint="等待宿主确认…";redraw();
        try{
            send(new{type,id,target,revision=state?.Revision,scope="access.shortcuts",
                data=type=="config.set"?JsonSerializer.Serialize(draft):null});
            await Task.Delay(15000);
            if(pending!=id)return;
            pending=null;Hint="未确认结果，请刷新后核实，不要重复操作";redraw();
        }catch(Exception){if(pending==id){pending=null;Hint="无法联系辅助宿主，请重新连接";redraw();}}
    }
    internal static string Reason(string? code)=>code switch{
        "access_denied"=>"没有该目标的权限，请重新授权","shortcut_stale"=>"目录已更新，请放弃旧编辑并刷新",
        "shortcut_busy"=>"宿主正在被控制或播放视频，停止后刷新","shortcut_changed"=>"应用文件已变化，请宿主重新确认",
        "shortcut_platform"=>"需要交互式的 Windows 普通用户会话","shortcut_frequent"=>"操作过于频繁，请至少间隔 10 秒",
        "shortcut_invalid"=>"目录选择无效，请刷新","shortcut_config" or "shortcut_path"=>"宿主目录配置无效",
        _=>"操作未成功，请检查辅助宿主和目标是否可用"
    };
    internal bool Receive(JsonElement message)
    {
        string? type=message.GetProperty("type").GetString();
        if(type=="session.ready"){
            bool enabled=ClientUi.Capability(message,"shortcuts");
            if(enabled!=Enabled||state==null)Reset(enabled);
            return false;
        }
        string? id=message.TryGetProperty("id",out var key)?key.GetString():null;
        bool scope=message.TryGetProperty("scope",out var area)&&area.GetString()=="access.shortcuts";
        if(!scope&&!(id?.StartsWith("quick-",StringComparison.Ordinal)==true))return false;
        if(!Enabled||id!=null&&id!=pending)return true;
        bool own=id!=null&&id==pending;
        if(own)pending=null;
        try{
            if(type=="operation.error"){
                string? error=message.GetProperty("error").GetString();
                if(error=="shortcut_stale")stale=true;
                Hint=Reason(error);return true;
            }
            var value=JsonSerializer.Deserialize<QuickState>(message.GetProperty("data").GetString()!)!;
            if(value.Items.Length>64||value.Selected.Length>16||value.Revision.Length!=64||value.Items.Select(x=>x.Id).Distinct().Count()!=value.Items.Length||
                value.Items.Any(x=>x.Kind is not ("app" or "wake")||x.Id.Length>48||x.Title.Length>64)||
                value.Selected.Distinct().Count()!=value.Selected.Length||value.Selected.Except(value.Items.Select(x=>x.Id)).Any())
                throw new JsonException();
            if(!own&&Editing){
                if(state?.Revision!=value.Revision){stale=true;Hint=Reason("shortcut_stale");}
                return true;
            }
            state=value;draft=null;stale=false;
            Hint=(own?action:"") switch{
                "config.set"=>"已保存快捷顺序","shortcut.launch"=>"宿主已接受应用启动，窗口显示请在画面中确认",
                "shortcut.wake"=>"辅助宿主已发出唤醒包，开机结果请另行核对",
                _=>value.Busy?Reason("shortcut_busy"):value.Items.Length==0?"宿主没有为当前身份登记目标":"请选择已保存目标，或编辑快捷列表"
            };
        }catch(Exception){Hint="无效的宿主快捷目录，请刷新";}
        finally{redraw();}
        return true;
    }
}
