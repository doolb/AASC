using System.Diagnostics;
using System.Security.Cryptography;
using System.Text.Json;
using Mono.Cecil;
using Mono.Cecil.Cil;

namespace StreamerPatch;

public static class PatchEngine
{
    public const string ExpectedHash = "8412fb169f6fb2737e25a54838072dc024421232440b674bd4d130f3f5ed4a51";
    public const string HookName = "AascStartPluginHostV1";
    public const string HostName = "Aasc.Streamer.Plugin.Host.dll";
    public const string SdkName = "Aasc.Streamer.Plugin.Sdk.dll";

    public static string Hash(string path)
    {
        using FileStream stream = File.OpenRead(path);
        return Convert.ToHexString(SHA256.HashData(stream)).ToLowerInvariant();
    }

    public static void Inspect(string input)
    {
        using AssemblyDefinition assembly = AssemblyDefinition.ReadAssembly(input);
        MethodDefinition startup = FindStartup(assembly);
        Console.WriteLine(JsonSerializer.Serialize(new
        {
            sha256 = Hash(input), assembly = assembly.Name.FullName,
            fileVersion = FileVersionInfo.GetVersionInfo(input).FileVersion,
            strongName = assembly.Name.HasPublicKey,
            startup = startup.FullName,
            originalInstructions = startup.Body.Instructions.Count,
            patched = startup.DeclaringType.Methods.Any(method => method.Name == HookName)
        }, new JsonSerializerOptions { WriteIndented = true }));
    }

    public static void Patch(string input, string hostDirectory, string output)
    {
        input = Path.GetFullPath(input);
        output = Path.GetFullPath(output);
        if (File.Exists(output) || Directory.Exists(output)) throw new IOException("输出路径已存在，必须使用全新目录");
        RejectLinks(input);
        RejectLinks(output);
        if (Hash(input) != ExpectedHash) throw new InvalidDataException("仅支持已检查的 Streamer 1.34.19.0 SHA-256");
        string host = Path.Combine(Path.GetFullPath(hostDirectory), HostName);
        string sdk = Path.Combine(Path.GetFullPath(hostDirectory), SdkName);
        ValidateHost(host, sdk);
        using DefaultAssemblyResolver resolver = new DefaultAssemblyResolver();
        resolver.AddSearchDirectory(Path.GetDirectoryName(input)!);
        string references = Environment.GetEnvironmentVariable("VD_NET471_REFERENCES") ?? Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".nuget", "packages",
            "microsoft.netframework.referenceassemblies.net471", "1.0.3", "build", ".NETFramework", "v4.7.1");
        if (!Directory.Exists(references)) throw new DirectoryNotFoundException("缺少 .NET Framework 4.7.1 引用程序集，请设置 VD_NET471_REFERENCES");
        resolver.AddSearchDirectory(references);
        using AssemblyDefinition assembly = AssemblyDefinition.ReadAssembly(input, new ReaderParameters { InMemory = true, AssemblyResolver = resolver });
        if (assembly.Name.Name != "VirtualDesktop.Streamer" || assembly.Name.Version.ToString() != "1.34.19.0")
            throw new InvalidDataException("程序集名称或版本不匹配");
        // 不伪造厂商强名称签名；如果以后版本使用强名称，需要单独设计加载兼容方案。
        if (assembly.Name.HasPublicKey) throw new InvalidDataException("拒绝修改带强名称的未知构建");
        MethodDefinition startup = FindStartup(assembly);
        if (startup.DeclaringType.Methods.Any(method => method.Name == HookName)) throw new InvalidDataException("已存在插件引导，拒绝重复补丁");
        Instruction[] anchors = startup.Body.Instructions.Where(instruction => instruction.OpCode == OpCodes.Call &&
            instruction.Operand is MethodReference target && target.MetadataToken.ToUInt32() == 0x06000460 &&
            target.DeclaringType.FullName == "VirtualDesktop.Streamer.StreamerManager" && target.Parameters.Count == 0 && target.ReturnType.FullName == "System.Void").ToArray();
        if (anchors.Length != 1) throw new InvalidDataException("正常启动初始化锚点不唯一");
        string[] before = Fingerprints(startup.Body.Instructions);
        string[] originalHandlers = HandlerFingerprints(startup);
        MethodDefinition hook = CreateHook(assembly.MainModule);
        startup.DeclaringType.Methods.Add(hook);
        startup.Body.GetILProcessor().InsertAfter(anchors[0], Instruction.Create(OpCodes.Call, hook));

        // 先写到本工具独占创建的临时目录，全部验证后再改名为最终目录；不清理用户路径。
        string parent = Path.GetDirectoryName(output)!;
        Directory.CreateDirectory(parent);
        string staging = Path.Combine(parent, ".streamer-patch-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(staging);
        try
        {
            string patched = Path.Combine(staging, "VirtualDesktop.Streamer.exe");
            assembly.Write(patched);
            File.Copy(host, Path.Combine(staging, HostName));
            File.Copy(sdk, Path.Combine(staging, SdkName));
            using (AssemblyDefinition check = AssemblyDefinition.ReadAssembly(patched))
            {
                MethodDefinition entry = FindStartup(check);
                Instruction[] calls = entry.Body.Instructions.Where(IsHookCall).ToArray();
                if (calls.Length != 1 || calls[0].Previous.Operand is not MethodReference anchor ||
                    anchor.DeclaringType.FullName != "VirtualDesktop.Streamer.StreamerManager" ||
                    !Fingerprints(entry.Body.Instructions.Where(instruction => !IsHookCall(instruction))).SequenceEqual(before) ||
                    !HandlerFingerprints(entry).SequenceEqual(originalHandlers))
                    throw new InvalidDataException("补丁后的启动入口与预期不一致");
                MethodDefinition injected = entry.DeclaringType.Methods.Single(method => method.Name == HookName);
                if (injected.Body.ExceptionHandlers.Count != 1 || injected.Body.ExceptionHandlers[0].CatchType.FullName != "System.Exception")
                    throw new InvalidDataException("引导方法缺少异常保护");
                if (check.MainModule.AssemblyReferences.Any(reference => reference.Name == "System.Private.CoreLib"))
                    throw new InvalidDataException("补丁意外引用了 .NET Core 运行库");
            }
            if (Hash(input) != ExpectedHash) throw new IOException("输入原件在处理期间发生变化");
            File.WriteAllText(Path.Combine(staging, "patch-manifest.json"), JsonSerializer.Serialize(new
            {
                patchVersion = 1, inputSha256 = ExpectedHash, outputSha256 = Hash(patched),
                hostSha256 = Hash(Path.Combine(staging, HostName)), sdkSha256 = Hash(Path.Combine(staging, SdkName)),
                startup = startup.FullName, originalInstructions = before.Length, startupAnchorToken = "0x06000460",
                createdUtc = DateTimeOffset.UtcNow,
                windowsRuntimeValidated = false,
                note = "仅改变插件引导；原 EXE 签名在修改副本上不再有效；需配套原安装目录资源及 Windows 回归。"
            }, new JsonSerializerOptions { WriteIndented = true }));
            Directory.Move(staging, output);
            Console.WriteLine("独立修改副本已生成：" + output);
        }
        finally
        {
            // 只移除本次随机临时目录直属的工具产物，绝不递归清理工作区或最终输出。
            if (Directory.Exists(staging))
            {
                foreach (string name in new[] { "VirtualDesktop.Streamer.exe", HostName, SdkName, "patch-manifest.json" })
                {
                    string path = Path.Combine(staging, name);
                    if (File.Exists(path)) File.Delete(path);
                }
                Directory.Delete(staging);
            }
        }
    }

    private static void ValidateHost(string host, string sdk)
    {
        foreach (string path in new[] { host, sdk })
        {
            RejectLinks(path);
            using AssemblyDefinition assembly = AssemblyDefinition.ReadAssembly(path);
            if (assembly.Name.Name + ".dll" != Path.GetFileName(path)) throw new InvalidDataException("宿主程序集名称不匹配");
            CustomAttribute? target = assembly.CustomAttributes.SingleOrDefault(attribute => attribute.AttributeType.FullName == "System.Runtime.Versioning.TargetFrameworkAttribute");
            if (target?.ConstructorArguments[0].Value as string != ".NETFramework,Version=v4.7.1")
                throw new InvalidDataException("宿主和 SDK 必须使用 net471 构建");
            if (path == host)
            {
                TypeDefinition bootstrap = assembly.MainModule.GetType("Aasc.Streamer.Plugin.Host.PluginBootstrap") ?? throw new InvalidDataException("缺少引导类型");
                if (!bootstrap.Methods.Any(method => method.Name == "Start" && method.IsStatic && method.IsPublic &&
                    method.Parameters.Count == 0 && method.ReturnType.FullName == "System.Void")) throw new InvalidDataException("宿主 Start 签名不匹配");
            }
        }
    }

    private static MethodDefinition FindStartup(AssemblyDefinition assembly)
    {
        TypeDefinition app = assembly.MainModule.GetType("VirtualDesktop.Streamer.App") ?? throw new InvalidDataException("找不到 App 类型");
        MethodDefinition[] methods = app.Methods.Where(method => method.Name == "OnStartup" && !method.IsStatic &&
            method.Parameters.Count == 1 && method.Parameters[0].ParameterType.FullName == "System.Windows.StartupEventArgs" &&
            method.ReturnType.FullName == "System.Void" && method.HasBody).ToArray();
        if (methods.Length != 1) throw new InvalidDataException("启动入口签名不唯一");
        return methods[0];
    }

    private static string[] Fingerprints(IEnumerable<Instruction> instructions)
    {
        Instruction[] sequence = instructions.ToArray();
        Dictionary<Instruction, int> indices = sequence.Select((instruction, index) => (instruction, index))
            .ToDictionary(item => item.instruction, item => item.index);
        return sequence.Select(instruction => instruction.OpCode.Code + "|" + (instruction.Operand switch
        {
            Instruction target => indices[target].ToString(),
            Instruction[] targets => string.Join(",", targets.Select(target => indices[target])),
            null => "",
            _ => instruction.Operand.ToString()
        })).ToArray();
    }

    private static bool IsHookCall(Instruction instruction) => instruction.OpCode == OpCodes.Call &&
        instruction.Operand is MethodReference target && target.Name == HookName;

    private static string[] HandlerFingerprints(MethodDefinition method)
    {
        Instruction[] sequence = method.Body.Instructions.Where(instruction => !IsHookCall(instruction)).ToArray();
        Dictionary<Instruction, int> indices = sequence.Select((instruction, index) => (instruction, index))
            .ToDictionary(item => item.instruction, item => item.index);
        int Index(Instruction? instruction) => instruction == null ? -1 : indices[instruction];
        return method.Body.ExceptionHandlers.Select(handler => string.Join("|", handler.HandlerType,
            handler.CatchType?.FullName, Index(handler.TryStart), Index(handler.TryEnd),
            Index(handler.HandlerStart), Index(handler.HandlerEnd), Index(handler.FilterStart))).ToArray();
    }

    private static void RejectLinks(string path)
    {
        string? current = Path.GetFullPath(path);
        while (!string.IsNullOrEmpty(current))
        {
            if (Path.Exists(current) && (File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0)
                throw new IOException("拒绝符号链接或重解析点");
            current = Path.GetDirectoryName(current);
        }
    }

    private static MethodDefinition CreateHook(ModuleDefinition module)
    {
        // 引用显式绑定原程序的 mscorlib，不能导入运行补丁器的 .NET 10 类型引用。
        IMetadataScope core = module.TypeSystem.CoreLibrary;
        TypeReference Core(string ns, string name) => new TypeReference(ns, name, module, core);
        TypeReference assembly = Core("System.Reflection", "Assembly");
        TypeReference type = Core("System", "Type");
        TypeReference info = Core("System.Reflection", "MethodInfo");
        TypeReference methodBase = Core("System.Reflection", "MethodBase");
        TypeReference path = Core("System.IO", "Path");
        MethodReference Method(TypeReference owner, string name, TypeReference returns, bool instance, params TypeReference[] parameters)
        {
            MethodReference method = new MethodReference(name, returns, owner) { HasThis = instance };
            foreach (TypeReference parameter in parameters) method.Parameters.Add(new ParameterDefinition(parameter));
            return method;
        }
        MethodDefinition hook = new MethodDefinition(HookName, MethodAttributes.Private | MethodAttributes.Static | MethodAttributes.HideBySig, module.TypeSystem.Void);
        ILProcessor il = hook.Body.GetILProcessor();
        Instruction start = Instruction.Create(OpCodes.Nop);
        Instruction handler = Instruction.Create(OpCodes.Pop);
        Instruction end = Instruction.Create(OpCodes.Ret);
        il.Append(start);
        il.Emit(OpCodes.Call, Method(assembly, "GetExecutingAssembly", assembly, false));
        il.Emit(OpCodes.Callvirt, Method(assembly, "get_Location", module.TypeSystem.String, true));
        il.Emit(OpCodes.Call, Method(path, "GetDirectoryName", module.TypeSystem.String, false, module.TypeSystem.String));
        il.Emit(OpCodes.Ldstr, HostName);
        il.Emit(OpCodes.Call, Method(path, "Combine", module.TypeSystem.String, false, module.TypeSystem.String, module.TypeSystem.String));
        il.Emit(OpCodes.Call, Method(assembly, "LoadFrom", assembly, false, module.TypeSystem.String));
        il.Emit(OpCodes.Ldstr, "Aasc.Streamer.Plugin.Host.PluginBootstrap");
        il.Emit(OpCodes.Callvirt, Method(assembly, "GetType", type, true, module.TypeSystem.String));
        il.Emit(OpCodes.Ldstr, "Start");
        il.Emit(OpCodes.Callvirt, Method(type, "GetMethod", info, true, module.TypeSystem.String));
        il.Emit(OpCodes.Ldnull);
        il.Emit(OpCodes.Ldnull);
        il.Emit(OpCodes.Callvirt, Method(methodBase, "Invoke", module.TypeSystem.Object, true, module.TypeSystem.Object, new ArrayType(module.TypeSystem.Object)));
        il.Emit(OpCodes.Pop);
        il.Emit(OpCodes.Leave, end);
        il.Append(handler);
        il.Emit(OpCodes.Leave, end);
        il.Append(end);
        hook.Body.ExceptionHandlers.Add(new ExceptionHandler(ExceptionHandlerType.Catch)
        { TryStart = start, TryEnd = handler, HandlerStart = handler, HandlerEnd = end, CatchType = Core("System", "Exception") });
        return hook;
    }
}
