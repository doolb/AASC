using Aasc.Streamer.Installer;
using System.IO.Compression;
using System.Reflection;
using System.Security.Cryptography;
using System.Text.Json;

int passed = 0;
void Check(bool condition, string label)
{
    if (!condition) throw new InvalidOperationException("安装器检查失败：" + label);
    passed++;
}
void Reject(Action operation, string label)
{
    try { operation(); }
    catch (Exception ex) when (ex is InvalidDataException or ArgumentException or IOException) { passed++; return; }
    throw new InvalidOperationException("应当拒绝：" + label);
}

const string disk = @"D:\AASC-Data\VirtualDesktopStreamer";
const string deck = @"D:\AASC\VirtualDesktopStreamer";
const string other = @"E:\工作目录 (1)\原有配置";
Check(InstallerPaths.SelectHome(null, []) == disk, "保持安装脚本的默认目录");
Check(InstallerPaths.SelectHome(deck, [disk]) == deck, "优先沿用 SteamDeck 配置");
Check(InstallerPaths.SelectHome(other, [disk, deck]) == other, "自定义 VD_PLUGIN_HOME 不迁移");
Check(InstallerPaths.SelectHome(null, [deck, deck.ToLowerInvariant()]) == deck, "同一目录去重");
Check(InstallerPaths.SelectHome("", [deck, disk]) == "", "多个候选必须明确选择");
Check(InstallerPaths.SelectHome(null, [other]) == other, "沿用唯一已有配置");
InstallerPaths selected = new InstallerPaths(@"E:\程序 与 工具 (x64)\VD\", disk, true);
Check(selected.Home == disk && selected.Install == @"E:\程序 与 工具 (x64)\VD", "跨盘独立选择");
Check(new InstallerPaths(@"C:\VD", other, false).Home == other, "自定义 Data 不加后缀");
Reject(() => new InstallerPaths(@"C:\VD", @"D:\" + new string('v', 190), false), "拒绝超长路径，不截断");
Check(new InstallerPaths(@"C:\VD", @"C:\VD-Data", false).Home == @"C:\VD-Data", "共同前缀不等于目录嵌套");
foreach (string invalid in new[] { "", ".", "D:", @"D:\", @"\\server\share", @"C:\VD\..\Windows",
    @"C:\..\VD", @"C:\NUL\VD", @"D:\bad.", @"D:\A\\B", @"D:\VD" + "\" BAD=1", "D:\\VD\nabc" })
    Reject(() => new InstallerPaths(invalid, disk, true), invalid);
foreach (string overlapping in new[] { disk, @"d:\aasc-data", disk + @"\bin" })
    Reject(() => new InstallerPaths(overlapping, disk, true), "重叠目录");
Check(InstallerPaths.Arguments("abc", @"D:\程序 与 工具\", "a\"b", "") ==
    "\"abc\" \"D:\\程序 与 工具\\\\\" \"a\\\"b\" \"\"", "Windows 参数引用");
foreach (string invalid in new[] { "", "/root", "dir/../x", "../x", "x/./y", "a//b", @"a\b", "a:b", "COM1.txt", "NUL/x", "file." })
    Check(!InstallBundle.ValidPath(invalid), "拒绝归档路径 " + invalid);
Check(InstallBundle.ValidPath("AASC/Tools/BrowserMedia/0123456789ab/BrowserMedia.exe"), "受管组件路径");

if ((args.Length == 2 || (args.Length == 4 && args[2] == "--extract-to-new")) && args[0] == "--verify-exe")
{
    // 只读取托管资源，不运行 Windows GUI、原厂程序或资源内的任何脚本。
    string? destination = args.Length == 4 ? Path.GetFullPath(args[3]) : null;
    if (destination != null && (File.Exists(destination) || Directory.Exists(destination)))
        throw new IOException("必须使用构建过程独占的新目录验证解包结果。");
    Assembly app = Assembly.LoadFile(Path.GetFullPath(args[1]));
    string? digest = app.GetCustomAttributes<AssemblyMetadataAttribute>().Single(a => a.Key == "PayloadSha256").Value;
    using Stream payload = app.GetManifestResourceStream("Aasc.Streamer.Setup.zip")
        ?? throw new InvalidDataException("成品缺少安装资源");
    int percent = -1;
    InstallBundle.Read(payload, digest, destination, value =>
    {
        if (value < percent) throw new InvalidDataException("解包进度错误");
        percent = value;
    });
    Check(percent == 100, "完整成品解包与校验");
    payload.Position = 0;
    using ZipArchive zip = new ZipArchive(payload, ZipArchiveMode.Read, true);
    using JsonDocument manifest = JsonDocument.Parse(zip.GetEntry("installer.json")!.Open());
    string version = manifest.RootElement.GetProperty("version").GetString()!;
    Dictionary<string, JsonElement> files = manifest.RootElement.GetProperty("files").EnumerateArray()
        .ToDictionary(item => item.GetProperty("path").GetString()!, StringComparer.OrdinalIgnoreCase);
    foreach (string key in new[] { "install-windows.ps1", "install-data-windows.ps1", "install-binaries-windows.ps1",
        "host-endpoint.ps1", "installer-plan.ps1", "installer-deploy.ps1", "VirtualDesktop.Streamer.exe",
        "Aasc.Streamer.Plugin.Host.dll", "Aasc.Streamer.Plugin.Sdk.dll",
        "AASC/VirtualDesktopStreamer/plugins/plugin-dashboard.dll", "AASC/VirtualDesktopStreamer/plugins/remote-gamepad.dll",
        $"AASC/Tools/BrowserMedia/{version}/BrowserMedia.exe", $"AASC/Tools/BrowserMedia/{version}/core/Client.Core.exe",
        $"AASC/Tools/StreamerPlugins/{version}/features/PluginFeatures.exe",
        $"AASC/Tools/StreamerPlugins/{version}/assemblies/VirtualDesktop.Net.dll" })
        Check(files.ContainsKey(key), "安装资源 " + key);
    foreach (string file in files.Keys)
    {
        if (destination != null)
        {
            using FileStream input = File.OpenRead(Path.Combine(destination, file));
            string actual = InstallBundle.Hex(SHA256.HashData(input));
            if (actual != files[file].GetProperty("sha256").GetString())
                throw new InvalidDataException("实际落盘内容与资源不符：" + file);
        }
        string basename = Path.GetFileName(file).ToLowerInvariant();
        if (basename is "admin-token.txt" or "enabled.json" or "host.json" or "remote-gamepad.json" ||
            basename.EndsWith(".pfx") || basename.EndsWith(".log") || basename.EndsWith(".pdb") ||
            file.Contains("/StreamerBackups/", StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("资源混入用户数据或构建文件：" + file);
    }
    if (destination != null)
    {
        Check(File.Exists(Path.Combine(destination, "installer.json")), "落盘清单");
        Check(Directory.EnumerateFiles(destination, "*", SearchOption.AllDirectories).Count() == files.Count + 1, "落盘文件总数");
    }
    using JsonDocument patch = JsonDocument.Parse(zip.GetEntry(files["patch-manifest.json"].GetProperty("sha256").GetString()!)!.Open());
    foreach ((string name, string field) in new[] { ("VirtualDesktop.Streamer.exe", "outputSha256"),
        ("Aasc.Streamer.Plugin.Host.dll", "hostSha256"), ("Aasc.Streamer.Plugin.Sdk.dll", "sdkSha256") })
        Check(files[name].GetProperty("sha256").GetString() == patch.RootElement.GetProperty(field).GetString(), "补丁清单 " + name);
    Console.WriteLine($"成品中已逐项核对 {files.Count} 个文件，组件版本 {version}");
}
else if (args.Length > 0) throw new ArgumentException("用法：--verify-exe <安装程序> [--extract-to-new <全新临时目录>]");

byte[] corrupt = [0, 1, 2, 3];
Reject(() => InstallBundle.Read(new MemoryStream(corrupt), "wrong", null, _ => { }), "外层摘要不匹配");
using MemoryStream malformed = new MemoryStream();
using (ZipArchive zip = new ZipArchive(malformed, ZipArchiveMode.Create, true))
{
    using Stream input = zip.CreateEntry("installer.json").Open();
    JsonSerializer.Serialize(input, new { schema = 1, version = "0123456789ab", files = new[] {
        new { path = "../outside", bytes = 1, sha256 = new string('a',64) } } });
}
malformed.Position = 0;
Reject(() => InstallBundle.Read(malformed, InstallBundle.Hex(SHA256.HashData(malformed.ToArray())), null, _ => { }), "清单含越界路径");
Console.WriteLine($"安装器路径和资源检查通过 {passed} 项");
