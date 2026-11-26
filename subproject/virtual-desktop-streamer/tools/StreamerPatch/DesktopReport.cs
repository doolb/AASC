using System.Text.Json;
using Mono.Cecil;

namespace StreamerPatch;

/// <summary>只读输出宿主桌面采集、纹理及截图调用的真实 token，供主域桥接核对。</summary>
public static class DesktopReport
{
    public static void Write(string input)
    {
        if (PatchEngine.Hash(input) != PatchEngine.ExpectedHash) throw new InvalidDataException("桌面研究只支持指定原件");
        using AssemblyDefinition assembly = AssemblyDefinition.ReadAssembly(input);
        object Describe(TypeDefinition type) => new
        {
            token = type.MetadataToken.ToUInt32().ToString("X8"), type = type.FullName,
            fields = type.Fields.Select(field => new { token = field.MetadataToken.ToUInt32().ToString("X8"), name = field.Name, type = field.FieldType.FullName }),
            methods = type.Methods.Select(method => new { token = method.MetadataToken.ToUInt32().ToString("X8"), method = method.FullName,
                il = method.HasBody ? method.Body.Instructions.Select(instruction => instruction.ToString()).ToArray() : Array.Empty<string>() })
        };
        Console.WriteLine(JsonSerializer.Serialize(new
        {
            sha256 = PatchEngine.Hash(input),
            types = assembly.MainModule.GetTypes().Where(type => type.FullName.Contains("DesktopStreamer") || type.FullName.Contains("IMonitorDuplication") ||
                type.FullName.Contains("FrameMetadata") || type.FullName.Contains("HapticVibration") ||
                type.Methods.Any(method => method.HasBody && method.Body.Instructions.Any(instruction => instruction.Operand is MethodReference target &&
                    (target.Name.Contains("SharedResource") || target.Name.Contains("CopyToDataStream") || target.Name.Contains("SaveToStream"))))).Select(Describe)
        }, new JsonSerializerOptions { WriteIndented = true }));
    }
}
