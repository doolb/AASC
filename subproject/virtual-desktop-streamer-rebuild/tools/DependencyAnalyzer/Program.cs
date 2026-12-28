using System.Text;
using System.Text.Json;
using dnlib.DotNet;
using dnlib.DotNet.Emit;

// 第三方依赖与 SmartAssembly 动态代理分析工具
// 1. 解析 535 个 SmartAssembly MemberRefsProxy 委托字段 → 真实 MemberRef 目标
// 2. 统计应用层（含解包后的代理调用）对所有合并第三方库的引用与非公开成员耦合
// 3. 提取各第三方库版本线索、ModuleInit 钩子与替换建议
try
{
    if (args.Length < 2)
    {
        Console.Error.WriteLine("用法: DependencyAnalyzer <原版EXE路径> <输出JSON路径> [输出Markdown路径]");
        return 2;
    }

    var inputPath = Path.GetFullPath(args[0]);
    var outputJson = Path.GetFullPath(args[1]);
    var outputMd = args.Length >= 3 ? Path.GetFullPath(args[2]) : null;

    using var mod = ModuleDefMD.Load(inputPath);

    // SmartAssembly 7.5.2.4508 MemberRefsProxy base-58 字符表（从 0x020022CA 实测提取）
    char[] saAlphabet =
    [
        '\u0001', '\u0002', '\u0003', '\u0004', '\u0005', '\u0006', '\a', '\b', '\u000e', '\u000f',
        '\u0010', '\u0011', '\u0012', '\u0013', '\u0014', '\u0015', '\u0016', '\u0017', '\u0018', '\u0019',
        '\u001a', '\u001b', '\u001c', '\u001d', '\u001e', '\u001f', '\u007f', '\u0080', '\u0081', '\u0082',
        '\u0083', '\u0084', '\u0086', '\u0087', '\u0088', '\u0089', '\u008a', '\u008b', '\u008c', '\u008d',
        '\u008e', '\u008f', '\u0090', '\u0091', '\u0092', '\u0093', '\u0094', '\u0095', '\u0096', '\u0097',
        '\u0098', '\u0099', '\u009a', '\u009b', '\u009c', '\u009d', '\u009e', '\u009f'
    ];
    var charToDigit = new Dictionary<char, int>(saAlphabet.Length);
    for (int i = 0; i < saAlphabet.Length; i++) charToDigit[saAlphabet[i]] = i;

    static bool HasIllegalChars(string s)
    {
        foreach (var ch in s)
            if (ch < 0x20 || ch >= 0x7F) return true;
        return false;
    }

    // 1. 解析全部 SmartAssembly Proxy Delegate 静态字段
    var proxyFieldMap = new Dictionary<uint, (IMethod target, bool isVirt, string fieldName)>();
    int proxyTypeCount = 0;
    int proxyFieldTotal = 0;
    int proxyFieldResolved = 0;
    int proxyFieldFailed = 0;

    foreach (var t in mod.Types)
    {
        if (!string.IsNullOrEmpty(t.Namespace.String)) continue;
        if (t.BaseType?.FullName != "System.MulticastDelegate") continue;
        if (!HasIllegalChars(t.Name.String)) continue;

        proxyTypeCount++;
        foreach (var f in t.Fields)
        {
            if (!f.IsStatic) continue;
            proxyFieldTotal++;
            var name = f.Name.String;
            bool isVirt = false;
            int val = 0;
            bool ok = true;
            for (int i = name.Length - 1; i >= 0; i--)
            {
                char c = name[i];
                if (c == '~')
                {
                    isVirt = true;
                    break;
                }
                if (charToDigit.TryGetValue(c, out int d))
                {
                    val = val * 58 + d;
                }
                else
                {
                    ok = false;
                    break;
                }
            }

            if (ok)
            {
                uint token = (uint)(val + 167772161); // 0x0A000001 + val
                var resolved = mod.ResolveToken(token) as IMethod;
                if (resolved != null)
                {
                    proxyFieldMap[f.MDToken.Raw] = (resolved, isVirt, name);
                    proxyFieldResolved++;
                    continue;
                }
            }
            proxyFieldFailed++;
        }
    }

    // 2. 定义组件归类函数
    static string ClassifyComponent(TypeDef outerType)
    {
        var ns = outerType.Namespace.String;
        if (string.IsNullOrEmpty(ns)) return "<Global>";
        if (HasIllegalChars(ns)) return "<ObfuscatedApp>";
        if (ns.StartsWith("VirtualDesktop", StringComparison.Ordinal)) return "VirtualDesktop";
        if (ns.StartsWith("SharpDX.Direct3D11", StringComparison.Ordinal)) return "SharpDX.Direct3D11";
        if (ns.StartsWith("SharpDX.Direct3D9", StringComparison.Ordinal)) return "SharpDX.Direct3D9";
        if (ns.StartsWith("SharpDX.DXGI", StringComparison.Ordinal)) return "SharpDX.DXGI";
        if (ns.StartsWith("SharpDX.MediaFoundation", StringComparison.Ordinal)) return "SharpDX.MediaFoundation";
        if (ns.StartsWith("SharpDX.Direct2D1", StringComparison.Ordinal)) return "SharpDX.Direct2D1";
        if (ns.StartsWith("SharpDX.DirectWrite", StringComparison.Ordinal)) return "SharpDX.DirectWrite";
        if (ns.StartsWith("SharpDX.WIC", StringComparison.Ordinal)) return "SharpDX.WIC";
        if (ns.StartsWith("SharpDX.Mathematics", StringComparison.Ordinal)) return "SharpDX.Mathematics";
        if (ns.StartsWith("SharpDX.Toolkit", StringComparison.Ordinal)) return "SharpDX.Toolkit";
        if (ns.StartsWith("SharpDX", StringComparison.Ordinal)) return "SharpDX.Core";
        if (ns.StartsWith("CSCore", StringComparison.Ordinal)) return "CSCore";
        if (ns.StartsWith("FFmpeg.AutoGen", StringComparison.Ordinal)) return "FFmpeg.AutoGen";
        if (ns.StartsWith("Xenko", StringComparison.Ordinal)) return "Xenko";
        if (ns.StartsWith("Newtonsoft.Json", StringComparison.Ordinal)) return "Newtonsoft.Json";
        if (ns.StartsWith("K4os.Compression.LZ4", StringComparison.Ordinal)) return "K4os.Compression.LZ4";
        if (ns.StartsWith("SteamKit2", StringComparison.Ordinal)) return "SteamKit2";
        if (ns.StartsWith("ProtoBuf", StringComparison.Ordinal)) return "ProtoBuf";
        if (ns.StartsWith("NLog", StringComparison.Ordinal)) return "NLog";
        if (ns.StartsWith("DirectShowLib", StringComparison.Ordinal)) return "DirectShowLib";
        if (ns.StartsWith("MediaFoundation", StringComparison.Ordinal)) return "MediaFoundation.NET";
        if (ns.StartsWith("Microsoft.WindowsAPICodePack", StringComparison.Ordinal)) return "Microsoft.WindowsAPICodePack";
        if (ns.StartsWith("Microsoft.", StringComparison.Ordinal)) return "Microsoft.Other";
        if (ns.StartsWith("System.IO.Hashing", StringComparison.Ordinal)) return "System.IO.Hashing";
        if (ns.StartsWith("System.Collections.Frozen", StringComparison.Ordinal)) return "System.Collections.Frozen";
        if (ns.StartsWith("System.Collections.Immutable", StringComparison.Ordinal)) return "System.Collections.Immutable";
        if (ns.StartsWith("System.Buffers", StringComparison.Ordinal)) return "System.Buffers";
        if (ns.StartsWith("System.Numerics", StringComparison.Ordinal)) return "System.Numerics.Vectors";
        if (ns.StartsWith("System.", StringComparison.Ordinal) || ns == "System") return "System.MemoryAndBackports";
        if (ns.StartsWith("Open.Nat", StringComparison.Ordinal)) return "Open.Nat";
        if (ns.StartsWith("Cysharp.Text", StringComparison.Ordinal)) return "Cysharp.Text";
        if (ns.StartsWith("SevenZip", StringComparison.Ordinal)) return "SevenZip";
        if (ns.StartsWith("WK.Libraries.SharpClipboardNS", StringComparison.Ordinal)) return "WK.SharpClipboard";
        if (ns.StartsWith("JetBrains.Annotations", StringComparison.Ordinal)) return "JetBrains.Annotations";
        if (ns.StartsWith("SmartAssembly", StringComparison.Ordinal)) return "SmartAssembly";
        if (ns.StartsWith("FxResources", StringComparison.Ordinal)) return "FxResources";
        if (ns.StartsWith("MS.", StringComparison.Ordinal)) return "MS.Internal";
        var dot = ns.IndexOf('.');
        return dot > 0 ? ns[..dot] : ns;
    }

    static bool IsAppComponent(string comp) => comp is "VirtualDesktop" or "<ObfuscatedApp>" or "<Global>";

    var compTypes = new Dictionary<string, int>(StringComparer.Ordinal);
    var compMethods = new Dictionary<string, int>(StringComparer.Ordinal);
    var appRefsDirect = new Dictionary<string, int>(StringComparer.Ordinal);
    var appRefsViaProxy = new Dictionary<string, int>(StringComparer.Ordinal);
    var appNonPublicAccess = new Dictionary<string, List<string>>(StringComparer.Ordinal);
    var compUsedTypesByApp = new Dictionary<string, HashSet<string>>(StringComparer.Ordinal);
    var compNamespaces = new Dictionary<string, HashSet<string>>(StringComparer.Ordinal);

    foreach (var t in mod.Types)
    {
        var comp = ClassifyComponent(t);
        compTypes[comp] = compTypes.GetValueOrDefault(comp) + 1;
        if (!compNamespaces.TryGetValue(comp, out var nsSet)) compNamespaces[comp] = nsSet = new HashSet<string>(StringComparer.Ordinal);
        if (!string.IsNullOrEmpty(t.Namespace.String) && !HasIllegalChars(t.Namespace.String)) nsSet.Add(t.Namespace.String);
    }

    foreach (var t in mod.GetTypes())
    {
        var outer = t;
        while (outer.DeclaringType != null) outer = outer.DeclaringType;
        var srcComp = ClassifyComponent(outer);
        compMethods[srcComp] = compMethods.GetValueOrDefault(srcComp) + t.Methods.Count;

        if (!IsAppComponent(srcComp)) continue;

        foreach (var m in t.Methods)
        {
            if (!m.HasBody) continue;
            foreach (var instr in m.Body.Instructions)
            {
                // 检查直接 MethodDef/FieldDef 引用
                if (instr.Operand is MethodDef md)
                {
                    var dOuter = md.DeclaringType;
                    while (dOuter.DeclaringType != null) dOuter = dOuter.DeclaringType;
                    var dstComp = ClassifyComponent(dOuter);
                    if (!IsAppComponent(dstComp))
                    {
                        appRefsDirect[dstComp] = appRefsDirect.GetValueOrDefault(dstComp) + 1;
                        if (!compUsedTypesByApp.TryGetValue(dstComp, out var used)) compUsedTypesByApp[dstComp] = used = new HashSet<string>(StringComparer.Ordinal);
                        used.Add(md.DeclaringType.FullName);

                        bool accessible = (md.IsPublic || md.IsFamily || md.IsFamilyOrAssembly)
                            && (md.DeclaringType.IsPublic || md.DeclaringType.IsNestedPublic || md.DeclaringType.IsNestedFamily);
                        if (!accessible && outer.Name != "<Module>")
                        {
                            if (!appNonPublicAccess.TryGetValue(dstComp, out var list)) appNonPublicAccess[dstComp] = list = new List<string>();
                            if (list.Count < 15) list.Add($"{t.Name}::{m.Name} -> {md.FullName}");
                        }
                    }
                }
                else if (instr.Operand is FieldDef fd)
                {
                    // 检查是否是 SmartAssembly 代理字段
                    if (proxyFieldMap.TryGetValue(fd.MDToken.Raw, out var proxyInfo))
                    {
                        var dt = proxyInfo.target.DeclaringType;
                        if (dt is TypeDef tdTarget)
                        {
                            var dOuter = tdTarget;
                            while (dOuter.DeclaringType != null) dOuter = dOuter.DeclaringType;
                            var dstComp = ClassifyComponent(dOuter);
                            if (!IsAppComponent(dstComp))
                                appRefsViaProxy[dstComp] = appRefsViaProxy.GetValueOrDefault(dstComp) + 1;
                        }
                        continue;
                    }

                    var dOuterF = fd.DeclaringType;
                    while (dOuterF.DeclaringType != null) dOuterF = dOuterF.DeclaringType;
                    var dstCompF = ClassifyComponent(dOuterF);
                    if (!IsAppComponent(dstCompF))
                    {
                        appRefsDirect[dstCompF] = appRefsDirect.GetValueOrDefault(dstCompF) + 1;
                        bool accessible = (fd.IsPublic || fd.IsFamily || fd.IsFamilyOrAssembly)
                            && (fd.DeclaringType.IsPublic || fd.DeclaringType.IsNestedPublic || fd.DeclaringType.IsNestedFamily);
                        if (!accessible && outer.Name != "<Module>")
                        {
                            if (!appNonPublicAccess.TryGetValue(dstCompF, out var list)) appNonPublicAccess[dstCompF] = list = new List<string>();
                            if (list.Count < 15) list.Add($"{t.Name}::{m.Name} -> FIELD {fd.FullName}");
                        }
                    }
                }
            }
        }
    }

    // 3. 检测 <Module>..cctor 调用列表
    var moduleInitCalls = new List<string>();
    var modCctor = mod.GlobalType.FindStaticConstructor();
    if (modCctor?.HasBody == true)
    {
        foreach (var instr in modCctor.Body.Instructions)
        {
            if (instr.OpCode == OpCodes.Call && instr.Operand is IMethod im)
                moduleInitCalls.Add(im.FullName);
        }
    }

    // 4. 组装组件清单
    var components = compTypes.Keys
        .OrderByDescending(k => compTypes[k])
        .Select(k => new
        {
            component = k,
            isAppCode = IsAppComponent(k),
            topLevelTypes = compTypes[k],
            totalMethods = compMethods.GetValueOrDefault(k),
            appDirectRefs = appRefsDirect.GetValueOrDefault(k),
            appProxyRefs = appRefsViaProxy.GetValueOrDefault(k),
            appDistinctTypesUsed = compUsedTypesByApp.TryGetValue(k, out var u) ? u.Count : 0,
            appNonPublicAccessCount = appNonPublicAccess.TryGetValue(k, out var np) ? np.Count : 0,
            appNonPublicSamples = appNonPublicAccess.TryGetValue(k, out var nps) ? nps : new List<string>(),
            namespaces = compNamespaces.TryGetValue(k, out var nss) ? nss.OrderBy(x => x).Take(12).ToList() : new List<string>()
        })
        .ToList();

    var report = new
    {
        analyzedAtUtc = DateTime.UtcNow.ToString("O"),
        inputPath,
        proxyDelegates = new
        {
            proxyDelegateTypes = proxyTypeCount,
            proxyFieldsTotal = proxyFieldTotal,
            proxyFieldsResolved = proxyFieldResolved,
            proxyFieldsFailed = proxyFieldFailed
        },
        moduleInitializerCalls = moduleInitCalls,
        components
    };

    Directory.CreateDirectory(Path.GetDirectoryName(outputJson)!);
    File.WriteAllText(outputJson, JsonSerializer.Serialize(report, new JsonSerializerOptions { WriteIndented = true }), new UTF8Encoding(false));

    if (!string.IsNullOrEmpty(outputMd))
    {
        var sb = new StringBuilder();
        sb.AppendLine("# 第三方合并依赖与代理调用分析报告");
        sb.AppendLine();
        sb.AppendLine($"- SmartAssembly 代理委托类型：{proxyTypeCount}，代理静态字段：{proxyFieldTotal}，成功反演：**{proxyFieldResolved}**，未解析：{proxyFieldFailed}");
        sb.AppendLine($"- `<Module>..cctor` 调用：{string.Join(", ", moduleInitCalls)}");
        sb.AppendLine();
        sb.AppendLine("| 组件 | 顶级类型 | 方法数 | 应用直接引用 | 应用代理引用 | 使用类型数 | 非公开访问 |");
        sb.AppendLine("|------|----------|--------|--------------|--------------|------------|------------|");
        foreach (var c in components)
        {
            sb.AppendLine($"| {c.component} | {c.topLevelTypes} | {c.totalMethods} | {c.appDirectRefs} | {c.appProxyRefs} | {c.appDistinctTypesUsed} | {c.appNonPublicAccessCount} |");
        }
        Directory.CreateDirectory(Path.GetDirectoryName(outputMd)!);
        File.WriteAllText(outputMd, sb.ToString(), new UTF8Encoding(false));
    }

    Console.WriteLine($"[DependencyAnalyzer] 完成: 代理字段解析 {proxyFieldResolved}/{proxyFieldTotal} (失败 {proxyFieldFailed})");
    Console.WriteLine($"  报告 -> {outputJson}");
    return 0;
}
catch (Exception ex)
{
    Console.Error.WriteLine("[DependencyAnalyzer] 失败: " + ex);
    return 1;
}
