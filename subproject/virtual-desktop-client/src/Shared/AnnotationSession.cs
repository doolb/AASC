using System.Text.Json;

namespace VirtualDesktopClient.Shared;

/// <summary>原生端共用的临时批注。只接受服务端回显，调用者在 UI 线程投递消息和触点。</summary>
internal sealed class AnnotationSession(Action<object> send,Action release,Action changed,Func<long>? clock=null)
{
    internal sealed record Mark(int Author,int[] Points,long Until);
    internal static readonly string[] Colors=["#47EFFF","#FFD653","#FF82A3","#A9F269"];
    private readonly List<Mark> lines=[];
    private string? pending;
    private long request,joinUntil;
    private int pen;
    private int? pointer;
    private int[]? last;
    private long lastSent;
    private long Now=>clock?.Invoke()??Environment.TickCount64;
    private string Id=>"ink-"+(++request);
    internal IReadOnlyList<Mark> Marks=>lines;
    internal bool Supported {get;private set;}
    internal bool Joined=>pen>0;
    internal bool Drawing {get;private set;}
    internal bool Waiting=>pending!=null;
    internal string Room {get;private set;}="";
    internal string Note {get;private set;}="";
    internal long NextTick=>Waiting?joinUntil:lines.Count>0?lines[0].Until:0;
    internal int Delay=>(int)Math.Clamp(NextTick-Now,10,8000);
    private void Report(string value){Note=value;changed();}

    internal void Bind(bool available)
    {
        if(Supported==available)return;
        Supported=available;
        Reset("");
    }
    internal void Join(string? code)
    {
        if(!Supported||Joined||Waiting)return;
        if(code!=null){
            code=code.Trim().ToUpperInvariant();
            if(code.Length!=12||code.Any(c=>!char.IsAsciiHexDigitUpper(c))){Report("请填写 12 位组码");return;}
        }
        pending=Id;joinUntil=Now+8000;
        send(new{type=code==null?"annotation.open":"annotation.join",id=pending,inkRoom=code});
        Report("等待加入…");
    }
    internal void Clear()
    {
        if(Joined)send(new{type="annotation.clear",inkPen=pen,id=Id});
    }
    internal void Leave()
    {
        if(Joined)send(new{type="annotation.leave",inkPen=pen});
        Reset("已退出本次批注");
    }
    private void Reset(string value)
    {
        if(Drawing)release();
        CancelStroke();Drawing=false;pending=null;lines.Clear();Room="";pen=0;Report(value);
    }
    internal void SetDrawing(bool value,bool available)
    {
        if(value&&(!Joined||!available)){Report("请先播放视频，退出小窗、增强或映射编辑");return;}
        if(Drawing==value)return;
        release();CancelStroke();Drawing=value;
        Report(value?"正在批注，远端输入已暂停":"已收起画笔");
    }
    internal void CancelStroke(int contact){if(pointer==contact)CancelStroke();}
    internal void CancelStroke(){pointer=null;last=null;}
    internal void Tick()
    {
        if(Waiting&&Now>=joinUntil){Reset("批注请求超时");return;}
        long stamp=Now;
        if(lines.RemoveAll(line=>line.Until<=stamp)>0)changed();
    }
    internal void Point(int contact,double x,double y,bool start,bool end)
    {
        if(!Drawing||!Joined)return;
        if(start&&pointer==null){pointer=contact;last=null;}
        if(pointer!=contact)return;
        if(!double.IsFinite(x)||!double.IsFinite(y)||x<0||x>1||y<0||y>1){CancelStroke();return;}
        long now=Now;
        if(!end&&last!=null&&now-lastSent<55)return;
        int[] pt=[(int)Math.Round(x*10000),(int)Math.Round(y*10000)];
        if(last==null||!last.SequenceEqual(pt)){
            int[] ink=last==null?pt:[..last,..pt];
            send(new{type="annotation.stroke",id=Id,inkPen=pen,ink});
            last=pt;lastSent=now;
        }
        if(end)CancelStroke();
    }

    internal bool Receive(JsonElement message)
    {
        string? Text(string key)=>message.TryGetProperty(key,out var v)&&v.ValueKind==JsonValueKind.String?v.GetString():null;
        int Number(string key)=>message.TryGetProperty(key,out var v)&&v.ValueKind==JsonValueKind.Number&&v.TryGetInt32(out int n)?n:0;
        string? type=Text("type"),id=Text("id");
        if(type=="operation.error"&&id?.StartsWith("ink-",StringComparison.Ordinal)==true){
            if(id==pending)pending=null;
            string? err=Text("error");
            if(err is "annotation_stale" or "access_denied")Reset("批注授权或成员已失效");
            else Report(err switch{"annotation_rate"=>"操作太快，请稍后再试","annotation_full"=>"批注组已满",
                "annotation_unknown"=>"组码无效或小组已关闭",_=>"批注操作未通过"});
            return true;
        }
        if(type?.StartsWith("annotation.",StringComparison.Ordinal)!=true)return false;
        int author=Number("inkPen");
        if(type=="annotation.joined"){
            string? room=Text("inkRoom");
            if(author<1||room?.Length!=12||!room.All(char.IsAsciiHexDigitUpper))return true;
            if(!Supported||pending==null||id!=pending||Now>=joinUntil){
                send(new{type="annotation.leave",inkPen=author});return true;
            }
            pen=author;Room=room;pending=null;Report("已加入，五秒后笔迹会自动消失");
            return true;
        }
        if(!Joined||Number("inkFor")!=pen||author<=0)return true;
        if(type=="annotation.clear"){lines.RemoveAll(mark=>mark.Author==author);changed();return true;}
        if(type!="annotation.stroke"||!message.TryGetProperty("ink",out var values)||values.ValueKind!=JsonValueKind.Array)return true;
        int count=values.GetArrayLength();
        if(count is <2 or >32||count%2!=0)return true;
        int[] points=new int[count];
        int index=0;
        foreach(var v in values.EnumerateArray()){
            if(v.ValueKind!=JsonValueKind.Number||!v.TryGetInt32(out int n)||n is <0 or >10000)return true;
            points[index++]=n;
        }
        if(lines.Count>=256)lines.RemoveAt(0);
        lines.Add(new Mark(author,points,Now+5000));changed();
        return true;
    }
}
