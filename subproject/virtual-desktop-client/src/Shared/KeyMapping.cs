using System.Text.Json;

namespace VirtualDesktopClient.Shared;

internal sealed record MappingKey(string Label,int VirtualKey,int ScanCode)
{
    // 鼠标使用独立的本地编号空间，不会被当成键盘扫描码或 Windows 虚拟键发送。
    [System.Text.Json.Serialization.JsonIgnore]
    internal int MouseButton=>VirtualKey is >=257 and <=261?VirtualKey-256:0;
    [System.Text.Json.Serialization.JsonIgnore]
    internal int Wheel=>VirtualKey switch { 262=>1,263=>-1,_=>0 };
}

internal sealed record MappingStep(MappingKey[] Keys,int HoldMs,int PauseMs);

internal sealed record MappingControl(string Id,string Kind,float X,float Y,float Radius,MappingKey[] Keys)
{
    internal const float MinRadius=.025f,MaxRadius=.25f;
    public float Opacity {get;init;}=1;
    public float SensitivityX {get;init;}=1;
    public float SensitivityY {get;init;}=1;
    public string Mode {get;init;}="hold";
    public MappingStep[] Steps {get;init;}=[];
    public string Title {get;init;}="";
    public string Group {get;init;}="";
    internal bool IsFolder=>Kind is "list" or "radial";
    internal string Caption=>Title.Length!=0?Title:Kind switch {
        "list"=>"列表","radial"=>"轮盘","show"=>"显隐","zoom"=>"放大","right"=>"右键","keyboard"=>"键盘",
        "view"=>"视角","wheel"=>"滚轮","macro"=>"宏","freeStick"=>"自由摇杆",
        "stick"=>string.Join("",Keys.Select(k=>k.Label)),_=>string.Join("+",Keys.Select(k=>k.Label))
    };
}
internal sealed record MappingScheme(int Version,MappingControl[] Controls)
{
    public float Opacity {get;init;}=1;
    public float Scale {get;init;}=1;
    public bool BlockOutside {get;init;}
    public bool Haptic {get;init;}
    public float ViewX {get;init;}=1;
    public float ViewY {get;init;}=1;
    public bool PinchZoom {get;init;}=true;
    internal static MappingScheme Empty()=>new(2,[]);
}

/// <summary>只允许已核对的 PC 虚拟键与扫描码组合进入用户方案。</summary>
internal static class MappingKeys
{
    private static readonly Dictionary<string,MappingKey> Catalog=Build();
    private static Dictionary<string,MappingKey> Build()
    {
        var keys=new Dictionary<string,MappingKey>(StringComparer.OrdinalIgnoreCase);
        void Add(string label,int virtualKey,int scan)=>keys.Add(label,new MappingKey(label,virtualKey,scan));
        int[] letters=[30,48,46,32,18,33,34,35,23,36,37,38,50,49,24,25,16,19,31,20,22,47,17,45,21,44];
        for(int i=0;i<letters.Length;i++)Add(((char)('A'+i)).ToString(),'A'+i,letters[i]);
        int[] digits=[11,2,3,4,5,6,7,8,9,10];
        for(int i=0;i<digits.Length;i++)Add(i.ToString(), '0'+i,digits[i]);
        Add("SPACE",32,57);Add("CTRL",17,29);Add("SHIFT",16,42);Add("ALT",18,56);
        Add("TAB",9,15);Add("ESC",27,1);Add("ENTER",13,28);
        Add("UP",38,0xE048);Add("LEFT",37,0xE04B);Add("DOWN",40,0xE050);Add("RIGHT",39,0xE04D);
        Add("BACKSPACE",8,14);Add("DELETE",46,0xE053);Add("HOME",36,0xE047);Add("END",35,0xE04F);
        Add("PGUP",33,0xE049);Add("PGDN",34,0xE051);Add("INSERT",45,0xE052);Add("WIN",91,0xE05B);
        for(int i=1;i<=12;i++)Add("F"+i,111+i,i<=10?58+i:76+i);
        Add("LMB",257,0);Add("RMB",258,0);Add("MMB",259,0);Add("X1",260,0);Add("X2",261,0);
        Add("WHEELUP",262,0);Add("WHEELDOWN",263,0);
        return keys;
    }
    internal static MappingKey[] Parse(string text)
    {
        string[] parts=text.Split('+',StringSplitOptions.TrimEntries);
        if(parts.Length<1 || parts.Length>4)throw new ArgumentException("请输入 1–4 个按键");
        var result=new List<MappingKey>();var seen=new HashSet<int>();
        foreach(string part in parts){
            if(!Catalog.TryGetValue(part,out var key) || !seen.Add(key.VirtualKey))throw new ArgumentException("按键无效或重复");
            result.Add(key);
        }
        return result.ToArray();
    }
    // 每一步是一个按住、全部抬起、等待的完整周期，不能从文件注入不配对的按键事件。
    internal static MappingStep[] ParseSteps(string text)
    {
        var rows=text.Split(';',StringSplitOptions.TrimEntries);
        if(rows.Length is <1 or >32)throw new ArgumentException("每个宏最多 32 步");
        return rows.Select(row=>{
            string[] parts=row.Split('@');
            string[] timing=parts.Length==2?parts[1].Split('/'):["60","80"];
            if(parts.Length>2||timing.Length!=2||!int.TryParse(timing[0],out int hold)||!int.TryParse(timing[1],out int pause))
                throw new ArgumentException("宏格式示例：CTRL+A@60/100;B@80/0");
            var step=new MappingStep(Parse(parts[0]),hold,pause);
            if(!MappingStore.ValidStep(step))throw new ArgumentException("按住 16–5000 毫秒，间隔 0–5000 毫秒");
            return step;
        }).ToArray();
    }
    internal static bool IsValid(MappingKey? key)=>key!=null && Catalog.TryGetValue(key.Label??"",out var known) && known==key;
}

/// <summary>有界本地方案验证和原子保存；文件内容不是网络端授权配置。</summary>
internal static class MappingStore
{
    internal const int MaxBytes=262144;
    private static bool InRange(float value,float min,float max)=>float.IsFinite(value)&&value>=min&&value<=max;
    private static bool ValidKeys(MappingKey[]? keys)=>keys!=null&&keys.Length<=4&&keys.All(MappingKeys.IsValid)&&
        keys.Select(key=>key.VirtualKey).Distinct().Count()==keys.Length;
    internal static bool ValidStep(MappingStep? step)=>step!=null&&ValidKeys(step.Keys)&&step.Keys.Length>0&&
        step.HoldMs is >=16 and <=5000&&step.PauseMs is >=0 and <=5000;
    internal static void Validate(MappingScheme? scheme)
    {
        if(scheme==null || scheme.Version is not (1 or 2) || !InRange(scheme.Opacity,.1f,1) || !InRange(scheme.Scale,.5f,2) || !InRange(scheme.ViewX,.1f,10) || !InRange(scheme.ViewY,.1f,10) || scheme.Controls==null || scheme.Controls.Length>64)throw new InvalidDataException("映射方案无效");
        var ids=new HashSet<string>(StringComparer.Ordinal);
        foreach(var control in scheme.Controls){
            if(control==null || string.IsNullOrWhiteSpace(control.Id) || control.Id.Length>64 || !control.Id.All(c=>char.IsAsciiLetterOrDigit(c)||c=='-'||c=='_') || !ids.Add(control.Id))throw new InvalidDataException("映射控件标识无效");
            if(!float.IsFinite(control.X) || !float.IsFinite(control.Y) || !float.IsFinite(control.Radius) || control.X<0 || control.X>1 || control.Y<0 || control.Y>1 || control.Radius<0.025f || control.Radius>0.25f)throw new InvalidDataException("映射控件位置无效");
            if(!ValidKeys(control.Keys)||control.Steps==null||control.Group==null||control.Title==null||control.Title.Length>24||control.Title.Any(char.IsControl)||
                !InRange(control.Opacity,.1f,1)||!InRange(control.SensitivityX,.1f,10)||!InRange(control.SensitivityY,.1f,10))
                throw new InvalidDataException("映射按键或属性无效");
            if(control.Kind!="macro"&&control.Steps.Length!=0)throw new InvalidDataException("非宏控件不能携带步骤");
            if(control.Kind!="button"&&control.Mode!="hold")throw new InvalidDataException("控件不支持此触发模式");
            bool valid=control.Kind switch {
                "button"=>control.Keys.Length>0&&control.Mode is "hold" or "toggle" or "tap" or "drag"&&
                    (control.Mode!="toggle"||control.Keys.All(k=>k.Wheel==0)),
                "stick" or "freeStick"=>control.Keys.Length==4&&control.Keys.All(k=>k.ScanCode!=0),
                "wheel" or "view" or "zoom" or "right" or "keyboard"=>control.Keys.Length==0,
                "show" or "list" or "radial"=>control.Group.Length==0&&control.Keys.Length==0,
                "macro"=>control.Keys.Length==0&&control.Steps.Length is >=1 and <=32&&control.Steps.All(ValidStep)&&
                    control.Steps.Sum(s=>s.HoldMs+s.PauseMs)<=30000,
                _=>false
            };
            if(!valid)throw new InvalidDataException("映射控件类型、按键或时长无效");
        }
        foreach(var group in scheme.Controls.Where(c=>c.Group.Length!=0).GroupBy(c=>c.Group)){
            if(!scheme.Controls.Any(c=>c.IsFolder&&c.Id==group.Key)||group.Count()>8||group.Any(c=>c.Kind=="freeStick"))
                throw new InvalidDataException("功能夹无效或超过 8 个成员");
        }
        if(scheme.Controls.Count(c=>c.Kind=="freeStick")>1)throw new InvalidDataException("只能设置一个左半屏自由摇杆");
    }
    internal static MappingScheme Decode(ReadOnlySpan<byte> bytes)
    {
        if(bytes.Length is <1 or >MaxBytes)throw new InvalidDataException("映射文件大小无效");
        try {
            var scheme=JsonSerializer.Deserialize<MappingScheme>(bytes);Validate(scheme);return scheme!;
        } catch(JsonException error){throw new InvalidDataException("无法解析映射方案",error);}
    }
    internal static byte[] Encode(MappingScheme scheme)
    {
        Validate(scheme);
        var bytes=JsonSerializer.SerializeToUtf8Bytes(scheme);
        if(bytes.Length>MaxBytes)throw new InvalidDataException("方案过大，请减少控件或宏步骤");
        return bytes;
    }
    internal static MappingScheme Load(string path)
    {
        if(!File.Exists(path))return MappingScheme.Empty();
        var info=new FileInfo(path);if(info.Length<1 || info.Length>MaxBytes)throw new InvalidDataException("映射文件大小无效");
        return Decode(File.ReadAllBytes(path));
    }
    internal static void Save(string path,MappingScheme scheme)
    {
        Validate(scheme);string? directory=Path.GetDirectoryName(path);if(string.IsNullOrEmpty(directory))throw new ArgumentException("映射目录无效");
        Directory.CreateDirectory(directory);string temporary=path+"."+Guid.NewGuid().ToString("N")+".tmp";
        try {File.WriteAllBytes(temporary,Encode(scheme));File.Move(temporary,path,true);}
        finally {if(File.Exists(temporary))File.Delete(temporary);}
    }
}

/// <summary>合并映射、物理键盘及快捷键来源，避免一个来源抬起仍被其他来源按住的键。</summary>
internal sealed class KeyInputArbiter(Action<int,bool> emit,bool virtualKeys=false)
{
    private sealed class Press(int firstCode)
    {
        internal readonly int Code=firstCode;
        internal readonly HashSet<(string Source,int Key)> Owners=[];
    }
    private readonly Dictionary<int,Press> held=[];
    internal void Set(string source,int key,bool down,bool repeat=false)
    {
        // Windows 通用修饰键与左侧按键实际对应同一键位。扫描码、鼠标键及右侧键保持独立。
        int slot=virtualKeys?key switch {160=>16,162=>17,164=>18,_=>key}:key;
        if(down){
            if(!held.TryGetValue(slot,out var press)){press=new Press(key);held.Add(slot,press);}
            if(press.Owners.Add((source,key))){if(press.Owners.Count==1)emit(press.Code,true);}
            else if(repeat)emit(press.Code,true);
            return;
        }
        if(!held.TryGetValue(slot,out var current)||!current.Owners.Remove((source,key)))return;
        if(current.Owners.Count==0){held.Remove(slot);emit(current.Code,false);}
    }
    // 宿主 input.release 已释放全部键。这里同步清空本地各来源状态。
    internal void Clear()=>held.Clear();
}
