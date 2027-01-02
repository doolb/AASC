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
    private readonly X11Desktop desktop;
    private readonly XcbDesktop windows;
    private readonly LinuxPluginBackend backend;
    private readonly HostMediaHub hub;
    private readonly HostPluginMediaServices services;
    private readonly RemoteGamepadPlugin plugin;
    private readonly Action<string> report;
    private readonly Action? onDisplaySwitched;
    private readonly XvncRefreshKeepalive? xvncKeepalive;

    internal LinuxPlugins(X11Desktop desktop, PlatformOptions options, string[] accounts,
        string address, string? directory, Action<string> report, Action? onDisplaySwitched = null,
        XvncRefreshKeepalive? xvncKeepalive = null)
    {
        this.desktop = desktop;
        this.report = report;
        this.onDisplaySwitched = onDisplaySwitched;
        this.xvncKeepalive = xvncKeepalive;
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
            backend = new LinuxPluginBackend(options, accounts, desktop, windows, report);
            hub = new HostMediaHub(backend, host);
            services = hub.CreateServices();
            X11DisplayResolutionBackend resolutionBackend = new();
            (string? Current, RemoteX11DisplayItem[] All) ReadDisplays() =>
                (X11Connection.TryReadCurrentDisplay(),
                 X11Connection.DiscoverDisplays().Select(d => new RemoteX11DisplayItem
                 {
                     Display = d.Display, Width = d.Width, Height = d.Height, Monitors = d.Monitors
                 }).ToArray());
            (int Current, RemoteScreenItem[] All) ReadScreens()
            {
                DesktopScreen[] list = DesktopScreen.List();
                int cur = desktop.ActiveMonitor;
                if (cur < 0 || cur >= list.Length) cur = 0;
                return (cur, list.Select((s, i) => new RemoteScreenItem
                {
                    Index = i, Width = s.Width, Height = s.Height, Primary = s.Primary
                }).ToArray());
            }
            plugin = new RemoteGamepadPlugin(windows,
                windows.SupportsPixels ? () => new X11OfficeCapture(desktop, xvncKeepalive) : null, requireCredentials: true,
                canSwitch: windows.SupportsWindows,
                resolutionBackend: resolutionBackend,
                readX11Displays: ReadDisplays,
                switchX11Display: target => SwitchDisplayTarget(target, notifyOriginal: true),
                readScreens: ReadScreens,
                switchMonitor: target => desktop.SwitchMonitor(target));
            plugin.Start(new PluginContext { Id = "remote-gamepad", DataDirectory = root, HostMedia = services });
            report($"plugin ready address={address} port={config.Port} windowSwitch={supported} office={windows.SupportsPixels} resolution={resolutionBackend.Supported}");
        }
        catch { Dispose(); throw; }
    }

    /// <summary>切换 Linux X11 DISPLAY 并同步重建窗口管理器、插件输入与（可选）原协议会话。</summary>
    internal bool SwitchDisplayTarget(string target, bool notifyOriginal)
    {
        if (!desktop.SwitchDisplay(target)) return false;
        xvncKeepalive?.OnDisplayChanged();
        windows.Reconnect();
        backend.RecreateInput();
        report($"x11 display switched target={target}");
        if (notifyOriginal) onDisplaySwitched?.Invoke();
        return true;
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

/// <summary>Linux 插件复用原协议的 XTEST、音频、图文剪贴板、手柄与 /dev/uinput 数位板实现。只在持有控制租约时注入。</summary>
internal sealed class LinuxPluginBackend :
    IHostMediaBackend, IHostAccountBackend, IHostInputFeedbackBackend,
    IHostClipboardBackend, IHostClipboardImageBackend, IHostPenBackend
{
    private readonly PlatformOptions options;
    private readonly string[] accounts;
    private readonly X11Desktop desktop;
    private readonly XcbDesktop windows;
    private readonly Action<string> report;
    private readonly object inputLock = new();
    private readonly object clipboardLock = new();
    private readonly LinuxPenOutput penOutput;
    private LinuxInputInjectionBackend input;
    private readonly LinuxAudioCaptureBackend audio;
    private readonly CancellationTokenSource lifetime = new();
    private long clipboardSeq;
    private uint lastClipboardOwner;
    private string? lastClipboardHash;
    private HostClipboardSnapshot? lastClipboardSnapshot;
    public event Action? Revoked;

    internal LinuxPluginBackend(PlatformOptions options, string[] accounts, X11Desktop desktop, XcbDesktop windows, Action<string> report)
    {
        this.options = options;
        this.accounts = accounts;
        this.desktop = desktop;
        this.windows = windows;
        this.report = report;
        input = new LinuxInputInjectionBackend(options, report);
        audio = new LinuxAudioCaptureBackend(report);
        penOutput = new LinuxPenOutput(desktop, windows);
        if (input.ClipboardAvailable)
            DesktopInput.X11TextClipboardWriter = WriteTextForIme;
    }

    public IPenOutput? PenOutput => penOutput;

    public HostMediaCapabilities GetCapabilities() => new()
    {
        Audio = true, Input = true, Gamepad = input.GamepadAvailable, Rumble = input.RumbleAvailable,
        Clipboard = input.ClipboardAvailable, ClipboardImage = input.ClipboardAvailable, TextInput = true
    };

    /// <summary>切换 X11 DISPLAY 后释放旧 XTEST 连接并按新 DISPLAY 重建输入后端。</summary>
    internal void RecreateInput()
    {
        penOutput.ResetDisplayCache();
        lock (inputLock)
        {
            LinuxInputInjectionBackend old = input;
            try { old.ReleaseAll(); old.DisposeAsync().AsTask().GetAwaiter().GetResult(); } catch (Exception) { }
            input = new LinuxInputInjectionBackend(options, report);
            DesktopInput.X11TextClipboardWriter = input.ClipboardAvailable ? WriteTextForIme : null;
        }
        lock (clipboardLock) { lastClipboardOwner = 0; }
    }

    private bool WriteTextForIme(string text)
    {
        if (!input.ClipboardAvailable) return false;
        lock (clipboardLock)
        {
            try
            {
                byte[] utf8 = Encoding.UTF8.GetBytes(text);
                input.WriteClipboardAsync(utf8, false, lifetime.Token).GetAwaiter().GetResult();
                // 抑制中文输入临时写入剪贴板触发向控制端回传回声。
                lastClipboardOwner = windows.ReadClipboardOwner();
                lastClipboardHash = "T:" + Convert.ToHexStringLower(SHA256.HashData(utf8));
                return true;
            }
            catch (Exception) { return false; }
        }
    }

    private HostClipboardSnapshot? PollClipboard(bool allowImage)
    {
        if (!input.ClipboardAvailable) return null;
        try { windows.RequireInputDesktop(); } catch (Exception) { return null; }
        lock (clipboardLock)
        {
            uint owner = windows.ReadClipboardOwner();
            if (owner == 0) { lastClipboardOwner = 0; return null; }
            // 只要 X11 CLIPBOARD 持有者 XID 未变化（即使内容为空或为文件），就绝不重复 fork xclip。
            if (owner == lastClipboardOwner)
            {
                if (lastClipboardSnapshot == null) return null;
                if (!allowImage && lastClipboardSnapshot.Kind != HostClipboardKind.Text) return null;
                return lastClipboardSnapshot;
            }
            lastClipboardOwner = owner;
            try
            {
                byte[] textBytes = input.ReadClipboardAsync(false, lifetime.Token).GetAwaiter().GetResult();
                if (textBytes.Length > 0)
                {
                    string hash = "T:" + Convert.ToHexStringLower(SHA256.HashData(textBytes));
                    if (hash != lastClipboardHash)
                    {
                        lastClipboardHash = hash;
                        clipboardSeq++;
                        lastClipboardSnapshot = new HostClipboardSnapshot
                        {
                            Kind = HostClipboardKind.Text,
                            Text = Encoding.UTF8.GetString(textBytes),
                            Sequence = clipboardSeq
                        };
                    }
                    return lastClipboardSnapshot;
                }
                if (allowImage)
                {
                    byte[] imgBytes = input.ReadClipboardAsync(true, lifetime.Token).GetAwaiter().GetResult();
                    if (imgBytes.Length > 0)
                    {
                        string hash = "I:" + Convert.ToHexStringLower(SHA256.HashData(imgBytes));
                        if (hash != lastClipboardHash)
                        {
                            lastClipboardHash = hash;
                            clipboardSeq++;
                            lastClipboardSnapshot = new HostClipboardSnapshot
                            {
                                Kind = HostClipboardKind.Image,
                                ImagePng = imgBytes,
                                Sequence = clipboardSeq
                            };
                        }
                        return lastClipboardSnapshot;
                    }
                }
            }
            catch (Exception) { }
            return null;
        }
    }

    public HostClipboardSnapshot? GetClipboardText()
    {
        if (!input.ClipboardAvailable) return null;
        windows.RequireInputDesktop();
        lock (clipboardLock)
        {
            byte[] bytes = input.ReadClipboardAsync(false, lifetime.Token).GetAwaiter().GetResult();
            if (bytes.Length == 0) return null;
            string hash = "T:" + Convert.ToHexStringLower(SHA256.HashData(bytes));
            if (hash != lastClipboardHash) { lastClipboardHash = hash; clipboardSeq++; }
            lastClipboardOwner = windows.ReadClipboardOwner();
            return lastClipboardSnapshot = new HostClipboardSnapshot
            {
                Kind = HostClipboardKind.Text,
                Text = Encoding.UTF8.GetString(bytes),
                Sequence = clipboardSeq
            };
        }
    }

    public void SetClipboardText(string text)
    {
        if (!input.ClipboardAvailable) throw new NotSupportedException("clipboard_disabled");
        windows.RequireInputDesktop();
        lock (clipboardLock)
        {
            byte[] utf8 = Encoding.UTF8.GetBytes(text ?? "");
            input.WriteClipboardAsync(utf8, false, lifetime.Token).GetAwaiter().GetResult();
            lastClipboardOwner = windows.ReadClipboardOwner();
            lastClipboardHash = "T:" + Convert.ToHexStringLower(SHA256.HashData(utf8));
            clipboardSeq++;
            lastClipboardSnapshot = new HostClipboardSnapshot { Kind = HostClipboardKind.Text, Text = text ?? "", Sequence = clipboardSeq };
        }
    }

    public HostClipboardSnapshot? ReadClipboardChange(long lastSequence)
    {
        HostClipboardSnapshot? snap = PollClipboard(allowImage: false);
        return snap != null && snap.Kind == HostClipboardKind.Text && snap.Sequence > lastSequence ? snap : null;
    }

    public HostClipboardSnapshot? GetClipboardImage()
    {
        if (!input.ClipboardAvailable) return null;
        windows.RequireInputDesktop();
        lock (clipboardLock)
        {
            byte[] bytes = input.ReadClipboardAsync(true, lifetime.Token).GetAwaiter().GetResult();
            if (bytes.Length == 0) return null;
            string hash = "I:" + Convert.ToHexStringLower(SHA256.HashData(bytes));
            if (hash != lastClipboardHash) { lastClipboardHash = hash; clipboardSeq++; }
            lastClipboardOwner = windows.ReadClipboardOwner();
            return lastClipboardSnapshot = new HostClipboardSnapshot
            {
                Kind = HostClipboardKind.Image,
                ImagePng = bytes,
                Sequence = clipboardSeq
            };
        }
    }

    public void SetClipboardImage(byte[] pngBytes)
    {
        if (!input.ClipboardAvailable) throw new NotSupportedException("clipboard_disabled");
        windows.RequireInputDesktop();
        lock (clipboardLock)
        {
            input.WriteClipboardAsync(pngBytes, true, lifetime.Token).GetAwaiter().GetResult();
            lastClipboardOwner = windows.ReadClipboardOwner();
            lastClipboardHash = "I:" + Convert.ToHexStringLower(SHA256.HashData(pngBytes));
            clipboardSeq++;
            lastClipboardSnapshot = new HostClipboardSnapshot { Kind = HostClipboardKind.Image, ImagePng = pngBytes, Sequence = clipboardSeq };
        }
    }

    public HostClipboardSnapshot? ReadClipboardAnyChange(long lastSequence)
    {
        HostClipboardSnapshot? snap = PollClipboard(allowImage: true);
        return snap != null && snap.Sequence > lastSequence ? snap : null;
    }

    public bool AuthenticateAccount(string account) =>
        accounts.Contains(account.Trim(), StringComparer.OrdinalIgnoreCase);

    public void StartAudio(Action<byte[], int, int> publish)
    {
        // 办公/插件 WebSocket 音频优化：
        // 1) 零分配检测全零静音，持续静音超过 200ms 后暂停发送空包（有声立即 0ms 恢复），消除空闲 206 KB/s 与 100次/秒 WebSocket 唤醒；
        // 2) 有声期将 10ms 块合并为 40ms（7680B）批量发布，将 WebSocket 帧频从 100/s 降至 25/s（仍在客户端 40ms 抖动缓冲内）。
        const int batchTarget = 1920 * 4;
        const int silenceThresholdBlocks = 20;
        byte[] batch = new byte[batchTarget];
        int batchUsed = 0;
        int silentBlocks = 0;

        Task capture = audio.StartCaptureAsync(block =>
        {
            ReadOnlySpan<byte> span = block.Span;
            bool audible = span.ContainsAnyExcept((byte)0);
            if (audible)
            {
                silentBlocks = 0;
            }
            else if (++silentBlocks > silenceThresholdBlocks)
            {
                if (batchUsed > 0)
                {
                    publish(batch, 0, batchUsed);
                    batchUsed = 0;
                }
                return ValueTask.CompletedTask;
            }

            if (span.Length >= batchTarget)
            {
                if (batchUsed > 0) { publish(batch, 0, batchUsed); batchUsed = 0; }
                if (System.Runtime.InteropServices.MemoryMarshal.TryGetArray(block, out ArraySegment<byte> seg) && seg.Array != null)
                    publish(seg.Array, seg.Offset, seg.Count);
                else
                    publish(span.ToArray(), 0, span.Length);
                return ValueTask.CompletedTask;
            }

            if (batchUsed + span.Length > batch.Length)
            {
                publish(batch, 0, batchUsed);
                batchUsed = 0;
            }
            span.CopyTo(batch.AsSpan(batchUsed));
            batchUsed += span.Length;
            // 静音恢复首包（此前已抑制静音）或攒满 40ms 立即发布，兼顾零延迟起播与低发包频次。
            if (batchUsed >= batchTarget)
            {
                publish(batch, 0, batchUsed);
                batchUsed = 0;
            }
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
        DesktopInput.X11TextClipboardWriter = null;
        lifetime.Cancel();
        try { penOutput.Dispose(); } catch (Exception) { }
        try { audio.DisposeAsync().AsTask().GetAwaiter().GetResult(); }
        finally { input.DisposeAsync().AsTask().GetAwaiter().GetResult(); lifetime.Dispose(); }
    }
}

/// <summary>Linux 宿主的 IPenOutput 适配：校验当前 X11 交互桌面未锁屏后，经 /dev/uinput 注入数位板事件。</summary>
[SupportedOSPlatform("linux")]
internal sealed class LinuxPenOutput(X11Desktop desktop, XcbDesktop windows) : IPenOutput
{
    private readonly object sync = new();
    private readonly bool supported = LinuxPenDevice.Probe();
    private readonly LinuxPenDevice device = new();
    private (int Width, int Height) cachedRoot;
    private long rootCheckedAt;
    private bool disposed;

    public bool Available => supported && !disposed;
    public string BackendName => "uinput";

    internal void ResetDisplayCache()
    {
        lock (sync)
        {
            cachedRoot = default;
            rootCheckedAt = 0;
            device.Cancel();
        }
    }

    public void Send(HostPenFrame frame)
    {
        if (!Available) throw new InvalidOperationException("pen_unavailable");
        try { windows.RequireInputDesktop(); }
        catch (Exception error)
        {
            Cancel();
            throw new InvalidOperationException("input_desktop", error);
        }
        lock (sync)
        {
            if (disposed) throw new ObjectDisposedException(nameof(LinuxPenOutput));
            DesktopScreen screen = desktop.InputScreen();
            long now = Environment.TickCount64;
            if (cachedRoot.Width <= 0 || now - rootCheckedAt > 2000)
            {
                try { cachedRoot = X11Connection.RootSize(); }
                catch (Exception) { cachedRoot = (Math.Max(1, screen.Left + screen.Width), Math.Max(1, screen.Top + screen.Height)); }
                rootCheckedAt = now;
            }
            device.Send(frame, screen, cachedRoot.Width, cachedRoot.Height);
        }
    }

    public void Cancel()
    {
        lock (sync) device.Cancel();
    }

    public void Dispose()
    {
        lock (sync)
        {
            if (disposed) return;
            disposed = true;
            device.Dispose();
        }
    }
}
