namespace VirtualDesktopClient.Shared;

/// <summary>只保存已知 PC 按键组合。标题不参与键码解析，快捷键禁止宏、命令和路径。</summary>
internal sealed record KeyboardShortcut(string Name,MappingKey[] Keys)
{
    internal const string Defaults="复制=CTRL+C;粘贴=CTRL+V;剪切=CTRL+X;全选=CTRL+A;撤销=CTRL+Z;重做=CTRL+Y;任务切换=ALT+TAB;显示桌面=WIN+D;任务视图=WIN+TAB";
    internal static readonly string[] Rows=[
        "ESC F1 F2 F3 F4 F5 F6 F7 F8 F9 F10 F11 F12",
        "1 2 3 4 5 6 7 8 9 0 BACKSPACE",
        "TAB Q W E R T Y U I O P",
        "A S D F G H J K L ENTER",
        "SHIFT Z X C V B N M UP",
        "CTRL WIN ALT SPACE LEFT DOWN RIGHT",
        "INSERT DELETE HOME END PGUP PGDN"
    ];
    internal static KeyboardShortcut[] Parse(string value)
    {
        if(value.Length>2048)throw new ArgumentException("快捷键文本不能超过 2048 字符");
        var entries=value.Split(';',StringSplitOptions.TrimEntries|StringSplitOptions.RemoveEmptyEntries);
        if(entries.Length is <1 or >24)throw new ArgumentException("请保留 1–24 个快捷键");
        var names=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        return entries.Select(entry=>{
            var parts=entry.Split('=',StringSplitOptions.TrimEntries);
            if(parts.Length!=2||parts[0].Length is <1 or >20||parts[0].Any(char.IsControl)||!names.Add(parts[0]))
                throw new ArgumentException("请使用不重复的名称，例如 复制=CTRL+C;桌面=WIN+D");
            var keys=MappingKeys.Parse(parts[1]);
            if(keys.Any(k=>k.ScanCode==0))throw new ArgumentException("此处仅支持键盘按键");
            return new KeyboardShortcut(parts[0],keys);
        }).ToArray();
    }
}

/// <summary>组合键在本地选择，只有按下发送按钮时才产生远程输入。所有脉冲按独立来源归还。</summary>
internal sealed class KeyboardComposer(Action<string,MappingKey,bool> send,Func<bool> allowed)
{
    private readonly List<MappingKey> pending=[];
    private readonly Dictionary<string,MappingKey[]> active=[];
    internal string Pending=>string.Join("+",pending.Select(k=>k.Label));
    internal void Toggle(MappingKey key)
    {
        if(key.ScanCode==0)throw new ArgumentException("请选择键盘按键");
        if(pending.Remove(key))return;
        if(pending.Count>=4)throw new ArgumentException("组合最多 4 键，再点已选按键可移除");
        pending.Add(key);
    }
    internal Task CommitAsync()
    {
        if(pending.Count==0)throw new ArgumentException("请先选择按键");
        var keys=pending.ToArray();pending.Clear();
        return PulseAsync(keys);
    }
    internal void Hold(string source,MappingKey key,bool down)
    {
        if(!down){End(source);return;}
        if(!allowed()||active.ContainsKey(source))return;
        active.Add(source,[key]);send(source,key,true);
    }
    internal async Task PulseAsync(MappingKey[] keys)
    {
        if(!allowed())return;
        if(keys.Length is <1 or >4||keys.Any(k=>k.ScanCode==0||!MappingKeys.IsValid(k))||keys.Distinct().Count()!=keys.Length)
            throw new ArgumentException("键盘组合无效");
        string source="chord-"+Guid.NewGuid().ToString("N");
        active.Add(source,keys);
        try {
            foreach(var key in keys)send(source,key,true);
            await Task.Delay(65);
        } finally {End(source);}
    }
    private void End(string source)
    {
        if(active.Remove(source,out var keys))foreach(var key in keys.Reverse())send(source,key,false);
    }
    internal void Cancel()
    {
        pending.Clear();
        foreach(var source in active.Keys.ToArray())End(source);
    }
}

internal readonly record struct PadSample(int Buttons,int LeftX,int LeftY,int RightX,int RightY,int LeftTrigger,int RightTrigger)
{
    private static int Axis(int n)=>Math.Clamp(n,-32768,32767);
    internal static PadSample Merge(PadSample hardware,PadSample touch)
    {
        // 虚拟摇杆以一整对轴优先，避免一个物理轴与另一个触控轴拼成错误的斜向。
        var left=touch.LeftX!=0||touch.LeftY!=0?touch:hardware;
        var right=touch.RightX!=0||touch.RightY!=0?touch:hardware;
        return new((hardware.Buttons|touch.Buttons)&65535,Axis(left.LeftX),Axis(left.LeftY),Axis(right.RightX),Axis(right.RightY),
            Math.Clamp(Math.Max(hardware.LeftTrigger,touch.LeftTrigger),0,255),Math.Clamp(Math.Max(hardware.RightTrigger,touch.RightTrigger),0,255));
    }
    internal object Message()=>new{type="input.send",kind="Gamepad",buttons=Buttons,leftTrigger=LeftTrigger,rightTrigger=RightTrigger,leftX=LeftX,leftY=LeftY,rightX=RightX,rightY=RightY};
}

/// <summary>只复用当前会话的一个手柄通道。桌面模式不再重复推送 Gamepad，静止时不发数据。</summary>
internal sealed class GamepadRouter(Action<PadSample> send,Action<MappingKey,bool> emit,Action<int,int,int> motion)
{
    private static readonly (int Mask,MappingKey Key)[] DesktopButtons=new[]{
        (1,"UP"),(2,"DOWN"),(4,"LEFT"),(8,"RIGHT"),(16,"ESC"),(32,"TAB"),
        (256,"PGUP"),(512,"PGDN"),(4096,"LMB"),(8192,"RMB"),(16384,"ENTER"),(32768,"SPACE")
    }.Select(pair=>(pair.Item1,MappingKeys.Parse(pair.Item2)[0])).ToArray();
    private PadSample hardware,touch,last;
    private bool desktop;
    private double dx,dy,wheel;
    internal bool Desktop=>desktop;
    internal float Speed {get;set;}=1;
    internal bool Moving=>desktop&&(Math.Abs(last.LeftX)>5000||Math.Abs(last.LeftY)>5000||Math.Abs(last.RightY)>5000);
    internal void SetMode(bool value){Reset();desktop=value;}
    internal void Physical(PadSample value){hardware=value;Update();}
    internal void Virtual(PadSample value){touch=value;Update();}
    private void Update()
    {
        var current=PadSample.Merge(hardware,touch);
        if(current==last)return;
        if(!desktop){last=current;send(current);return;}
        int changed=current.Buttons^last.Buttons;last=current;
        foreach(var (mask,key) in DesktopButtons)if((changed&mask)!=0)emit(key,(current.Buttons&mask)!=0);
        if(!Moving)dx=dy=wheel=0;
    }
    internal void Advance(int milliseconds)
    {
        if(!Moving)return;
        double dt=Math.Clamp(milliseconds,0,50)/1000d;
        static double Axis(int value)=>Math.Sign(value)*Math.Max(0,Math.Abs(value)-5000)/27768d;
        double speed=double.IsFinite(Speed)?Math.Clamp(Speed,.25f,4):1;
        dx+=Axis(last.LeftX)*dt*900*speed;dy-=Axis(last.LeftY)*dt*900*speed;wheel+=Axis(last.RightY)*dt*8;
        int x=(int)dx,y=(int)dy,z=(int)wheel;dx-=x;dy-=y;wheel-=z;
        if(x!=0||y!=0||z!=0)motion(x,y,z*15);
    }
    internal void Reset(){hardware=touch=default;Update();dx=dy=wheel=0;}
}
