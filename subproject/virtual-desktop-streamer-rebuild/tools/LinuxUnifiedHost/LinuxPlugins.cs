using System.Net;
using System.Net.NetworkInformation;
using System.Runtime.Versioning;
using System.Security.Cryptography;
using System.Text;
using Aasc.Streamer.Plugin.Host;
using Aasc.Streamer.Plugin.RemoteGamepad;
using Aasc.Streamer.Plugin.Sdk;
using Aasc.VirtualDesktop.Host;
using VirtualDesktop.Server.Platform;

namespace Aasc.LinuxUnifiedHost;

/// <summary>与原协议同一进程，插件沿用已有的媒体租约、认证、撤权和 QUIC 网关。</summary>
[SupportedOSPlatform("linux")]
internal sealed class LinuxPlugins : IDisposable
{
    private readonly XcbDesktop windows;
    private readonly HostMediaHub hub;
    private readonly HostPluginMediaServices services;
    private readonly RemoteGamepadPlugin plugin;

    internal LinuxPlugins(X11Desktop desktop, PlatformOptions options, string[] accounts,
        string address, string? directory, Action<string> report)
    {
        if (!IPAddress.TryParse(address, out IPAddress? ip) || ip.ToString() != address ||
            ip.Equals(IPAddress.Any) || (ip.IsIPv4MappedToIPv6 || ip.GetAddressBytes().Length != 4) ||
            !NetworkInterface.GetAllNetworkInterfaces().SelectMany(n => n.GetIPProperties().UnicastAddresses)
                .Any(n => n.Address.Equals(ip)))
            throw new ArgumentException("插件要求本机回环或私有 IPv4 地址");
        HostConfig host = new()
        {
            Enabled = true, AllowLanHttp = true, ListenAddress = address, Port = 38890,
            TokenSha256 = Storage.Hash(RandomNumberGenerator.GetBytes(32))
        };
        host.Validate(); // 使用与 Plugin.Host 相同的私网范围，本入口不开放管理端口。
        string root = Path.GetFullPath(directory ?? Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "aasc", "linux-unified", "remote-gamepad"));
        const UnixFileMode owner = UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute;
        Storage.RejectLinks(root);
        Directory.CreateDirectory(root, owner);
        if ((File.GetUnixFileMode(root) & ~owner) != 0) throw new IOException("插件数据目录须仅限当前用户访问（0700）");
        string configPath = Path.Combine(root, "remote-gamepad.json");
        Storage.RejectLinks(configPath);
        RemoteConfig config = File.Exists(configPath) ? Storage.Read<RemoteConfig>(configPath) : new();
        // 可用同目录的网关令牌对接已有 BrowserMedia，局域网账户不写入文件，回环也必须认证。
        string tokenFile = Path.Combine(root, "plugin-token.txt");
        Storage.RejectLinks(tokenFile);
        if (File.Exists(tokenFile))
        {
            if ((File.GetUnixFileMode(tokenFile) & ~UnixFileMode.UserRead & ~UnixFileMode.UserWrite) != 0 ||
                new FileInfo(tokenFile).Length is < 32 or > 4096) throw new InvalidDataException("plugin_token_invalid");
            string token = File.ReadAllText(tokenFile).Trim();
            if (token.Length < 32 || token.Any(char.IsControl)) throw new InvalidDataException("plugin_token_invalid");
            host.TokenSha256 = Storage.Hash(Encoding.UTF8.GetBytes(token));
        }
        windows = new XcbDesktop(desktop);
        try
        {
            bool supported = windows.SupportsWindows();
            hub = new HostMediaHub(new LinuxPluginBackend(options, accounts, desktop, windows, report), host);
            services = hub.CreateServices();
            plugin = new RemoteGamepadPlugin(windows,
                windows.SupportsPixels ? () => new X11OfficeCapture(desktop) : null, requireCredentials: true,
                canSwitch: windows.SupportsWindows);
            plugin.Start(new PluginContext { Id = "remote-gamepad", DataDirectory = root, HostMedia = services });
            report($"plugin ready address={address} port={config.Port} windowSwitch={supported} office={windows.SupportsPixels}");
        }
        catch { Dispose(); throw; }
    }

    public void Dispose()
    {
        try { plugin?.Stop(); }
        finally
        {
            services?.Dispose();
            hub?.Dispose();
            windows.Dispose();
        }
    }
}

/// <summary>Linux 插件复用原协议的 XTEST、音频和手柄实现。只在持有控制租约时注入。</summary>
internal sealed class LinuxPluginBackend(PlatformOptions options, string[] accounts, X11Desktop desktop, XcbDesktop windows, Action<string> report) :
    IHostMediaBackend, IHostAccountBackend, IHostInputFeedbackBackend
{
    private readonly LinuxInputInjectionBackend input = new(options, report);
    private readonly LinuxAudioCaptureBackend audio = new(report);
    private readonly CancellationTokenSource lifetime = new();
    public event Action? Revoked;
    public HostMediaCapabilities GetCapabilities() => new()
    {
        Audio = true, Input = true, Gamepad = input.GamepadAvailable, Rumble = input.RumbleAvailable
    };

    public bool AuthenticateAccount(string account) =>
        accounts.Contains(account.Trim(), StringComparer.OrdinalIgnoreCase);

    public void StartAudio(Action<byte[], int, int> publish)
    {
        Task capture = audio.StartCaptureAsync(block =>
        {
            publish(block.ToArray(), 0, block.Length);
            return ValueTask.CompletedTask;
        }, lifetime.Token);
        _ = capture.ContinueWith(failed =>
        {
            report("plugin audio failed " + failed.Exception!.GetBaseException().GetType().Name);
            Revoked?.Invoke();
        }, CancellationToken.None, TaskContinuationOptions.OnlyOnFaulted, TaskScheduler.Default);
    }

    public void StopAudio() => audio.StopCaptureAsync(CancellationToken.None).GetAwaiter().GetResult();
    public void ReleaseInput() => input.ReleaseAll();
    public void SendInput(HostInputCommand command)
    {
        try { windows.RequireInputDesktop(); }
        catch (Exception error)
        {
            // 屏保、锁屏或 X 连接失效都不继续持有旧按键。只将固定的忙状态传给插件。
            input.ReleaseAll();
            throw new InvalidOperationException("input_desktop", error);
        }
        if (command.Kind == HostInputKind.MouseMove)
        {
            DesktopScreen screen = desktop.InputScreen();
            input.SelectDisplay(new("0", "", screen.Width, screen.Height, 0, screen.Primary, screen.Left, screen.Top));
        }
        input.Inject(new RemoteRequest
        {
            Kind = command.Kind.ToString(), Code = command.Code, Data = command.Text,
            X = command.X, Y = command.Y, VirtualDesktop = command.VirtualDesktop,
            Buttons = command.Buttons, LeftTrigger = command.LeftTrigger, RightTrigger = command.RightTrigger,
            LeftX = command.LeftX, LeftY = command.LeftY, RightX = command.RightX, RightY = command.RightY
        });
    }

    public HostGamepadFeedback? ReadInputFeedback()
    {
        if (!input.RumbleAvailable) return null;
        int motors = input.Feedback;
        return new() { LeftMotor = (motors & 255) / 255f, RightMotor = (motors >> 8 & 255) / 255f,
            TimestampUtcTicks = DateTime.UtcNow.Ticks };
    }

    public void Dispose()
    {
        lifetime.Cancel();
        try { audio.DisposeAsync().AsTask().GetAwaiter().GetResult(); }
        finally { input.DisposeAsync().AsTask().GetAwaiter().GetResult(); lifetime.Dispose(); }
    }
}
