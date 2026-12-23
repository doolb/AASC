using System.Reflection;
using System.Runtime.Loader;
using System.Security.Cryptography;
using System.Text.Json;

string folder=Path.GetFullPath(args.Length>0?args[0]:"artifacts/direct-protocol");
using var manifest=JsonDocument.Parse(File.ReadAllText(Path.Combine(folder,"protocol-manifest.json")));
foreach(var file in manifest.RootElement.EnumerateObject())
{
    if(Path.GetFileName(file.Name)!=file.Name)throw new InvalidDataException("清单路径无效");
    var hash=Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(Path.Combine(folder,file.Name)))).ToLowerInvariant();
    if(hash!=file.Value.GetString())throw new InvalidDataException("依赖哈希不一致："+file.Name);
}
if(!manifest.RootElement.TryGetProperty("Xenko.VR.dll",out _))throw new InvalidDataException("清单缺少 Xenko.VR.dll");

// 使用独立加载上下文，保证负例无法借用完整包已经加载的依赖而误通过。
void CheckSettings(string directory)
{
    var context=new AssemblyLoadContext(Guid.NewGuid().ToString(),isCollectible:true);
    context.Resolving+=(_,name)=>{
        string path=Path.Combine(directory,name.Name+".dll");
        return File.Exists(path)?context.LoadFromAssemblyPath(path):null;
    };
    try
    {
        var shared=context.LoadFromAssemblyPath(Path.Combine(directory,"VirtualDesktop.Mobile.Shared.dll"));
        // 直连客户端按公开事件的第二个参数读取 PCM 指针和字节数，依赖更新时必须同步检查。
        var net=context.LoadFromAssemblyPath(Path.Combine(directory,"VirtualDesktop.Net.dll"));
        var audio=net.GetType("VirtualDesktop.Net.NetAudioClient",true)!;
        var parameters=audio.GetEvent("SampleReceived")?.EventHandlerType?.GetMethod("Invoke")?.GetParameters();
        if(parameters?.Length!=2||parameters[1].ParameterType.GetField("Data")?.FieldType!=typeof(IntPtr)||
            parameters[1].ParameterType.GetField("DataSize")?.FieldType!=typeof(int))
            throw new InvalidDataException("原协议音频事件契约不符");
        foreach(string name in new[]{"SharedUserSettings","SharedMobileSettings","SharedStreamerSettings"})
        {
            var type=shared.GetType("VirtualDesktop.Mobile."+name,throwOnError:true)!;
            var property=type.GetProperty("Default",BindingFlags.Public|BindingFlags.Static|BindingFlags.FlattenHierarchy);
            if(property==null)throw new MissingMemberException(type.FullName,"Default");
            // 枚举属性类型也会解析 HmdType 等跨程序集契约，防止仅找到类型名称就误报成功。
            foreach(var member in type.GetProperties())_ = member.PropertyType.FullName;
        }
    }
    finally {context.Unload();}
}
CheckSettings(folder);
string incomplete=Path.Combine(Path.GetTempPath(),"vd-missing-vr-"+Guid.NewGuid().ToString("N"));
Directory.CreateDirectory(incomplete);
try
{
    foreach(var file in Directory.GetFiles(folder,"*.dll"))
        if(Path.GetFileName(file)!="Xenko.VR.dll")File.Copy(file,Path.Combine(incomplete,Path.GetFileName(file)));
    bool rejected=false;
    try{CheckSettings(incomplete);}
    catch(FileNotFoundException error) when(error.FileName?.StartsWith("Xenko.VR",StringComparison.Ordinal)==true){rejected=true;}
    if(!rejected)throw new Exception("缺失 Xenko.VR 的负例未被拒绝");
}
finally {Directory.Delete(incomplete,recursive:true);}
Console.WriteLine("协议依赖清单哈希、原协议音频事件、三类设置完整加载、缺失 Xenko.VR 负例通过");
