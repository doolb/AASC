using dnlib.DotNet;
using dnlib.DotNet.Emit;
using dnlib.DotNet.MD;
using dnlib.DotNet.Writer;

namespace StreamerPatch;

public static class TokenPreservingWriter
{
    public const string BridgeType = "Aasc.Streamer.PluginBootstrapBridgeV2";

    public static void Write(string input, string output, uint startupToken, bool mediaHooks = false)
    {
        using ModuleDefMD module = ModuleDefMD.Load(input);
        if (module.Find(BridgeType, false) != null) throw new InvalidDataException("已存在引导类型");
        MethodDef startup = module.ResolveMethod(startupToken & 0x00FFFFFF) ?? throw new InvalidDataException("启动方法 token 不存在");
        Instruction[] anchors = startup.Body.Instructions.Where(instruction => instruction.OpCode == OpCodes.Call &&
            instruction.Operand is IMethod method && method.MDToken.Raw == 0x06000460 &&
            method.DeclaringType.FullName == "VirtualDesktop.Streamer.StreamerManager").ToArray();
        if (anchors.Length != 1) throw new InvalidDataException("初始化锚点不唯一");
        TypeDefUser bridge = new TypeDefUser("Aasc.Streamer", "PluginBootstrapBridgeV2", module.CorLibTypes.Object.TypeDefOrRef)
        { Attributes = TypeAttributes.NotPublic | TypeAttributes.Abstract | TypeAttributes.Sealed | TypeAttributes.BeforeFieldInit };
        // 不向原类型增加成员，保持原有类型的方法及字段区间；新定义只追加到末尾。
        module.Types.Add(bridge);
        MethodDef hook = CreateHook(module);
        bridge.Methods.Add(hook);
        startup.Body.Instructions.Insert(startup.Body.Instructions.IndexOf(anchors[0]) + 1, Instruction.Create(OpCodes.Call, hook));
        if (mediaHooks) { MediaHooks.Apply(module); EncoderHooks.Apply(module); }
        ModuleWriterOptions options = new ModuleWriterOptions(module);
        // 混淆程序可能按原 token 和堆偏移解析代理；只保护 OnStartup 的反编译文本不够。
        options.MetadataOptions.Flags |= MetadataFlags.PreserveAll | MetadataFlags.KeepOldMaxStack;
        options.PEHeadersOptions.TimeDateStamp = module.Metadata.PEImage.ImageNTHeaders.FileHeader.TimeDateStamp;
        module.Write(output, options);
    }

    public static long ValidateMetadata(string input, string output)
    {
        using ModuleDefMD original = ModuleDefMD.Load(input);
        using ModuleDefMD modified = ModuleDefMD.Load(output);
        Table[] tables = { Table.TypeRef, Table.TypeDef, Table.Field, Table.Method, Table.Param, Table.MemberRef,
            Table.StandAloneSig, Table.Event, Table.Property, Table.TypeSpec, Table.MethodSpec };
        long checkedRows = 0;
        foreach (Table table in tables)
        {
            MDTable before = original.TablesStream.Get(table);
            MDTable after = modified.TablesStream.Get(table);
            if (after.Rows < before.Rows) throw new InvalidDataException("元数据表被缩短：" + table);
            for (uint rid = 1; rid <= before.Rows; rid++)
            {
                for (int column = 0; column < before.TableInfo.Columns.Length; column++)
                {
                    // 方法体写到新 RVA，其余身份字段（含堆偏移和成员区间）必须原样保留。
                    if (table == Table.Method && column == 0) continue;
                    if (!original.TablesStream.TryReadColumn(before, rid, column, out uint expected) ||
                        !modified.TablesStream.TryReadColumn(after, rid, column, out uint actual) || expected != actual)
                        throw new InvalidDataException($"原元数据发生变化：{table} RID={rid} column={column}");
                }
                checkedRows++;
            }
        }
        return checkedRows;
    }

    public static MethodDef CreateHook(ModuleDef module)
    {
        ITypeDefOrRef Core(string ns, string name) => module.CorLibTypes.GetTypeRef(ns, name);
        ITypeDefOrRef assembly = Core("System.Reflection", "Assembly");
        ITypeDefOrRef type = Core("System", "Type");
        ITypeDefOrRef info = Core("System.Reflection", "MethodInfo");
        ITypeDefOrRef methodBase = Core("System.Reflection", "MethodBase");
        ITypeDefOrRef path = Core("System.IO", "Path");
        MemberRef Method(ITypeDefOrRef owner, string name, TypeSig result, bool instance, params TypeSig[] parameters) =>
            new MemberRefUser(module, name, instance ? MethodSig.CreateInstance(result, parameters) : MethodSig.CreateStatic(result, parameters), owner);
        MethodDefUser hook = new MethodDefUser(PatchEngine.HookName, MethodSig.CreateStatic(module.CorLibTypes.Void),
            MethodImplAttributes.IL | MethodImplAttributes.Managed, MethodAttributes.Public | MethodAttributes.Static | MethodAttributes.HideBySig);
        hook.Body = new CilBody { MaxStack = 4, KeepOldMaxStack = true };
        IList<Instruction> code = hook.Body.Instructions;
        void Add(OpCode opcode, object? operand = null) => code.Add(new Instruction(opcode, operand));
        Instruction start = Instruction.Create(OpCodes.Nop);
        Instruction handler = Instruction.Create(OpCodes.Pop);
        Instruction end = Instruction.Create(OpCodes.Ret);
        code.Add(start);
        Add(OpCodes.Call, Method(assembly, "GetExecutingAssembly", assembly.ToTypeSig(), false));
        Add(OpCodes.Callvirt, Method(assembly, "get_Location", module.CorLibTypes.String, true));
        Add(OpCodes.Call, Method(path, "GetDirectoryName", module.CorLibTypes.String, false, module.CorLibTypes.String));
        Add(OpCodes.Ldstr, PatchEngine.HostName);
        Add(OpCodes.Call, Method(path, "Combine", module.CorLibTypes.String, false, module.CorLibTypes.String, module.CorLibTypes.String));
        Add(OpCodes.Call, Method(assembly, "LoadFrom", assembly.ToTypeSig(), false, module.CorLibTypes.String));
        Add(OpCodes.Ldstr, "Aasc.Streamer.Plugin.Host.PluginBootstrap");
        Add(OpCodes.Callvirt, Method(assembly, "GetType", type.ToTypeSig(), true, module.CorLibTypes.String));
        Add(OpCodes.Ldstr, "Start");
        Add(OpCodes.Callvirt, Method(type, "GetMethod", info.ToTypeSig(), true, module.CorLibTypes.String));
        Add(OpCodes.Ldnull);
        Add(OpCodes.Ldnull);
        Add(OpCodes.Callvirt, Method(methodBase, "Invoke", module.CorLibTypes.Object, true, module.CorLibTypes.Object, new SZArraySig(module.CorLibTypes.Object)));
        Add(OpCodes.Pop);
        Add(OpCodes.Leave, end);
        code.Add(handler);
        Add(OpCodes.Leave, end);
        code.Add(end);
        hook.Body.ExceptionHandlers.Add(new ExceptionHandler(ExceptionHandlerType.Catch)
        { TryStart = start, TryEnd = handler, HandlerStart = handler, HandlerEnd = end, CatchType = Core("System", "Exception") });
        return hook;
    }
}
