using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

// 确定性源码恢复工具：批量修复反编译产生的 C# 语法/声明/显式接口/属性元数据缺陷
// 严格对照原始 IL 语义，禁止删除核心业务、空方法替代或跳过认证/许可检查
try
{
    if (args.Length < 1)
    {
        Console.Error.WriteLine("用法: SourceRecovery <源码根目录> [报告JSON路径]");
        return 2;
    }

    var rootDir = Path.GetFullPath(args[0]);
    var reportPath = args.Length >= 2 ? Path.GetFullPath(args[1]) : null;
    if (!Directory.Exists(rootDir))
        throw new DirectoryNotFoundException("找不到源码目录: " + rootDir);

    var ruleHits = new Dictionary<string, int>(StringComparer.Ordinal);
    int filesScanned = 0;
    int filesModified = 0;

    void Hit(string rule, int count = 1)
    {
        if (count <= 0) return;
        ruleHits[rule] = ruleHits.GetValueOrDefault(rule) + count;
    }

    // 解码 ILSpy 对显式接口名中标点符号的 _XXXX 转义（如 System_002ECollections_002EIEnumerator_002ECurrent -> global::System.Collections.IEnumerator.Current）
    static string DecodeEncodedInterfaceMember(string encoded)
    {
        var s = encoded
            .Replace("_002E", ".")
            .Replace("_003C", "<")
            .Replace("_003E", ">")
            .Replace("_002C", ", ")
            .Replace("_005B", "[")
            .Replace("_005D", "]")
            .Replace("_002F", ".")
            .Replace("_002B", ".");
        // 清理泛型 arity 后缀 `1 / _00601
        s = Regex.Replace(s, @"_0060\d+", "");
        s = Regex.Replace(s, @"`\d+", "");
        // 为顶级常见命名空间加 global:: 避免同命名空间遮蔽
        if (s.StartsWith("System.", StringComparison.Ordinal)
            || s.StartsWith("SharpDX.", StringComparison.Ordinal)
            || s.StartsWith("Xenko.", StringComparison.Ordinal)
            || s.StartsWith("VirtualDesktop.", StringComparison.Ordinal)
            || s.StartsWith("Microsoft.", StringComparison.Ordinal))
        {
            s = "global::" + s;
        }
        // 泛型参数中嵌套的 System. / Xenko. / VirtualDesktop. / SharpDX. 也加 global::
        s = Regex.Replace(s, @"(?<=[<,\s])(System|SharpDX|Xenko|VirtualDesktop|Microsoft)\.", "global::$1.");
        return s;
    }

    // 规则 1：修复值类型 ref 强转成员访问 ((Type)(ref expr)).Member
    var rxValueTypeRefCast = new Regex(@"\(\(([A-Za-z_][A-Za-z0-9_.<>]*)\)\(ref\s+([^()]+)\)\)\.", RegexOptions.Compiled);
    // 规则 2：修复空条件扩展方法语法 bug
    var rxNullCondExtCall = new Regex(@"([A-Za-z_][A-Za-z0-9_.]*<[A-Za-z0-9_.,\s]+>)\(([A-Za-z_][A-Za-z0-9_.]*)\?\);", RegexOptions.Compiled);
    // 规则 6：修复被 ILSpy 转义为 private <Type> <Iface_002EMember> 的显式接口属性/事件
    // 匹配行首缩进 + private + 返回类型 + 含 _002E 的成员名（后面是 => 或 { 或换行 {）
    var rxExplicitEncodedProp = new Regex(
        @"^(\s*)private\s+(?:unsafe\s+)?([^\r\n;={}]+?)\s+([A-Za-z_][A-Za-z0-9_]*_002E[A-Za-z0-9_]+)(\s*(?:=>|\r?\n\s*\{|\{))",
        RegexOptions.Multiline | RegexOptions.Compiled);
    // 规则 7：修复带 [IndexerName("Iface.Item")] 的显式接口索引器
    var rxExplicitIndexer = new Regex(
        @"^(\s*)\[IndexerName\(""([^""]+)\.Item""\)\]\s*\r?\n\s*private\s+([^\r\n;={}]+?)\s+this\[",
        RegexOptions.Multiline | RegexOptions.Compiled);
    // 规则 8：修复合并程序集产生的 [NullableContextAttributeN] / [NullableAttributeN]
    var rxMergedNullableAttr = new Regex(@"^\s*\[Nullable(?:Context)?Attribute\d+\([^\]]*\)\]\s*\r?\n", RegexOptions.Multiline | RegexOptions.Compiled);

    var csFiles = Directory.EnumerateFiles(rootDir, "*.cs", SearchOption.AllDirectories)
        .Where(f => !f.Contains($"{Path.DirectorySeparatorChar}bin{Path.DirectorySeparatorChar}")
                 && !f.Contains($"{Path.DirectorySeparatorChar}obj{Path.DirectorySeparatorChar}")
                 && !f.Contains($"{Path.DirectorySeparatorChar}_"))
        .ToList();

    foreach (var file in csFiles)
    {
        filesScanned++;
        var fileName = Path.GetFileName(file);
        var relPath = Path.GetRelativePath(rootDir, file).Replace('\\', '/');
        var orig = File.ReadAllText(file, Encoding.UTF8);
        var cur = orig;

        // 规则 1
        int c1 = 0;
        cur = rxValueTypeRefCast.Replace(cur, m => { c1++; return $"({m.Groups[2].Value.Trim()})."; });
        Hit("value_type_ref_cast_member_access", c1);

        // 规则 2
        int c2 = 0;
        cur = rxNullCondExtCall.Replace(cur, m => { c2++; return $"if ({m.Groups[2].Value} != null) {{ {m.Groups[1].Value}({m.Groups[2].Value}); }}"; });
        Hit("null_conditional_ext_call", c2);

        // 规则 3：清理 AssemblyInfo.cs 中编译器保留特性，并恢复原版 AssemblyInformationalVersion("1.34.19.0")
        if (fileName.Equals("AssemblyInfo.cs", StringComparison.OrdinalIgnoreCase))
        {
            var before = cur;
            cur = Regex.Replace(cur, @"^\s*\[module:\s*RefSafetyRules\([^\)]*\)\]\s*\r?\n", "", RegexOptions.Multiline);
            cur = Regex.Replace(cur, @"^\s*\[module:\s*NullablePublicOnly\([^\)]*\)\]\s*\r?\n", "", RegexOptions.Multiline);
            cur = Regex.Replace(cur, @"^\s*\[assembly:\s*System\.Runtime\.CompilerServices\.NullablePublicOnly[^\]]*\]\s*\r?\n", "", RegexOptions.Multiline);
            cur = Regex.Replace(cur, @"\[assembly:\s*AssemblyInformationalVersion\(""[^""]*""\)\]", @"[assembly: AssemblyInformationalVersion(""1.34.19.0"")]");
            if (!string.Equals(cur, before, StringComparison.Ordinal)) Hit("strip_compiler_reserved_attrs");
        }

        // 规则 4：修复 [In][IsReadOnlyAttributeNN] ref T -> in T
        var beforeR4 = cur;
        cur = Regex.Replace(cur, @"\[In\]\s*\[IsReadOnlyAttribute\d+\]\s*ref\s+", "in ");
        if (!string.Equals(cur, beforeR4, StringComparison.Ordinal)) Hit("isreadonly_attr_to_in_param");

        // 规则 5：修复 [ClassInterface(0)] 二义性
        if (cur.Contains("[ClassInterface(0)]"))
        {
            cur = cur.Replace("[ClassInterface(0)]", "[ClassInterface(ClassInterfaceType.None)]");
            Hit("class_interface_attr_disambiguate");
        }

        // 规则 6：还原显式接口属性（System_002E... -> global::System....）
        int c6 = 0;
        cur = rxExplicitEncodedProp.Replace(cur, m =>
        {
            var indent = m.Groups[1].Value;
            var retType = m.Groups[2].Value.Trim();
            var encodedName = m.Groups[3].Value;
            var tail = m.Groups[4].Value;
            // 排除字段（仅匹配属性声明 => 或 {）
            var decoded = DecodeEncodedInterfaceMember(encodedName);
            c6++;
            return $"{indent}{retType} {decoded}{tail}";
        });
        Hit("explicit_interface_prop_decode", c6);

        // 规则 7：还原带 [IndexerName("...Item")] 的显式接口索引器
        int c7 = 0;
        cur = rxExplicitIndexer.Replace(cur, m =>
        {
            var indent = m.Groups[1].Value;
            var iface = m.Groups[2].Value.Trim();
            var retType = m.Groups[3].Value.Trim();
            if (iface.StartsWith("System.", StringComparison.Ordinal) || iface.StartsWith("Xenko.", StringComparison.Ordinal) || iface.StartsWith("SharpDX.", StringComparison.Ordinal))
                iface = "global::" + iface;
            c7++;
            return $"{indent}{retType} {iface}.this[";
        });
        Hit("explicit_interface_indexer_decode", c7);

        // 规则 8：清理重复合并的 [NullableContextAttributeN] / [NullableAttributeN]
        if (fileName == "LibraryImportAttribute.cs")
        {
            var b8 = cur;
            cur = rxMergedNullableAttr.Replace(cur, "");
            if (!string.Equals(cur, b8, StringComparison.Ordinal)) Hit("strip_merged_nullable_attr");
        }

        // 规则 9：修复 ref struct 丢失 ref 修饰符（因合并程序集 IsByRefLikeAttribute 被重命名）
        if (relPath == "System/Text/ValueStringBuilder.cs")
        {
            var b9 = cur;
            cur = cur.Replace("internal struct ValueStringBuilder", "internal ref struct ValueStringBuilder");
            cur = cur.Replace("public struct ValueStringBuilder", "public ref struct ValueStringBuilder");
            if (!string.Equals(cur, b9, StringComparison.Ordinal)) Hit("restore_ref_struct");
        }
        else if (relPath == "System/Number1.cs")
        {
            var b9 = cur;
            cur = cur.Replace("internal struct NumberBuffer", "internal ref struct NumberBuffer");
            cur = cur.Replace("public struct NumberBuffer", "public ref struct NumberBuffer");
            if (!string.Equals(cur, b9, StringComparison.Ordinal)) Hit("restore_ref_struct");
        }

        // 规则 10：WindowsAPICodePack 基接口可见性对齐（CS0061）
        if (fileName is "IFolderView.cs" or "IModalWindow.cs" or "IPersistStream.cs" or "IConditionFactory.cs"
            && relPath.StartsWith("Microsoft/WindowsAPICodePack/", StringComparison.Ordinal))
        {
            var b10 = cur;
            cur = Regex.Replace(cur, @"\binternal\s+interface\b", "public interface");
            if (!string.Equals(cur, b10, StringComparison.Ordinal)) Hit("interface_base_accessibility");
        }

        // 规则 11：同步 ObfT_3E12 抽象属性名 SampleTexture / RenderTargetView（兼容纯原版 ObfM_21533/21534 与补丁版 Forward06021533/21534）
        if (relPath.EndsWith("/ObfT_3E12.cs", StringComparison.Ordinal))
        {
            var b11 = cur;
            cur = Regex.Replace(cur, @"\[SpecialName\]\s*\r?\n\s*public abstract SharpDX\.Direct3D11\.Texture2D (?:ObfM_21533|Forward06021533)\(\);", "public abstract SharpDX.Direct3D11.Texture2D SampleTexture { get; }");
            cur = Regex.Replace(cur, @"\[SpecialName\]\s*\r?\n\s*public abstract RenderTargetView (?:ObfM_21534|Forward06021534)\(\);", "public abstract RenderTargetView RenderTargetView { get; }");
            if (!string.Equals(cur, b11, StringComparison.Ordinal)) Hit("restore_encoder_abstract_props");
        }
        if (cur.Contains("ObfM_21533()") || cur.Contains("ObfM_21534()") || cur.Contains("Forward06021533()") || cur.Contains("Forward06021534()"))
        {
            var b11c = cur;
            // 先处理 override 方法定义 -> override 属性定义
            cur = Regex.Replace(cur,
                @"\[SpecialName\]\s*\r?\n(\s*)public override ([^\r\n]+?) (?:ObfM_21533|Forward06021533)\(\)\s*\r?\n\s*\{\s*\r?\n\s*return ([^;]+);\s*\r?\n\s*\}",
                "$1public override $2 SampleTexture => $3;");
            cur = Regex.Replace(cur,
                @"\[SpecialName\]\s*\r?\n(\s*)public override ([^\r\n]+?) (?:ObfM_21534|Forward06021534)\(\)\s*\r?\n\s*\{\s*\r?\n\s*return ([^;]+);\s*\r?\n\s*\}",
                "$1public override $2 RenderTargetView => $3;");
            // PluginEncoderV1 的 public new Forward06021533 / Forward06021534 -> override 属性
            if (relPath == "Aasc/Streamer/PluginEncoderV1.cs")
            {
                cur = Regex.Replace(cur,
                    @"public new SharpDX\.Direct3D11\.Texture2D Forward06021533\(\)\s*\{\s*return ([^;]+);\s*\}",
                    "public override SharpDX.Direct3D11.Texture2D SampleTexture => $1;");
                cur = Regex.Replace(cur,
                    @"public new RenderTargetView Forward06021534\(\)\s*\{\s*return ([^;]+);\s*\}",
                    "public override RenderTargetView RenderTargetView => $1;");
            }
            // 再处理调用点
            cur = cur.Replace("ObfM_21533()", "SampleTexture").Replace("ObfM_21534()", "RenderTargetView")
                     .Replace("Forward06021533()", "SampleTexture").Replace("Forward06021534()", "RenderTargetView");
            if (!string.Equals(cur, b11c, StringComparison.Ordinal)) Hit("restore_encoder_abstract_prop_calls");
        }

        // 规则 27：修复 Aasc/Streamer/PluginEncoderV1.cs 由 EncoderHooks NewSlot+.override 反编译出的 public new 签名（改为精确 override）
        if (relPath == "Aasc/Streamer/PluginEncoderV1.cs")
        {
            var b27 = cur;
            cur = cur.Replace("public new void Forward0602153E(", "public override void Forward0602153E(");
            cur = cur.Replace("public new void Forward0602153F(", "public override void Forward0602153F(");
            cur = cur.Replace("public bool Forward06021540(ref ObfT_3DD2 P_0, bool P_1)", "public override bool Forward06021540(in ObfT_3DD2 P_0, bool P_1)");
            cur = cur.Replace("public new bool Forward06021541(", "public override bool Forward06021541(");
            cur = cur.Replace("public new void Forward06021542(", "public override void Forward06021542(");
            cur = Regex.Replace(cur, @"public new void (Forward0602154[4-9AD])\(", "protected override void $1(");
            if (!string.Equals(cur, b27, StringComparison.Ordinal)) Hit("plugin_encoder_v1_overrides");
        }

        // 规则 28：修复 StreamerManager.cs 中 MediaHooks 拆箱值类型被反编译为 ref local（CS0445）
        if (relPath == "VirtualDesktop/Streamer/StreamerManager.cs" && cur.Contains("ref ObfT_3DA1 reference = ref (ObfT_3DA1)NativeMediaBridgeV1.InvokeNativeInputMerge("))
        {
            cur = cur.Replace("ref ObfT_3DA1 reference = ref (ObfT_3DA1)NativeMediaBridgeV1.InvokeNativeInputMerge(", "ObfT_3DA1 reference = (ObfT_3DA1)NativeMediaBridgeV1.InvokeNativeInputMerge(");
            Hit("media_hooks_unbox_local");
        }

        // 规则 29：修复 ConnectionManager.cs 中 本地 补丁残留的孤立委托构造表达式（CS0201）
        if (relPath == "VirtualDesktop/Streamer/ConnectionManager.cs" && cur.Contains("new Func<IComputerRegistry, RegistrationToken>(ObfF_000D4.ObfM_001A5);"))
        {
            cur = cur.Replace("\t\t\t\t\t\t\tnew Func<IComputerRegistry, RegistrationToken>(ObfF_000D4.ObfM_001A5);", "\t\t\t\t\t\t\t_ = new Func<IComputerRegistry, RegistrationToken>(ObfF_000D4.ObfM_001A5);");
            Hit("connection_manager_discard_delegate_stmt");
        }

        // 规则 12：修复 ObfT_22E1 / GameCollection 泛型抽象方法覆写（CS0534）
        if (relPath.EndsWith("/ObfT_22E1.cs", StringComparison.Ordinal))
        {
            var b12 = cur;
            cur = cur.Replace("public void ObfM_0D7E1()", "public override void Dispose()");
            if (!string.Equals(cur, b12, StringComparison.Ordinal)) Hit("restore_abstract_override");
        }
        if (relPath == "VirtualDesktop/Streamer/GameCollection.cs")
        {
            var b12 = cur;
            cur = cur.Replace("protected GameID ObfM_000F3(ObfT_0057 P_0)", "protected override GameID ObfM_00107(ObfT_0057 P_0)");
            if (!string.Equals(cur, b12, StringComparison.Ordinal)) Hit("restore_abstract_override");
        }

        // 规则 13：修复 ILSpy 为显式接口多生成的重复私有方法（CS0111: GameSystem / LoggerResult，完整保留原有逻辑）
        if (relPath == "SharpDX/Toolkit/GameSystem.cs")
        {
            var b13 = cur;
            cur = Regex.Replace(cur, @"\r?\n\s*private void LoadContent\(\)\s*\{\s*LoadContent\(\);\s*\}", "");
            cur = Regex.Replace(cur,
                @"private void UnloadContent\(\)\s*\{\s*contentCollector\.DisposeAndClear\(\);\s*UnloadContent\(\);\s*\}\s*void IContentable\.UnloadContent\(\)\s*\{\s*//[^\r\n]*\r?\n\s*this\.UnloadContent\(\);\s*\}",
                "void IContentable.UnloadContent()\n\t{\n\t\tcontentCollector.DisposeAndClear();\n\t\tthis.UnloadContent();\n\t}");
            if (!string.Equals(cur, b13, StringComparison.Ordinal)) Hit("remove_duplicate_explicit_stub");
        }
        if (relPath == "Xenko/Core/Diagnostics/LoggerResult.cs")
        {
            var b13 = cur;
            cur = Regex.Replace(cur, @"\r?\n\s*private void OnProgressChanged\(ProgressStatusEventArgs e\)\s*\{\s*OnProgressChanged\(e\);\s*\}", "");
            if (!string.Equals(cur, b13, StringComparison.Ordinal)) Hit("remove_duplicate_explicit_stub");
        }

        // 规则 14：修复 CS8346（void* ptr = stackalloc byte[...] 及分离声明 void* ptr; if (num != 0) { ptr = stackalloc byte[num]; -> 提升到变量初始化器）
        if (cur.Contains("stackalloc byte["))
        {
            var b14 = cur;
            cur = Regex.Replace(cur, @"\bvoid\*\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*stackalloc\s+byte\[", "byte* $1 = stackalloc byte[");
            cur = Regex.Replace(cur,
                @"\b(?:void|byte)\*\s+([A-Za-z_][A-Za-z0-9_]*);(\s*if\s*\([^)]*\)\s*\{)\s*\1\s*=\s*(stackalloc\s+byte\[[^\]]+\]);",
                "byte* $1 = $3;$2");
            if (!string.Equals(cur, b14, StringComparison.Ordinal)) Hit("stackalloc_byte_ptr");
        }

        // 规则 15：修复 CS8116 / CS1061（is bool? flag2 + flag2.HasValue && flag2.Value -> is bool flag2 + flag2）
        if (cur.Contains("is bool? "))
        {
            cur = Regex.Replace(cur,
                @"is bool\?\s+([A-Za-z_][A-Za-z0-9_]*)\)\s*\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*\1\.HasValue\s*&&\s*\1\.Value;",
                "is bool $1)\n\t\t{\n\t\t\t$2 = $1;");
            cur = cur.Replace("is bool? ", "is bool ");
            Hit("nullable_pattern_bool");
        }

        // 规则 16：修复 SharpDX *Shadow.cs / FillCallbackHelper.cs 缺少 unsafe 修饰符（CS0214）
        if ((fileName.EndsWith("Shadow.cs", StringComparison.Ordinal) || fileName == "FillCallbackHelper.cs")
            && relPath.StartsWith("SharpDX/", StringComparison.Ordinal))
        {
            var b16 = cur;
            cur = Regex.Replace(cur, @"\b(public|internal|protected|private)\s+(static class|sealed class|abstract class|class)\b", "$1 unsafe $2");
            if (!string.Equals(cur, b16, StringComparison.Ordinal)) Hit("add_unsafe_to_shadow_class");
        }

        // 规则 17：修复 SharpDX 中 fixed (IntPtr* ptr = typedArray) 导致的 CS0266
        // 在当前 fixed 语句前向近邻上下文内查找 typedArray 的真实元素类型 T[]，避免同名变量跨方法污染
        if (relPath.StartsWith("SharpDX/", StringComparison.Ordinal) && cur.Contains("fixed (IntPtr* "))
        {
            var b17 = cur;
            var rxDecl = new Regex(@"\b([A-Za-z_][A-Za-z0-9_.]*)\[\]\s+([A-Za-z_][A-Za-z0-9_]*)\b");
            cur = Regex.Replace(cur, @"fixed\s*\(IntPtr\*\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([A-Za-z_][A-Za-z0-9_]*)\)", m =>
            {
                var ptrVar = m.Groups[1].Value;
                var srcVar = m.Groups[2].Value;
                int start = Math.Max(0, m.Index - 2000);
                var window = cur.Substring(start, m.Index - start);
                string? elemType = null;
                foreach (Match dm in rxDecl.Matches(window))
                {
                    if (dm.Groups[2].Value == srcVar && dm.Groups[1].Value != "IntPtr")
                        elemType = dm.Groups[1].Value;
                }
                if (elemType != null)
                {
                    return $"fixed ({elemType}* {ptrVar} = {srcVar})";
                }
                return m.Value;
            });
            if (!string.Equals(cur, b17, StringComparison.Ordinal)) Hit("sharpdx_fixed_typed_ptr");
        }

        // 规则 18：修复 SharpDX/Interop.cs 与 Xenko/Core/Interop.cs 的 IL cpblk/initblk/CastOut/2D数组地址 反编译问题
        if (relPath is "SharpDX/Interop.cs" or "Xenko/Core/Interop.cs")
        {
            var b18 = cur;
            cur = cur.Replace("Unsafe.CopyBlockUnaligned(pDest, pSrc, count);", "Unsafe.CopyBlockUnaligned(pDest, pSrc, (uint)count);");
            cur = cur.Replace("Unsafe.InitBlockUnaligned(pDest, value, count);", "Unsafe.InitBlockUnaligned(pDest, value, (uint)count);");
            cur = Regex.Replace(cur,
                @"public unsafe static void\* CastOut<T>\(out T data\) where T : struct\s*\{\s*return Unsafe\.AsPointer\(ref data\);\s*\}",
                "public unsafe static void* CastOut<T>(out T data) where T : struct\n\t{\n\t\tdata = default(T);\n\t\treturn Unsafe.AsPointer(ref data);\n\t}");
            // 兼容 SizeOf<T>() 与 SizeOf<T>() * count 两种 cpblk 形式
            cur = Regex.Replace(cur,
                @"ref _003F reference = ref \*\(_003F\*\)ptr;\s*int num = (Unsafe\.SizeOf<T>\(\)[^\r\n;]*);\s*(?://[^\r\n]*\r?\n\s*)?Unsafe\.CopyBlockUnaligned\(ref reference, pSrc, (?:\(uint\))?num\);",
                "int num = $1;\n\t\t\tUnsafe.CopyBlockUnaligned(ptr, pSrc, (uint)num);");
            cur = Regex.Replace(cur,
                @"ref _003F reference = ref \*\(_003F\*\)ptr;\s*int num = (Unsafe\.SizeOf<T>\(\)[^\r\n;]*);\s*(?://[^\r\n]*\r?\n\s*)?Unsafe\.CopyBlockUnaligned\(pDest, ref reference, (?:\(uint\))?num\);",
                "int num = $1;\n\t\t\tUnsafe.CopyBlockUnaligned(pDest, ptr, (uint)num);");
            cur = Regex.Replace(cur,
                @"Unsafe\.CopyBlockUnaligned\(([^,]+),\s*([^,]+),\s*num\);",
                "Unsafe.CopyBlockUnaligned($1, $2, (uint)num);");
            // Read2D / Write2D：修复 T[,] 2D 数组的扁平偏移固定地址（CS0022）
            cur = Regex.Replace(cur,
                @"(Read2D|Write2D)<T>\((void\* \w+,\s*T\[,\] data,\s*int offset,\s*int count\) where T : struct\s*\{\s*)fixed \(T\* ptr = &data\[offset\]\)\s*\{",
                "$1<T>($2fixed (T* ptr0 = &data[0, 0])\n\t\t{\n\t\t\tT* ptr = ptr0 + offset;");
            if (!string.Equals(cur, b18, StringComparison.Ordinal)) Hit("interop_unsafe_cpblk_fix");
        }

        // 规则 19：修复 SharpDX out 参数在 fixed (&outParam) 前未赋值导致的 CS0269（补 outParam = default;）
        if (relPath.StartsWith("SharpDX/", StringComparison.Ordinal) && cur.Contains("out ") && cur.Contains("fixed ("))
        {
            var b19 = cur;
            cur = Regex.Replace(cur,
                @"(public|internal|protected|private)\s+unsafe\s+([^\r\n(]+)\(([^)]*\bout\s+[^)]+)\)\s*\r?\n(\s*)\{",
                m =>
                {
                    var paramList = m.Groups[3].Value;
                    var indent = m.Groups[4].Value;
                    var outParams = new List<string>();
                    foreach (Match om in Regex.Matches(paramList, @"\bout\s+[^\s,]+\s+([A-Za-z_][A-Za-z0-9_]*)"))
                        outParams.Add(om.Groups[1].Value);
                    if (outParams.Count == 0) return m.Value;
                    var inits = string.Join("", outParams.Select(p => $"\n{indent}\t{p} = default;"));
                    return m.Value + inits;
                });
            if (!string.Equals(cur, b19, StringComparison.Ordinal)) Hit("sharpdx_out_param_default_init");
        }

        // 规则 20：修复 SharpDX/Toolkit/Graphics/Buffer.cs Unsafe.AddByteOffset 字节偏移缺少 IntPtr 强转（CS1503）
        if (relPath == "SharpDX/Toolkit/Graphics/Buffer.cs" && cur.Contains("Unsafe.AddByteOffset(ref *ptr, startIndex * num)"))
        {
            cur = cur.Replace("Unsafe.AddByteOffset(ref *ptr, startIndex * num)", "Unsafe.AddByteOffset(ref *ptr, (IntPtr)(startIndex * num))");
            Hit("buffer_setdata_intptr");
        }

        // 规则 21：修复 ObfT_3E0C.cs 中 C#8 using 声明导致局部名 subKeyNames 与前三个块作用域冲突（CS0136）
        if (relPath == "ObfN_0302/ObfT_3E0C.cs" && cur.Contains("using RegistryKey registryKey7 ="))
        {
            var b21 = cur;
            cur = Regex.Replace(cur,
                @"(using RegistryKey registryKey7 =[^\r\n]+\r?\n\s*string\[\]\s*)subKeyNames(\s*=\s*registryKey7\.GetSubKeyNames\(\);\r?\n\s*\*\(int\*\)ptr = 0;\r?\n\s*while \(\*\(int\*\)ptr < )subKeyNames(\.Length\)\r?\n\s*\{\r?\n\s*string text4 = )subKeyNames(\[\*\(int\*\)ptr\];)",
                "$1subKeyNames4$2subKeyNames4$3subKeyNames4$4");
            if (!string.Equals(cur, b21, StringComparison.Ordinal)) Hit("obft_3e0c_using_scope");
        }

        // 规则 22：修复 ObfT_3D89.cs 中未固定结构体内 fixed 缓冲区使用 FixedElementField 导致的 CS1666
        if (relPath == "ObfN_C28302/ObfT_3D89.cs" && cur.Contains("arg_4.ObfF_14A76.ObfF_14A79"))
        {
            var b22 = cur;
            cur = Regex.Replace(cur,
                @"fixed \(float\* obfF_14A6 = &arg_4\.ObfF_14A76\.ObfF_14A79\)\s*\{\s*void\* source = obfF_14A6;\s*fixed \(float\* obfF_14A4C = &ObfF_14A4C\.ObfF_14A61\)\s*\{\s*void\* destination = obfF_14A4C;\s*\(\(int\*\)ptr\)\[1\] = 280;\s*Buffer\.MemoryCopy\(source, destination, \(\(int\*\)ptr\)\[1\], \(\(int\*\)ptr\)\[1\]\);\s*\}\s*\}\s*ref float obfF_14A4D = ref ObfF_14A4D\.ObfF_14A60;\s*obfF_14A4D = arg_4\.ObfF_14A77\.ObfF_14A78;\s*ObfF_14A4D\[1\] = arg_4\.ObfF_14A77\[1\];",
                "fixed (float* source = arg_4.ObfF_14A76)\n\t\tfixed (float* destination = ObfF_14A4C)\n\t\t{\n\t\t\t((int*)ptr)[1] = 280;\n\t\t\tBuffer.MemoryCopy(source, destination, ((int*)ptr)[1], ((int*)ptr)[1]);\n\t\t}\n\t\tfixed (float* dstBuf = ObfF_14A4D)\n\t\tfixed (float* srcBuf = arg_4.ObfF_14A77)\n\t\t{\n\t\t\tdstBuf[0] = srcBuf[0];\n\t\t\tdstBuf[1] = srcBuf[1];\n\t\t}");
            if (!string.Equals(cur, b22, StringComparison.Ordinal)) Hit("obft_3d89_fixed_buffer_copy");
        }

        // 规则 23：修复 ObfT_3DCF.cs 中 KeepAliveValues 的固定块重复展开错误（CS0209/CS0103）
        if (relPath == "ObfN_C29D/ObfT_3DCF.cs" && cur.Contains("fixed (byte[] array3 = array2)"))
        {
            var b23 = cur;
            cur = Regex.Replace(cur,
                @"nint num = 12;\s*byte\[\] array;\s*if \(12u != 0\)[\s\S]*?P_0\.IOControl\(IOControlCode\.KeepAliveValues, array, null\);",
                "byte[] array = new byte[12];\n\t\tfixed (byte* ptr = array)\n\t\t{\n\t\t\t*(int*)ptr = 1;\n\t\t\t((int*)ptr)[1] = P_1;\n\t\t\t((int*)ptr)[2] = 1000;\n\t\t}\n\t\tP_0.IOControl(IOControlCode.KeepAliveValues, array, null);");
            if (!string.Equals(cur, b23, StringComparison.Ordinal)) Hit("obft_3dcf_keepalive_fixed");
        }

        // 规则 24：修复 ObfT_3D2F.cs 中死分支导致编译器误判 out 参数未赋值（CS0177）
        if (relPath == "ObfN_C28102/ObfT_3D2F.cs" && cur.Contains("ObfM_210B2<TM_210B2_0>(this ConcurrentQueue<TM_210B2_0> arg_1, out TM_210B2_0 arg_2, TimeSpan arg_3)"))
        {
            var b24 = cur;
            cur = cur.Replace("int num = 9;", "arg_2 = default;\n\t\tint num = 9;");
            if (!string.Equals(cur, b24, StringComparison.Ordinal)) Hit("obft_3d2f_out_default");
        }

        // 规则 25：修复 ConcurrentCollection.cs 被 ILSpy 隐藏的自动属性后备字段及索引器 setter 索引名
        if (relPath == "VirtualDesktop/Core/ConcurrentCollection.cs")
        {
            var b25 = cur;
            if (cur.Contains("_003CItems_003Ek__BackingField = new List<T>();") && !cur.Contains("IList<T> _003CItems_003Ek__BackingField;"))
            {
                cur = cur.Replace(
                    "public ConcurrentCollection()",
                    "private readonly IList<T> _003CItems_003Ek__BackingField;\n\n\tprivate readonly ReaderWriterLockSlim _003CLock_003Ek__BackingField;\n\n\tpublic ConcurrentCollection()");
            }
            cur = cur.Replace("if (num < 0 || num >= ObfM_00125().Count)", "if (P_0 < 0 || P_0 >= ObfM_00125().Count)");
            cur = cur.Replace("ObfM_00110(num, value);", "ObfM_00110(P_0, value);");
            cur = cur.Replace("this[num] = (T)value;", "this[P_0] = (T)value;");
            if (!string.Equals(cur, b25, StringComparison.Ordinal)) Hit("concurrent_collection_backing_and_indexer");
        }

        // 规则 26：修复 ObfT_3DA2.cs 与 ObfT_3D46.cs 索引器 setter 索引参数名与 getter 的 P_0 对齐（CS0103）
        if (relPath == "ObfN_1103/ObfT_3DA2.cs" && cur.Contains("ObfM_21299(obfT_3D, value);"))
        {
            cur = cur.Replace("ObfM_21299(obfT_3D, value);", "ObfM_21299(P_0, value);");
            Hit("indexer_setter_param_align");
        }
        if (relPath == "ObfN_C295/ObfT_3D46.cs" && cur.Contains("ObfF_14855[num] = value;"))
        {
            cur = cur.Replace("ObfF_14855[num] = value;", "ObfF_14855[P_0] = value;");
            Hit("indexer_setter_param_align");
        }

        if (!string.Equals(cur, orig, StringComparison.Ordinal))
        {
            File.WriteAllText(file, cur, new UTF8Encoding(false));
            filesModified++;
        }
    }

    var report = new
    {
        recoveredAtUtc = DateTime.UtcNow.ToString("O"),
        rootDir,
        filesScanned,
        filesModified,
        ruleHits = ruleHits.OrderByDescending(kv => kv.Value).ToDictionary(kv => kv.Key, kv => kv.Value)
    };

    if (!string.IsNullOrEmpty(reportPath))
    {
        Directory.CreateDirectory(Path.GetDirectoryName(reportPath)!);
        File.WriteAllText(reportPath, JsonSerializer.Serialize(report, new JsonSerializerOptions { WriteIndented = true }), new UTF8Encoding(false));
    }

    Console.WriteLine($"[SourceRecovery] 完成: 扫描={filesScanned}, 修改={filesModified}");
    foreach (var kv in ruleHits.OrderByDescending(k => k.Value))
        Console.WriteLine($"  规则 {kv.Key}: {kv.Value} 处");
    return 0;
}
catch (Exception ex)
{
    Console.Error.WriteLine("[SourceRecovery] 失败: " + ex);
    return 1;
}
