using dnlib.DotNet;
using dnlib.DotNet.Emit;
using dnlib.DotNet.Writer;
using System.Text.Json;

namespace StreamerPatch;

/// <summary>只修改已核对的采集服务原件，在纹理互斥释放前发布身份，保持所有原始元数据行。</summary>
public static class CaptureHooks
{
    public const string ExpectedHash="a988f15dad6735d1c0c61a65fe83eb8b33bedc74b24fba804e97826c8c163a9c";
    public const string Library="Aasc.Streamer.FrameSignals.dll";
    public static readonly uint[] ModifiedTokens={0x06000041,0x06000071};
    public static void Patch(string input,string signalsDirectory,string output)
    {
        input=Path.GetFullPath(input);output=Path.GetFullPath(output);
        PatchEngine.RejectLinks(input);PatchEngine.RejectLinks(output);
        if(PatchEngine.Hash(input)!=ExpectedHash) throw new InvalidDataException("采集补丁仅支持已核对的Server 1.18.58.0原件");
        if(File.Exists(output)||Directory.Exists(output)) throw new IOException("采集补丁输出目录必须全新");
        string library=Path.Combine(signalsDirectory,Library);
        PatchEngine.RejectLinks(library);
        using var contract=ModuleDefMD.Load(library);
        if(contract.Assembly.Name!="Aasc.Streamer.FrameSignals") throw new InvalidDataException("帧信号程序集不匹配");
        var framework=contract.Assembly.CustomAttributes.SingleOrDefault(attribute=>attribute.AttributeType.FullName=="System.Runtime.Versioning.TargetFrameworkAttribute");
        if(framework?.ConstructorArguments[0].Value?.ToString()!=".NETFramework,Version=v4.7.1")
            throw new InvalidDataException("采集发布器必须使用net471构建");
        var publish=contract.GetTypes().Single(t=>t.FullName=="Aasc.Streamer.FrameSignals.CaptureSignals").Methods.Single(m=>m.Name=="Publish");
        using var module=ModuleDefMD.Load(input);
        if(module.Mvid!=new Guid("b67203d1-64cf-42fd-9181-e996fed6bce5") || module.Assembly.HasPublicKey)
            throw new InvalidDataException("采集程序集身份不匹配");
        var target=new Importer(module).Import(publish);
        foreach(uint token in ModifiedTokens)
        {
            var method=module.ResolveMethod(token&0xffffff);
            var releases=method.Body.Instructions.Where(i=>i.Operand is IMethod m && m.FullName=="System.Void SharpDX.DXGI.KeyedMutex::Release(System.Int64)").ToArray();
            if(releases.Length!=1) throw new InvalidDataException("采集纹理解锁锚点不唯一");
            int position=method.Body.Instructions.IndexOf(releases[0]);
            foreach(var instruction in new[]{Instruction.Create(OpCodes.Ldarg_0),Instruction.Create(OpCodes.Ldarg_0),
                Instruction.Create(OpCodes.Call,module.ResolveMethod(0x49)),Instruction.Create(OpCodes.Call,target)}) method.Body.Instructions.Insert(position++,instruction);
            method.Body.MaxStack+=2;method.Body.SimplifyBranches();method.Body.OptimizeBranches();
        }
        string parent=Path.GetDirectoryName(output)!;Directory.CreateDirectory(parent);
        string staging=Path.Combine(parent,".capture-patch-"+Guid.NewGuid().ToString("N"));Directory.CreateDirectory(staging);
        try
        {
            string patched=Path.Combine(staging,"VirtualDesktop.Server.exe");
            var options=new ModuleWriterOptions(module);
            options.MetadataOptions.Flags|=MetadataFlags.PreserveAll|MetadataFlags.KeepOldMaxStack;
            options.PEHeadersOptions.TimeDateStamp=module.Metadata.PEImage.ImageNTHeaders.FileHeader.TimeDateStamp;
            module.Write(patched,options);
            long rows=TokenPreservingWriter.ValidateMetadata(input,patched);
            int unchanged=Validate(input,patched);
            if(PatchEngine.Hash(input)!=ExpectedHash) throw new IOException("采集输入原件在处理期间发生变化");
            File.Copy(library,Path.Combine(staging,Library));
            File.WriteAllText(Path.Combine(staging,"capture-patch-manifest.json"),JsonSerializer.Serialize(new {
                version=1,inputSha256=ExpectedHash,outputSha256=PatchEngine.Hash(patched),librarySha256=PatchEngine.Hash(library),preservedMetadataRows=rows,unchangedMethodBodies=unchanged
            },new JsonSerializerOptions{WriteIndented=true}));
            Directory.Move(staging,output);
            Console.WriteLine("采集帧序号补丁已生成："+output);
        }
        finally
        {
            if(Directory.Exists(staging))
            {
                foreach(string name in new[]{"VirtualDesktop.Server.exe",Library,"capture-patch-manifest.json"})
                {string path=Path.Combine(staging,name);if(File.Exists(path)) File.Delete(path);}
                Directory.Delete(staging);
            }
        }
    }
    private static int Validate(string input,string output)
    {
        using var original=ModuleDefMD.Load(input);using var patched=ModuleDefMD.Load(output);
        int unchanged=0;
        foreach(var method in original.GetTypes().SelectMany(type=>type.Methods).Where(method=>method.HasBody))
        {
            var copy=patched.ResolveMethod(method.MDToken.Rid);
            var code=copy.Body.Instructions.ToList();
            if(ModifiedTokens.Contains(method.MDToken.Raw))
            {
                var hooks=code.Where(i=>i.Operand is IMethod m && m.DeclaringType.FullName=="Aasc.Streamer.FrameSignals.CaptureSignals" && m.Name=="Publish").ToArray();
                if(hooks.Length!=1) throw new InvalidDataException("采集身份挂钩数量异常");
                int index=code.IndexOf(hooks[0]);
                if(index<3 || code[index-1].Operand is not IMethod handle || handle.MDToken.Raw!=0x06000049 ||
                    code[index-2].OpCode!=OpCodes.Ldarg_0 || code[index-3].OpCode!=OpCodes.Ldarg_0)
                    throw new InvalidDataException("采集身份挂钩内容异常");
                code.RemoveRange(index-3,4);
            }
            else unchanged++;
            // 分支按去除挂钩后的指令索引比较，避免合法的分支扩展影响验证。
            string Fingerprint(Instruction instruction,IList<Instruction> instructions) => instruction.OpCode.Code.ToString().Replace("_S","")+":"+
                (instruction.Operand is Instruction branch?instructions.IndexOf(branch).ToString():instruction.Operand is Instruction[] branches?string.Join(",",branches.Select(instructions.IndexOf)):instruction.Operand?.ToString());
            if(!method.Body.Instructions.Select(i=>Fingerprint(i,method.Body.Instructions)).SequenceEqual(code.Select(i=>Fingerprint(i,code))) ||
                method.Body.ExceptionHandlers.Count!=copy.Body.ExceptionHandlers.Count)
                throw new InvalidDataException("采集原方法发生额外变化："+method.MDToken);
        }
        if(original.Resources.Count!=patched.Resources.Count) throw new InvalidDataException("采集资源数量变化");
        for(int index=0;index<original.Resources.Count;index++)
        {
            var before=original.Resources[index];var after=patched.Resources[index];
            if(before.Name!=after.Name || before.Attributes!=after.Attributes || before.ResourceType!=after.ResourceType ||
                before is EmbeddedResource embedded && (after is not EmbeddedResource changed || !embedded.CreateReader().ToArray().SequenceEqual(changed.CreateReader().ToArray())))
                throw new InvalidDataException("采集原资源变化："+before.Name);
        }
        return unchanged;
    }
}
