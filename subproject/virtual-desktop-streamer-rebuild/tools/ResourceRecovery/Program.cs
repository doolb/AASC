using dnlib.DotNet;

// 从原版 EXE 提取精确的二进制嵌入资源（包括 VirtualDesktop.Streamer.g.resources、MipmapCS.cso、ObfResources.resources 及所有 *.resources）
// 直接嵌入原版 .resources 避免 Linux 下 GenerateResource 对非字符串 .resx 报 MSB3822/MSB3823，同时 100% 保留原始资源与 BAML
try
{
    if (args.Length < 2)
    {
        Console.Error.WriteLine("用法: ResourceRecovery <原版EXE路径> <输出目录> [清单JSON路径]");
        return 2;
    }

    var inputExe = Path.GetFullPath(args[0]);
    var outDir = Path.GetFullPath(args[1]);
    var manifestPath = args.Length >= 3 ? Path.GetFullPath(args[2]) : Path.Combine(outDir, "resources-manifest.json");
    Directory.CreateDirectory(outDir);

    using var mod = ModuleDefMD.Load(inputExe);
    var items = new List<(string fileName, string logicalName, int size)>();
    var usedFileNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

    foreach (var r in mod.Resources)
    {
        if (r is not EmbeddedResource er) continue;
        var origName = er.Name.String;
        var logicalName = origName;
        if (origName.Any(c => c < 0x20 || c >= 0x7F) && origName.EndsWith(".resources", StringComparison.OrdinalIgnoreCase))
        {
            logicalName = "VirtualDesktop.Streamer.ObfResources.resources";
        }

        // 生成安全磁盘文件名（去除 { } 等特殊字符，避免重名如重复的 ILLink.Substitutions.xml）
        var safeFile = logicalName.Replace("{", "_").Replace("}", "_").Replace("/", "_").Replace("\\", "_");
        if (!usedFileNames.Add(safeFile))
        {
            int idx = 2;
            var ext = Path.GetExtension(safeFile);
            var stem = Path.GetFileNameWithoutExtension(safeFile);
            while (!usedFileNames.Add($"{stem}.{idx}{ext}")) idx++;
            safeFile = $"{stem}.{idx}{ext}";
        }

        var data = er.CreateReader().ToArray();
        File.WriteAllBytes(Path.Combine(outDir, safeFile), data);
        items.Add((safeFile, logicalName, data.Length));
    }

    var json = System.Text.Json.JsonSerializer.Serialize(
        items.Select(x => new { x.fileName, x.logicalName, x.size }),
        new System.Text.Json.JsonSerializerOptions { WriteIndented = true });
    File.WriteAllText(manifestPath, json);
    Console.WriteLine($"[ResourceRecovery] 完成，共提取 {items.Count} 个原始嵌入资源 -> {outDir}");
    return 0;
}
catch (Exception ex)
{
    Console.Error.WriteLine("[ResourceRecovery] 失败: " + ex);
    return 1;
}
