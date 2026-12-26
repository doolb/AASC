using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;

namespace Aasc.Streamer.Installer
{
    /// <summary>向导与提权后的工作进程使用同一组目录规则。Data 始终指向实际插件主目录。</summary>
    internal sealed class InstallerPaths
    {
        internal const string DefaultHome = @"D:\AASC-Data\VirtualDesktopStreamer";
        internal const string SteamDeckHome = @"D:\AASC\VirtualDesktopStreamer";
        internal const string StreamerName = "VirtualDesktop.Streamer.exe";
        internal string Install { get; }
        internal string Home { get; }
        internal bool Lan { get; }
        internal string Executable => Path.Combine(Install, StreamerName);

        internal InstallerPaths(string install, string home, bool lan)
        {
            Install = Normalize(install, "程序");
            Home = Normalize(home, "插件 Data");
            Lan = lan;
            if (Contains(Install, Home) || Contains(Home, Install))
                throw new ArgumentException("程序目录和插件 Data 目录需要分开，不能相同或相互包含。");
        }

        // 已有环境变量代表用户的明确选择。即使磁盘暂时离线，也不能把它改写成其他位置。
        internal static string SelectHome(string? configured, IEnumerable<string> existing)
        {
            if (!string.IsNullOrWhiteSpace(configured)) return configured!;
            string[] found = existing.Distinct(StringComparer.OrdinalIgnoreCase).Take(2).ToArray();
            if (found.Length > 1) return "";
            return found.Length == 1 ? found[0] : DefaultHome;
        }

        private static bool Contains(string parent, string child) =>
            (child + @"\").StartsWith(parent + @"\", StringComparison.OrdinalIgnoreCase);

        internal static string Normalize(string raw, string label)
        {
            string value = raw.Trim().Replace('/', '\\').TrimEnd('\\');
            if (!Regex.IsMatch(value, @"\A[A-Za-z]:\\[^\\]") || value.Length > 190)
                throw new ArgumentException(label + "目录需为本地盘符下的文件夹，路径最长 190 个字符。");
            foreach (string part in value.Substring(3).Split('\\'))
            {
                if (part.Length == 0 || part.EndsWith(".") || part.EndsWith(" ") ||
                    Regex.IsMatch(part, "[\\x00-\\x1f<>:\"|?*]") ||
                    Regex.IsMatch(part, @"\A(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)", RegexOptions.IgnoreCase))
                    throw new ArgumentException(label + "目录含无效的文件夹名，请重新选择。");
            }
            return value;
        }

        // 只对用户选定的两个目录做无副作用检查，写入前仍由部署脚本逐个检查实际目标。
        internal void CheckTargets()
        {
            foreach (string path in new[] { Install, Home })
            {
                string drive = Path.GetPathRoot(path)!;
                if (new DriveInfo(drive).DriveType == DriveType.Network)
                    throw new IOException("请选择本机磁盘上的文件夹，不能使用映射的网络驱动器。");
                if (!Directory.Exists(drive))
                    throw new IOException("找不到磁盘 " + path.Substring(0, 2) + "，请浏览选择可用目录。");
                if (File.Exists(path)) throw new IOException("请选择文件夹，当前位置是文件。\n" + path);
                RejectLinks(path);
            }
            if (Directory.Exists(Install) && !File.Exists(Executable) &&
                Directory.EnumerateFileSystemEntries(Install).Any())
                throw new IOException("所选程序目录包含其他文件，请选择空目录或现有 Streamer 的目录。");
            if (Directory.Exists(Home) && !HasSettings(Home) &&
                Directory.EnumerateFileSystemEntries(Home).Any())
                throw new IOException("所选 Data 目录已有其他文件，请选择空目录或已有插件的主目录。");
        }

        internal static bool HasSettings(string home) =>
            File.Exists(Path.Combine(home, "host.json")) ||
            File.Exists(Path.Combine(home, "enabled.json")) ||
            File.Exists(Path.Combine(home, "admin-token.txt"));

        internal static void RejectLinks(string path)
        {
            for (string? current = Path.GetFullPath(path); !string.IsNullOrEmpty(current); current = Path.GetDirectoryName(current!))
            {
                try
                {
                    if ((File.GetAttributes(current!) & FileAttributes.ReparsePoint) != 0)
                        throw new IOException("请使用真实目录，不能通过联接或符号链接安装。\n" + current);
                }
                catch (FileNotFoundException) { }
                catch (DirectoryNotFoundException) { }
            }
        }

        // ProcessStartInfo 在 Framework 上仅提供 Arguments 字符串。按 Windows 的参数规则编码，
        // 不经过 cmd 或 PowerShell 表达式求值，保留空格、中文、括号和路径末尾的反斜杠。
        internal static string Arguments(params string[] values) => string.Join(" ", values.Select(Quote));

        private static string Quote(string value)
        {
            StringBuilder result = new StringBuilder("\"");
            int slashes = 0;
            foreach (char c in value)
            {
                if (c == '\\') { slashes++; continue; }
                result.Append('\\', c == '"' ? 2 * slashes + 1 : slashes);
                result.Append(c);
                slashes = 0;
            }
            return result.Append('\\', 2 * slashes).Append('"').ToString();
        }
    }
}
