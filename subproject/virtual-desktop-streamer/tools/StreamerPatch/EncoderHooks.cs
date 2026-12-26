using dnlib.DotNet;
using dnlib.DotNet.Emit;

namespace StreamerPatch;

/// <summary>只在桌面创建点包装编码器；追加派生类与委托桥，保持全部原始元数据行。</summary>
public static class EncoderHooks
{
    public const string TypeName="Aasc.Streamer.PluginEncoderV1";
    public const uint ModifiedToken=0x060004A7;
    public const uint FrameToken=0x0600049D;
    // 1.34.19.0 的配置 setter 是非虚方法，写入基类字段后再通过这七个虚方法更新各编码器私有参数。
    private static bool IsConfigurationChange(MethodDef method) =>
        method.MDToken.Raw is >= 0x06021544 and <= 0x0602154A;

    private static void CheckConfigurationMethods(TypeDef baseType)
    {
        var changes=baseType.Methods.Where(IsConfigurationChange).ToArray();
        if(changes.Length!=7 || changes.Any(m=>!m.IsVirtual || m.IsAbstract || m.IsFinal || m.IsStatic ||
            m.MethodSig.RetType.ElementType!=ElementType.Void || m.MethodSig.Params.Count!=1 ||
            m.MethodSig.Params[0].FullName!="System.EventArgs"))
            throw new InvalidDataException("原厂编码器配置通知契约不匹配");
    }

    public static void Apply(ModuleDefMD module)
    {
        var baseType=module.ResolveTypeDef(0x3E12);
        var desktop=module.ResolveMethod(ModifiedToken&0xffffff);
        if(baseType==null || !baseType.IsAbstract || desktop.DeclaringType.FullName!="VirtualDesktop.Streamer.DesktopStreamer")
            throw new InvalidDataException("编码器契约类型不匹配");
        CheckConfigurationMethods(baseType);
        var anchors=desktop.Body.Instructions.Where(i=>i.OpCode==OpCodes.Call && i.Operand is IMethod m && m.MDToken.Raw==0x06000464).ToArray();
        if(anchors.Length!=1) throw new InvalidDataException("桌面编码器创建锚点不唯一");
        var type=new TypeDefUser("Aasc.Streamer","PluginEncoderV1",baseType) { Attributes=TypeAttributes.Public|TypeAttributes.Sealed };
        module.Types.Add(type);
        var obj=module.CorLibTypes.Object;
        var array=new SZArraySig(obj);
        var createSig=new GenericInstSig(new ClassSig(module.CorLibTypes.GetTypeRef("System","Func`2")),obj,obj);
        var dispatchSig=new GenericInstSig(new ClassSig(module.CorLibTypes.GetTypeRef("System","Func`4")),obj,module.CorLibTypes.Int32,array,obj);
        var create=new FieldDefUser("Create",new FieldSig(createSig),FieldAttributes.Public|FieldAttributes.Static);
        var dispatch=new FieldDefUser("Dispatch",new FieldSig(dispatchSig),FieldAttributes.Public|FieldAttributes.Static);
        type.Fields.Add(create); type.Fields.Add(dispatch);
        // 按实例开启，避免旧宿主、构造期间和 Compute 会话调用未就绪的原厂编码器。
        var forwardConfiguration=new FieldDefUser("ForwardConfiguration",new FieldSig(module.CorLibTypes.Boolean),FieldAttributes.Public);
        type.Fields.Add(forwardConfiguration);
        var capturedSig=new GenericInstSig(new ClassSig(module.CorLibTypes.GetTypeRef("System","Action`2")),obj,obj);
        var captured=new FieldDefUser("FrameCaptured",new FieldSig(capturedSig),FieldAttributes.Public|FieldAttributes.Static);
        type.Fields.Add(captured);
        var notify=new MethodDefUser("NotifyFrame",MethodSig.CreateStatic(module.CorLibTypes.Void,obj,obj),MethodImplAttributes.IL,MethodAttributes.Public|MethodAttributes.Static);
        notify.Body=new CilBody {MaxStack=3,KeepOldMaxStack=true};
        var noCapture=Instruction.Create(OpCodes.Pop);
        foreach(var instruction in new[]{Instruction.Create(OpCodes.Ldsfld,captured),Instruction.Create(OpCodes.Dup),Instruction.Create(OpCodes.Brfalse,noCapture),
            Instruction.Create(OpCodes.Ldarg_0),Instruction.Create(OpCodes.Ldarg_1),
            Instruction.Create(OpCodes.Callvirt,new MemberRefUser(module,"Invoke",MethodSig.CreateInstance(module.CorLibTypes.Void,new GenericVar(0),new GenericVar(1)),new TypeSpecUser(capturedSig))),
            Instruction.Create(OpCodes.Ret),noCapture,Instruction.Create(OpCodes.Ret)}) notify.Body.Instructions.Add(instruction);
        type.Methods.Add(notify);
        var ctor=new MethodDefUser(".ctor",MethodSig.CreateInstance(module.CorLibTypes.Void),MethodImplAttributes.IL,
            MethodAttributes.Public|MethodAttributes.HideBySig|MethodAttributes.SpecialName|MethodAttributes.RTSpecialName);
        ctor.Body=new CilBody { MaxStack=2,KeepOldMaxStack=true };
        ctor.Body.Instructions.Add(Instruction.Create(OpCodes.Ldarg_0));
        ctor.Body.Instructions.Add(Instruction.Create(OpCodes.Call,module.ResolveMethod(0x2154E)));
        ctor.Body.Instructions.Add(Instruction.Create(OpCodes.Ret)); type.Methods.Add(ctor);
        var wrap=new MethodDefUser("Wrap",MethodSig.CreateStatic(baseType.ToTypeSig(),baseType.ToTypeSig()),MethodImplAttributes.IL,MethodAttributes.Public|MethodAttributes.Static);
        wrap.Body=new CilBody { MaxStack=3,KeepOldMaxStack=true };
        var fallback=Instruction.Create(OpCodes.Pop);
        foreach(var i in new[]{Instruction.Create(OpCodes.Ldsfld,create),Instruction.Create(OpCodes.Dup),Instruction.Create(OpCodes.Brfalse,fallback),
            Instruction.Create(OpCodes.Ldarg_0),Instruction.Create(OpCodes.Callvirt,new MemberRefUser(module,"Invoke",MethodSig.CreateInstance(new GenericVar(1),new GenericVar(0)),new TypeSpecUser(createSig))),
            Instruction.Create(OpCodes.Castclass,baseType),Instruction.Create(OpCodes.Ret),fallback,Instruction.Create(OpCodes.Ldarg_0),Instruction.Create(OpCodes.Ret)}) wrap.Body.Instructions.Add(i);
        type.Methods.Add(wrap);
        foreach(var original in baseType.Methods.Where(m=>m.IsAbstract || m.MDToken.Raw==0x0602154D || IsConfigurationChange(m)))
        {
            var method=new MethodDefUser("Forward"+original.MDToken.Raw.ToString("X8"),original.MethodSig.Clone(),MethodImplAttributes.IL,
                MethodAttributes.Public|MethodAttributes.Virtual|MethodAttributes.HideBySig|MethodAttributes.NewSlot|MethodAttributes.Final);
            method.Overrides.Add(new MethodOverride(method,original));
            method.Body=new CilBody { MaxStack=12,KeepOldMaxStack=true };
            var code=method.Body.Instructions;
            var dispatchStart=Instruction.Create(OpCodes.Ldsfld,dispatch);
            if(IsConfigurationChange(original))
            {
                // 关闭时非虚调用基类，保留代理原有事件；开启时只在原厂实例上调用一次虚方法。
                code.Add(Instruction.Create(OpCodes.Ldarg_0));
                code.Add(Instruction.Create(OpCodes.Ldfld,forwardConfiguration));
                code.Add(Instruction.Create(OpCodes.Brtrue,dispatchStart));
                code.Add(Instruction.Create(OpCodes.Ldarg_0));
                code.Add(Instruction.Create(OpCodes.Ldarg_1));
                code.Add(Instruction.Create(OpCodes.Call,original));
                code.Add(Instruction.Create(OpCodes.Ret));
            }
            code.Add(dispatchStart); code.Add(Instruction.Create(OpCodes.Ldarg_0));
            code.Add(Instruction.Create(OpCodes.Ldc_I4,unchecked((int)original.MDToken.Raw)));
            code.Add(Instruction.Create(OpCodes.Ldc_I4,original.MethodSig.Params.Count)); code.Add(Instruction.Create(OpCodes.Newarr,obj.TypeDefOrRef));
            for(int index=0;index<original.MethodSig.Params.Count;++index)
            {
                var parameter=original.MethodSig.Params[index].RemovePinnedAndModifiers();
                code.Add(Instruction.Create(OpCodes.Dup)); code.Add(Instruction.Create(OpCodes.Ldc_I4,index));
                code.Add(Instruction.Create(OpCodes.Ldarg,method.Parameters[index+1]));
                if(parameter is ByRefSig byref) { parameter=byref.Next.RemovePinnedAndModifiers(); code.Add(Instruction.Create(OpCodes.Ldobj,parameter.ToTypeDefOrRef())); }
                if(parameter.IsValueType) code.Add(Instruction.Create(OpCodes.Box,parameter.ToTypeDefOrRef()));
                code.Add(Instruction.Create(OpCodes.Stelem_Ref));
            }
            code.Add(Instruction.Create(OpCodes.Callvirt,new MemberRefUser(module,"Invoke",MethodSig.CreateInstance(new GenericVar(3),new GenericVar(0),new GenericVar(1),new GenericVar(2)),new TypeSpecUser(dispatchSig))));
            var result=original.MethodSig.RetType;
            if(result.ElementType==ElementType.Void) code.Add(Instruction.Create(OpCodes.Pop));
            else code.Add(Instruction.Create(result.IsValueType?OpCodes.Unbox_Any:OpCodes.Castclass,result.ToTypeDefOrRef()));
            code.Add(Instruction.Create(OpCodes.Ret)); type.Methods.Add(method);
        }
        desktop.Body.Instructions.Insert(desktop.Body.Instructions.IndexOf(anchors[0])+1,Instruction.Create(OpCodes.Call,wrap));
        desktop.Body.SimplifyBranches(); desktop.Body.OptimizeBranches();
        var update=module.ResolveMethod(FrameToken&0xffffff);
        var releases=update.Body.Instructions.Where(i=>i.Operand is IMethod m && m.FullName=="System.Void SharpDX.DXGI.KeyedMutex::Release(System.Int64)").ToArray();
        if(releases.Length!=1 || update.Body.Variables.Count<7 || update.Body.Variables[6].Type.FullName!=baseType.FullName)
            throw new InvalidDataException("共享纹理身份读取锚点不匹配");
        int position=update.Body.Instructions.IndexOf(releases[0]);
        // 此处复制已完成，原厂KeyedMutex仍持有；将来源身份绑定到本轮编码对象。
        foreach(var instruction in new[]{Instruction.Create(OpCodes.Ldloc,update.Body.Variables[6]),Instruction.Create(OpCodes.Ldloc,update.Body.Variables[5]),
            Instruction.Create(OpCodes.Ldfld,module.ResolveField(0x311)),Instruction.Create(OpCodes.Call,notify)}) update.Body.Instructions.Insert(position++,instruction);
        update.Body.MaxStack+=2;
        update.Body.SimplifyBranches();update.Body.OptimizeBranches();
    }
    public static Mono.Cecil.Cil.Instruction[] OriginalInstructions(Mono.Cecil.MethodDefinition method)
    {
        if(method.MetadataToken.ToUInt32()==FrameToken)
        {
            var captures=method.Body.Instructions.Where(i=>i.Operand is Mono.Cecil.MethodReference m && m.DeclaringType.FullName==TypeName && m.Name=="NotifyFrame").ToArray();
            if(captures.Length!=1 || captures[0].Previous.Operand is not Mono.Cecil.FieldReference field || field.MetadataToken.ToUInt32()!=0x04000311 ||
                captures[0].Next.Operand is not Mono.Cecil.MethodReference release || release.FullName!="System.Void SharpDX.DXGI.KeyedMutex::Release(System.Int64)")
                throw new InvalidDataException("共享纹理身份挂钩位置不匹配");
            var added=new[]{captures[0],captures[0].Previous,captures[0].Previous.Previous,captures[0].Previous.Previous.Previous};
            return method.Body.Instructions.Except(added).ToArray();
        }
        var hooks=method.Body.Instructions.Where(i=>i.Operand is Mono.Cecil.MethodReference m && m.DeclaringType.FullName==TypeName && m.Name=="Wrap").ToArray();
        if(hooks.Length!=1 || hooks[0].Previous.Operand is not Mono.Cecil.MethodReference factory || factory.MetadataToken.ToUInt32()!=0x06000464)
            throw new InvalidDataException("编码器挂钩位置不匹配");
        return method.Body.Instructions.Where(i=>i!=hooks[0]).ToArray();
    }
}
