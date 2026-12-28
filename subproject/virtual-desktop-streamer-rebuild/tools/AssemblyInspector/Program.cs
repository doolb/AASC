using System.Collections;
using System.Resources;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using dnlib.DotNet;

// 原版程序集只读审计工具：核验哈希、框架、入口点、引用、资源、SmartAssembly 特征及可选对照差异
try
{
    if (args.Length < 2)
    {
        Console.Error.WriteLine("用法: AssemblyInspector <原版EXE路径> <输出JSON路径> [对照EXE路径]");
        return 2;
    }

    var inputPath = Path.GetFullPath(args[0]);
    var outputPath = Path.GetFullPath(args[1]);
    var comparePath = args.Length >= 3 ? Path.GetFullPath(args[2]) : null;

    if (!File.Exists(inputPath))
        throw new FileNotFoundException("找不到输入 EXE", inputPath);

    var inputBytes = File.ReadAllBytes(inputPath);
    var inputSha256 = Convert.ToHexString(SHA256.HashData(inputBytes)).ToLowerInvariant();

    using var mod = ModuleDefMD.Load(inputBytes);

    // 统计 SmartAssembly SmartExceptionsCore 注入方法数（命名空间 \u009C\u0002）
    var smartExcNs = "\u009C\u0002";
    int totalTypes = 0;
    int topTypes = mod.Types.Count;
    int obfTopTypes = 0;
    int globalDelegates = 0;
    int methodsWithBody = 0;
    int smartExcMethods = 0;
    var rootNsCounts = new Dictionary<string, int>(StringComparer.Ordinal);
    var smartExcByRoot = new Dictionary<string, int>(StringComparer.Ordinal);

    static bool HasIllegalChars(string s)
    {
        foreach (var ch in s)
        {
            if (ch < 0x20 || ch >= 0x7F) return true;
        }
        return false;
    }

    static string GetRootGroup(string ns)
    {
        if (string.IsNullOrEmpty(ns)) return "<Global>";
        if (HasIllegalChars(ns)) return "<ObfuscatedNS>";
        var dot = ns.IndexOf('.');
        return dot > 0 ? ns[..dot] : ns;
    }

    foreach (var t in mod.Types)
    {
        var ns = t.Namespace.String;
        var name = t.Name.String;
        if (HasIllegalChars(ns) || HasIllegalChars(name)) obfTopTypes++;
        if (string.IsNullOrEmpty(ns) && t.BaseType?.FullName == "System.MulticastDelegate" && HasIllegalChars(name))
            globalDelegates++;

        var root = GetRootGroup(ns);
        rootNsCounts[root] = rootNsCounts.GetValueOrDefault(root) + 1;
    }

    foreach (var t in mod.GetTypes())
    {
        totalTypes++;
        var outer = t;
        while (outer.DeclaringType != null) outer = outer.DeclaringType;
        var root = GetRootGroup(outer.Namespace.String);

        foreach (var m in t.Methods)
        {
            if (!m.HasBody) continue;
            methodsWithBody++;
            foreach (var instr in m.Body.Instructions)
            {
                if (instr.Operand is IMethod im && im.DeclaringType?.Namespace == smartExcNs)
                {
                    smartExcMethods++;
                    smartExcByRoot[root] = smartExcByRoot.GetValueOrDefault(root) + 1;
                    break;
                }
            }
        }
    }

    // 收集嵌入资源及其内部条目
    var resources = new List<object>();
    foreach (var r in mod.Resources)
    {
        if (r is EmbeddedResource er)
        {
            var data = er.CreateReader().ToArray();
            var rHash = Convert.ToHexString(SHA256.HashData(data)).ToLowerInvariant();
            List<string>? entries = null;
            if (data.Length >= 4 && data[0] == 0xCE && data[1] == 0xCA && data[2] == 0xEF && data[3] == 0xBE)
            {
                try
                {
                    entries = new List<string>();
                    using var ms = new MemoryStream(data);
                    using var rr = new ResourceReader(ms);
                    var en = rr.GetEnumerator();
                    while (en.MoveNext())
                    {
                        entries.Add(en.Key?.ToString() ?? string.Empty);
                    }
                    entries.Sort(StringComparer.Ordinal);
                }
                catch
                {
                    entries = null;
                }
            }
            resources.Add(new
            {
                name = er.Name.String,
                nameHex = Convert.ToHexString(Encoding.UTF8.GetBytes(er.Name.String)),
                hasIllegalName = HasIllegalChars(er.Name.String),
                size = data.Length,
                sha256 = rHash,
                entryCount = entries?.Count,
                entries
            });
        }
    }

    // 可选对比另一份 EXE（例如 本地 副本 vs 官方原版）
    object? comparison = null;
    if (!string.IsNullOrEmpty(comparePath) && File.Exists(comparePath))
    {
        var cmpBytes = File.ReadAllBytes(comparePath);
        var cmpSha = Convert.ToHexString(SHA256.HashData(cmpBytes)).ToLowerInvariant();
        int diffCount = 0;
        int firstDiff = -1;
        int lastDiff = -1;
        var minLen = Math.Min(inputBytes.Length, cmpBytes.Length);
        for (int i = 0; i < minLen; i++)
        {
            if (inputBytes[i] != cmpBytes[i])
            {
                diffCount++;
                if (firstDiff < 0) firstDiff = i;
                lastDiff = i;
            }
        }
        diffCount += Math.Abs(inputBytes.Length - cmpBytes.Length);

        using var cmpMod = ModuleDefMD.Load(cmpBytes);
        var changedMethods = new List<string>();
        var inputMap = mod.GetTypes().SelectMany(t => t.Methods).ToDictionary(m => m.MDToken.Raw);
        foreach (var cm in cmpMod.GetTypes().SelectMany(t => t.Methods))
        {
            if (!inputMap.TryGetValue(cm.MDToken.Raw, out var im)) continue;
            if (!im.HasBody && !cm.HasBody) continue;
            if (im.HasBody != cm.HasBody)
            {
                changedMethods.Add($"0x{cm.MDToken.Raw:X8} {cm.FullName} (HasBody changed)");
                continue;
            }
            var a = im.Body.Instructions;
            var b = cm.Body.Instructions;
            bool same = a.Count == b.Count;
            if (same)
            {
                for (int i = 0; i < a.Count; i++)
                {
                    if (a[i].OpCode != b[i].OpCode || (a[i].Operand?.ToString() != b[i].Operand?.ToString()))
                    {
                        same = false;
                        break;
                    }
                }
            }
            if (!same)
            {
                changedMethods.Add($"0x{cm.MDToken.Raw:X8} {cm.DeclaringType.FullName}::{cm.Name} (IL {a.Count} -> {b.Count})");
            }
        }

        comparison = new
        {
            comparePath,
            compareSize = cmpBytes.Length,
            compareSha256 = cmpSha,
            diffByteCount = diffCount,
            firstDiffOffset = firstDiff >= 0 ? $"0x{firstDiff:X}" : null,
            lastDiffOffset = lastDiff >= 0 ? $"0x{lastDiff:X}" : null,
            changedMethodCount = changedMethods.Count,
            changedMethods = changedMethods.Take(100).ToList()
        };
    }

    var report = new
    {
        inspectedAtUtc = DateTime.UtcNow.ToString("O"),
        inputPath,
        fileSize = inputBytes.Length,
        sha256 = inputSha256,
        assemblyFullName = mod.Assembly.FullName,
        version = mod.Assembly.Version.ToString(),
        runtimeVersion = mod.RuntimeVersion,
        machine = mod.Machine.ToString(),
        cor20Flags = mod.Cor20HeaderFlags.ToString(),
        entryPoint = mod.EntryPoint?.FullName,
        customAttributes = mod.Assembly.CustomAttributes.Select(ca => new
        {
            type = ca.TypeFullName,
            args = ca.ConstructorArguments.Select(a => a.Value?.ToString()).ToList()
        }).ToList(),
        assemblyReferences = mod.GetAssemblyRefs().Select(ar => ar.FullName).ToList(),
        moduleReferences = mod.GetModuleRefs().Select(mr => mr.Name.String).Distinct(StringComparer.OrdinalIgnoreCase).OrderBy(s => s, StringComparer.OrdinalIgnoreCase).ToList(),
        summary = new
        {
            topLevelTypes = topTypes,
            allTypesIncludingNested = totalTypes,
            obfuscatedTopLevelTypes = obfTopTypes,
            globalProxyDelegates = globalDelegates,
            methodsWithBody,
            smartExceptionsInjectedMethods = smartExcMethods,
            embeddedResourceCount = resources.Count
        },
        rootNamespaceGroups = rootNsCounts.OrderByDescending(kv => kv.Value).ToDictionary(kv => kv.Key, kv => kv.Value),
        smartExceptionsByGroup = smartExcByRoot.OrderByDescending(kv => kv.Value).ToDictionary(kv => kv.Key, kv => kv.Value),
        resources,
        comparison
    };

    Directory.CreateDirectory(Path.GetDirectoryName(outputPath)!);
    var json = JsonSerializer.Serialize(report, new JsonSerializerOptions { WriteIndented = true });
    File.WriteAllText(outputPath, json, new UTF8Encoding(false));

    Console.WriteLine($"[AssemblyInspector] 完成: {mod.Assembly.FullName} | SHA256={inputSha256}");
    Console.WriteLine($"  顶级类型={topTypes} (含嵌套={totalTypes}), 混淆顶级={obfTopTypes}, Global代理委托={globalDelegates}");
    Console.WriteLine($"  方法体={methodsWithBody}, SmartExceptions注入={smartExcMethods}, 资源={resources.Count}");
    if (comparison != null)
        Console.WriteLine($"  已生成对照差异报告 -> {outputPath}");
    return 0;
}
catch (Exception ex)
{
    Console.Error.WriteLine("[AssemblyInspector] 失败: " + ex);
    return 1;
}
