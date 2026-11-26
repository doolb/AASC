using dnlib.DotNet;
using dnlib.DotNet.Emit;

namespace StreamerPatch;

/// <summary>限定原件的可选媒体挂钩。所有新增定义追加到新类型，原有 token 不移动。</summary>
public static class MediaHooks
{
    public const string TypeName = "Aasc.Streamer.NativeMediaBridgeV1";
    public static readonly uint[] ModifiedTokens = { 0x060001C3, 0x06000467 };

    public static void Apply(ModuleDefMD module)
    {
        TypeDefUser type = new TypeDefUser("Aasc.Streamer", "NativeMediaBridgeV1", module.CorLibTypes.Object.TypeDefOrRef)
        { Attributes = TypeAttributes.Public | TypeAttributes.Abstract | TypeAttributes.Sealed | TypeAttributes.BeforeFieldInit };
        module.Types.Add(type);
        MethodDef standalone = AddForwarder(module, type, "ReadStandalone", module.CorLibTypes.Object);
        MethodDef native = AddForwarder(module, type, "NativeSessionStarting");
        MethodDef callback = module.ResolveMethod(0x1C3);
        MethodDef nativeLoop = module.ResolveMethod(0x467);
        if (callback.DeclaringType.FullName != "VirtualDesktop.Streamer.LoopbackCapture" || callback.MethodSig.Params.Count != 2 || nativeLoop.DeclaringType.FullName != "VirtualDesktop.Streamer.StreamerManager")
            throw new InvalidDataException("媒体挂钩签名与已研究版本不一致");
        // 原生分支自然落入原 try；独立分支跳到原异常区域外，避免跨异常区分支或在 try 中 ret。
        Instruction separate = Instruction.Create(OpCodes.Ldarg_0);
        Insert(callback, 0, Instruction.Create(OpCodes.Ldarg_0), Instruction.Create(OpCodes.Ldfld, module.ResolveField(0xFA)), Instruction.Create(OpCodes.Brfalse, separate));
        callback.Body.Instructions.Add(separate);
        callback.Body.Instructions.Add(Instruction.Create(OpCodes.Call, standalone));
        callback.Body.Instructions.Add(Instruction.Create(OpCodes.Ret));
        Insert(nativeLoop, 0, Instruction.Create(OpCodes.Call, native));
        foreach (MethodDef method in new[] { callback, nativeLoop }) { method.Body.MaxStack = 16; method.Body.SimplifyBranches(); method.Body.OptimizeBranches(); }
    }

    private static void Insert(MethodDef method, int index, params Instruction[] instructions)
    {
        foreach (Instruction instruction in instructions) method.Body.Instructions.Insert(index++, instruction);
    }

    private static MethodDef AddForwarder(ModuleDef module, TypeDef owner, string name, params TypeSig[] parameters)
    {
        TypeSig action = parameters.Length == 0 ? module.CorLibTypes.GetTypeRef("System", "Action").ToTypeSig() :
            new GenericInstSig(new ClassSig(module.CorLibTypes.GetTypeRef("System", "Action`" + parameters.Length)), parameters);
        FieldDefUser field = new FieldDefUser(name, new FieldSig(action), FieldAttributes.Public | FieldAttributes.Static);
        owner.Fields.Add(field);
        MethodDefUser method = new MethodDefUser("Invoke" + name, MethodSig.CreateStatic(module.CorLibTypes.Void, parameters),
            MethodImplAttributes.IL | MethodImplAttributes.Managed, MethodAttributes.Public | MethodAttributes.Static | MethodAttributes.HideBySig);
        owner.Methods.Add(method);
        method.Body = new CilBody { MaxStack = 8, KeepOldMaxStack = true };
        Local local = new Local(action);
        method.Body.Variables.Add(local);
        Instruction start = Instruction.Create(OpCodes.Ldsfld, field);
        Instruction handler = Instruction.Create(OpCodes.Pop);
        Instruction end = Instruction.Create(OpCodes.Ret);
        IList<Instruction> code = method.Body.Instructions;
        code.Add(start);
        code.Add(Instruction.Create(OpCodes.Stloc, local));
        code.Add(Instruction.Create(OpCodes.Ldloc, local));
        Instruction skip = Instruction.Create(OpCodes.Nop);
        code.Add(Instruction.Create(OpCodes.Brfalse, skip));
        code.Add(Instruction.Create(OpCodes.Ldloc, local));
        for (int index = 0; index < parameters.Length; index++) code.Add(Instruction.Create(OpCodes.Ldarg, method.Parameters[index]));
        // 泛型委托成员引用必须使用 !0/!1 签名，不能把实例参数写进开放泛型定义。
        TypeSig[] invokeParameters = parameters.Select((_, index) => (TypeSig)new GenericVar(index)).ToArray();
        code.Add(Instruction.Create(OpCodes.Callvirt, new MemberRefUser(module, "Invoke", MethodSig.CreateInstance(module.CorLibTypes.Void, invokeParameters), action.ToTypeDefOrRef())));
        code.Add(skip);
        code.Add(Instruction.Create(OpCodes.Leave, end));
        code.Add(handler);
        code.Add(Instruction.Create(OpCodes.Leave, end));
        code.Add(end);
        method.Body.ExceptionHandlers.Add(new ExceptionHandler(ExceptionHandlerType.Catch)
        { TryStart = start, TryEnd = handler, HandlerStart = handler, HandlerEnd = end, CatchType = module.CorLibTypes.GetTypeRef("System", "Exception") });
        return method;
    }

    /// <summary>回读时仅剥离确定的插入片段，其余原指令和异常区域必须逐一相同。</summary>
    public static Mono.Cecil.Cil.Instruction[] OriginalInstructions(Mono.Cecil.MethodDefinition method)
    {
        List<Mono.Cecil.Cil.Instruction> code = method.Body.Instructions.ToList();
        void Remove(string name, int before)
        {
            Mono.Cecil.Cil.Instruction[] calls = code.Where(instruction => instruction.Operand is Mono.Cecil.MethodReference target && target.DeclaringType.FullName == TypeName && target.Name == "Invoke" + name).ToArray();
            if (calls.Length != 1) throw new InvalidDataException("媒体挂钩数量错误：" + name);
            int index = code.IndexOf(calls[0]);
            if (index < before) throw new InvalidDataException("媒体挂钩片段缺失");
            code.RemoveRange(index - before, before + 1);
        }
        switch (method.MetadataToken.ToUInt32())
        {
            case 0x060001C3:
                if (code.Count < 6 || code[^1].OpCode != Mono.Cecil.Cil.OpCodes.Ret || code[2].Operand != code[^3] ||
                    code[1].Operand is not Mono.Cecil.FieldReference transport || transport.MetadataToken.ToUInt32() != 0x040000FA ||
                    code[^2].Operand is not Mono.Cecil.MethodReference hook || hook.Name != "InvokeReadStandalone") throw new InvalidDataException("独立音频分支不匹配");
                code.RemoveRange(code.Count - 3, 3);
                code.RemoveRange(0, 3);
                break;
            case 0x06000467: Remove("NativeSessionStarting", 0); break;
        }
        return code.ToArray();
    }
}
