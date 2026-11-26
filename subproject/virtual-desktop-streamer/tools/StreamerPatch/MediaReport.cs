using System.Text.Json;
using Mono.Cecil;

namespace StreamerPatch;

/// <summary>只读取限定版本的元数据与 IL，保留混淆字段的 token，供桥接布局核查。</summary>
public static class MediaReport
{
    public static void WriteService(string input)
    {
        using AssemblyDefinition assembly = AssemblyDefinition.ReadAssembly(input);
        HashSet<TypeDefinition> structs = new();
        void Collect(TypeReference reference)
        {
            if (reference is TypeSpecification specification) { Collect(specification.ElementType); return; }
            TypeDefinition? type = assembly.MainModule.GetTypes().FirstOrDefault(candidate => candidate.FullName == reference.FullName);
            if (type == null || !type.IsValueType || type.IsEnum || !structs.Add(type)) return;
            foreach (FieldDefinition field in type.Fields.Where(field => !field.IsStatic)) Collect(field.FieldType);
        }
        foreach (TypeDefinition type in assembly.MainModule.GetTypes().Where(type => type.Methods.Any(method => method.Name == "InjectKeyboardInput")))
            foreach (FieldDefinition field in type.Fields) Collect(field.FieldType);
        Console.WriteLine(JsonSerializer.Serialize(new
        {
            sha256 = PatchEngine.Hash(input), assembly = assembly.Name.FullName, resources = assembly.MainModule.Resources.Select(resource => resource.Name),
            inputConsumers = assembly.MainModule.GetTypes().SelectMany(type => type.Methods).Where(method => method.Parameters.Any(parameter => parameter.ParameterType.FullName.Contains("KeyboardInput")) || method.Overrides.Any(target => target.DeclaringType.FullName.Contains("InputInjection"))).Select(method => new { method = method.FullName, overrides = method.Overrides.Select(target => target.FullName), il = method.HasBody ? method.Body.Instructions.Select(instruction => instruction.ToString()).ToArray() : Array.Empty<string>() }),
            structs = structs.Select(type => new { name = type.FullName, type.PackingSize, type.ClassSize, fields = type.Fields.Select(field => new { token = field.MetadataToken.ToUInt32().ToString("X8"), field.Name, type = field.FieldType.FullName, field.Offset }), methods = type.Methods.Select(method => new { method = method.FullName, il = method.HasBody ? method.Body.Instructions.Select(instruction => instruction.ToString()).ToArray() : Array.Empty<string>() }) }),
            types = assembly.MainModule.GetTypes().Where(type => type.Interfaces.Any(contract => contract.InterfaceType.FullName == "VirtualDesktop.Interfaces.IInputInjection") || type.FullName.Contains("InputInjection") || type.FullName == "VirtualDesktop.Interfaces.KeyboardInput" || type.FullName == "\u008a.\u0001" || type.Methods.Any(method => method.HasBody && method.Body.Instructions.Any(instruction => instruction.Operand is string value && (value.Contains("InputInjection") || value.Contains("KeyboardInput"))))).Select(type => new
            {
                name = type.FullName, fields = type.Fields.Select(field => new { token = field.MetadataToken.ToUInt32().ToString("X8"), field.Name, type = field.FieldType.FullName, scope = field.FieldType.GetElementType().Scope.Name, typeToken = field.FieldType.GetElementType().MetadataToken.ToUInt32().ToString("X8") }),
                methods = type.Methods.Select(method => new { token = method.MetadataToken.ToUInt32().ToString("X8"), name = method.FullName, il = method.HasBody ? method.Body.Instructions.Select(instruction => instruction.ToString()).ToArray() : Array.Empty<string>() })
            })
        }, new JsonSerializerOptions { WriteIndented = true }));
    }

    public static void Write(string input)
    {
        if (PatchEngine.Hash(input) != PatchEngine.ExpectedHash) throw new InvalidDataException("媒体研究只支持指定原始 EXE");
        using AssemblyDefinition assembly = AssemblyDefinition.ReadAssembly(input);
        ModuleDefinition module = assembly.MainModule;
        TypeDefinition loopback = module.GetType("VirtualDesktop.Streamer.LoopbackCapture");
        TypeDefinition manager = module.GetType("VirtualDesktop.Streamer.StreamerManager");
        object Fields(TypeDefinition type) => type.Fields.Select(field => new { token = field.MetadataToken.ToUInt32().ToString("X8"), name = field.Name, type = field.FieldType.FullName, scope = field.FieldType.GetElementType().Scope.Name, typeToken = field.FieldType.GetElementType().MetadataToken.ToUInt32().ToString("X8"), offset = field.Offset, field.IsStatic }).ToArray();
        object Method(MethodDefinition method) => new
        {
            token = method.MetadataToken.ToUInt32().ToString("X8"), name = method.FullName,
            locals = method.HasBody ? method.Body.Variables.Select(local => local.VariableType.FullName).ToArray() : Array.Empty<string>(),
            il = method.HasBody ? method.Body.Instructions.Select(instruction => instruction.ToString()).ToArray() : Array.Empty<string>()
        };
        HashSet<TypeDefinition> structs = new();
        void Collect(TypeReference reference, int depth)
        {
            if (depth > 4) return;
            if (reference is TypeSpecification specification) { Collect(specification.ElementType, depth); return; }
            TypeDefinition? type = module.GetTypes().FirstOrDefault(candidate => candidate.FullName == reference.FullName);
            if (type == null || !type.IsValueType || type.IsEnum || !structs.Add(type)) return;
            foreach (FieldDefinition field in type.Fields.Where(field => !field.IsStatic)) Collect(field.FieldType, depth + 1);
        }
        foreach (FieldDefinition field in manager.Fields) Collect(field.FieldType, 0);
        Console.WriteLine(JsonSerializer.Serialize(new
        {
            loopbackFields = Fields(loopback),
            endpoints = module.GetTypes().SelectMany(type => type.Methods).Where(method => method.HasBody).SelectMany(method => method.Body.Instructions).Where(instruction => instruction.Operand is string value && value.StartsWith("net.pipe:")).Select(instruction => instruction.Operand).Distinct(),
            loopbackMethods = loopback.Methods.Where(method => method.IsConstructor || method.Parameters.Any(parameter => parameter.ParameterType.Name == "DataAvailableEventArgs")).Select(Method),
            managerFields = Fields(manager),
            inputMethods = manager.Methods.Where(method => method.HasBody && method.Body.Instructions.Any(instruction => instruction.Operand as string == "VirtualDesktop.InputInjection")).Select(Method),
            inputContracts = module.GetTypes().Where(type => type.FullName.Contains("IInputInjection") || new[] { "VirtualDesktop.Interfaces.IServiceManager", "VirtualDesktop.Interfaces.IAudioService", "VirtualDesktop.Interfaces.KeyboardInput", "VirtualDesktop.Interfaces.GamepadButtonFlags", "VirtualDesktop.Interfaces.GamepadModel" }.Contains(type.FullName)).Select(type => new { type = type.FullName, fields = Fields(type), methods = type.Methods.Select(Method) }),
            structs = structs.Select(type => new { token = type.MetadataToken.ToUInt32().ToString("X8"), name = type.FullName, type.PackingSize, type.ClassSize, fields = Fields(type), methods = type.Methods.Select(Method) })
        }, new JsonSerializerOptions { WriteIndented = true }));
    }
}
