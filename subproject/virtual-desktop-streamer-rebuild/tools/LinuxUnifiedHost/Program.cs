using System.Globalization;
using System.Runtime.InteropServices;
using Aasc.VirtualDesktop.Host;

if (!OperatingSystem.IsLinux()) return 2;
if (args.Contains("--help"))
{
    Console.WriteLine("""
        LinuxUnifiedHost [--account-stdin] [--encoder auto|libx264|h264_vaapi|h264_nvenc|h264_qsv]
          [--ffmpeg /path/to/ffmpeg] [--monitor 0] [--width 1920] [--height 1080] [--fps 60]
          [--kbps 20000] [--clipboard] [--measure] [--list]
        账号从一行标准输入或 VD_ACCOUNT 读取，多个账号以逗号分隔。需有权访问当前 DISPLAY。
        """);
    return 0;
}

try
{
    static void Report(string text) => Console.WriteLine($"{DateTimeOffset.Now:O} {text}");
    PlatformOptions options = new();
    bool stdin = false, list = false;
    for (int i = 0; i < args.Length; i++)
    {
        string Value() => ++i < args.Length ? args[i] : throw new ArgumentException("选项缺少值");
        int Number() => int.Parse(Value(), NumberStyles.None, CultureInfo.InvariantCulture);
        switch (args[i])
        {
            case "--account-stdin": stdin = true; break;
            case "--list": list = true; break;
            case "--measure": options = options with { Measure = true }; break;
            case "--clipboard": options = options with { Clipboard = true }; break;
            case "--monitor": options = options with { Monitor = Number() }; break;
            case "--width": options = options with { Width = Number() }; break;
            case "--height": options = options with { Height = Number() }; break;
            case "--fps": options = options with { Fps = Number() }; break;
            case "--kbps": options = options with { Kbps = Number() }; break;
            case "--encoder": options = options with { Encoder = Value() }; break;
            case "--ffmpeg": options = options with { Ffmpeg = Value() }; break;
            default: throw new ArgumentException("未知选项，请运行 --help");
        }
    }
    options.Validate();
    await using LinuxX11DesktopCaptureBackend desktop = new(options, Report);
    IReadOnlyList<DisplayDescriptor> displays = desktop.EnumerateDisplays();
    foreach (DisplayDescriptor item in displays)
        Report($"screen={item.Id} bounds={item.Width}x{item.Height}+{item.Left}+{item.Top} primary={item.IsPrimary}");
    if (displays.Count == 0) throw new IOException("无法访问 X11，请核对 DISPLAY、XAUTHORITY 和 XTEST");
    if (list) return 0;
    string? names = stdin ? await Console.In.ReadLineAsync() : Environment.GetEnvironmentVariable("VD_ACCOUNT");
    // FFmpeg 和音频子进程无须继承授权账号。
    Environment.SetEnvironmentVariable("VD_ACCOUNT", null);
    HostIdentity identity = UnifiedDesktopService.CreateIdentity((names ?? "").Split(','));
    // 小核数主机在 FFmpeg 重新拉起时，控制通道的同步接收和进程回收可能占满工作线程。
    // 为视频管道、PCM 采集、节拍发送和会话调度保留按需扩容的空间，避免等待线程池探测。
    ThreadPool.GetMinThreads(out int workers, out int completions);
    if (workers < 8) ThreadPool.SetMinThreads(8, completions);
    ThreadPool.GetMinThreads(out workers, out _);
    Report($"minimum worker threads={workers}");
    using CancellationTokenSource stop = new();
    using PosixSignalRegistration terminate = PosixSignalRegistration.Create(PosixSignal.SIGTERM, context =>
        { context.Cancel = true; stop.Cancel(); });
    Console.CancelKeyPress += (_, args) => { args.Cancel = true; stop.Cancel(); };
    await new UnifiedDesktopService(identity, options, Report).RunAsync(stop.Token);
    return 0;
}
catch (Exception error)
{
    Console.Error.WriteLine($"{error.GetType().Name} {error.Message}");
    return 1;
}
