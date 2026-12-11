using System.Text.Json;

namespace VirtualDesktopClient.Shared;

internal sealed record MappingKey(string Label,int VirtualKey,int ScanCode);
internal sealed record MappingControl(string Id,string Kind,float X,float Y,float Radius,MappingKey[] Keys);
internal sealed record MappingScheme(int Version,MappingControl[] Controls)
{
    internal static MappingScheme Empty()=>new(1,[]);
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
    internal static bool IsValid(MappingKey? key)=>key!=null && Catalog.TryGetValue(key.Label??"",out var known) && known==key;
}

/// <summary>有界本地方案验证和原子保存；文件内容不是网络端授权配置。</summary>
internal static class MappingStore
{
    internal static void Validate(MappingScheme? scheme)
    {
        if(scheme==null || scheme.Version!=1 || scheme.Controls==null || scheme.Controls.Length>64)throw new InvalidDataException("映射方案无效");
        var ids=new HashSet<string>(StringComparer.Ordinal);
        foreach(var control in scheme.Controls){
            if(control==null || string.IsNullOrWhiteSpace(control.Id) || control.Id.Length>64 || !control.Id.All(c=>char.IsAsciiLetterOrDigit(c)||c=='-'||c=='_') || !ids.Add(control.Id))throw new InvalidDataException("映射控件标识无效");
            if(!float.IsFinite(control.X) || !float.IsFinite(control.Y) || !float.IsFinite(control.Radius) || control.X<0 || control.X>1 || control.Y<0 || control.Y>1 || control.Radius<0.025f || control.Radius>0.25f)throw new InvalidDataException("映射控件位置无效");
            if(control.Keys==null || control.Keys.Any(key=>!MappingKeys.IsValid(key)) || control.Keys.Select(key=>key.VirtualKey).Distinct().Count()!=control.Keys.Length)throw new InvalidDataException("映射按键无效");
            if(control.Kind=="button" && control.Keys.Length is >=1 and <=4)continue;
            if(control.Kind=="stick" && control.Keys.Length==4)continue;
            throw new InvalidDataException("映射控件类型无效");
        }
    }
    internal static MappingScheme Load(string path)
    {
        if(!File.Exists(path))return MappingScheme.Empty();
        var info=new FileInfo(path);if(info.Length<1 || info.Length>65536)throw new InvalidDataException("映射文件大小无效");
        var scheme=JsonSerializer.Deserialize<MappingScheme>(File.ReadAllBytes(path));Validate(scheme);return scheme!;
    }
    internal static void Save(string path,MappingScheme scheme)
    {
        Validate(scheme);string? directory=Path.GetDirectoryName(path);if(string.IsNullOrEmpty(directory))throw new ArgumentException("映射目录无效");
        Directory.CreateDirectory(directory);string temporary=path+"."+Guid.NewGuid().ToString("N")+".tmp";
        try {File.WriteAllBytes(temporary,JsonSerializer.SerializeToUtf8Bytes(scheme));File.Move(temporary,path,true);}
        finally {if(File.Exists(temporary))File.Delete(temporary);}
    }
}

/// <summary>指针、控件与按键分别计数；重叠触摸只在最后一个引用释放时抬键。</summary>
internal sealed class MappingRuntime
{
    private readonly Action<MappingKey,bool> emit;
    private readonly Dictionary<int,Active> pointers=[];
    private readonly Dictionary<int,int> counts=[];
    private MappingScheme scheme=MappingScheme.Empty();
    internal MappingRuntime(Action<MappingKey,bool> emit){this.emit=emit;}
    internal void SetScheme(MappingScheme value){MappingStore.Validate(value);ReleaseAll();scheme=value;}
    internal bool Down(int pointer,float x,float y,float width,float height)
    {
        if(pointer<0 || !float.IsFinite(x) || !float.IsFinite(y) || !float.IsFinite(width) || !float.IsFinite(height) || width<=0 || height<=0 || pointers.ContainsKey(pointer))return false;
        for(int i=scheme.Controls.Length-1;i>=0;i--){
            var control=scheme.Controls[i];float dx=(x-control.X)*width,dy=(y-control.Y)*height,radius=control.Radius*Math.Min(width,height);
            if(dx*dx+dy*dy>radius*radius)continue;
            if(control.Kind=="stick" && pointers.Values.Any(active=>active.Control.Id==control.Id))return false;
            var active=new Active(control);pointers.Add(pointer,active);Apply(active,Desired(control,x,y,width,height));return true;
        }
        return false;
    }
    internal void Move(int pointer,float x,float y,float width,float height)
    {if(float.IsFinite(x) && float.IsFinite(y) && float.IsFinite(width) && float.IsFinite(height) && width>0 && height>0 && pointers.TryGetValue(pointer,out var active) && active.Control.Kind=="stick")Apply(active,Desired(active.Control,x,y,width,height));}
    internal void Up(int pointer)
    {if(!pointers.Remove(pointer,out var active))return;Apply(active,[]);}
    internal void ReleaseAll(){foreach(int pointer in pointers.Keys.ToArray())Up(pointer);}
    private static MappingKey[] Desired(MappingControl control,float x,float y,float width,float height)
    {
        if(control.Kind=="button")return control.Keys;
        float radius=control.Radius*Math.Min(width,height);float dx=(x-control.X)*width/radius,dy=(y-control.Y)*height/radius;
        var keys=new List<MappingKey>();if(dy<-.3f)keys.Add(control.Keys[0]);if(dx<-.3f)keys.Add(control.Keys[1]);if(dy>.3f)keys.Add(control.Keys[2]);if(dx>.3f)keys.Add(control.Keys[3]);return keys.ToArray();
    }
    private void Apply(Active active,MappingKey[] desired)
    {
        foreach(var key in active.Held.AsEnumerable().Reverse())if(!desired.Any(item=>item.VirtualKey==key.VirtualKey)){
            int count=counts[key.VirtualKey]-1;if(count==0){counts.Remove(key.VirtualKey);emit(key,false);}else counts[key.VirtualKey]=count;
        }
        foreach(var key in desired)if(!active.Held.Any(item=>item.VirtualKey==key.VirtualKey)){
            counts.TryGetValue(key.VirtualKey,out int count);counts[key.VirtualKey]=count+1;if(count==0)emit(key,true);
        }
        active.Held=desired.ToArray();
    }
    private sealed class Active(MappingControl control){internal readonly MappingControl Control=control;internal MappingKey[] Held=[];}
}

/// <summary>合并映射、物理键盘及快捷键来源，避免一个来源抬起仍被其他来源按住的键。</summary>
internal sealed class KeyInputArbiter
{
    private readonly Action<int,bool> emit;
    private readonly Dictionary<int,HashSet<string>> held=[];
    internal KeyInputArbiter(Action<int,bool> emit){this.emit=emit;}
    internal void Set(string source,int key,bool down,bool repeat=false)
    {
        if(down){
            if(!held.TryGetValue(key,out var owners)){owners=[];held.Add(key,owners);}
            if(owners.Add(source)){if(owners.Count==1)emit(key,true);}
            else if(repeat)emit(key,true);
            return;
        }
        if(!held.TryGetValue(key,out var current) || !current.Remove(source))return;
        if(current.Count==0){held.Remove(key);emit(key,false);}
    }
    // 宿主 input.release 已释放全部键；这里只同步清空本地各来源状态。
    internal void Clear()=>held.Clear();
}
