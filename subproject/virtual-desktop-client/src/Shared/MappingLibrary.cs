using System.Text.Json;

namespace VirtualDesktopClient.Shared;

internal sealed record MappingEntry(string Id,string Name,bool Imported,MappingScheme Scheme);

/// <summary>使用不可变更的候选快照，原子写入成功后才替换当前方案。</summary>
internal sealed record MappingLibrary(int Version,string Selected,MappingEntry[] Entries)
{
    private const int MaxBytes=4*1024*1024;
    internal MappingEntry Current=>Entries.Single(e=>e.Id==Selected);
    internal static MappingLibrary Initial(MappingScheme scheme)=>new(1,"local",[new("local","默认方案",false,scheme)]);
    internal IEnumerable<MappingEntry> Find(string query,bool? imported)=>
        Entries.Where(e=>(imported==null||e.Imported==imported)&&e.Name.Contains(query.Trim(),StringComparison.OrdinalIgnoreCase));

    private static string Name(string text)
    {
        string name=text.Trim();
        if(name.Length is <1 or >32||name.Any(char.IsControl))throw new InvalidDataException("方案名称需要 1–32 个可见字符");
        return name;
    }
    private MappingLibrary Validate()
    {
        if(Version!=1||Entries==null||Entries.Length is <1 or >32)throw new InvalidDataException("请保留 1–32 个方案");
        var ids=new HashSet<string>(StringComparer.Ordinal);
        var names=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach(var entry in Entries){
            if(entry==null||entry.Id==null||entry.Id!="local"&&!Guid.TryParseExact(entry.Id,"N",out _)||!ids.Add(entry.Id))
                throw new InvalidDataException("方案索引损坏");
            if(entry.Name==null||Name(entry.Name)!=entry.Name||!names.Add(entry.Name))throw new InvalidDataException("方案名称无效或重复");
            MappingStore.Encode(entry.Scheme);
        }
        if(!ids.Contains(Selected))throw new InvalidDataException("当前方案不存在");
        return this;
    }
    internal MappingLibrary Add(string name,MappingScheme scheme,bool imported=false)
    {
        string id=Guid.NewGuid().ToString("N");
        var entry=new MappingEntry(id,Name(name),imported,scheme);
        // 导入外部文件后仍需用户明确应用，不能自动把未知方案绑定到当前会话。
        return (this with {Entries=[..Entries,entry],Selected=imported?Selected:id}).Validate();
    }
    internal MappingLibrary Rename(string id,string name)=>(this with {
        Entries=Entries.Select(e=>e.Id==id?e with {Name=Name(name)}:e).ToArray()
    }).Validate();
    internal MappingLibrary Select(string id)=>(this with {Selected=id}).Validate();
    internal MappingLibrary Edit(MappingScheme scheme)=>(this with {
        Entries=Entries.Select(e=>e.Id==Selected?e with {Scheme=scheme with {Version=2}}:e).ToArray()
    }).Validate();
    // 选中项可以因应用、复制或新建而改变。只有当前项消失才会把首个剩余方案当成后备展示，
    // 此时不能把刚删除的启用状态交给任意方案，尤其是用户还没核对过的外部文件。
    internal bool CanKeepEnabled(MappingLibrary previous)=>Entries.Any(e=>e.Id==previous.Selected);
    internal MappingLibrary Delete(string id)
    {
        var entries=Entries.Where(e=>e.Id!=id).ToArray();
        if(entries.Length==0)throw new InvalidDataException("请至少保留一个方案");
        return (this with {Entries=entries,Selected=Selected==id?entries[0].Id:Selected}).Validate();
    }
    internal static MappingLibrary Load(string path)
    {
        if(!File.Exists(path))return Initial(MappingStore.Load(Path.Combine(Path.GetDirectoryName(path)!,"key-mapping.json")));
        if(new FileInfo(path).Length is <1 or >MaxBytes)throw new InvalidDataException("映射方案库大小无效");
        try {
            return JsonSerializer.Deserialize<MappingLibrary>(File.ReadAllBytes(path))?.Validate()??throw new InvalidDataException("映射方案库为空");
        } catch(JsonException error){throw new InvalidDataException("映射方案库损坏",error);}
    }
    internal void Save(string path)
    {
        byte[] bytes=JsonSerializer.SerializeToUtf8Bytes(Validate());
        if(bytes.Length>MaxBytes)throw new InvalidDataException("映射方案库过大，请减少方案或宏步骤");
        string temp=path+"."+Guid.NewGuid().ToString("N")+".tmp";
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        try {File.WriteAllBytes(temp,bytes);File.Move(temp,path,true);}
        finally {if(File.Exists(temp))File.Delete(temp);}
    }
}
