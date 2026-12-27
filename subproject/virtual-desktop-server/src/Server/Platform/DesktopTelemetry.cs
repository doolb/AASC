using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;

namespace VirtualDesktop.Server.Platform;

/// <summary>只在获得遥测授权后采集整机指标。缺少驱动、计数器或窗口管理器时只省略对应项。</summary>
internal sealed class DesktopTelemetry : IDisposable
{
    private readonly RtssSampler rtss = new();
    private readonly GpuCounters? gpu = OperatingSystem.IsWindows() ? Probe(() => new GpuCounters()) : null;
    private (ulong Idle, ulong Total)? previous;

    internal sealed record Reading(double? CpuPercent, ulong? MemoryUsedBytes, ulong? MemoryTotalBytes,
        string? ForegroundApp, double? ForegroundFps, string? FpsStatus, double VideoFps, double VideoKbps,
        double? GpuPercent, ulong? GpuMemoryUsedBytes, ulong? GpuMemoryTotalBytes, string? GpuName,
        double? GpuPowerWatts, string Scope = "system");
    internal sealed record Graphics(double? Usage, ulong? Used, ulong? Total, string? Name, double? Watts = null);

    [DllImport("kernel32.dll")]
    private static extern bool GetSystemTimes(out ulong idle, out ulong kernel, out ulong user);
    [DllImport("kernel32.dll")]
    private static extern bool GlobalMemoryStatusEx(ref MemoryStatus status);
    [DllImport("user32.dll")] private static extern nint GetForegroundWindow();
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(nint window, out uint processId);
    [StructLayout(LayoutKind.Sequential)]
    private struct MemoryStatus
    {
        internal uint Size, Load;
        internal ulong Physical, Available, Swap, FreeSwap, Virtual, FreeVirtual, Extended;
    }

    private static T? Probe<T>(Func<T> read)
    {
        try { return read(); }
        catch (Exception error) when (error is IOException or InvalidDataException or UnauthorizedAccessException or
            System.ComponentModel.Win32Exception or InvalidOperationException or ArgumentException or FormatException or
            DllNotFoundException or EntryPointNotFoundException or OverflowException or NotSupportedException) { return default; }
    }

    private static (ulong Idle, ulong Total)? Processor()
    {
        if (OperatingSystem.IsWindows())
            return GetSystemTimes(out ulong idle, out ulong kernel, out ulong user) ? (idle, kernel + user) : null;
        return ParseCpu(File.ReadLines("/proc/stat").First());
    }

    internal static (ulong Idle, ulong Total)? ParseCpu(string line)
    {
        // guest/guest_nice 已包含在 user/nice，避免重复计数。iowait 计入空闲时钟。
        string[] values = line.Split(' ', StringSplitOptions.RemoveEmptyEntries);
        if (values.Length < 6 || values[0] != "cpu") return null;
        ulong idle = 0, total = 0;
        for (int i = 1; i <= 8 && i < values.Length; i++)
        {
            if (!ulong.TryParse(values[i], NumberStyles.None, CultureInfo.InvariantCulture, out ulong value)) return null;
            total = checked(total + value);
            if (i is 4 or 5) idle += value;
        }
        return (idle, total);
    }

    private static (ulong? Used, ulong? Total) Memory()
    {
        if (OperatingSystem.IsWindows())
        {
            MemoryStatus memory = new() { Size = (uint)Marshal.SizeOf<MemoryStatus>() };
            return GlobalMemoryStatusEx(ref memory) && memory.Physical >= memory.Available
                ? (memory.Physical - memory.Available, memory.Physical) : default;
        }
        ulong? total = null, available = null;
        foreach (string line in File.ReadLines("/proc/meminfo").Take(12))
        {
            string[] fields = line.Split(' ', StringSplitOptions.RemoveEmptyEntries);
            if (fields.Length != 3 || fields[2] != "kB" || !ulong.TryParse(fields[1], out ulong kb)) continue;
            if (fields[0] == "MemTotal:") total = checked(kb * 1024);
            if (fields[0] == "MemAvailable:") available = checked(kb * 1024);
        }
        return (total >= available ? total - available : null, total);
    }

    private static uint Foreground()
    {
        if (OperatingSystem.IsWindows())
        {
            nint window = GetForegroundWindow();
            return window != 0 && GetWindowThreadProcessId(window, out uint pid) != 0 ? pid : 0;
        }
        using X11Connection x11 = new(false);
        return x11.ForegroundProcess();
    }

    private static string? ProcessName(uint pid)
    {
        if (pid is 0 or > int.MaxValue) return null;
        using Process process = Process.GetProcessById((int)pid);
        string name = process.ProcessName;
        return name.Length is > 0 and <= 128 && !name.Any(c => char.IsControl(c) || c is '/' or '\\') ? name : null;
    }

    private static double? Number(string value) =>
        double.TryParse(value, NumberStyles.Float, CultureInfo.InvariantCulture, out double d) && d >= 0 && double.IsFinite(d) ? d : null;
    private static ulong? Megabytes(string value) =>
        ulong.TryParse(value, out ulong mb) && mb <= 1048576 ? mb * 1048576 : null;

    internal static Graphics? Nvidia(string output)
    {
        string[]? fields = output.Split('\n', StringSplitOptions.RemoveEmptyEntries).FirstOrDefault()?.Split(',', StringSplitOptions.TrimEntries);
        if (fields is not { Length: 5 } || fields[0].Length is < 1 or > 128 || fields[0].Any(char.IsControl)) return null;
        double? percent = Number(fields[1]);
        return new(percent <= 100 ? percent : null, Megabytes(fields[2]), Megabytes(fields[3]), fields[0], Number(fields[4]));
    }

    private Graphics? LocalGpu()
    {
        if (OperatingSystem.IsWindows())
        {
            if (gpu == null) return null;
            (double? percent, ulong? used) = gpu.Read();
            return percent != null || used != null ? new(percent, used, null, "Windows GPU 引擎") : null;
        }
        foreach (string card in Directory.EnumerateDirectories("/sys/class/drm", "card*").Order().Take(64))
        {
            if (!uint.TryParse(Path.GetFileName(card).AsSpan(4), NumberStyles.None, CultureInfo.InvariantCulture, out _)) continue;
            string device = Path.Combine(card, "device");
            ulong? Read(string key) => Probe<ulong?>(() =>
                ulong.TryParse(File.ReadAllText(Path.Combine(device, key)).Trim(), out ulong n) ? n : null);
            ulong? busy = Read("gpu_busy_percent"), total = Read("mem_info_vram_total");
            if (busy == null && total == null) continue;
            return new(busy <= 100 ? (double?)busy : null, Read("mem_info_vram_used"), total, "DRM " + Path.GetFileName(card));
        }
        return null;
    }

    private async Task<Graphics?> GraphicsAsync(CancellationToken cancel)
    {
        string smi = OperatingSystem.IsWindows() ? Path.Combine(Environment.SystemDirectory, "nvidia-smi.exe") : "/usr/bin/nvidia-smi";
        if (File.Exists(smi))
        {
            try
            {
                byte[] data = await LocalProcess.ReadAsync(smi,
                    ["--query-gpu=name,utilization.gpu,memory.used,memory.total,power.draw", "--format=csv,noheader,nounits"],
                    8192, cancel, 2);
                if (Nvidia(Encoding.UTF8.GetString(data)) is { } reading) return reading;
            }
            catch (Exception e) when (!cancel.IsCancellationRequested && e is IOException or InvalidDataException or
                OperationCanceledException or System.ComponentModel.Win32Exception or UnauthorizedAccessException or InvalidOperationException) { }
        }
        return Probe(LocalGpu);
    }

    internal void Begin() => previous = Probe(Processor);

    internal async Task<Reading> ReadAsync(double videoFps, double videoKbps, CancellationToken cancel)
    {
        double? cpu = null;
        (ulong Idle, ulong Total)? current = Probe(Processor);
        if (previous is { } before && current is { } after && after.Total > before.Total && after.Idle >= before.Idle)
            cpu = Math.Clamp(100 * (1 - (double)(after.Idle - before.Idle) / (after.Total - before.Total)), 0, 100);
        previous = current;
        (ulong? used, ulong? total) = Probe(Memory);
        uint pid = Probe(Foreground);
        string? foreground = Probe(() => ProcessName(pid));
        (double? fps, string? source) = OperatingSystem.IsWindows() && foreground != null
            ? Probe(() => rtss.Read(pid, ProcessTree.Descendants(pid))) : default;
        Graphics? graphics = await GraphicsAsync(cancel);
        return new(cpu, used, total, foreground, fps, source, videoFps, videoKbps, graphics?.Usage,
            graphics?.Used, graphics?.Total, graphics?.Name, graphics?.Watts);
    }

    public void Dispose() => gpu?.Dispose();
}
