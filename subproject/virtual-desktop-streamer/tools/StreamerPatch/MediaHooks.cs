using dnlib.DotNet;
using dnlib.DotNet.Emit;

namespace StreamerPatch;

/// <summary>限定原件的可选媒体挂钩。所有新增定义追加到新类型，原有 token 不移动。</summary>
public static class MediaHooks
{
    public const string TypeName = "Aasc.Streamer.NativeMediaBridgeV1";
    public static readonly uint[] ModifiedTokens = { 0x060001C3, 0x06000467, 0x06000469 };

    public static void Apply(ModuleDefMD module)
    {
        TypeDefUser type = new TypeDefUser("Aasc.Streamer", "NativeMediaBridgeV1", module.CorLibTypes.Object.TypeDefOrRef)
        { Attributes = TypeAttributes.Public | TypeAttributes.Abstract | TypeAttributes.Sealed | TypeAttributes.BeforeFieldInit };
        module.Types.Add(type);
        MethodDef standalone = AddForwarder(module, type, "ReadStandalone", module.CorLibTypes.Object);
        MethodDef native = AddForwarder(module, type, "NativeSessionStarting");
        MethodDef merge = AddInputForwarder(module, type);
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
        MethodDef inputLoop = module.ResolveMethod(0x469);
        if (inputLoop.DeclaringType.FullName != "VirtualDesktop.Streamer.StreamerManager") throw new InvalidDataException("原厂输入循环不匹配");
        TypeDef inputState = module.ResolveTypeDef(0x3DA1);
        foreach (var branch in new[] { (OpCodes.Ldfld, 0x04014AA8u), (OpCodes.Ldflda, 0x04014ACCu) })
        {
            var stores = inputLoop.Body.Instructions.Where(i => i.OpCode == OpCodes.Stfld && i.Operand is IField f && f.MDToken.Raw == branch.Item2).ToArray();
            int expectedStores = branch.Item2 == 0x04014AA8 ? 1 : 3;
            if (stores.Length != expectedStores) throw new InvalidDataException("原厂输入写入锚点数量不匹配");
            int end = inputLoop.Body.Instructions.IndexOf(stores[stores.Length - 1]);
            var reads = inputLoop.Body.Instructions.Take(end).Where(i => i.OpCode == branch.Item1 && i.Operand is IField f && f.MDToken.Raw == 0x04014B43 &&
                inputLoop.Body.Instructions.IndexOf(i) > 0 && inputLoop.Body.Instructions[inputLoop.Body.Instructions.IndexOf(i) - 1].OpCode == OpCodes.Ldloc_1).ToArray();
            if (reads.Length == 0) throw new InvalidDataException("原厂输入帧读取锚点缺失");
            Instruction read = reads[reads.Length - 1];
            int index = inputLoop.Body.Instructions.IndexOf(read);
            // 装箱得到独立副本；第二分支保留受 GC 跟踪的托管引用，不跨回调传递裸地址。
            if (branch.Item1 == OpCodes.Ldfld)
                Insert(inputLoop, index + 1, Instruction.Create(OpCodes.Box, inputState), Instruction.Create(OpCodes.Call, merge), Instruction.Create(OpCodes.Unbox_Any, inputState));
            else
                Insert(inputLoop, index + 1, Instruction.Create(OpCodes.Ldobj, inputState), Instruction.Create(OpCodes.Box, inputState), Instruction.Create(OpCodes.Call, merge), Instruction.Create(OpCodes.Unbox, inputState));
        }
        foreach (MethodDef method in new[] { callback, nativeLoop, inputLoop }) { method.Body.MaxStack = 16; method.Body.SimplifyBranches(); method.Body.OptimizeBranches(); }
    }

    private static void Insert(MethodDef method, int index, params Instruction[] instructions)
    {
        foreach (Instruction instruction in instructions) method.Body.Instructions.Insert(index++, instruction);
    }

    private static MethodDef AddInputForwarder(ModuleDef module, TypeDef owner)
    {
        TypeSig obj = module.CorLibTypes.Object;
        TypeSig func = new GenericInstSig(new ClassSig(module.CorLibTypes.GetTypeRef("System", "Func`2")), obj, obj);
        FieldDefUser field = new FieldDefUser("NativeInputMerge", new FieldSig(func), FieldAttributes.Public | FieldAttributes.Static);
        owner.Fields.Add(field);
        MethodDefUser method = new MethodDefUser("InvokeNativeInputMerge", MethodSig.CreateStatic(obj, obj), MethodImplAttributes.IL | MethodImplAttributes.Managed, MethodAttributes.Public | MethodAttributes.Static);
        method.Body = new CilBody { MaxStack = 4, KeepOldMaxStack = true };
        Local result = new Local(obj), handler = new Local(func); method.Body.Variables.Add(result); method.Body.Variables.Add(handler);
        var code = method.Body.Instructions;
        Instruction start = Instruction.Create(OpCodes.Ldsfld, field), skip = Instruction.Create(OpCodes.Nop), caught = Instruction.Create(OpCodes.Pop), end = Instruction.Create(OpCodes.Ldloc, result);
        code.Add(Instruction.Create(OpCodes.Ldarg_0)); code.Add(Instruction.Create(OpCodes.Stloc, result));
        code.Add(start); code.Add(Instruction.Create(OpCodes.Stloc, handler)); code.Add(Instruction.Create(OpCodes.Ldloc, handler)); code.Add(Instruction.Create(OpCodes.Brfalse, skip));
        code.Add(Instruction.Create(OpCodes.Ldloc, handler)); code.Add(Instruction.Create(OpCodes.Ldarg_0));
        code.Add(Instruction.Create(OpCodes.Callvirt, new MemberRefUser(module, "Invoke", MethodSig.CreateInstance(new GenericVar(1), new GenericVar(0)), func.ToTypeDefOrRef())));
        code.Add(Instruction.Create(OpCodes.Stloc, result)); code.Add(skip); code.Add(Instruction.Create(OpCodes.Leave, end));
        code.Add(caught); code.Add(Instruction.Create(OpCodes.Leave, end)); code.Add(end); code.Add(Instruction.Create(OpCodes.Ret));
        method.Body.ExceptionHandlers.Add(new ExceptionHandler(ExceptionHandlerType.Catch) { TryStart = start, TryEnd = caught, HandlerStart = caught, HandlerEnd = end, CatchType = module.CorLibTypes.GetTypeRef("System", "Exception") });
        owner.Methods.Add(method); return method;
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
            case 0x06000469:
                var merges = code.Where(instruction => instruction.Operand is Mono.Cecil.MethodReference target && target.DeclaringType.FullName == TypeName && target.Name == "InvokeNativeInputMerge").ToArray();
                if (merges.Length != 2) throw new InvalidDataException("原厂输入合并挂钩数量错误");
                foreach (var call in merges)
                {
                    int at = code.IndexOf(call);
                    if (at < 2 || at + 1 >= code.Count || code[at - 1].OpCode != Mono.Cecil.Cil.OpCodes.Box ||
                        code[at - 1].Operand is not Mono.Cecil.TypeReference boxed || boxed.MetadataToken.ToUInt32() != 0x02003DA1 ||
                        code[at + 1].Operand is not Mono.Cecil.TypeReference unboxed || unboxed.MetadataToken.ToUInt32() != 0x02003DA1)
                        throw new InvalidDataException("原厂输入合并挂钩类型不匹配");
                    if (code[at + 1].OpCode == Mono.Cecil.Cil.OpCodes.Unbox_Any && code[at - 2].OpCode == Mono.Cecil.Cil.OpCodes.Ldfld &&
                        code[at - 2].Operand is Mono.Cecil.FieldReference first && first.MetadataToken.ToUInt32() == 0x04014B43)
                        code.RemoveRange(at - 1, 3);
                    else if (at >= 3 && code[at + 1].OpCode == Mono.Cecil.Cil.OpCodes.Unbox && code[at - 2].OpCode == Mono.Cecil.Cil.OpCodes.Ldobj &&
                        code[at - 3].OpCode == Mono.Cecil.Cil.OpCodes.Ldflda && code[at - 3].Operand is Mono.Cecil.FieldReference second && second.MetadataToken.ToUInt32() == 0x04014B43)
                        code.RemoveRange(at - 2, 4);
                    else throw new InvalidDataException("原厂输入合并挂钩位置不匹配");
                }
                break;
        }
        return code.ToArray();
    }
}
