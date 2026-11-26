using System.Text.Json;
using Mono.Cecil;
using Mono.Cecil.Cil;

namespace StreamerPatch;

public static class ProtocolReport
{
    public static void Write(string input)
    {
        if (PatchEngine.Hash(input) != PatchEngine.ExpectedHash) throw new InvalidDataException("协议证据只支持已检查的原始 EXE");
        using AssemblyDefinition assembly = AssemblyDefinition.ReadAssembly(input);
        TypeDefinition connection = assembly.MainModule.GetType("VirtualDesktop.Streamer.ConnectionManager");
        IEnumerable<TypeDefinition> Flatten(TypeDefinition type) => new[] { type }.Concat(type.NestedTypes.SelectMany(Flatten));
        object Identity(MethodDefinition method) => new { token = "0x" + method.MetadataToken.ToUInt32().ToString("X8"), method = method.FullName };
        int[] ports = { 38810, 38830, 38840, 38820, 38831, 38841, 38821 };
        var connections = Flatten(connection).SelectMany(type => type.Methods).Where(method => method.HasBody)
            .Select(method => new
            {
                identity = Identity(method),
                ports = method.Body.Instructions.Where(instruction => instruction.OpCode == OpCodes.Ldc_I4 && instruction.Operand is int value && ports.Contains(value))
                    .Select(instruction => new { port = (int)instruction.Operand, offset = "IL_" + instruction.Offset.ToString("X4") }).ToArray()
            }).Where(item => item.ports.Length > 0).ToArray();
        string[] related = { "VirtualDesktop.Streamer.ConnectionManager", "VirtualDesktop.Streamer.StreamerManager", "VirtualDesktop.Streamer.VideoStreamer" };
        var dependencies = related.SelectMany(name => Flatten(assembly.MainModule.GetType(name))).SelectMany(type => type.Methods)
            .Where(method => method.HasBody).Select(method => new
            {
                identity = Identity(method),
                calls = method.Body.Instructions.Where(instruction => instruction.Operand is MethodReference reference &&
                    (reference.Name.Contains("IsConnected", StringComparison.Ordinal) || reference.Name == "GetMeasuredBandwidthAsync" ||
                     reference.Name == "get_IsVideoPaused" || reference.DeclaringType.FullName == "VirtualDesktop.Streamer.LoopbackCapture" ||
                     reference.DeclaringType.FullName == "VirtualDesktop.Streamer.DesktopStreamer"))
                    .Select(instruction => new { offset = "IL_" + instruction.Offset.ToString("X4"), target = ((MethodReference)instruction.Operand).FullName }).ToArray()
            }).Where(item => item.calls.Length > 0).ToArray();
        TypeDefinition messages = assembly.MainModule.GetType("VirtualDesktop.Net.MessageType");
        var messageTypes = messages.Fields.Where(field => field.HasConstant && new[] { "BeginStreaming", "ForceKeyFrame", "StopVideo", "Disconnect" }.Contains(field.Name))
            .Select(field => new { name = field.Name, value = field.Constant }).ToArray();
        Console.WriteLine(JsonSerializer.Serialize(new
        {
            inputSha256 = PatchEngine.ExpectedHash, mvid = assembly.MainModule.Mvid, connections, dependencies, messageTypes,
            scope = "只输出可重现的元数据位置；调用顺序和分支需结合原始 IL 审核，未应用协议补丁。"
        }, new JsonSerializerOptions { WriteIndented = true }));
    }
}
