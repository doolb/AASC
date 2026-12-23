using System.Text.Json;

namespace VirtualDesktopClient.Shared;

/// <summary>当前视频的平板手势。仅在界面线程调用，平台触点编号不直接透传到宿主。</summary>
internal sealed class TabletInput(Action<object> send)
{
    private readonly Dictionary<int,(int Slot,int X,int Y)> held=new();
    private string? stream;
    private long last;
    private bool dirty;
    internal bool Available=>stream!=null;
    internal bool Enabled {get;private set;}
    internal bool Pressed=>held.Count!=0;
    internal bool Holds(int id)=>held.ContainsKey(id);

    internal void Bind(JsonElement ready)
    {
        Reset(true);
        if(ready.ValueKind!=JsonValueKind.Object||!ClientUi.Capability(ready,"tabletTouch"))return;
        if(!ready.TryGetProperty("tabletStream",out var value)||value.ValueKind!=JsonValueKind.String)return;
        string? id=value.GetString();
        if(id?.Length==32&&id.All(Uri.IsHexDigit))stream=id;
    }

    internal bool Failed(JsonElement error)
    {
        if(stream==null||!error.TryGetProperty("id",out var id)||id.ValueKind!=JsonValueKind.String||
            id.GetString()!="tablet-"+stream)return false;
        Reset(true);return true;
    }

    internal bool Enable()=>Enabled=Available;
    private static int Coord(double p)=>(int)Math.Round(Math.Clamp(p,0,1)*65535,MidpointRounding.AwayFromZero);

    private void Emit(string kind)
    {
        int[] points=new int[held.Count*3];
        int i=0;
        foreach(var p in held.Values){points[i++]=p.Slot;points[i++]=p.X;points[i++]=p.Y;}
        dirty=false;last=Environment.TickCount64;
        send(new{type="input.touch",kind,tabletStream=stream,id="tablet-"+stream,contacts=points});
    }

    internal bool Down(int id,double x,double y)
    {
        if(!Enabled||held.ContainsKey(id)||held.Count>=10||!(x>=0&&x<=1&&y>=0&&y<=1))return false;
        int slot=1;
        foreach(var p in held.Values.OrderBy(p=>p.Slot))if(p.Slot==slot)slot++;
        held.Add(id,(slot,Coord(x),Coord(y)));
        Emit(held.Count==1?"start":"frame");return true;
    }

    // 同一平台事件中的多根手指先同时更新，再组成一帧发送。
    internal void Move(int id,double x,double y)
    {
        if(!held.TryGetValue(id,out var before)||!double.IsFinite(x)||!double.IsFinite(y))return;
        var after=(before.Slot,Coord(x),Coord(y));
        if(before==after)return;
        held[id]=after;dirty=true;
    }
    internal void Flush()
    {
        if(Pressed&&(dirty||Environment.TickCount64-last>=350))Emit("frame");
    }
    internal void Up(int id)
    {
        if(!held.ContainsKey(id))return;
        if(dirty)Emit("frame");
        held.Remove(id);
        Emit(Pressed?"frame":"end");
    }
    internal void Cancel()
    {
        if(!Pressed)return;
        held.Clear();Emit("cancel");
    }
    internal void Reset(bool detach=false)
    {
        Cancel();Enabled=false;
        if(detach)stream=null;
    }
}
