#nullable enable
using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Threading;
using System.Threading.Tasks;
using ObfN_0302;
using ObfN_1002;
using ObfN_7F02;
using ObfN_1F;
using ObfN_C28202;
using ObfN_C28702;
using ObfN_C28B;
using ObfN_C28C;
using ObfN_C295;
using ObfN_C29D;
using VirtualDesktop.Interfaces;
using VirtualDesktop.Net;
using Xenko.Core.Mathematics;

namespace Aasc.VirtualDesktop.Host;

/// <summary>
/// 跨平台统一原协议宿主编排器：
/// 直接驱动原版 UDP 38850 RSA/AES 发现服务与四通道（Control/Video/Audio/Input）AES 加密传输，
/// 不依赖任何 Windows/WPF/SharpDX/WCF 组件，供 Linux X11 与未来 Windows .NET 10 宿主共用。
/// </summary>
public sealed class UnifiedProtocolHost : IAsyncDisposable
{
    private readonly UnifiedHostOptions _options;
    private readonly IPairingPromptBackend _pairingBackend;
    private readonly IInputInjectionBackend? _inputBackend;
    private readonly HashSet<PlatformAccessToken> _allowedAccounts;
    private readonly object _stateLock = new object();

    private Aes _sessionAes;
    private Guid _connectionGuid;
    private Computer _computer;
    private ObfT_3DC1? _discovery;

    private NetMessagingClient _controlChannel;
    private ObfT_3DE4 _videoChannel;
    private ObfT_3DD3 _audioChannel;
    private ObfT_3DE3 _inputChannel;

    private CancellationTokenSource? _sessionCts;
    private Task? _inputLoopTask;
    private Task? _discoveryTask;
    private int _frameIndex = -1;

    /// <summary>发现原生循环的生命周期，绑定失败必须向调用者报告。</summary>
    public Task DiscoveryCompletion => _discoveryTask ?? Task.CompletedTask;
    public Exception? InputError { get; private set; }
    public int LastInputFrame => Volatile.Read(ref _frameIndex);
    private bool _disposed;

    /// <summary>收到控制通道消息时触发。</summary>
    public event EventHandler<NetMessage>? ControlMessageReceived;

    /// <summary>收到原版输入/追踪通道解码后的状态结构时触发。</summary>
    public event EventHandler<ObfT_3DA1>? InputStateReceived;

    /// <summary>收到客户端 17 字节 UDP ConnectionID 唤醒包时触发。</summary>
    public event EventHandler<ObfT_3DC4>? DiscoveryClientKnockReceived;

    /// <summary>当前会话 AES 密钥对象（AES-256-CBC，PaddingMode.None）。</summary>
    public Aes SessionAes => _sessionAes;

    /// <summary>当前对外宣告的 Computer 元数据（包含 ConnectionID、Key、IV、PrivateAdapters）。</summary>
    public Computer ComputerInfo => _computer;

    /// <summary>四个原版协议通道对象。</summary>
    public NetMessagingClient ControlChannel => _controlChannel;
    public ObfT_3DE4 VideoChannel => _videoChannel;
    public ObfT_3DD3 AudioChannel => _audioChannel;
    public ObfT_3DE3 InputChannel => _inputChannel;

    /// <summary>各通道实际绑定的监听端口（当配置为 0 时反映系统分配的真实端口）。</summary>
    public int ControlPort => _controlChannel.ObfM_213FF()?.Port ?? _options.ControlPort;
    public int VideoPort => _videoChannel.ObfM_213FF()?.Port ?? _options.VideoPort;
    public int AudioPort => _audioChannel.ObfM_213FF()?.Port ?? _options.AudioPort;
    public int InputPort => _inputChannel.ObfM_213FF()?.Port ?? _options.InputPort;

    /// <summary>四通道是否均处于已连接状态。</summary>
    public bool IsSessionConnected =>
        _controlChannel.ObfM_213FD() &&
        _videoChannel.ObfM_213FD() &&
        _audioChannel.ObfM_213FD() &&
        _inputChannel.ObfM_213FD();

    public UnifiedProtocolHost(
        UnifiedHostOptions options,
        IPairingPromptBackend? pairingBackend = null,
        IInputInjectionBackend? inputBackend = null)
    {
        _options = options ?? throw new ArgumentNullException(nameof(options));
        _pairingBackend = pairingBackend ?? new DefaultPairingPromptBackend();
        _inputBackend = inputBackend;
        _allowedAccounts = new HashSet<PlatformAccessToken>(_options.Identity.Accounts);

        _sessionAes = CreateSessionAes();
        _connectionGuid = Guid.NewGuid();
        _computer = BuildComputerInfo(_options.Identity, _connectionGuid, _sessionAes);

        _controlChannel = new NetMessagingClient(new IPEndPoint(_options.BindAddress, _options.ControlPort));
        _videoChannel = new ObfT_3DE4(new IPEndPoint(_options.BindAddress, _options.VideoPort));
        _audioChannel = new ObfT_3DD3(new IPEndPoint(_options.BindAddress, _options.AudioPort));
        _inputChannel = new ObfT_3DE3(new IPEndPoint(_options.BindAddress, _options.InputPort));

        _controlChannel.ObfM_21488(OnControlChannelMessage);
    }

    /// <summary>
    /// 启动局域网 UDP 38850 发现广播响应服务（若 EnableDiscovery 为 true）。
    /// </summary>
    public async Task StartAsync(CancellationToken cancellationToken = default)
    {
        ThrowIfDisposed();
        cancellationToken.ThrowIfCancellationRequested();

        if (_options.EnableDiscovery)
        {
            StartDiscoveryInternal();
            Task ready = _discovery!.Listening.Task;
            Task first = await Task.WhenAny(ready, DiscoveryCompletion).WaitAsync(cancellationToken).ConfigureAwait(false);
            await first.ConfigureAwait(false);
            if (!ready.IsCompletedSuccessfully) throw new System.IO.IOException("discovery_stopped");
        }
    }

    /// <summary>
    /// 并发在四个原版协议通道（Control/Video/Audio/Input）上等待客户端接入并完成 AES 加密流包装。
    /// 接入完成后自动启动控制消息异步读取（由 NetMessagingClient 驱动）与输入通道 LZ4+XxHash3 接收循环。
    /// </summary>
    public async Task AcceptSessionAsync(CancellationToken cancellationToken = default)
    {
        await AcceptChannelsAsync(null, cancellationToken).ConfigureAwait(false);
        StartInput(cancellationToken);
    }

    /// <summary>局域网唤醒的来源必须与四个通道一致，客户端完成控制协商之前不处理输入。</summary>
    internal async Task AcceptChannelsAsync(IPAddress? peer, CancellationToken cancellationToken)
    {
        ThrowIfDisposed();
        cancellationToken.ThrowIfCancellationRequested();

        foreach (ObfT_3DD4 channel in new ObfT_3DD4[] { _controlChannel, _inputChannel, _videoChannel, _audioChannel })
            channel.ExpectedPeer = peer;
        bool encrypt = _options.Identity.EncryptLocalTraffic;
        int controlPort = ControlPort;
        int videoPort = VideoPort;
        int audioPort = AudioPort;
        int inputPort = InputPort;

        Task tControl = _controlChannel.ObfM_21407(_sessionAes, _options.BindAddress, null, controlPort, true);
        Task tVideo = _videoChannel.ObfM_21407(_sessionAes, _options.BindAddress, null, videoPort, encrypt);
        Task tAudio = _audioChannel.ObfM_21407(_sessionAes, _options.BindAddress, null, audioPort, encrypt);
        Task tInput = _inputChannel.ObfM_21407(_sessionAes, _options.BindAddress, null, inputPort, encrypt);

        using CancellationTokenRegistration cancelReg = cancellationToken.Register(() =>
        {
            try
            {
                _controlChannel.ObfM_21408();
                _videoChannel.ObfM_21408();
                _audioChannel.ObfM_21408();
                _inputChannel.ObfM_21408();
            }
            catch
            {
            }
        });

        await Task.WhenAll(tControl, tVideo, tAudio, tInput).ConfigureAwait(false);

        if (!IsSessionConnected) throw new System.IO.IOException("incomplete_session");
    }

    internal void StartInput(CancellationToken cancellationToken)
    {
        InputError = null;
        _sessionCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        CancellationToken token = _sessionCts.Token;
        // 厂商输入流是阻塞读，不占用音频定时器和 FFmpeg 管道所需的共享线程池。
        _inputLoopTask = Task.Factory.StartNew(() => RunInputReceiveLoopAsync(token), token,
            TaskCreationOptions.LongRunning, TaskScheduler.Default).Unwrap();
    }

    /// <summary>旧版 Quest 客户端接收三屏布局前缀。编码尺寸与桌面坐标必须分开传输。</summary>
    internal void SendVideoFormat(DisplayDescriptor display, int width, int height, int fps, bool legacy)
    {
        ObfT_3DEA format = new(StreamingSource.Desktop, VideoCodec.H264, fps, new Size2(width, height),
            new Rectangle(display.Left, display.Top, display.Width, display.Height), false);
        _videoChannel.ObfM_21446(ref format, legacy);
    }

    /// <summary>
    /// 通过控制通道发送原版 NetMessage。
    /// </summary>
    public void SendControlMessage(NetMessage message)
    {
        if (message == null) throw new ArgumentNullException(nameof(message));
        ThrowIfDisposed();
        message.ObfM_21479(_controlChannel);
    }

    /// <summary>
    /// 通过原版视频通道发送一帧已编码视频（支持 Annex-B 自动转 AVCC 与 ObfT_3DD2 头封装）。
    /// </summary>
    public unsafe void SendVideoFrame(in VideoFramePacket frame, int feedback = 0, bool useAnnexB = false)
    {
        ThrowIfDisposed();
        if (!_videoChannel.ObfM_213FD())
        {
            return;
        }

        ObfT_3DD2 header = new ObfT_3DD2(
            frame.TimestampUs,
            frame.Source,
            frame.IsKeyFrame,
            frame.IsHdr,
            frame.Payload.Length);
        header.ObfF_14C68 = new Size2(frame.Width, frame.Height);
        header.ObfF_14C5E = LastInputFrame;
        header.ObfF_14C66.ObfF_14A9E = (feedback & 255) / 255f;
        header.ObfF_14C67.ObfF_14A9E = ((feedback >> 8) & 255) / 255f;

        using var pin = frame.Payload.Pin();
        _videoChannel.ObfM_21445(ref header, (IntPtr)pin.Pointer, frame.IsAnnexB && !useAnnexB);
    }

    /// <summary>
    /// 通过原版音频通道发送长度前缀 PCM 帧。
    /// </summary>
    public unsafe void SendAudioPcm(ReadOnlyMemory<byte> pcmFrame)
    {
        ThrowIfDisposed();
        if (!_audioChannel.ObfM_213FD() || pcmFrame.IsEmpty)
        {
            return;
        }

        using var pin = pcmFrame.Pin();
        _audioChannel.ObfM_213F4((IntPtr)pin.Pointer, pcmFrame.Length);
    }

    /// <summary>
    /// 动态向发现白名单添加已授权账号（例如配对确认通过后）。
    /// </summary>
    public void AddAuthorizedAccount(PlatformAccessToken token)
    {
        lock (_stateLock)
        {
            _allowedAccounts.Add(token);
        }
    }

    /// <summary>
    /// 轮换会话密钥与 ConnectionID，用于新一轮客户端会话。
    /// </summary>
    public void RotateSessionCredentials()
    {
        lock (_stateLock)
        {
            Aes oldAes = _sessionAes;
            _sessionAes = CreateSessionAes();
            _connectionGuid = Guid.NewGuid();
            _computer = BuildComputerInfo(_options.Identity, _connectionGuid, _sessionAes);
            oldAes.Dispose();
        }
    }

    /// <summary>
    /// 停止当前四通道会话并重置通道状态，不销毁整个宿主对象。
    /// </summary>
    public async Task DisconnectSessionAsync()
    {
        CancellationTokenSource? cts = Interlocked.Exchange(ref _sessionCts, null);
        if (cts != null)
        {
            try { cts.Cancel(); } catch { }
            cts.Dispose();
        }

        try { _controlChannel.ObfM_21408(); } catch { }
        try { _videoChannel.ObfM_21408(); } catch { }
        try { _audioChannel.ObfM_21408(); } catch { }
        try { _inputChannel.ObfM_21408(); } catch { }

        Task? loop = Interlocked.Exchange(ref _inputLoopTask, null);
        if (loop != null)
        {
            try { await loop.ConfigureAwait(false); } catch { }
        }
    }

    public async ValueTask DisposeAsync()
    {
        if (_disposed)
        {
            return;
        }
        _disposed = true;

        StopDiscoveryInternal();
        await DisconnectSessionAsync().ConfigureAwait(false);

        _controlChannel.ObfM_21489(OnControlChannelMessage);
        try { _controlChannel.Dispose(); } catch { }
        try { _videoChannel.Dispose(); } catch { }
        try { _audioChannel.Dispose(); } catch { }
        try { _inputChannel.Dispose(); } catch { }
        try { _sessionAes.Dispose(); } catch { }
    }

    private void StartDiscoveryInternal()
    {
        StopDiscoveryInternal();
        ObfT_3DC1 discovery = new ObfT_3DC1 { DiscoveryPort = _options.DiscoveryPort };
        discovery.ObfM_213CB(OnDiscoveryPairingRequested);
        discovery.ObfM_213CD(OnDiscoveryClientKnock);
        HashSet<PlatformAccessToken> snapshot;
        Computer computer;
        lock (_stateLock)
        {
            snapshot = new HashSet<PlatformAccessToken>(_allowedAccounts);
            computer = _computer;
        }
        _discovery = discovery;
        _discoveryTask = discovery.ObfM_213D0(snapshot, computer);
    }

    private void StopDiscoveryInternal()
    {
        ObfT_3DC1? discovery = Interlocked.Exchange(ref _discovery, null);
        if (discovery != null)
        {
            discovery.ObfM_213CC(OnDiscoveryPairingRequested);
            discovery.ObfM_213CE(OnDiscoveryClientKnock);
            try { discovery.Dispose(); } catch { }
        }
    }

    private void OnDiscoveryPairingRequested(object? sender, ObfT_3DC3 e)
    {
        _ = Task.Run(async () =>
        {
            try
            {
                bool approved = await _pairingBackend.ConfirmPairingAsync(
                    e.ObfM_213D9(),
                    e.ObfM_213DA(),
                    CancellationToken.None).ConfigureAwait(false);
                if (approved && !_disposed)
                {
                    AddAuthorizedAccount(new PlatformAccessToken(e.ObfM_213D9(), e.ObfM_213DA()));
                    StartDiscoveryInternal();
                }
            }
            catch
            {
            }
        });
    }

    private void OnDiscoveryClientKnock(object? sender, ObfT_3DC4 e)
    {
        DiscoveryClientKnockReceived?.Invoke(this, e);
    }

    private void OnControlChannelMessage(object? sender, NetMessage message)
    {
        ControlMessageReceived?.Invoke(this, message);
    }

    private async Task RunInputReceiveLoopAsync(CancellationToken cancellationToken)
    {
        OriginalInputReader reader = new();
        while (!cancellationToken.IsCancellationRequested && _inputChannel.ObfM_213FD())
        {
            try
            {
                var frame = reader.Read(_inputChannel.ObfM_21402());
                Volatile.Write(ref _frameIndex, frame.ObfF_14B40);
                ObfT_3DA1 state = frame.ObfF_14B43;
                InputStateReceived?.Invoke(this, state);
                if (_inputBackend != null)
                {
                    await _inputBackend.ApplyTrackingAndGamepadStateAsync(state, cancellationToken).ConfigureAwait(false);
                }
            }
            catch (Exception error)
            {
                if (!cancellationToken.IsCancellationRequested)
                {
                    InputError = error;
                    _inputChannel.ObfM_21408();
                }
                break;
            }
        }
    }

    private static Aes CreateSessionAes()
    {
        Aes aes = Aes.Create();
        aes.KeySize = 256;
        aes.Padding = PaddingMode.None;
        aes.GenerateKey();
        aes.GenerateIV();
        return aes;
    }

    private static Computer BuildComputerInfo(HostIdentity identity, Guid connectionGuid, Aes sessionAes)
    {
        NetworkAdapter[] adapters = CollectNetworkAdapters();
        // 现有客户端反序列化 OS 枚举仅包含 Windows(0) / MacOS(1)，跨平台宿主统一宣告 Windows 以保持 100% 兼容
        return new Computer(
            identity.Id,
            identity.Name,
            identity.Description,
            OS.Windows,
            identity.StreamerVersion,
            connectionGuid,
            adapters,
            identity.AllowRemoteConnections,
            identity.EncryptLocalTraffic,
            encryptRemoteTraffic: true,
            sessionAes.IV,
            sessionAes.Key);
    }

    private static NetworkAdapter[] CollectNetworkAdapters()
    {
        var list = new List<NetworkAdapter>();
        try
        {
            foreach (NetworkInterface nic in NetworkInterface.GetAllNetworkInterfaces())
            {
                if (nic.OperationalStatus != OperationalStatus.Up) continue;
                if (nic.NetworkInterfaceType == NetworkInterfaceType.Loopback ||
                    nic.NetworkInterfaceType == NetworkInterfaceType.Tunnel)
                {
                    continue;
                }

                string mac = nic.GetPhysicalAddress().ToString();
                bool isWireless = nic.NetworkInterfaceType == NetworkInterfaceType.Wireless80211;
                bool isGigabit = nic.Speed >= 1_000_000_000L;

                foreach (UnicastIPAddressInformation addr in nic.GetIPProperties().UnicastAddresses)
                {
                    if (addr.Address.AddressFamily != AddressFamily.InterNetwork) continue;
                    if (IPAddress.IsLoopback(addr.Address)) continue;
                    list.Add(new NetworkAdapter(addr.Address.ToString(), mac, isWireless, isGigabit, isUsb: false));
                }
            }
        }
        catch
        {
        }

        if (list.Count == 0)
        {
            list.Add(new NetworkAdapter(IPAddress.Loopback.ToString(), "000000000000", false, true, false));
        }

        return list.ToArray();
    }

    private void ThrowIfDisposed()
    {
        if (_disposed)
        {
            throw new ObjectDisposedException(nameof(UnifiedProtocolHost));
        }
    }
}
