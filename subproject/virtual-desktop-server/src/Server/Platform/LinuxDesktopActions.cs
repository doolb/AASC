using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Aasc.Streamer.Plugin.RemoteGamepad;

namespace VirtualDesktop.Server.Platform;

/// <summary>只操作当前普通用户的本地会话，不传递客户端路径、参数或登录凭据。</summary>
[SupportedOSPlatform("linux")]
internal sealed class LinuxDesktopActions : ISessionSecurityPlatform
{
    [DllImport("libc")] private static extern uint geteuid();
    private static readonly string? Session = Environment.GetEnvironmentVariable("XDG_SESSION_ID");
    private static bool NormalUser => geteuid() != 0;
    private static bool LocalSession => NormalUser && File.Exists("/usr/bin/loginctl") &&
        Session is { Length: > 0 and <= 32 } && Session.All(char.IsAsciiLetterOrDigit);
    public bool Available => NormalUser && (LocalSession || File.Exists("/usr/bin/pactl"));
    internal static bool CanLaunch => NormalUser && DesktopScreen.List().Length != 0;
    internal static bool CanSleep => LocalSession && File.Exists("/usr/bin/systemctl") &&
        File.Exists("/sys/power/state") && File.ReadAllText("/sys/power/state").Split(' ').Any(v => v.Trim() is "mem" or "freeze");

    private static string Query(string tool, params string[] args) =>
        Encoding.UTF8.GetString(LocalProcess.ReadAsync("/usr/bin/" + tool, args, 512 * 1024,
            CancellationToken.None, 2).ConfigureAwait(false).GetAwaiter().GetResult()).Trim();

    public bool? Locked()
    {
        if (!LocalSession) return null;
        string[] lines = Query("loginctl", "show-session", Session!, "--no-pager", "-p", "User",
            "-p", "Remote", "-p", "LockedHint", "-p", "Type", "-p", "Active").Split('\n');
        if (!lines.Contains("User=" + geteuid().ToString(CultureInfo.InvariantCulture)) ||
            !lines.Contains("Type=x11") || !lines.Contains("Remote=no") || !lines.Contains("Active=yes")) return null;
        if (lines.Contains("LockedHint=yes")) return true;
        return lines.Contains("LockedHint=no") ? false : null;
    }

    public bool RequestLock()
    {
        if (Locked() != false) return false;
        Query("loginctl", "lock-session", Session!, "--no-ask-password");
        return true;
    }

    internal static async Task SleepAsync()
    {
        if (!CanSleep || new LinuxDesktopActions().Locked() == null) throw new IOException("power_unavailable");
        await LocalProcess.ReadAsync("/usr/bin/systemctl", ["--no-ask-password", "suspend"], 1024,
            CancellationToken.None, 10);
    }

    public OutputMute? ReadOutput(string? id)
    {
        if (!NormalUser || !File.Exists("/usr/bin/pactl")) return null;
        string? selected = id == null ? Query("pactl", "get-default-sink") : null;
        using JsonDocument sinks = JsonDocument.Parse(Query("pactl", "--format=json", "list", "sinks"));
        foreach (JsonElement device in sinks.RootElement.EnumerateArray())
        {
            string name = device.GetProperty("name").GetString() ?? "";
            string key = device.GetProperty("index").GetUInt32().ToString(CultureInfo.InvariantCulture) + "/" + name;
            if (name.Length == 0 || (id == null ? name != selected : key != id)) continue;
            return new(key, device.GetProperty("mute").GetBoolean());
        }
        return null;
    }

    public bool SetMuted(string id, bool muted)
    {
        OutputMute? current = ReadOutput(id);
        if (current == null || current.Muted == muted) return false;
        // 输出编号与名称必须同时匹配，不会因默认输出变化而恢复另一台设备。
        Query("pactl", "set-sink-mute", current.Id.Split('/')[0], muted ? "1" : "0");
        return ReadOutput(id)?.Muted == muted;
    }

    internal static void Launch(ShortcutTarget item, Func<bool> current)
    {
        string path = item.Executable!;
        if (!CanLaunch || !Path.IsPathFullyQualified(path) || Path.GetFullPath(path) != path || path.Any(char.IsControl))
            throw new ShortcutFailure("shortcut_path");
        for (DirectoryInfo? parent = Directory.GetParent(path); parent != null; parent = parent.Parent)
            if (parent.Attributes.HasFlag(FileAttributes.ReparsePoint)) throw new ShortcutFailure("shortcut_path");
        if ((File.GetAttributes(path) & (FileAttributes.Directory | FileAttributes.ReparsePoint)) != 0)
            throw new ShortcutFailure("shortcut_path");
        using FileStream file = File.Open(path, FileMode.Open, FileAccess.Read, FileShare.Read);
        UnixFileMode mode = File.GetUnixFileMode(file.SafeFileHandle);
        if ((mode & (UnixFileMode.SetUser | UnixFileMode.SetGroup | UnixFileMode.GroupWrite | UnixFileMode.OtherWrite)) != 0 ||
            (mode & (UnixFileMode.UserExecute | UnixFileMode.GroupExecute | UnixFileMode.OtherExecute)) == 0 ||
            file.Length is < 4 or > 536870912) throw new ShortcutFailure("shortcut_path");
        Span<byte> magic = stackalloc byte[4];
        file.ReadExactly(magic);
        if (!magic.SequenceEqual("\u007fELF"u8)) throw new ShortcutFailure("shortcut_path");
        file.Position = 0;
        if (!Convert.ToHexString(SHA256.HashData(file)).Equals(item.Digest, StringComparison.OrdinalIgnoreCase))
            throw new ShortcutFailure("shortcut_changed");
        if (!current()) throw new ShortcutFailure("access_denied");
        string verified = $"/proc/{Environment.ProcessId}/fd/{file.SafeFileHandle.DangerousGetHandle()}";
        using Process? launched = Process.Start(new ProcessStartInfo(verified)
            { UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(path)! });
        if (launched == null) throw new ShortcutFailure("shortcut_unavailable");
    }
}
