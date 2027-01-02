using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using Aasc.Streamer.Plugin.RemoteGamepad;

namespace VirtualDesktop.Server.Platform;

/// <summary>
/// Linux X11 动态分辨率后端：通过 XRandR 查询与动态切换显示模式，不写入任何持久化 X11 配置文件。
/// 主屏不支持目标精确分辨率时，可在 XRandR 帧缓冲上限内注册临时 CVT 模式，并在恢复/销毁时清理。
/// </summary>
internal sealed class X11DisplayResolutionBackend : ICustomDisplayResolutionBackend
{
    private sealed record ParsedMode(string Name, int Width, int Height, int RefreshRate, bool Current);
    private sealed record ParsedOutput(string Name, bool Connected, bool Primary, string Geometry, List<ParsedMode> Modes);
    private sealed record ParsedLayout(int Width, int Height, int MaxWidth, int MaxHeight, List<ParsedOutput> Outputs);

    private static readonly CultureInfo C = CultureInfo.InvariantCulture;
    private static readonly Regex ScreenLine = new(@"current (\d+) x (\d+), maximum (\d+) x (\d+)", RegexOptions.CultureInvariant);
    private static readonly Regex OutputLine = new(@"^([^\s]+) (connected|disconnected|unknown connection)( primary)?(?: (\d+x\d+[+-]\d+[+-]\d+))?", RegexOptions.CultureInvariant);
    private static readonly Regex ModeLine = new(@"^\s+([^\s]+)\s+(.+)$", RegexOptions.CultureInvariant);
    private static readonly Regex SizePattern = new(@"\A(\d+)x(\d+)", RegexOptions.CultureInvariant);
    private static readonly Regex RateToken = new(@"(\d+(?:\.\d+)?)([*+]?)", RegexOptions.CultureInvariant);

    private readonly object gate = new();
    private readonly List<(string Output, string ModeName)> createdModes = [];

    public bool Supported
    {
        get
        {
            if (!OperatingSystem.IsLinux() || !File.Exists("/usr/bin/xrandr")) return false;
            try
            {
                _ = X11Connection.Display;
                return true;
            }
            catch (Exception) { return false; }
        }
    }

    private static string RunXrandr(params string[] args) => Encoding.UTF8.GetString(
        LocalProcess.ReadAsync("/usr/bin/xrandr", args, 262144, CancellationToken.None, 4)
            .ConfigureAwait(false).GetAwaiter().GetResult());

    private static ParsedLayout? QueryLayout()
    {
        try
        {
            _ = X11Connection.Display;
            string[] lines = RunXrandr("--current").Split('\n');
            if (lines.Length == 0) return null;
            Match screen = ScreenLine.Match(lines[0]);
            if (!screen.Success) return null;

            List<ParsedOutput> outputs = [];
            ParsedOutput? currentOutput = null;
            foreach (string rawLine in lines.Skip(1))
            {
                if (string.IsNullOrWhiteSpace(rawLine)) continue;
                Match om = OutputLine.Match(rawLine);
                if (om.Success)
                {
                    currentOutput = new ParsedOutput(
                        om.Groups[1].Value,
                        om.Groups[2].Value == "connected",
                        om.Groups[3].Success,
                        om.Groups[4].Value,
                        []);
                    outputs.Add(currentOutput);
                    continue;
                }
                if (currentOutput == null || !rawLine.StartsWith(' ')) continue;
                Match mm = ModeLine.Match(rawLine);
                if (!mm.Success) continue;
                string modeName = mm.Groups[1].Value;
                Match sm = SizePattern.Match(modeName);
                int w, h;
                if (sm.Success)
                {
                    w = int.Parse(sm.Groups[1].Value, C);
                    h = int.Parse(sm.Groups[2].Value, C);
                }
                else if (TryParseCustomModeSize(modeName, out int cw, out int ch))
                {
                    w = cw;
                    h = ch;
                }
                else
                {
                    continue;
                }
                if (w < 640 || h < 480 || w > 7680 || h > 4320 || (w & 1) != 0 || (h & 1) != 0) continue;

                foreach (Match rm in RateToken.Matches(mm.Groups[2].Value))
                {
                    if (!double.TryParse(rm.Groups[1].Value, NumberStyles.Float, C, out double hzDouble)) continue;
                    int hz = Math.Max(1, (int)Math.Round(hzDouble));
                    bool isCurrent = rm.Groups[2].Value.Contains('*');
                    currentOutput.Modes.Add(new ParsedMode(modeName, w, h, hz, isCurrent));
                }
            }

            return new ParsedLayout(
                int.Parse(screen.Groups[1].Value, C),
                int.Parse(screen.Groups[2].Value, C),
                int.Parse(screen.Groups[3].Value, C),
                int.Parse(screen.Groups[4].Value, C),
                outputs);
        }
        catch (Exception) { return null; }
    }

    private static bool TryParseCustomModeSize(string modeName, out int width, out int height)
    {
        width = height = 0;
        // 格式：vd_res_<width>x<height>_<shortId>
        Match m = Regex.Match(modeName, @"\Avd_res_(\d+)x(\d+)_[0-9a-f]+\z", RegexOptions.CultureInvariant);
        if (!m.Success) return false;
        width = int.Parse(m.Groups[1].Value, C);
        height = int.Parse(m.Groups[2].Value, C);
        return true;
    }

    private static DisplayModeInfo[] ConvertModes(ParsedOutput output)
    {
        List<DisplayModeInfo> list = [];
        HashSet<long> seen = [];
        foreach (ParsedMode m in output.Modes)
        {
            long key = ((long)m.Width << 32) | ((long)m.Height << 12) | (uint)(m.RefreshRate & 0xFFF);
            if (seen.Add(key)) list.Add(new DisplayModeInfo(m.Width, m.Height, m.RefreshRate));
        }
        return list.ToArray();
    }

    private static DisplayModeInfo ReadCurrentMode(ParsedOutput output)
    {
        ParsedMode? active = output.Modes.FirstOrDefault(m => m.Current);
        if (active != null) return new DisplayModeInfo(active.Width, active.Height, active.RefreshRate);
        Match gm = SizePattern.Match(output.Geometry);
        if (gm.Success) return new DisplayModeInfo(int.Parse(gm.Groups[1].Value, C), int.Parse(gm.Groups[2].Value, C), 60);
        return default;
    }

    private static ParsedOutput? FindPrimary(ParsedLayout layout) =>
        layout.Outputs.FirstOrDefault(o => o.Primary && o.Geometry.Length > 0)
        ?? layout.Outputs.FirstOrDefault(o => o.Connected && o.Geometry.Length > 0)
        ?? layout.Outputs.FirstOrDefault(o => o.Geometry.Length > 0);

    public bool TryReadPrimary(out string deviceName, out DisplayModeInfo current, out DisplayModeInfo[] modes)
    {
        deviceName = "";
        current = default;
        modes = [];
        if (!Supported) return false;
        ParsedLayout? layout = QueryLayout();
        ParsedOutput? primary = layout == null ? null : FindPrimary(layout);
        if (primary == null) return false;
        deviceName = primary.Name;
        current = ReadCurrentMode(primary);
        modes = ConvertModes(primary);
        return current.Valid;
    }

    public DisplayModeInfo[] EnumerateModes(string deviceName)
    {
        if (!Supported || string.IsNullOrEmpty(deviceName)) return [];
        ParsedLayout? layout = QueryLayout();
        ParsedOutput? output = layout?.Outputs.FirstOrDefault(o => string.Equals(o.Name, deviceName, StringComparison.Ordinal));
        return output == null ? [] : ConvertModes(output);
    }

    public bool ApplyDynamicMode(string deviceName, DisplayModeInfo target, out DisplayModeInfo actual)
    {
        actual = default;
        if (!Supported || string.IsNullOrEmpty(deviceName) || !target.Valid) return false;
        ParsedLayout? layout = QueryLayout();
        ParsedOutput? output = layout?.Outputs.FirstOrDefault(o => string.Equals(o.Name, deviceName, StringComparison.Ordinal));
        if (output == null) return false;

        int wantHz = target.RefreshRate > 0 ? target.RefreshRate : 60;
        ParsedMode? chosen = output.Modes
            .Where(m => m.Width == target.Width && m.Height == target.Height)
            .OrderBy(m => Math.Abs(m.RefreshRate - wantHz))
            .FirstOrDefault();
        if (chosen == null) return false;

        try
        {
            List<string> args = ["--output", deviceName, "--mode", chosen.Name];
            if (chosen.RefreshRate > 0)
            {
                args.Add("--rate");
                args.Add(chosen.RefreshRate.ToString(C));
            }
            // 单输出场景同步刷新根帧缓冲尺寸，避免残留旧的大尺寸或裁剪边界。
            if (layout!.Outputs.Count(o => o.Geometry.Length > 0) == 1)
            {
                args.Add("--fb");
                args.Add($"{target.Width}x{target.Height}");
            }
            RunXrandr(args.ToArray());
        }
        catch (Exception)
        {
            // 部分 X11 驱动（如 Xvnc）不接受 --rate 参数，退回仅指定 --mode 重试。
            try { RunXrandr("--output", deviceName, "--mode", chosen.Name); }
            catch (Exception) { return false; }
        }

        ParsedLayout? after = QueryLayout();
        ParsedOutput? updated = after?.Outputs.FirstOrDefault(o => string.Equals(o.Name, deviceName, StringComparison.Ordinal));
        if (updated == null) return false;
        actual = ReadCurrentMode(updated);
        return actual.Width == target.Width && actual.Height == target.Height;
    }

    public bool TryApplyCustomMode(string deviceName, int width, int height, out DisplayModeInfo actual)
    {
        actual = default;
        if (!Supported || string.IsNullOrEmpty(deviceName)) return false;
        if (width < 640 || height < 480 || width > 7680 || height > 4320 || (width & 1) != 0 || (height & 1) != 0)
            return false;

        ParsedLayout? layout = QueryLayout();
        ParsedOutput? output = layout?.Outputs.FirstOrDefault(o => string.Equals(o.Name, deviceName, StringComparison.Ordinal));
        if (layout == null || output == null) return false;
        if (width > layout.MaxWidth || height > layout.MaxHeight || (long)width * height > 67108864)
            return false;

        string modeName = $"vd_res_{width}x{height}_{Guid.NewGuid().ToString("N")[..8]}";
        string Num(int n) => n.ToString(C);
        string clock = (((width + 160L) * (height + 30) * 60) / 1000000d).ToString("F4", C);
        bool registered = false, attached = false;
        try
        {
            RunXrandr("--newmode", modeName, clock,
                Num(width), Num(width + 48), Num(width + 80), Num(width + 160),
                Num(height), Num(height + 3), Num(height + 9), Num(height + 30),
                "-hsync", "+vsync");
            registered = true;
            RunXrandr("--addmode", deviceName, modeName);
            attached = true;
            List<string> args = ["--output", deviceName, "--mode", modeName];
            if (layout.Outputs.Count(o => o.Geometry.Length > 0) == 1)
            {
                args.Add("--fb");
                args.Add($"{width}x{height}");
            }
            RunXrandr(args.ToArray());

            ParsedLayout? after = QueryLayout();
            ParsedOutput? updated = after?.Outputs.FirstOrDefault(o => string.Equals(o.Name, deviceName, StringComparison.Ordinal));
            if (updated == null) throw new IOException("xrandr_verify_failed");
            actual = ReadCurrentMode(updated);
            if (actual.Width != width || actual.Height != height)
                throw new IOException("xrandr_mode_mismatch");

            lock (gate) createdModes.Add((deviceName, modeName));
            return true;
        }
        catch (Exception)
        {
            if (attached) { try { RunXrandr("--delmode", deviceName, modeName); } catch (Exception) { } }
            if (registered) { try { RunXrandr("--rmmode", modeName); } catch (Exception) { } }
            return false;
        }
    }

    public bool SetPrimaryDisplay(string targetDeviceName)
    {
        if (!Supported || string.IsNullOrEmpty(targetDeviceName)) return false;
        try
        {
            RunXrandr("--output", targetDeviceName, "--primary");
            return true;
        }
        catch (Exception) { return false; }
    }

    public void CleanupUnusedModes()
    {
        List<(string Output, string ModeName)> snapshot;
        lock (gate)
        {
            if (createdModes.Count == 0) return;
            snapshot = [.. createdModes];
        }
        ParsedLayout? live = QueryLayout();
        HashSet<string> inUse = [];
        if (live != null)
        {
            foreach (ParsedOutput o in live.Outputs)
                foreach (ParsedMode m in o.Modes)
                    if (m.Current) inUse.Add(o.Name + "|" + m.Name);
        }

        List<(string Output, string ModeName)> remaining = [];
        foreach ((string output, string modeName) in snapshot)
        {
            if (inUse.Contains(output + "|" + modeName))
            {
                remaining.Add((output, modeName));
                continue;
            }
            try { RunXrandr("--delmode", output, modeName); } catch (Exception) { }
            try { RunXrandr("--rmmode", modeName); } catch (Exception) { }
        }
        lock (gate)
        {
            createdModes.Clear();
            createdModes.AddRange(remaining);
        }
    }
}
