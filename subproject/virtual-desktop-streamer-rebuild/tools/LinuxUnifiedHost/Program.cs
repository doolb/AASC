using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Runtime.Serialization.Json;
using System.Security.Cryptography;
using System.Text;
using Aasc.Streamer.Plugin.RemoteGamepad;
using Aasc.VirtualDesktop.Host;
using Aasc.LinuxUnifiedHost;
using VirtualDesktop.Server.Platform;

if (!OperatingSystem.IsLinux()) return 2;
if (args.Length>0 && args[0]=="--native")
{
    // 本机管理独立于 X11 和桌面账号，具体策略与操作由 BrowserMedia 实现。
    string? media=FindBrowserMediaBinary();
    if (media==null){Console.Error.WriteLine("找不到 BrowserMedia，请先安装原生网关组件");return 2;}
    var start=new ProcessStartInfo(media){UseShellExecute=false};
    start.Environment.Remove("VD_ACCOUNT");
    foreach(string value in args)start.ArgumentList.Add(value);
    using var process=Process.Start(start)??throw new IOException("无法启动本地管理命令");
    using var finish=PosixSignalRegistration.Create(PosixSignal.SIGTERM,ctx=>{
        ctx.Cancel=true;
        if(!process.HasExited)NativeHostSignal.Terminate(process.Id);
    });
    ConsoleCancelEventHandler handler=(_,e)=>{e.Cancel=true;if(!process.HasExited)NativeHostSignal.Terminate(process.Id);};
    Console.CancelKeyPress+=handler;
    try{await process.WaitForExitAsync();return process.ExitCode;}
    finally{Console.CancelKeyPress-=handler;}
}
if (args.Contains("--help"))
{
    Console.WriteLine("""
        LinuxUnifiedHost [--account-stdin] [--encoder auto|libx264|h264_vaapi|h264_nvenc|h264_qsv]
          [--ffmpeg /path/to/ffmpeg] [--monitor 0] [--width 1920] [--height 1080] [--fps 60]
          [--kbps 20000] [--clipboard|--no-clipboard] [--measure] [--list]
          [--plugin-address 127.0.0.1|本机私有IPv4] [--plugin-dir 私有配置目录]
          [--join [--relay WSS] [--pin ca|SHA256] [--name NAME] [--no-browser]]
        指定 --plugin-address 才开启融合与办公。插件默认端口 38960，局域网明文仅限受信网络。
        使用 --join 可一键准备插件令牌与 BrowserMedia 并启动公网扫码入网。
        使用 --native --help 管理 VNC、RDP 和手机网关，独立于 X11。
        未显式设置 DISPLAY 时自动发现当前用户可用的本机 X11 会话（如 :0 / :1）。
        账号从一行标准输入或 VD_ACCOUNT 读取，多个账号以逗号分隔。
        """);
    return 0;
}

try
{
    static void Report(string text) => Console.WriteLine($"{DateTimeOffset.Now:O} {text}");
    PlatformOptions options = new(Clipboard: File.Exists("/usr/bin/xclip"));
    bool stdin = false, list = false, join = false, noBrowser = false;
    string? pluginAddress = null, pluginDirectory = null, relayUrl = null, relayPin = null, hostName = null;
    for (int i = 0; i < args.Length; i++)
    {
        string Value() => ++i < args.Length ? args[i] : throw new ArgumentException("选项缺少值");
        int Number() => int.Parse(Value(), NumberStyles.None, CultureInfo.InvariantCulture);
        switch (args[i])
        {
            case "--account-stdin": stdin = true; break;
            case "--plugin-address": pluginAddress = Value(); break;
            case "--plugin-dir": pluginDirectory = Value(); break;
            case "--join": join = true; break;
            case "--relay": relayUrl = Value(); break;
            case "--pin": relayPin = Value(); break;
            case "--name": hostName = Value(); break;
            case "--no-browser": noBrowser = true; break;
            case "--list": list = true; break;
            case "--measure": options = options with { Measure = true }; break;
            case "--clipboard": options = options with { Clipboard = true }; break;
            case "--no-clipboard": options = options with { Clipboard = false }; break;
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
    if (join)
    {
        return await RunPublicJoinAsync(pluginDirectory, relayUrl, relayPin, hostName, noBrowser);
    }
    if (pluginAddress == null && pluginDirectory != null) throw new ArgumentException("请指定 --plugin-address");
    options.Validate();
    // 未显式指定 DISPLAY 时，自动发现并绑定当前用户有权访问的本机 X11 会话（支持 SDDM /tmp/xauth_* 的 :0 与 ~/.Xauthority 的 :1）。
    DiscoveredX11Display? autoDisplay = X11Connection.EnsureActiveDisplay(null);
    if (autoDisplay != null) Report($"x11 display={autoDisplay.Display} size={autoDisplay.Width}x{autoDisplay.Height}");
    await using LinuxX11DesktopCaptureBackend desktop = new(options, Report);
    IReadOnlyList<DisplayDescriptor> displays = desktop.EnumerateDisplays();
    foreach (DisplayDescriptor item in displays)
        Report($"screen={item.Id} bounds={item.Width}x{item.Height}+{item.Left}+{item.Top} primary={item.IsPrimary}");
    if (displays.Count == 0) throw new IOException("无法访问 X11，请核对 DISPLAY、XAUTHORITY 和 XTEST");
    if (list) return 0;
    string? names = stdin ? await Console.In.ReadLineAsync() : Environment.GetEnvironmentVariable("VD_ACCOUNT");
    // FFmpeg 和音频子进程无须继承授权账号。
    Environment.SetEnvironmentVariable("VD_ACCOUNT", null);
    string[] accounts = (names ?? "").Split(',', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries);
    HostIdentity identity = UnifiedDesktopService.CreateIdentity(accounts);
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
    UnifiedDesktopService? service = null;
    using XvncRefreshKeepalive xvncKeepalive = new(Report);
    X11Desktop? screen = pluginAddress == null ? null : new X11Desktop(options.Monitor);
    using LinuxPlugins? plugins = screen == null ? null :
        new LinuxPlugins(screen, options, accounts, pluginAddress!, pluginDirectory, Report,
            () => service?.NotifyDisplaySwitched(), xvncKeepalive);
    if (screen != null) options = options with { SelectedDisplay = screen.Select };
    bool CycleX11Display()
    {
        DiscoveredX11Display[] all = X11Connection.DiscoverDisplays();
        if (all.Length <= 1) return false;
        string? cur = X11Connection.TryReadCurrentDisplay();
        int idx = Array.FindIndex(all, d => string.Equals(d.Display, cur, StringComparison.Ordinal));
        DiscoveredX11Display next = all[(idx + 1) % all.Length];
        if (OperatingSystem.IsLinux() && plugins != null) return plugins.SwitchDisplayTarget(next.Display, notifyOriginal: false);
        X11Connection.SelectDisplay(next.Display, next.XAuthority);
        xvncKeepalive.OnDisplayChanged();
        Report($"x11 display switched target={next.Display}");
        return true;
    }
    service = new UnifiedDesktopService(identity, options, Report,
        canSwitchX11Display: () => X11Connection.DiscoverDisplays().Length > 1,
        cycleX11Display: CycleX11Display,
        onSessionActive: xvncKeepalive.Acquire);
    await service.RunAsync(stop.Token);
    return 0;
}
catch (Exception error)
{
    Console.Error.WriteLine($"{error.GetType().Name} {error.Message}");
    return 1;
}

static async Task<int> RunPublicJoinAsync(string? directory, string? relay, string? pin, string? name, bool noBrowser)
{
    string root = Path.GetFullPath(directory ?? Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "aasc", "linux-unified", "remote-gamepad"));
    const UnixFileMode dirMode = UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute;
    Directory.CreateDirectory(root, dirMode);

    string tokenPath = Path.Combine(root, "plugin-token.txt");
    if (!File.Exists(tokenPath))
    {
        string generated = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(24));
        File.WriteAllText(tokenPath, generated + "\n", new UTF8Encoding(false));
        File.SetUnixFileMode(tokenPath, UnixFileMode.UserRead | UnixFileMode.UserWrite);
    }

    string? browserMedia = FindBrowserMediaBinary();
    if (browserMedia == null)
    {
        Console.Error.WriteLine("未找到 BrowserMedia 可执行文件，请先执行 dotnet build ../virtual-desktop-streamer/tools/BrowserMedia/BrowserMedia.csproj -c Release 或使用发布包运行。");
        return 2;
    }

    string configPath = Path.Combine(root, "remote-gamepad.json");
    RemoteConfig cfg = new();
    if (File.Exists(configPath))
    {
        using FileStream fs = File.OpenRead(configPath);
        cfg = (RemoteConfig?)new DataContractJsonSerializer(typeof(RemoteConfig)).ReadObject(fs) ?? new RemoteConfig();
    }
    cfg.BrowserMediaPath = browserMedia;
    using (MemoryStream ms = new())
    {
        new DataContractJsonSerializer(typeof(RemoteConfig)).WriteObject(ms, cfg);
        File.WriteAllBytes(configPath, ms.ToArray());
        File.SetUnixFileMode(configPath, UnixFileMode.UserRead | UnixFileMode.UserWrite);
    }

    ProcessStartInfo psi = new(browserMedia) { UseShellExecute = false };
    psi.ArgumentList.Add("--bind-relay-web");
    psi.ArgumentList.Add("--dir");
    psi.ArgumentList.Add(root);
    psi.ArgumentList.Add("--plugin-token");
    psi.ArgumentList.Add(tokenPath);
    if (!string.IsNullOrWhiteSpace(relay)) { psi.ArgumentList.Add("--relay"); psi.ArgumentList.Add(relay); }
    if (!string.IsNullOrWhiteSpace(pin)) { psi.ArgumentList.Add("--pin"); psi.ArgumentList.Add(pin); }
    if (!string.IsNullOrWhiteSpace(name)) { psi.ArgumentList.Add("--name"); psi.ArgumentList.Add(name); }
    if (noBrowser) psi.ArgumentList.Add("--no-browser");
    using Process proc = Process.Start(psi) ?? throw new IOException("无法启动 BrowserMedia 入网向导");
    await proc.WaitForExitAsync();
    return proc.ExitCode;
}

static string? FindBrowserMediaBinary()
{
    string[] candidates =
    [
        Path.Combine(AppContext.BaseDirectory, "browser", "BrowserMedia"),
        Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "..", "..", "virtual-desktop-streamer", "tools", "BrowserMedia", "bin", "Release", "net10.0", "BrowserMedia"))
    ];
    return candidates.FirstOrDefault(File.Exists);
}
