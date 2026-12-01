using System.Text.Json;
using Mono.Cecil;

namespace StreamerPatch;

/// <summary>按真实类型关系输出编码器契约，避免混淆后的同名方法误导补丁。</summary>
public static class EncoderReport
{
    public static void Write(string input)
    {
        if (PatchEngine.Hash(input) != PatchEngine.ExpectedHash)
            throw new InvalidDataException("编码器研究只支持指定原件");
        using var assembly = AssemblyDefinition.ReadAssembly(input);
        var types = assembly.MainModule.GetTypes().ToArray();
        var bases = types.Where(t => t.IsAbstract && t.Methods.Any(m => m.IsAbstract &&
            m.ReturnType.FullName == "SharpDX.Direct3D11.Texture2D")).ToArray();
        var selected = new HashSet<string>(bases.Select(t => t.FullName));
        for (var pass = 0; pass < 8; pass++)
            foreach (var type in types)
                if (type.BaseType != null && selected.Contains(type.BaseType.FullName)) selected.Add(type.FullName);
        Console.WriteLine(JsonSerializer.Serialize(new
        {
            sha256 = PatchEngine.Hash(input), mvid = assembly.MainModule.Mvid,
            types = types.Where(t => selected.Contains(t.FullName) || t.FullName == "VirtualDesktop.Streamer.StreamerManager")
                .Select(t => new {
                    token = t.MetadataToken.ToUInt32().ToString("X8"), name = t.FullName, parent = t.BaseType?.FullName,
                    fields = t.Fields.Select(f => new { token = f.MetadataToken.ToUInt32().ToString("X8"), name = f.FullName }),
                    methods = t.Methods.Select(m => new {
                        token = m.MetadataToken.ToUInt32().ToString("X8"), name = m.FullName,
                        m.IsVirtual, m.IsAbstract,
                        il = m.HasBody ? m.Body.Instructions.Select(i => i.ToString()).ToArray() : Array.Empty<string>()
                    })
                })
        }, new JsonSerializerOptions { WriteIndented = true }));
    }
}
