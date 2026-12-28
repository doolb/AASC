using ICSharpCode.Decompiler;
using ICSharpCode.Decompiler.CSharp;
using ICSharpCode.Decompiler.CSharp.ProjectDecompiler;
using ICSharpCode.Decompiler.Metadata;

// 使用现代 ICSharpCode.Decompiler 9.1.0.7988 对 IlPreprocessor 清洗后的程序集导出完整 C# 12 工程
// 与 dnSpyEx 6.6.0（内置 2.4 引擎）导出结果形成精确对比，并保留 dnSpyEx 还原的 WPF XAML
try
{
    if (args.Length < 4)
    {
        Console.Error.WriteLine("用法: ModernDecompiler <输入EXE> <输出目录> <依赖目录> <net471引用目录>");
        return 2;
    }

    var inputExe = Path.GetFullPath(args[0]);
    var outputDir = Path.GetFullPath(args[1]);
    var depDir = Path.GetFullPath(args[2]);
    var refDir = Path.GetFullPath(args[3]);

    if (!File.Exists(inputExe)) throw new FileNotFoundException("找不到输入 EXE", inputExe);
    if (Directory.Exists(outputDir)) Directory.Delete(outputDir, recursive: true);
    Directory.CreateDirectory(outputDir);

    var peFile = new PEFile(inputExe);
    var resolver = new UniversalAssemblyResolver(inputExe, false, peFile.DetectTargetFrameworkId());
    resolver.AddSearchDirectory(depDir);
    resolver.AddSearchDirectory(refDir);
    var wpfRef = Path.Combine(refDir, "WPF");
    if (Directory.Exists(wpfRef)) resolver.AddSearchDirectory(wpfRef);
    var facadesRef = Path.Combine(refDir, "Facades");
    if (Directory.Exists(facadesRef)) resolver.AddSearchDirectory(facadesRef);

    var settings = new DecompilerSettings(LanguageVersion.CSharp12_0)
    {
        ThrowOnAssemblyResolveErrors = false,
        UseSdkStyleProjectFormat = true,
        UseNestedDirectoriesForNamespaces = true,
        FunctionPointers = true,
        AlwaysShowEnumMemberValues = true,
        RemoveDeadCode = true,
        RemoveDeadStores = true
    };

    var decompiler = new WholeProjectDecompiler(settings, resolver, null, null, null);
    Console.WriteLine($"[ModernDecompiler] 开始导出: {inputExe} -> {outputDir}");
    var sw = System.Diagnostics.Stopwatch.StartNew();
    decompiler.DecompileProject(peFile, outputDir);
    sw.Stop();

    var csCount = Directory.EnumerateFiles(outputDir, "*.cs", SearchOption.AllDirectories).Count();
    Console.WriteLine($"[ModernDecompiler] 导出完成! 耗时={sw.Elapsed.TotalSeconds:F1}s, .cs={csCount}");
    return 0;
}
catch (Exception ex)
{
    Console.Error.WriteLine("[ModernDecompiler] 失败: " + ex);
    return 1;
}
