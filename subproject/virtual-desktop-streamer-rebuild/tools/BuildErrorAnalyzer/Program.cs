using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

// MSBuild / dotnet build 构建日志多维错误统计分析工具
try
{
    if (args.Length < 2)
    {
        Console.Error.WriteLine("用法: BuildErrorAnalyzer <构建日志路径> <输出JSON路径> [上一轮JSON路径]");
        return 2;
    }

    var logPath = Path.GetFullPath(args[0]);
    var outJson = Path.GetFullPath(args[1]);
    var prevJson = args.Length >= 3 ? Path.GetFullPath(args[2]) : null;

    if (!File.Exists(logPath))
        throw new FileNotFoundException("找不到构建日志", logPath);

    var errorRegex = new Regex(@"^\s*(?<file>[^(\r\n]+)\((?<line>\d+),(?<col>\d+)\):\s*error\s+(?<code>[A-Z]+\d+):\s*(?<msg>.*?)(?:\s+\[[^\]]+\])?\s*$", RegexOptions.Compiled);
    var genericErrRegex = new Regex(@":\s*error\s+(?<code>[A-Z]+\d+):\s*(?<msg>.*?)(?:\s+\[[^\]]+\])?\s*$", RegexOptions.Compiled);

    var uniqueKeys = new HashSet<string>(StringComparer.Ordinal);
    var byCode = new Dictionary<string, int>(StringComparer.Ordinal);
    var byDir = new Dictionary<string, int>(StringComparer.Ordinal);
    var byFile = new Dictionary<string, int>(StringComparer.Ordinal);
    var byPattern = new Dictionary<string, int>(StringComparer.Ordinal);
    var samplesByCode = new Dictionary<string, List<string>>(StringComparer.Ordinal);

    static string NormalizeMsg(string msg)
    {
        var s = Regex.Replace(msg, @"'[^']*'", "'...'");
        s = Regex.Replace(s, @"""[^""]*""", "\"...\"");
        return s.Trim();
    }

    foreach (var rawLine in File.ReadLines(logPath))
    {
        var m = errorRegex.Match(rawLine);
        if (m.Success)
        {
            var file = m.Groups["file"].Value.Replace('\\', '/');
            var line = m.Groups["line"].Value;
            var col = m.Groups["col"].Value;
            var code = m.Groups["code"].Value;
            var msg = m.Groups["msg"].Value.Trim();

            var key = $"{file}({line},{col}):{code}:{msg}";
            if (!uniqueKeys.Add(key)) continue;

            byCode[code] = byCode.GetValueOrDefault(code) + 1;
            byFile[file] = byFile.GetValueOrDefault(file) + 1;

            var parts = file.Split('/');
            var dir = parts.Length >= 2 ? parts[^2] : "<root>";
            byDir[dir] = byDir.GetValueOrDefault(dir) + 1;

            var pat = $"{code}: {NormalizeMsg(msg)}";
            byPattern[pat] = byPattern.GetValueOrDefault(pat) + 1;

            if (!samplesByCode.TryGetValue(code, out var list)) samplesByCode[code] = list = new List<string>();
            if (list.Count < 8) list.Add($"{dir}/{Path.GetFileName(file)}({line},{col}): {msg}");
        }
        else
        {
            var gm = genericErrRegex.Match(rawLine);
            if (gm.Success)
            {
                var code = gm.Groups["code"].Value;
                var msg = gm.Groups["msg"].Value.Trim();
                var key = $"<project>:{code}:{msg}";
                if (!uniqueKeys.Add(key)) continue;
                byCode[code] = byCode.GetValueOrDefault(code) + 1;
                var pat = $"{code}: {NormalizeMsg(msg)}";
                byPattern[pat] = byPattern.GetValueOrDefault(pat) + 1;
                if (!samplesByCode.TryGetValue(code, out var list)) samplesByCode[code] = list = new List<string>();
                if (list.Count < 8) list.Add($"<project>: {msg}");
            }
        }
    }

    int? previousTotal = null;
    if (!string.IsNullOrEmpty(prevJson) && File.Exists(prevJson))
    {
        using var doc = JsonDocument.Parse(File.ReadAllText(prevJson));
        if (doc.RootElement.TryGetProperty("totalUniqueErrors", out var pt))
            previousTotal = pt.GetInt32();
    }

    var report = new
    {
        analyzedAtUtc = DateTime.UtcNow.ToString("O"),
        logPath,
        totalUniqueErrors = uniqueKeys.Count,
        previousTotalErrors = previousTotal,
        deltaFromPrevious = previousTotal.HasValue ? uniqueKeys.Count - previousTotal.Value : (int?)null,
        affectedFileCount = byFile.Count,
        byCode = byCode.OrderByDescending(kv => kv.Value).ToDictionary(kv => kv.Key, kv => kv.Value),
        topDirectories = byDir.OrderByDescending(kv => kv.Value).Take(30).ToDictionary(kv => kv.Key, kv => kv.Value),
        topPatterns = byPattern.OrderByDescending(kv => kv.Value).Take(30).ToDictionary(kv => kv.Key, kv => kv.Value),
        topFiles = byFile.OrderByDescending(kv => kv.Value).Take(25).ToDictionary(kv => Path.GetFileName(kv.Key) + " [" + kv.Key + "]", kv => kv.Value),
        samplesByCode
    };

    Directory.CreateDirectory(Path.GetDirectoryName(outJson)!);
    File.WriteAllText(outJson, JsonSerializer.Serialize(report, new JsonSerializerOptions { WriteIndented = true }), new UTF8Encoding(false));

    Console.WriteLine($"[BuildErrorAnalyzer] 唯一错误总数: {uniqueKeys.Count} (涉及 {byFile.Count} 个文件)");
    if (previousTotal.HasValue)
        Console.WriteLine($"  较上一轮变化: {previousTotal.Value} -> {uniqueKeys.Count} (差值 {uniqueKeys.Count - previousTotal.Value:+#;-#;0})");
    foreach (var kv in byCode.OrderByDescending(k => k.Value).Take(12))
        Console.WriteLine($"  {kv.Key}: {kv.Value}");
    return 0;
}
catch (Exception ex)
{
    Console.Error.WriteLine("[BuildErrorAnalyzer] 失败: " + ex);
    return 1;
}
