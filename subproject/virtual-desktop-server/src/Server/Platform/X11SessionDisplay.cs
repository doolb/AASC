using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using Aasc.Streamer.Plugin.RemoteGamepad;
using Aasc.Streamer.Plugin.Sdk;

namespace VirtualDesktop.Server.Platform;

/// <summary>
/// 监视器必须有实际驱动的输出。单独扩展根窗口会导致 XTest 把副屏点击截在主屏边缘。
/// 只操作用户明确预留的虚拟输出，或没有任何实体输出的单屏 Xvnc。
/// </summary>
internal sealed class X11SessionDisplay(string reserved) : IHostSessionDisplayServices, IHostVirtualMonitorServices
{
    private sealed record Monitor(string Name, int Left, int Top, int Width, int Height, int MmW, int MmH, string Source, string Flags);
    private sealed record Output(string Name, string Connection, string Geometry, string Mode);
    private sealed record Layout(int W, int H, int MaxW, int MaxH, Monitor[] Monitors, Output[] Outputs)
    {
        internal bool Same(Layout current) => current.W == W && current.H == H &&
            Monitors.SequenceEqual(current.Monitors) && Outputs.SequenceEqual(current.Outputs);
    }
    private sealed class Lease(Layout basis, string output, string id, int width, int height)
    {
        internal readonly Layout Basis = basis;
        internal readonly string Output = output, Target = id, BaseName = id + "_base";
        internal readonly string Mode = "vd_" + Guid.NewGuid().ToString("N");
        internal readonly int Width = width, Height = height;
        internal Layout? Created;
        internal bool Registered, Attached, Applied, Split, Named;
    }

    private Lease? active;
    private bool Combined => reserved == "";
    private static readonly CultureInfo C = CultureInfo.InvariantCulture;
    internal static bool ValidVirtualOutput(string? name) => name is {Length: > 0 and <= 16} &&
        Regex.IsMatch(name, @"\A(?:DUMMY|VIRTUAL|Virtual-|VNC-)[0-9]{1,2}\z", RegexOptions.CultureInvariant);
    private static string Run(params string[] args) => Encoding.UTF8.GetString(
        LocalProcess.ReadAsync("/usr/bin/xrandr", args, 262144, CancellationToken.None, 3).ConfigureAwait(false).GetAwaiter().GetResult());

    private static int Value(Match match, int index) => int.Parse(match.Groups[index].Value, C);
    private static Layout Query()
    {
        _ = X11Connection.Display;
        string[] lines = Run("--current").Split('\n');
        Match size = Regex.Match(lines[0], @"current (\d+) x (\d+), maximum (\d+) x (\d+)");
        if (!size.Success) throw new IOException("unsupported");
        List<Output> outputs = [];
        foreach (string line in lines.Skip(1))
        {
            Match item = Regex.Match(line, @"^([^\s]+) (connected|disconnected|unknown connection)(?: primary)?(?: (\d+x\d+[+-]\d+[+-]\d+))?");
            if (item.Success)
            {
                outputs.Add(new(item.Groups[1].Value, item.Groups[2].Value, item.Groups[3].Value, ""));
                continue;
            }
            if (outputs.Count != 0 && line.Contains('*') && line.StartsWith(' '))
                outputs[^1] = outputs[^1] with { Mode = line.Trim().Split(' ')[0] };
        }
        string[] listed = Run("--listactivemonitors").Split('\n', StringSplitOptions.RemoveEmptyEntries);
        if (listed.Length is < 2 or > 65 || outputs.Count is 0 or > 128) throw new IOException("unsupported");
        List<Monitor> monitors = [];
        foreach (string line in listed.Skip(1))
        {
            Match m = Regex.Match(line, @"^\s*\d+:\s+([+*]*)([^\s]+)\s+(\d+)/(\d+)x(\d+)/(\d+)([+-]\d+)([+-]\d+)\s*(.*)$");
            if (!m.Success) throw new IOException("unsupported");
            monitors.Add(new(m.Groups[2].Value, Value(m, 7), Value(m, 8), Value(m, 3), Value(m, 5), Value(m, 4),
                Value(m, 6), m.Groups[9].Value.Trim(), m.Groups[1].Value));
        }
        return new(Value(size, 1), Value(size, 2), Value(size, 3), Value(size, 4),
            monitors.OrderBy(m => m.Name, StringComparer.Ordinal).ToArray(), outputs.OrderBy(o => o.Name, StringComparer.Ordinal).ToArray());
    }

    private string? Select(Layout layout)
    {
        if (!Combined)
        {
            if (!ValidVirtualOutput(reserved) || layout.Monitors.Length >= 64 ||
                !layout.Outputs.Any(o => o.Name != reserved && o.Geometry != "")) return null;
            return layout.Outputs.Any(o => o.Name == reserved && o.Mode == "" && o.Geometry == "") ? reserved : null;
        }
        if (layout.Monitors is not [Monitor original] || layout.Outputs is not [Output source] ||
            !Regex.IsMatch(source.Name, @"\AVNC-[0-9]{1,2}\z") || source.Name != original.Source ||
            !original.Flags.Contains('+') || original.Name != source.Name || original.Left != 0 || original.Top != 0 ||
            original.Width != layout.W || original.Height != layout.H || source.Mode != $"{layout.W}x{layout.H}" ||
            source.Geometry != $"{source.Mode}+0+0") return null;
        return source.Name;
    }

    private static VirtualMonitorState Failure(string reason) => new() { Supported = true, Error = reason };

    public VirtualMonitorState GetVirtualMonitorState()
    {
        try
        {
            Layout state = Query();
            if (active == null && Select(state) == null) return Failure("unsupported");
            if (active != null && active.Created?.Same(state) != true) return Failure("monitor_ownership_conflict");
            return new()
            {
                Supported = true, ServiceReady = true,
                Outputs = state.Monitors.Select((m, i) => new VirtualMonitorOutput
                {
                    Name = "屏幕 " + (i + 1), Target = m.Name, Owned = m.Name == active?.Target,
                    VendorMonitor = m.Name == active?.Target, Valid = true, Width = m.Width, Height = m.Height
                }).ToArray()
            };
        }
        catch (Exception) { return Failure("unsupported"); }
    }

    private static string Size(int width, int height) => string.Create(C, $"{width}x{height}");
    private static string Geometry(int width, int height, int mmW, int mmH, int left) =>
        string.Create(C, $"{width}/{mmW}x{height}/{mmH}+{left}+0");

    private void Apply(Lease value)
    {
        value.Created = null;
        Layout before = value.Basis;
        int totalW = before.W + value.Width, totalH = Math.Max(before.H, value.Height);
        if (totalW > Math.Min(before.MaxW, 32767) || totalH > Math.Min(before.MaxH, 32767) || (long)totalW * totalH > 67108864)
            throw new ArgumentException("invalid_monitor_size");
        int w = Combined ? totalW : value.Width, h = Combined ? totalH : value.Height;
        string Number(int n) => n.ToString(C);
        string clock = (((w + 160L) * (h + 30) * 60) / 1000000d).ToString("F4", C);
        if (!before.Same(Query())) throw new InvalidDataException("display_topology_changing");
        Run("--newmode", value.Mode, clock, Number(w), Number(w + 48), Number(w + 80), Number(w + 160),
            Number(h), Number(h + 3), Number(h + 9), Number(h + 30), "-hsync", "+vsync");
        value.Registered = true;
        Run("--addmode", value.Output, value.Mode);
        value.Attached = true;
        if (!before.Same(Query())) throw new InvalidDataException("display_topology_changing");
        Run("--output", value.Output, "--mode", value.Mode, "--pos", Size(Combined ? 0 : before.W, 0), "--fb", Size(totalW, totalH));
        value.Applied = true;
        if (Combined)
        {
            Monitor m = before.Monitors.Single();
            Run("--setmonitor", value.BaseName, Geometry(m.Width, m.Height, m.MmW, m.MmH, 0), value.Output);
            value.Split = true;
        }
        Run("--setmonitor", value.Target, Geometry(value.Width, value.Height, (int)Math.Round(value.Width * 25.4 / 96),
            (int)Math.Round(value.Height * 25.4 / 96), before.W), Combined ? "none" : value.Output);
        value.Named = true;
        Layout next = Query();
        if (next.W != totalW || next.H != totalH || next.Monitors.Length != before.Monitors.Length + 1 ||
            !next.Monitors.Any(m => m.Name == value.Target && m.Left == before.W && m.Top == 0 && m.Width == value.Width && m.Height == value.Height) ||
            !next.Outputs.Any(o => o.Name == value.Output && o.Mode == value.Mode) ||
            !next.Outputs.Where(o => o.Name != value.Output).SequenceEqual(before.Outputs.Where(o => o.Name != value.Output)) ||
            !DesktopScreen.List().Any(screen => screen.Left == before.W && screen.Top == 0 && screen.Width == value.Width && screen.Height == value.Height))
            throw new InvalidDataException("monitor_mode_unconfirmed");
        value.Created = next;
    }

    private void Undo(Lease value)
    {
        Layout before = value.Basis;
        Layout live = Query();
        // 只在尺寸、输出、原屏与本次新增的随机模式全部吻合时回收。不要对热插拔后的同名设备下发模式。
        if (value.Created != null && !value.Created.Same(live) ||
            value.Applied && (!live.Outputs.Any(o => o.Name == value.Output && o.Mode == value.Mode) ||
                !live.Outputs.Where(o => o.Name != value.Output).SequenceEqual(before.Outputs.Where(o => o.Name != value.Output))))
            throw new InvalidDataException("monitor_ownership_conflict");
        if (value.Named) { Run("--delmonitor", value.Target); value.Named = false; }
        if (value.Split) { Run("--delmonitor", value.BaseName); value.Split = false; }
        if (value.Applied)
        {
            if (Combined) Run("--output", value.Output, "--mode", before.Outputs.Single().Mode, "--pos", "0x0", "--fb", Size(before.W, before.H));
            else Run("--output", value.Output, "--off", "--fb", Size(before.W, before.H));
            value.Applied = false;
        }
        if (value.Attached) { Run("--delmode", value.Output, value.Mode); value.Attached = false; }
        if (value.Registered) { Run("--rmmode", value.Mode); value.Registered = false; }
        if (!before.Same(Query())) throw new InvalidDataException("monitor_restore_pending");
    }

    private VirtualMonitorState Change(string? target, int width, int height, bool end)
    {
        try
        {
            if (!end) VirtualMonitorOptions.Normalize("manual", width, height);
            Lease? old = active;
            if (target != old?.Target) return Failure("monitor_ownership_conflict");
            Layout before = old?.Basis ?? Query();
            string? output = Select(before);
            if (output == null) return Failure("unsupported");
            if (old != null) { Undo(old); active = null; }
            if (end) return GetVirtualMonitorState();
            Lease next = new(before, output, target ?? "AASC_" + Guid.NewGuid().ToString("N"), width, height);
            try { Apply(next); active = next; }
            catch
            {
                Undo(next);
                // 失败时先恢复此前已确认的副屏尺寸，让控制端可以继续结束同一次会话。
                if (old != null)
                {
                    try { Apply(old); active = old; }
                    catch { Undo(old); throw new InvalidDataException("monitor_restore_pending"); }
                }
                throw;
            }
            return GetVirtualMonitorState();
        }
        catch (ArgumentException) { return Failure("invalid_monitor_size"); }
        catch (InvalidDataException ex) { return Failure(ex.Message); }
        catch (Exception) { return Failure("monitor_operation_failed"); }
    }

    public VirtualMonitorState AddSessionDisplay(int width, int height) => Change(null, width, height, false);
    public VirtualMonitorState SetSessionDisplay(string target, int width, int height) => Change(target, width, height, false);
    public VirtualMonitorState RemoveSessionDisplay(string target) => Change(target, 0, 0, true);

    // 仅支持会话临时输出，不永久修改硬件配置。
    public VirtualMonitorState EnsureVirtualMonitor(int width, int height) => Failure("unsupported");
    public VirtualMonitorState AddVirtualMonitor(int width, int height) => Failure("unsupported");
    public VirtualMonitorState RemoveVirtualMonitor(string target) => Failure("unsupported");
    public VirtualMonitorState SetVirtualMonitorMode(string target, int width, int height) => Failure("unsupported");
}
