using System.Text.Json;

namespace VirtualDesktopClient.Shared;

/// <summary>本机审批过的会话工具。开启与恢复按钮只反映宿主应答，取消和超时不猜测执行结果。</summary>
internal sealed class SessionSecurityClient(Func<object,Task> send,Action changed,int timeout=10000)
{
    private const string Prefix="workstation-";
    private int generation;
    private string? pending;
    private bool known,unlocked,canMute;
    internal bool LockAllowed {get;private set;}
    internal bool MuteAllowed {get;private set;}
    internal bool Enabled=>LockAllowed||MuteAllowed;
    internal bool Busy {get;private set;}
    internal bool ArmOn {get;private set;}
    internal bool OwnMute {get;private set;}
    internal bool AllowLock=>!Busy&&LockAllowed&&known&&unlocked;
    internal bool AllowArm=>AllowLock||!Busy&&LockAllowed&&known&&ArmOn;
    internal bool AllowMute=>!Busy&&MuteAllowed&&known&&(OwnMute||canMute);
    internal string Note {get;private set;}="";
    internal string? FinalNotice {get;private set;}
    internal string ArmLabel=>ArmOn?"取消断开锁屏":"本次断开时锁屏";
    internal string MuteLabel=>OwnMute?"恢复原输出":"临时静音";
    internal void Bind(JsonElement caps)
    {
        bool assisted=caps.ValueKind==JsonValueKind.Object&&ClientUi.Capability(caps,"assisted");
        generation++;pending=FinalNotice=null;
        LockAllowed=assisted&&ClientUi.Capability(caps,"workstationLock");
        MuteAllowed=assisted&&ClientUi.Capability(caps,"endpointMute");
        Busy=known=ArmOn=OwnMute=unlocked=canMute=false;Note="请刷新宿主状态";changed();
    }
    private static string Label(string? value)=>value switch{
        "requested"=>"已发起锁屏，实际状态待宿主核对","locked"=>"宿主已确认锁定，本次连接已结束",
        "lock_failed"=>"系统未接受锁屏","unknown"=>"无法确认交互会话状态","busy"=>"请先处理文件、副屏或其他会话占用",
        "armed"=>"断开时将尝试锁屏","disarmed"=>"已取消断开锁屏","muted"=>"已临时静音指定输出",
        "already_muted"=>"宿主原已静音，未改动","restored"=>"原音频输出已恢复","restore_pending"=>"未确认恢复，请在宿主核对",
        "mute_failed"=>"音频端点未确认静音","no_output"=>"未取得播放设备","current"=>"",_=>"未确认操作结果"
    };
    private static string? Prompt(string action)=>action switch{
        "lock"=>"立即锁定宿主并结束本次连接？解锁需要宿主本人登录。",
        "arm"=>"本次连接结束或网络断开时尝试锁定宿主？","disarm"=>"取消本次断开锁屏？",
        "mute"=>"临时静音宿主的多媒体输出？可能同时影响远程声音。","restore"=>"恢复本次临时静音的原设备？",_=>null
    };
    private void Fail(){pending=null;known=Busy=false;Note="未确认宿主状态，请刷新核对";changed();}
    internal async Task RunAsync(string button,Func<string,Task<bool>> confirm)
    {
        if(!Enabled||Busy||FinalNotice!=null)return;
        string action=button switch{
            "status"=>"status","lock" when AllowLock=>"lock","arm" when AllowArm=>ArmOn?"disarm":"arm",
            "mute" when AllowMute=>OwnMute?"restore":"mute",_=>""
        };
        if(action.Length==0)return;
        int round=generation;
        string? id=null;
        Busy=true;changed();
        try{
            if(Prompt(action) is string prompt&&!await confirm(prompt)){
                if(round==generation){Busy=false;changed();}return;
            }
            if(generation!=round)return;
            id=pending=Prefix+Guid.NewGuid().ToString("N");
            Note="等待宿主回读…";changed();
            _=ExpireAsync(round,id);
            await send(new{type="security."+action,id}).WaitAsync(TimeSpan.FromMilliseconds(timeout));
        }
        catch(Exception){if(generation==round&&Busy&&pending==id)Fail();}
    }
    private async Task ExpireAsync(int round,string id)
    {
        await Task.Delay(timeout);
        if(generation==round&&pending==id)Fail();
    }
    internal bool Receive(JsonElement reply)
    {
        if(!reply.TryGetProperty("id",out var key)||key.ValueKind!=JsonValueKind.String||
            key.GetString() is not {} id||!id.StartsWith(Prefix,StringComparison.Ordinal))return false;
        if(pending!=id)return true;
        try{
            if(reply.GetProperty("type").GetString()!="security.current"){Fail();return true;}
            using var doc=JsonDocument.Parse(reply.GetProperty("data").GetString()!);
            var state=doc.RootElement;
            bool? Flag(string name)=>state.GetProperty(name).ValueKind switch{JsonValueKind.True=>true,JsonValueKind.False=>false,_=>null};
            string? outcome=state.GetProperty("outcome").GetString();
            var locked=Flag("locked");var muted=Flag("muted");
            unlocked=locked==false;ArmOn=Flag("armed")==true;OwnMute=Flag("owned")==true;
            canMute=muted==false&&Flag("busy")==false;
            var lines=new List<string>();var result=Label(outcome);
            if(result.Length!=0)lines.Add(result);
            if(outcome is "locked" or "requested")FinalNotice=result;
            if(LockAllowed)lines.Add((locked switch{true=>"已锁定",false=>"未锁定",_=>"锁定状态未知"})+" · 断开锁屏"+(ArmOn?"开启":"关闭"));
            if(MuteAllowed)lines.Add(muted switch{true=>"默认输出静音",false=>"默认输出未静音",_=>"默认输出状态未知"});
            if(OwnMute)lines.Add("断开将尝试恢复原输出");
            pending=null;Busy=false;known=FinalNotice==null;
            Note=string.Join(Environment.NewLine,lines);changed();
        }catch(Exception){Fail();}
        return true;
    }
}
