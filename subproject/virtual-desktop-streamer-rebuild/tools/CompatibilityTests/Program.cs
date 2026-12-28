using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using dnlib.DotNet;

// 恢复构建产物兼容性与真实性自测工具：
// 1. 校验产物存在且非原版复制（SHA-256 必须与原版不同）
// 2. 校验程序集名、版本、目标框架、AMD64、入口点
// 3. 校验核心业务类型、关键嵌入资源、输出目录托管依赖闭合性
try
{
    if (args.Length < 2)
    {
        Console.Error.WriteLine("用法: CompatibilityTests <重编译EXE路径> <原版EXE路径> [报告JSON路径]");
        return 2;
    }

    var rebuiltPath = Path.GetFullPath(args[0]);
    var originalPath = Path.GetFullPath(args[1]);
    var reportPath = args.Length >= 3 ? Path.GetFullPath(args[2]) : null;

    var checks = new List<(string name, bool passed, string detail)>();
    void Check(string name, bool cond, string detail)
    {
        checks.Add((name, cond, detail));
        Console.WriteLine($"  [{(cond ? "PASS" : "FAIL")}] {name}: {detail}");
    }

    Check("rebuilt_exists", File.Exists(rebuiltPath), rebuiltPath);
    Check("original_exists", File.Exists(originalPath), originalPath);
    if (!File.Exists(rebuiltPath) || !File.Exists(originalPath))
        return 1;

    var rebuiltBytes = File.ReadAllBytes(rebuiltPath);
    var origBytes = File.ReadAllBytes(originalPath);
    var rebuiltSha = Convert.ToHexString(SHA256.HashData(rebuiltBytes)).ToLowerInvariant();
    var origSha = Convert.ToHexString(SHA256.HashData(origBytes)).ToLowerInvariant();

    Check("not_copied_original", !string.Equals(rebuiltSha, origSha, StringComparison.OrdinalIgnoreCase),
        $"rebuilt={rebuiltSha[..16]}... vs orig={origSha[..16]}...");

    using var mod = ModuleDefMD.Load(rebuiltBytes);
    Check("assembly_name", mod.Assembly?.Name.String == "VirtualDesktop.Streamer", mod.Assembly?.Name.String ?? "<null>");
    Check("assembly_version", mod.Assembly?.Version.ToString() == "1.34.19.0", mod.Assembly?.Version.ToString() ?? "<null>");
    Check("machine_amd64", mod.Machine == dnlib.PE.Machine.AMD64, mod.Machine.ToString());
    Check("entry_point", mod.EntryPoint?.FullName?.Contains("VirtualDesktop.Streamer.App::Main") == true,
        mod.EntryPoint?.FullName ?? "<null>");

    var tfAttr = mod.Assembly?.CustomAttributes.FirstOrDefault(a => a.TypeFullName == "System.Runtime.Versioning.TargetFrameworkAttribute");
    var tfVal = tfAttr?.ConstructorArguments.FirstOrDefault().Value?.ToString() ?? string.Empty;
    Check("target_framework_net471", tfVal.Contains("v4.7.1", StringComparison.OrdinalIgnoreCase), tfVal);

    var infoVerAttr = mod.Assembly?.CustomAttributes.FirstOrDefault(a => a.TypeFullName == "System.Reflection.AssemblyInformationalVersionAttribute");
    var infoVer = infoVerAttr?.ConstructorArguments.FirstOrDefault().Value?.ToString() ?? string.Empty;
    Check("informational_version_1_34_19", infoVer == "1.34.19.0", infoVer);

    // 若输入是已打插件宿主补丁的 EXE，同步校验 3 个插件宿主桥接类型完整恢复
    using var origMod = ModuleDefMD.Load(origBytes);
    bool origHasPluginPatch = origMod.Find("Aasc.Streamer.PluginBootstrapBridgeV2", false) != null;
    if (origHasPluginPatch)
    {
        foreach (var pt in new[] { "Aasc.Streamer.PluginBootstrapBridgeV2", "Aasc.Streamer.NativeMediaBridgeV1", "Aasc.Streamer.PluginEncoderV1", "Aasc.Streamer.RebuildMetadataV1" })
        {
            var found = mod.Find(pt, false) != null;
            Check($"plugin_patch_{pt.Split('.').Last()}", found, found ? "存在" : "缺失");
        }
    }

    // 关键业务类型检查
    string[] requiredTypes =
    [
        "VirtualDesktop.Streamer.App",
        "VirtualDesktop.Streamer.MainWindow",
        "VirtualDesktop.Streamer.ConnectionManager",
        "VirtualDesktop.Streamer.StreamerManager",
        "VirtualDesktop.Streamer.VideoStreamer",
        "VirtualDesktop.Streamer.DesktopStreamer",
        "VirtualDesktop.Streamer.AudioStreaming",
        "VirtualDesktop.Streamer.LoopbackCapture",
        "VirtualDesktop.Streamer.Microphone",
        "VirtualDesktop.Streamer.OculusStreamer",
        "VirtualDesktop.Streamer.GameManager",
        "VirtualDesktop.Streamer.ClipboardManager",
        "VirtualDesktop.Streamer.UpdateHelper",
        "VirtualDesktop.Streamer.AddAccountWindow"
    ];
    foreach (var rt in requiredTypes)
    {
        var found = mod.Find(rt, false) != null;
        Check($"type_{rt.Split('.').Last()}", found, found ? "存在" : "缺失");
    }

    // 校验 <Module>..cctor（ModuleInitializerBootstrap）是否实际写入 PE
    var modCctor = mod.GlobalType?.FindStaticConstructor();
    Check("module_cctor_present", modCctor != null && modCctor.HasBody && modCctor.Body.Instructions.Count > 1,
        modCctor != null ? $"存在 (指令数={modCctor.Body?.Instructions.Count ?? 0})" : "缺失");

    // 关键嵌入资源检查
    var resNames = mod.Resources.Select(r => r.Name.String).ToHashSet(StringComparer.OrdinalIgnoreCase);
    Check("res_g_resources", resNames.Contains("VirtualDesktop.Streamer.g.resources"),
        resNames.Contains("VirtualDesktop.Streamer.g.resources") ? "存在" : "缺失");
    Check("res_mipmap_cso", resNames.Contains("MipmapCS.cso"),
        resNames.Contains("MipmapCS.cso") ? "存在" : "缺失");
    Check("res_tray_icons", resNames.Any(r => r.EndsWith("ObfResources.resources", StringComparison.OrdinalIgnoreCase) || r.EndsWith("Properties.Resources.resources", StringComparison.OrdinalIgnoreCase)),
        string.Join(", ", resNames.Where(r => r.EndsWith(".resources", StringComparison.OrdinalIgnoreCase)).Take(6)));

    // 托管引用闭合性检查（非框架程序集必须在输出目录存在）
    var outDir = Path.GetDirectoryName(rebuiltPath)!;
    var frameworkPrefixes = new[]
    {
        "mscorlib", "System", "WindowsBase", "PresentationCore", "PresentationFramework",
        "netstandard", "Microsoft.VisualBasic", "Microsoft.CSharp", "Accessibility", "WindowsFormsIntegration"
    };
    var missingRefs = new List<string>();
    foreach (var ar in mod.GetAssemblyRefs())
    {
        var n = ar.Name.String;
        bool isFw = frameworkPrefixes.Any(p => n.Equals(p, StringComparison.OrdinalIgnoreCase) || n.StartsWith(p + ".", StringComparison.OrdinalIgnoreCase));
        if (isFw && !File.Exists(Path.Combine(outDir, n + ".dll")))
        {
            // 对 System.* NuGet 扩展包做区分提示
            continue;
        }
        if (!isFw && !File.Exists(Path.Combine(outDir, n + ".dll")))
        {
            missingRefs.Add(ar.FullName);
        }
    }
    Check("managed_refs_present", missingRefs.Count == 0,
        missingRefs.Count == 0 ? $"全部非框架引用均在输出目录就绪 (总引用={mod.GetAssemblyRefs().Count()})" : "缺失: " + string.Join("; ", missingRefs));

    // 确认没有残留未解析的 SmartAssembly 代理委托
    int remainingProxyDelegates = mod.Types.Count(t => string.IsNullOrEmpty(t.Namespace.String) && t.BaseType?.FullName == "System.MulticastDelegate" && t.Name.String.StartsWith("ObfT_"));
    Check("no_sa_proxy_delegates", remainingProxyDelegates == 0, $"残留代理委托={remainingProxyDelegates}");

    var failed = checks.Count(c => !c.passed);
    if (!string.IsNullOrEmpty(reportPath))
    {
        Directory.CreateDirectory(Path.GetDirectoryName(reportPath)!);
        var rep = new
        {
            testedAtUtc = DateTime.UtcNow.ToString("O"),
            rebuiltPath,
            rebuiltSha256 = rebuiltSha,
            rebuiltSize = rebuiltBytes.Length,
            originalSha256 = origSha,
            passedCount = checks.Count - failed,
            failedCount = failed,
            checks = checks.Select(c => new { c.name, c.passed, c.detail }).ToList()
        };
        File.WriteAllText(reportPath, JsonSerializer.Serialize(rep, new JsonSerializerOptions { WriteIndented = true }), new UTF8Encoding(false));
    }

    Console.WriteLine($"[CompatibilityTests] 结果: {checks.Count - failed}/{checks.Count} 通过, {failed} 失败");
    return failed == 0 ? 0 : 1;
}
catch (Exception ex)
{
    Console.Error.WriteLine("[CompatibilityTests] 失败: " + ex);
    return 1;
}
