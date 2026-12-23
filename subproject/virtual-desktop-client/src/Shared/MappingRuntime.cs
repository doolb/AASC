namespace VirtualDesktopClient.Shared;

/// <summary>命中测试和绘图共用像素坐标。功能夹仅改变展开时的位置，保留成员原始布局。</summary>
internal readonly record struct MappingArea(MappingControl Control,float X,float Y,float Radius)
{
    internal bool Contains(float x,float y)=>MathF.Pow(x-X,2)+MathF.Pow(y-Y,2)<=Radius*Radius;
    internal static IEnumerable<MappingArea> Layout(MappingScheme scheme,float width,float height,string? folder=null,bool hidden=false,bool editing=false)
    {
        float unit=Math.Min(width,height);
        foreach(var c in scheme.Controls){
            if(!editing&&(c.Group.Length!=0||hidden&&c.Kind!="show"))continue;
            yield return new(c,c.X*width,c.Y*height,c.Radius*unit*scheme.Scale);
        }
        if(folder==null||editing||hidden)yield break;
        var root=scheme.Controls.FirstOrDefault(c=>c.Id==folder);
        if(root==null)yield break;
        var items=scheme.Controls.Where(c=>c.Group==folder).ToArray();
        bool ring=root.Kind=="radial";
        float r=unit*Math.Min(.066f*scheme.Scale,ring?.085f:.46f/Math.Max(1,items.Length));
        float offset=ring?3.2f*r:0;
        float x=Math.Clamp(root.X*width,offset+r,width-offset-r);
        float half=ring?offset+r:items.Length*r*1.05f;
        float y=Math.Clamp(root.Y*height,half,height-half);
        if(!ring)x=Math.Clamp(x+(x>width/2?-1:1)*(root.Radius*unit*scheme.Scale+r*1.2f),r,width-r);
        for(int i=0;i<items.Length;i++){
            float angle=MathF.Tau*i/items.Length;
            yield return new(items[i],x+MathF.Cos(angle)*offset,
                y+(ring?MathF.Sin(angle)*offset:(i-(items.Length-1)*.5f)*r*2.1f),r);
        }
    }
}

/// <summary>所有事件和计时推进在同一界面线程执行，移除计时状态即停止未发送的步骤。</summary>
internal sealed class MappingRuntime(Action<MappingKey,bool> emit,Action<int,int>? move=null,Action<string,bool>? action=null,Func<long>? clock=null)
{
    private static readonly MappingKey Right=MappingKeys.Parse("RMB")[0];
    private static readonly MappingKey UpWheel=MappingKeys.Parse("WHEELUP")[0],DownWheel=MappingKeys.Parse("WHEELDOWN")[0];
    private readonly Dictionary<int,Active> pointers=[];
    private readonly Dictionary<string,Active> persistent=[];
    private readonly Dictionary<int,int> counts=[];
    private MappingScheme scheme=MappingScheme.Empty();
    private string? folder;
    private bool hidden;
    internal bool BlockBackground=>!hidden&&scheme.BlockOutside;
    internal bool CaptureLeft=>!hidden&&scheme.Controls.Any(c=>c.Kind=="freeStick");
    internal bool RightMode=>pointers.Values.Any(a=>a.Control.Kind=="right");
    internal bool HasTimers=>persistent.Values.Any(a=>a.Steps.Length>0);
    internal bool IsActive(string id)=>persistent.ContainsKey(id)||pointers.Values.Any(a=>a.Control.Id==id)||folder==id;
    private long Now=>clock?.Invoke()??Environment.TickCount64;
    internal IEnumerable<MappingArea> Layout(float w,float h,bool editing=false)=>MappingArea.Layout(scheme,w,h,folder,hidden,editing);
    // 自由摇杆的临时中心只用于绘制，不能改变配置或扩大命中范围。
    internal IEnumerable<(MappingArea Area,(float X,float Y)? Thumb)> Display(float w,float h,bool editing=false)
    {
        foreach(var item in Layout(w,h,editing)){
            var active=!editing&&item.Control.Kind is "freeStick" or "stick"?
                pointers.Values.FirstOrDefault(p=>p.Control.Id==item.Control.Id):null;
            if(active==null){yield return (item,null);continue;}
            var area=active.Area;
            float x=active.X-area.X,y=active.Y-area.Y;
            float factor=Math.Min(1,area.Radius*.68f/Math.Max(.01f,MathF.Sqrt(x*x+y*y)));
            yield return (area,(area.X+x*factor,area.Y+y*factor));
        }
    }
    internal void SetScheme(MappingScheme value){MappingStore.Validate(value);ReleaseAll();scheme=value;}

    internal bool Down(int pointer,float x,float y,float width,float height)
    {
        if(pointer<0||!Valid(x,y,width,height)||pointers.ContainsKey(pointer))return false;
        x*=width;y*=height;
        // 自由摇杆的静态图标只供编辑和提示。先命中实际按钮，再用左侧空白处作为临时盘心。
        var area=Layout(width,height).LastOrDefault(a=>a.Control.Kind!="freeStick"&&a.Contains(x,y));
        if(area.Control==null&&!hidden&&x<width*.5f)area=Layout(width,height).FirstOrDefault(a=>a.Control.Kind=="freeStick");
        var control=area.Control;
        if(control==null){
            if(folder!=null){folder=null;return true;}
            return BlockBackground;
        }
        if(control.IsFolder){folder=folder==control.Id?null:control.Id;return true;}
        if(control.Kind=="show"){bool hide=!hidden;ReleaseAll();hidden=hide;return true;}
        if(control.Kind=="keyboard"){action?.Invoke("keyboard",true);return true;}
        // 控件已被占用时仍吞掉新触点，避免穿透到背景鼠标。只有首个触点写入 pointers。
        if(control.Kind is "stick" or "freeStick" or "view" or "wheel"&&pointers.Values.Any(a=>a.Control.Id==control.Id))return true;
        if(control.Kind=="freeStick")area=area with {X=x,Y=y};
        var active=new Active(area,x,y);
        pointers.Add(pointer,active);
        switch(control.Kind){
            case "stick":case "freeStick":Direction(active,x,y);break;
            case "zoom":if(pointers.Values.Count(a=>a.Control.Kind=="zoom")==1)action?.Invoke("zoom",true);break;
            case "macro":Start(active,control.Steps);break;
            case "button":
                switch(control.Mode){
                    case "toggle":Start(active,[]);break;
                    case "tap":Start(active,[new(control.Keys,55,0)]);break;
                    default:Apply(active,control.Keys);break;
                }
                break;
        }
        return true;
    }
    private static bool Valid(float x,float y,float w,float h)=>float.IsFinite(x)&&float.IsFinite(y)&&float.IsFinite(w)&&float.IsFinite(h)&&w>0&&h>0;
    internal void Move(int pointer,float x,float y,float width,float height)
    {
        if(!Valid(x,y,width,height)||!pointers.TryGetValue(pointer,out var active))return;
        x*=width;y*=height;
        var c=active.Control;
        if(c.Kind is "stick" or "freeStick"){Direction(active,x,y);return;}
        if(c.Kind is not ("view" or "wheel")&&c.Mode!="drag")return;
        float dx=x-active.X,dy=y-active.Y;
        bool inside=active.Area.Contains(active.X,active.Y)&&active.Area.Contains(x,y);
        active.X=x;active.Y=y;
        if(c.Kind=="view"&&!inside)return;
        if(c.Kind=="wheel"){
            float threshold=Math.Max(4,active.Area.Radius*.36f);
            active.RemY-=dy*c.SensitivityY/threshold;
            int steps=Math.Clamp((int)active.RemY,-12,12);
            active.RemY-=MathF.Truncate(active.RemY);
            for(int i=0;i<Math.Abs(steps);i++)emit(steps>0?UpWheel:DownWheel,true);
            return;
        }
        active.RemX+=dx*c.SensitivityX*(c.Kind=="view"?scheme.ViewX:1);
        active.RemY+=dy*c.SensitivityY*(c.Kind=="view"?scheme.ViewY:1);
        int mx=Math.Clamp((int)active.RemX,-2048,2048),my=Math.Clamp((int)active.RemY,-2048,2048);
        active.RemX-=MathF.Truncate(active.RemX);active.RemY-=MathF.Truncate(active.RemY);
        if(mx!=0||my!=0)move?.Invoke(mx,my);
    }
    internal void Up(int pointer)
    {
        if(!pointers.Remove(pointer,out var active))return;
        Apply(active,[]);
        if(active.Control.Kind=="zoom"&&pointers.Values.All(a=>a.Control.Kind!="zoom"))action?.Invoke("zoom",false);
    }
    internal void ReleaseAll()
    {
        foreach(int id in pointers.Keys.ToArray())Up(id);
        foreach(var active in persistent.Values)Apply(active,[]);
        persistent.Clear();hidden=false;folder=null;
    }
    private void Start(Active source,MappingStep[] steps)
    {
        string id=source.Control.Id;
        if(persistent.Remove(id,out var existing)){Apply(existing,[]);return;}
        var state=new Active(source.Area,source.X,source.Y){Steps=steps};
        persistent.Add(id,state);
        if(steps.Length==0){Apply(state,source.Control.Keys);return;}
        Apply(state,steps[0].Keys);state.Due=Now+steps[0].HoldMs;
    }
    internal void Advance()
    {
        long now=Now;
        foreach(var active in persistent.Values.ToArray()){
            if(active.Steps.Length==0||active.Due>now)continue;
            if(!active.Waiting){
                Apply(active,[]);
                int pause=active.Steps[active.Index++].PauseMs;
                if(active.Index==active.Steps.Length){persistent.Remove(active.Control.Id);continue;}
                active.Waiting=true;active.Due=now+pause;
                if(pause>0)continue;
            }
            var step=active.Steps[active.Index];
            Apply(active,step.Keys);active.Waiting=false;active.Due=now+step.HoldMs;
        }
    }
    private void Direction(Active state,float x,float y)
    {
        var area=state.Area;state.X=x;state.Y=y;
        float dx=(x-area.X)/area.Radius,dy=(y-area.Y)/area.Radius;
        var keys=area.Control.Keys;var next=new List<MappingKey>(2);
        if(dy<-.3f)next.Add(keys[0]);if(dx<-.3f)next.Add(keys[1]);
        if(dy>.3f)next.Add(keys[2]);if(dx>.3f)next.Add(keys[3]);
        Apply(state,next.ToArray());
    }
    private void Apply(Active active,MappingKey[] keys)
    {
        // 按下时解析右键替代，抬起用已记录的真实按键，避免模式先松开造成右键卡住。
        var desired=RightMode?keys.Select(k=>k.MouseButton==1?Right:k).Distinct().ToArray():keys;
        foreach(var key in active.Held.Reverse()){
            if(desired.Contains(key)||key.Wheel!=0)continue;
            if(--counts[key.VirtualKey]==0){counts.Remove(key.VirtualKey);emit(key,false);}
        }
        foreach(var key in desired){
            if(active.Held.Contains(key))continue;
            if(key.Wheel!=0){emit(key,true);continue;}
            counts.TryGetValue(key.VirtualKey,out int count);counts[key.VirtualKey]=count+1;
            if(count==0)emit(key,true);
        }
        active.Held=desired;
    }
    private sealed class Active(MappingArea area,float x,float y)
    {
        internal readonly MappingArea Area=area;
        internal MappingControl Control=>Area.Control;
        internal float X=x,Y=y,RemX,RemY;
        internal MappingKey[] Held=[];
        internal MappingStep[] Steps=[];
        internal long Due;
        internal int Index;
        internal bool Waiting;
    }
}
