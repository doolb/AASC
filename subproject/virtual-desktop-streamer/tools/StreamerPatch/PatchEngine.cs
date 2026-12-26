using System.Diagnostics;
using System.Security.Cryptography;
using System.Text.Json;
using Mono.Cecil;
using Mono.Cecil.Cil;

namespace StreamerPatch;

public static class PatchEngine
{
    public const string ExpectedHash = "8412fb169f6fb2737e25a54838072dc024421232440b674bd4d130f3f5ed4a51";
    // 从指定的原版 Setup 1.34.19.0 直接提取，和历史分发目录的输入是两个不同文件。
    // 只扩大插件引导生成器的精确允许列表，其他研究命令继续使用各自核对过的输入。
    public const string FactoryHash = "5add9376b645184500b22336d526230156ef0d7385321b650d36798e5072c080";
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
            patched = assembly.MainModule.GetTypes().Any(type => type.Methods.Any(method => method.Name == HookName))
        }, new JsonSerializerOptions { WriteIndented = true }));
    }

    public static void Patch(string input, string hostDirectory, string output, bool mediaHooks = false)
    {
        input = Path.GetFullPath(input);
        output = Path.GetFullPath(output);
        if (File.Exists(output) || Directory.Exists(output)) throw new IOException("输出路径已存在，必须使用全新目录");
        RejectLinks(input);
        RejectLinks(output);
        string inputHash = Hash(input);
        if (inputHash != ExpectedHash && inputHash != FactoryHash)
            throw new InvalidDataException("仅支持已检查的 Streamer 1.34.19.0 SHA-256");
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

        // 先写到本工具独占创建的临时目录，全部验证后再改名为最终目录；不清理用户路径。
        string parent = Path.GetDirectoryName(output)!;
        Directory.CreateDirectory(parent);
        string staging = Path.Combine(parent, ".streamer-patch-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(staging);
        try
        {
            string patched = Path.Combine(staging, "VirtualDesktop.Streamer.exe");
            TokenPreservingWriter.Write(input, patched, startup.MetadataToken.ToUInt32(), mediaHooks);
            long preservedRows = TokenPreservingWriter.ValidateMetadata(input, patched);
            int unchangedMethods;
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
                MethodDefinition injected = check.MainModule.GetType(TokenPreservingWriter.BridgeType).Methods.Single(method => method.Name == HookName);
                if (injected.Body.ExceptionHandlers.Count != 1 || injected.Body.ExceptionHandlers[0].CatchType.FullName != "System.Exception")
                    throw new InvalidDataException("引导方法缺少异常保护");
                if (check.MainModule.AssemblyReferences.Any(reference => reference.Name == "System.Private.CoreLib"))
                    throw new InvalidDataException("补丁意外引用了 .NET Core 运行库");
                unchangedMethods = ValidateOriginalContent(assembly.MainModule, check.MainModule, startup.MetadataToken, mediaHooks);
            }
            if (Hash(input) != inputHash) throw new IOException("输入原件在处理期间发生变化");
            File.WriteAllText(Path.Combine(staging, "patch-manifest.json"), JsonSerializer.Serialize(new
            {
                patchVersion = mediaHooks ? 3 : 2, mediaHooks, encoderHooks = mediaHooks ? 1 : 0, inputSha256 = inputHash, outputSha256 = Hash(patched),
                preservedMetadataRows = preservedRows, unchangedMethodBodies = unchangedMethods,
                hostSha256 = Hash(Path.Combine(staging, HostName)), sdkSha256 = Hash(Path.Combine(staging, SdkName)),
                startup = startup.FullName, originalInstructions = before.Length, startupAnchorToken = "0x06000460",
                createdUtc = DateTimeOffset.UtcNow,
                windowsRuntimeValidated = false,
                note = "插件引导及可选的版本限定媒体桥接；原 EXE 签名在修改副本上不再有效；需配套原安装目录资源及 Windows 回归。"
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

    private static int ValidateOriginalContent(ModuleDefinition original, ModuleDefinition modified, MetadataToken startup, bool mediaHooks)
    {
        int checkedMethods = 0;
        foreach (TypeDefinition type in original.GetTypes())
        foreach (MethodDefinition method in type.Methods)
        {
            if (!method.HasBody || method.MetadataToken == startup) continue;
            MethodDefinition copy = modified.LookupToken(method.MetadataToken) as MethodDefinition ?? throw new InvalidDataException("原方法 token 丢失");
            bool encoderHook=mediaHooks && (method.MetadataToken.ToUInt32()==EncoderHooks.ModifiedToken || method.MetadataToken.ToUInt32()==EncoderHooks.FrameToken);
            bool hooked = mediaHooks && (MediaHooks.ModifiedTokens.Contains(method.MetadataToken.ToUInt32()) || encoderHook);
            Instruction[] originalCode = encoderHook ? EncoderHooks.OriginalInstructions(copy) : hooked ? MediaHooks.OriginalInstructions(copy) : copy.Body.Instructions.ToArray();
            if (!copy.HasBody || !Fingerprints(method.Body.Instructions, hooked).SequenceEqual(Fingerprints(originalCode, hooked)) ||
                !HandlerFingerprints(method).SequenceEqual(HandlerFingerprints(copy, originalCode)))
                throw new InvalidDataException("原方法体发生变化：" + method.MetadataToken);
            if (!hooked) checkedMethods++;
        }
        if (original.Resources.Count != modified.Resources.Count) throw new InvalidDataException("资源数量变化");
        for (int index = 0; index < original.Resources.Count; index++)
        {
            Resource before = original.Resources[index];
            Resource after = modified.Resources[index];
            if (before.Name != after.Name || before.Attributes != after.Attributes || before.ResourceType != after.ResourceType ||
                before is EmbeddedResource embedded && (after is not EmbeddedResource changed || !embedded.GetResourceData().SequenceEqual(changed.GetResourceData())))
                throw new InvalidDataException("原资源发生变化：" + before.Name);
        }
        return checkedMethods;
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

    private static string[] Fingerprints(IEnumerable<Instruction> instructions, bool normalizeBranches = false)
    {
        Instruction[] sequence = instructions.ToArray();
        Dictionary<Instruction, int> indices = sequence.Select((instruction, index) => (instruction, index))
            .ToDictionary(item => item.instruction, item => item.index);
        return sequence.Select(instruction => (normalizeBranches && instruction.Operand is Instruction ? instruction.OpCode.Code.ToString().Replace("_S", "") : instruction.OpCode.Code.ToString()) + "|" + (instruction.Operand switch
        {
            Instruction target => indices[target].ToString(),
            Instruction[] targets => string.Join(",", targets.Select(target => indices[target])),
            null => "",
            _ => instruction.Operand.ToString()
        })).ToArray();
    }

    private static bool IsHookCall(Instruction instruction) => instruction.OpCode == OpCodes.Call &&
        instruction.Operand is MethodReference target && target.Name == HookName;

    private static string[] HandlerFingerprints(MethodDefinition method, Instruction[]? originalCode = null)
    {
        Instruction[] sequence = (originalCode ?? method.Body.Instructions.ToArray()).Where(instruction => !IsHookCall(instruction)).ToArray();
        Dictionary<Instruction, int> indices = sequence.Select((instruction, index) => (instruction, index))
            .ToDictionary(item => item.instruction, item => item.index);
        int Index(Instruction? instruction) => instruction == null ? -1 : indices[instruction];
        return method.Body.ExceptionHandlers.Select(handler => string.Join("|", handler.HandlerType,
            handler.CatchType?.FullName, Index(handler.TryStart), Index(handler.TryEnd),
            Index(handler.HandlerStart), Index(handler.HandlerEnd), Index(handler.FilterStart))).ToArray();
    }

    internal static void RejectLinks(string path)
    {
        string? current = Path.GetFullPath(path);
        while (!string.IsNullOrEmpty(current))
        {
            if (Path.Exists(current) && (File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0)
                throw new IOException("拒绝符号链接或重解析点");
            current = Path.GetDirectoryName(current);
        }
    }

}
