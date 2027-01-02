using Android.Media;
using Android.Views;
using System.Buffers;
using System.Collections;
using System.Linq.Expressions;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

// 使用用户提供的 Virtual Desktop 程序集直接建立连接；画面和声音均在手机本机处理。
internal sealed partial class DirectSession : IDisposable
{
    public Action<float, float>? Feedback { get; set; }
    private readonly CodecRenderFeedback rendering=new();
    internal RenderReading Rendered=>rendering.Read();
    private long submitted;
    internal long Submitted=>Interlocked.Read(ref submitted);
#if VD_TEST_PROFILE
    private long pcmWritten;
#endif
    private readonly Surface surface;
    private readonly Action<string> report;
    private readonly Action<string, int, int> videoSize;
    private readonly Action<long?> framePresented;
    private readonly Action<int> payloadReceived;
    private readonly CancellationTokenSource stop = new();
    private Exception? failureReason;
    private readonly OriginalTunnelOptions? tunnelOptions;
    private OriginalTunnelClient? tunnel;
    private readonly VideoStartup startup=new();
    private string activeTunnelAccount="";
    public Task Released {get;private set;}=Task.CompletedTask;
    public bool Switchable=>tunnelOptions?.ReverseRelay==true&&tunnel!=null&&!disposed;
    public bool ViaTurn=>tunnel?.Relayed==true;
    public string TunnelPath=>tunnel?.PathLabel??"";
    public long? TunnelRttMs=>tunnel?.TunnelRttMs;
    public Action<double>? EncodeTimeReported { get; set; }
    /// <summary>原协议聚合隧道建立完成后回调，供界面检测并按需连接受控 Plugin DataChannel。</summary>
    public Action? TunnelReady { get; set; }
    public Action? LocalReady { get; set; }
    /// <summary>宿主原协议 CanSwitchMonitor 状态变化时通知界面刷新切屏按钮。</summary>
    public Action? MonitorSwitchChanged { get; set; }
    private object? netAssembly, messagingChannel, streamerSettings;
    public bool CanSwitchMonitor
    {
        get
        {
            object? s = Volatile.Read(ref streamerSettings);
            if (s == null || disposed) return false;
            try { return s.GetType().GetProperty("CanSwitchMonitor")?.GetValue(s) is true; }
            catch (Exception) { return false; }
        }
    }
    /// <summary>向原协议控制通道发送 MessageType.SwitchMonitor（兼容 Windows 多屏与 Linux 多屏/多 DISPLAY 轮切）。</summary>
    public bool SwitchMonitor()
    {
        object? msg = Volatile.Read(ref messagingChannel);
        Assembly? asm = Volatile.Read(ref netAssembly) as Assembly;
        if (msg == null || asm == null || disposed) return false;
        try
        {
            var messageType = asm.GetType("VirtualDesktop.Net.MessageType")!;
            var message = asm.GetType("VirtualDesktop.Net.NetMessage")!;
            var sw = message.GetMethod("CreateOutgoing", new[] { messageType })!.Invoke(null, new[] { Enum.Parse(messageType, "SwitchMonitor") })!;
            message.GetMethod("SendTo")!.Invoke(sw, new[] { msg });
            var kf = message.GetMethod("CreateOutgoing", new[] { messageType })!.Invoke(null, new[] { Enum.Parse(messageType, "ForceKeyFrame") })!;
            message.GetMethod("SendTo")!.Invoke(kf, new[] { msg });
            return true;
        }
        catch (Exception) { return false; }
    }
    internal string? PublicHostId=>tunnelOptions?.ReverseRelay==true ? tunnelOptions.HostId : null;
    internal bool TunnelPluginAvailable => tunnel?.PluginChannelSupported == true && tunnelOptions?.Relay != null && !disposed;
    internal int TunnelPluginPort => tunnel?.PluginPort ?? 0;
    internal bool PortForwardAvailable => tunnel?.PortForwardSupported == true && tunnel?.PortForward != null && !disposed;
    internal PortForwardManager? PortForward => tunnel?.PortForward;
    internal Task<string> RequestPluginGrantAsync(string challenge, CancellationToken cancel)
    {
        if (tunnelOptions?.Relay == null) throw new InvalidOperationException("当前连接未启用 Relay 公网授权");
        return RelayDirectoryClient.GrantPluginAsync(tunnelOptions.Relay, tunnelOptions.RelayFingerprint, tunnelOptions.Certificate, tunnelOptions.HostId, challenge, cancel);
    }
    internal TunnelReconnect Reconnect()=>Switchable?new(tunnelOptions!,activeTunnelAccount,!ViaTurn):throw new InvalidOperationException("反向聚合已结束");
    private static readonly SemaphoreSlim discoveryGate = new(1, 1);
    private readonly TaskCompletionSource runEnded = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private int runStarted;
    private readonly List<IDisposable> channels = new();
    private readonly object gate = new();
    private readonly SemaphoreSlim frameSignal = new(0, 1);
    private long lastQueuedTicks;
    private MediaCodec? decoder;
    private AudioTrack? audio;
    // AudioTrack 每次按已消费的字节数推进游标。只在 audioGate 内复用，断开后不跨会话持有。
    private Java.Nio.ByteBuffer? pcmBuffer;
    private const int PcmChunkBytes = 16 * 1024;
    // 视频格式初始化需要和 MediaCodec 服务同步，耗时可能超过音轨的全部预缓冲。
    // 写入 PCM 只取 audioGate。跨媒体的关闭和采样统一按 gate → audioGate 顺序加锁。
    private readonly object audioGate = new();
    private readonly DirectPlaybackPolicy playback = new();
    private long acceptedPcm, skippedPcm, audibleBlocks, nextPcmReport = 48000 * 4 * 5;
    private long previousPcmAt, longestPcmGap;

    private volatile InputBridge? input;
    private (int X, int Y, int W, int H)? inputBounds;
    private Task? measureTask;
    internal string QualityFolder { get; init; } = "";
    internal volatile DirectQuality? Quality;
    internal VideoRate VideoRate { get; }=new();
    private bool disposed;
    private int renderGeneration;
    private readonly MonotonicVideoTimestamp videoClock = new(System.Diagnostics.Stopwatch.Frequency);
    private long framePackets, slicePackets, firstVideoTicks, lastVideoTicks, lastVideoReport;

    public DirectSession(Surface surface, Action<string> report, Action<string, int, int> videoSize, Action<long?> framePresented, Action<int> payloadReceived, OriginalTunnelOptions? tunnelOptions = null)
    { this.surface = surface; this.report = report; this.videoSize = videoSize; this.framePresented = framePresented; this.payloadReceived = payloadReceived; this.tunnelOptions = tunnelOptions; }

    private void Listen(object target, string name, Action<object> callback)
    {
        Action<object> safe = value =>
        {
            try { callback(value); }
            catch (Exception ex)
            {
#if VD_TEST_PROFILE
                if(LanTest&&!stop.IsCancellationRequested)TraceLan(name,ex);
#endif
                if (!stop.IsCancellationRequested)
                {
                    var root = ex.GetBaseException();
                    Interlocked.CompareExchange(ref failureReason, new IOException("接收失败：" + root.Message, root), null);
                    report("接收失败：" + root.Message);
                    stop.Cancel();
                }
            }
        };
        var eventInfo = target.GetType().GetEvent(name)!;
        var parameters = eventInfo.EventHandlerType!.GetMethod("Invoke")!.GetParameters().Select(p => Expression.Parameter(p.ParameterType)).ToArray();
        var body = Expression.Invoke(Expression.Constant(safe), Expression.Convert(parameters[1], typeof(object)));
        eventInfo.AddEventHandler(target, Expression.Lambda(eventInfo.EventHandlerType, body, parameters).Compile());
    }

    public async Task RunAsync(IPAddress address, string account)
    {
        if (Interlocked.Exchange(ref runStarted, 1) != 0) throw new InvalidOperationException("会话已经启动");
        try { stop.Token.ThrowIfCancellationRequested(); await RunCoreAsync(address, account); }
        catch (OperationCanceledException) when (!disposed && Volatile.Read(ref failureReason) is { } reason) { throw reason; }
        finally { runEnded.TrySetResult(); }
    }

    // 只在设备卡片存在可用公网备选时缩短首次发现，独立手动连接和隧道保留原超时。
    internal bool PreferLocal { get; init; }

    private async Task RunCoreAsync(IPAddress address, string account)
    {
        var intf = Assembly.Load("VirtualDesktop.Interfaces");
        var net = Assembly.Load("VirtualDesktop.Net");
        var shared = Assembly.Load("VirtualDesktop.Mobile.Shared");
        var platform = Enum.Parse(intf.GetType("VirtualDesktop.Interfaces.Platform")!, "OculusQuest");
        string effectiveAccount = (account ?? "").Trim();
        if (tunnelOptions != null)
        {
            report("正在认证原协议 UDP 聚合网关…");
            var created = await OriginalTunnelClient.ConnectAsync(tunnelOptions with {
                Progress = report,
                Diagnostic = msg => global::Android.Util.Log.Info("VDClient", "[Tunnel] " + msg)
            }, error =>
            {
                if (!stop.IsCancellationRequested)
                {
                    Interlocked.CompareExchange(ref failureReason, new IOException("UDP 聚合连接失败：" + error.Message, error), null);
                    report("UDP 聚合连接失败：" + error.Message);
                    stop.Cancel();
                }
            }, stop.Token);
            bool rejected; lock (gate) { rejected = disposed; if (!rejected) tunnel = created; }
            if (rejected) { await created.DisposeAsync(); throw new OperationCanceledException(); }
            if (effectiveAccount.Length == 0 && !string.IsNullOrWhiteSpace(created.ResolvedAccount))
                effectiveAccount = created.ResolvedAccount.Trim();
            if (tunnelOptions.ReverseRelay && effectiveAccount.Length > 0) activeTunnelAccount = effectiveAccount;
            TunnelReady?.Invoke();
            address = IPAddress.Loopback;
        }
        if (effectiveAccount.Length == 0)
            throw new InvalidOperationException("未填写原厂账号，且宿主未配置自动下发；请在宿主 remote-gamepad.json 配置 account 或手动填写");
        var token = Activator.CreateInstance(intf.GetType("VirtualDesktop.Interfaces.PlatformAccessToken")!, platform, effectiveAccount)??throw new InvalidOperationException("无法初始化原协议身份");
#if VD_TEST_PROFILE
        LanPhase="发现";
#endif
        report("正在查找 Streamer…");
        object? computer = null;
        await discoveryGate.WaitAsync(stop.Token);
        try
        {
            // 直连与公网聚合均统一走 LocalDiscovery.FindAsync（回环临时源端口 + 有限重发），
            // 避免原厂 ComputerDiscoveryClient 在手机外网 4G/5G 下强绑 38850 或多播异常静默返回空列表。
            computer=PreferLocal && tunnel == null ? await LocalDiscovery.FindPreferredAsync(net,address,token,stop.Token)
                : await LocalDiscovery.FindAsync(net,address,token,tunnel?.DiscoveryPort??38850,stop.Token);
        }
        finally { discoveryGate.Release(); }
        if (computer == null) throw new IOException(tunnel == null ? "未找到 Streamer" : "聚合隧道已通但未找到 Streamer");
#if VD_TEST_PROFILE
        LanPhase="四路";
#endif
        object Get(string name) => computer.GetType().GetProperty(name)!.GetValue(computer)!;
        // 未发现该宿主时不能向旧 IP 上的插件发送本地账号。
        if (tunnel==null && !stop.IsCancellationRequested) LocalReady?.Invoke();
        var endpoint = (IPEndPoint)Get("UdpEndPoint");
        using var aes = Aes.Create(); aes.IV = (byte[])Get("IV"); aes.Key = (byte[])Get("Key"); aes.Padding = PaddingMode.None;
        using var udp = IPAddress.IsLoopback(endpoint.Address)
            ? new UdpClient(new IPEndPoint(IPAddress.Loopback, 0))
            : new UdpClient(endpoint.AddressFamily);
        var hello = new byte[17]; Array.Copy((byte[])Get("ConnectionID"), hello, 16); hello[16] = Convert.ToByte(platform);
        object New(string type, params object[] args)
        {
            var value = Activator.CreateInstance(net.GetType("VirtualDesktop.Net." + type)!, args)!;
            lock (gate) { if (disposed) { ((IDisposable)value).Dispose(); throw new OperationCanceledException(); } channels.Add((IDisposable)value); }
            return value;
        }
        var messaging = New("NetMessagingClient", new IPEndPoint(IPAddress.IPv6Any, 0));
        var video = New("NetVideoClient", new IPEndPoint(IPAddress.IPv6Any, 0));
        var audioClient = New("NetAudioClient", new IPEndPoint(IPAddress.IPv6Any, 0));
        var data = New("NetDataClient", new IPEndPoint(IPAddress.IPv6Any, 0));
        object Settings(string name) => shared.GetType("VirtualDesktop.Mobile." + name)!.GetProperty("Default", BindingFlags.Public | BindingFlags.Static | BindingFlags.FlattenHierarchy)!.GetValue(null)!;
        var userSettings = Settings("SharedUserSettings"); var mobile = Settings("SharedMobileSettings"); var streamer = Settings("SharedStreamerSettings");
        netAssembly = net;
        messagingChannel = messaging;
        streamerSettings = streamer;
        try
        {
            if (streamer.GetType().GetEvent("CanSwitchMonitorChanged") != null)
                Listen(streamer, "CanSwitchMonitorChanged", _ => MonitorSwitchChanged?.Invoke());
        }
        catch (Exception) { }
        userSettings.GetType().GetMethod("InitializeAsServer")!.Invoke(userSettings, new[] { messaging });
        mobile.GetType().GetMethod("InitializeAsServer")!.Invoke(mobile, new[] { messaging });
        streamer.GetType().GetMethod("InitializeAsClient")!.Invoke(streamer, new[] { messaging });
        var hmd = mobile.GetType().GetProperty("HmdType")!; hmd.SetValue(mobile, Enum.Parse(hmd.PropertyType, "OculusQuest2"));
        mobile.GetType().GetProperty("UseAnnexB")!.SetValue(mobile, true);
        DirectQuality quality=new(QualityFolder,tunnel?.Relayed,userSettings,mobile);
        mobile.GetType().GetProperty("DesktopFramerate")!.SetValue(mobile,quality.Target.Fps);
        Listen(video, "FormatChanged", OnFormat);
        Listen(video, "FrameReceived", e =>
        {
            if (Feedback is { } send)
            {
                object metadata = e.GetType().GetField("Metadata")!.GetValue(e)!;
                (float left, float right) = FrameFeedback.Read(metadata);
                if (playback.SendFeedback((left, right), Environment.TickCount64)) send(left, right);
            }
            OnVideo(e, "Metadata");
        });
        Listen(video, "SliceReceived", e => OnVideo(e, "Header"));
        Listen(audioClient, "SampleReceived", OnAudio);
        var encrypt=(bool)Get("EncryptLocalTraffic");
        // 公网聚合且本机回环未开启原厂局部加密时，自动启用 Audio Opus 压缩与 Input 1 MiB 测速限流。
        if(tunnel!=null){
            tunnel.AudioNetworkBytes=payloadReceived;
            if(!encrypt && tunnel.AudioOpusSupported)tunnel.EnableAudioOpus(true);
            if(!encrypt && tunnel.InputBitrateCapSupported)tunnel.EnableInputBitrateCap(true);
        }
        // 直连与聚合统一走与 WPF 一致的并行 LocalPeer.ConnectAsync 路径，避免绑定固定本地端口。
        using var opening=CancellationTokenSource.CreateLinkedTokenSource(stop.Token);
        async Task Open(object channel,int port,bool encrypted){
            try{await LocalPeer.ConnectAsync(channel,aes,address,port,encrypted,opening.Token);}
#if VD_TEST_PROFILE
            catch(Exception failure){
                if(LanTest&&!opening.IsCancellationRequested)TraceLan("通道"+port,failure);
#else
            catch(Exception){
#endif
                opening.Cancel();throw;
            }
        }
        var channelsReady=Task.WhenAll(
            Open(messaging,tunnel?.Port("Messaging")??38810,true),
            Open(video,tunnel?.Port("Video")??38830,encrypt),
            Open(audioClient,tunnel?.Port("Audio")??38840,encrypt),
            Open(data,tunnel?.Port("Input")??38820,encrypt));
        try{await udp.SendAsync(hello,endpoint,opening.Token);}
        catch{
            opening.Cancel();try{await channelsReady;}catch(Exception){}throw;
        }
        await channelsReady;
        if(tunnel!=null)await tunnel.WaitForTcpAsync(stop.Token);
        stop.Token.ThrowIfCancellationRequested();
#if VD_TEST_PROFILE
        LanPhase="接收";
        if(LanTest){
            lanAudioChannel=audioClient;
            global::Android.Util.Log.Info("VDLanTest","四路已连接");
        }
#endif
        // 后台调用原厂 TryMeasureBitrate 完整消费 38820 测速流，完成后再创建 InputBridge 写流（避免并发读写）；
        // 同时立即在独立通道启动音视频接收与公网码率配置，兼容慢速 TURN 与低 tcp_rmem 机型。
        global::Android.Util.Log.Info("VDClient", $"[Tunnel] Input 带宽测速开始 · cap={(tunnel != null && !encrypt && tunnel.InputBitrateCapSupported ? "1MiB" : "host")}");
        var measureMethod = data.GetType().GetMethod("TryMeasureBitrate")!;
        var drain = Task.Run(() =>
        {
            using var reg = stop.Token.Register(() => { try { data.GetType().GetMethod("Disconnect")?.Invoke(data, null); } catch (Exception) { } });
            try
            {
                object?[] args = [0];
                bool ok = (bool)measureMethod.Invoke(data, args)!;
                int bps = args[0] is int value ? value : 0;
                if (stop.IsCancellationRequested) return;
                global::Android.Util.Log.Info("VDClient", $"[Tunnel] Input 带宽测速完成 · ok={ok} · bps={bps}");
                lock (gate)
                {
                    if (disposed || stop.IsCancellationRequested) return;
                    var createdInput = new InputBridge(data, net, shared, intf, report);
                    if (inputBounds is { } b) createdInput.SetBounds(b.X, b.Y, b.W, b.H);
                    input = createdInput;
                }
            }
            catch (Exception ex)
            {
                if (stop.IsCancellationRequested) return;
                var root = ex.GetBaseException();
                global::Android.Util.Log.Warn("VDClient", $"[Tunnel] Input 带宽测速失败 · {root.GetType().Name}");
                Interlocked.CompareExchange(ref failureReason, new IOException("带宽测速失败：" + root.Message, root), null);
                report("带宽测速失败：" + root.Message);
                stop.Cancel();
            }
        });
        lock (gate) { measureTask = drain; }
        video.GetType().GetMethod("StartReceiving")!.Invoke(video, null); audioClient.GetType().GetMethod("StartReceiving")!.Invoke(audioClient, null);
        lock (gate)
        {
            if (disposed) return;
            quality.Start();
            Quality=quality;
        }
        var messageType = net.GetType("VirtualDesktop.Net.MessageType")!; var message = net.GetType("VirtualDesktop.Net.NetMessage")!;
        void Keyframe() { var request = message.GetMethod("CreateOutgoing", new[] { messageType })!.Invoke(null, new[] { Enum.Parse(messageType, "ForceKeyFrame") })!; message.GetMethod("SendTo")!.Invoke(request, new[] { messaging }); }
#if VD_TEST_PROFILE
        LanPhase="媒体";
#endif
        startup.Start();Keyframe();report("已连接，等待视频格式…");
        int ticks=0;
        while (!stop.IsCancellationRequested && video.GetType().GetProperty("Status")!.GetValue(video)?.ToString() == "ConnectedToPeer")
        {
            await Task.Delay(TimeSpan.FromSeconds(1),stop.Token);
            if(startup.Expired() is {} reason)throw new TimeoutException(reason);
            // 公网 SCTP 为可靠有序通道不会丢 H.264 帧，取消每 10 秒强刷 IDR 避免周期性大突发尖峰。
            if(tunnel == null && ++ticks%10==0)Keyframe();
        }
#if VD_TEST_PROFILE
        if(LanTest&&!stop.IsCancellationRequested)TraceLan("视频断开",new EndOfStreamException());
#endif
    }

    private static int Dimension(object size, string name)
    {
        var type = size.GetType(); return Convert.ToInt32(type.GetField(name)?.GetValue(size) ?? type.GetProperty(name)?.GetValue(size) ?? 0);
    }
    private void OnFormat(object e)
    {
        var format = e.GetType().GetProperty("Format")!.GetValue(e)!; var type = format.GetType();
        var codec = type.GetField("Codec")!.GetValue(format)!.ToString()!;
        var size = type.GetField("FrameSize")!.GetValue(format)!; var width = Dimension(size, "Width"); var height = Dimension(size, "Height");
        var bounds = type.GetField("Bounds")!.GetValue(format)!;
        global::Android.Util.Log.Debug("VDClient", $"显示区域 {Dimension(bounds, "X")},{Dimension(bounds, "Y")} {Dimension(bounds, "Width")}x{Dimension(bounds, "Height")}");
        var mime = codec.Contains("264", StringComparison.OrdinalIgnoreCase) ? "video/avc" : codec.Contains("265", StringComparison.OrdinalIgnoreCase) || codec.Contains("HEVC", StringComparison.OrdinalIgnoreCase) ? "video/hevc" : codec.Contains("AV1", StringComparison.OrdinalIgnoreCase) ? "video/av01" : throw new NotSupportedException("不支持的视频编码：" + codec);
        if (width <= 0 || height <= 0) throw new InvalidDataException("视频分辨率无效");
        int generation;
        lock (gate)
        {
            if (disposed) return;
            int bx = Dimension(bounds, "X"), by = Dimension(bounds, "Y"), bw = Dimension(bounds, "Width"), bh = Dimension(bounds, "Height");
            inputBounds = (bx, by, bw, bh);
            input?.SetBounds(bx, by, bw, bh);
            rendering.Stop(decoder);
            decoder?.Stop(); decoder?.Release(); decoder?.Dispose();
#if VD_TEST_PROFILE
            if(LanTest)lanFormat=mime+" "+width+" "+height;
#endif
            decoder = MediaCodec.CreateDecoderByType(mime) ?? throw new IOException("没有可用的视频解码器");
            ConfigureDecoder(decoder, mime, width, height);
            rendering.Start(decoder);decoder.Start();
            videoClock.Reset();
            Volatile.Write(ref lastQueuedTicks, 0);
            generation = ++renderGeneration;
        }
        report($"视频：{codec} {width}×{height}"+(tunnel==null?"":" · "+tunnel.PathLabel));
        videoSize(codec, width, height);
        _ = Task.Run(() => RenderAsync(generation));
    }
    private void ConfigureDecoder(MediaCodec codec, string mime, int width, int height)
    {
        // Android 11+ 优先开启标准低延迟硬解并设为实时优先级，减少多帧 DPB 重排缓冲；不兼容机型自动回退。
        if (OperatingSystem.IsAndroidVersionAtLeast(30))
        {
            try
            {
                var caps = codec.CodecInfo?.GetCapabilitiesForType(mime);
                if (caps?.IsFeatureSupported(MediaFormat.KeyLowLatency) == true)
                {
                    using var lowLatency = MediaFormat.CreateVideoFormat(mime, width, height);
                    lowLatency.SetInteger(MediaFormat.KeyPriority, 0);
                    lowLatency.SetInteger(MediaFormat.KeyLowLatency, 1);
                    codec.Configure(lowLatency, surface, null, MediaCodecConfigFlags.None);
                    global::Android.Util.Log.Info("VDClient", $"MediaCodec 已启用低延迟模式：{codec.Name} {mime} {width}x{height}");
                    return;
                }
            }
            catch (Exception ex)
            {
                global::Android.Util.Log.Warn("VDClient", "MediaCodec 低延迟配置回退：" + ex.Message);
                try { codec.Reset(); } catch (Exception) { }
            }
        }
        using var media = MediaFormat.CreateVideoFormat(mime, width, height);
        media.SetInteger(MediaFormat.KeyPriority, 0);
        codec.Configure(media, surface, null, MediaCodecConfigFlags.None);
    }
    private void SignalFrame()
    {
        try { if (frameSignal.CurrentCount == 0) frameSignal.Release(); }
        catch (SemaphoreFullException) { }
    }
    private async Task RenderAsync(int generation)
    {
        using var info = new MediaCodec.BufferInfo();
        while (!stop.IsCancellationRequested)
        {
            bool drained = false;
            lock (gate)
            {
                if (decoder == null || disposed || generation != renderGeneration) return;
                // 连续排空当前已就绪的解码输出帧，消除固定 5 ms 轮询带来的额外显示延迟。
                while (true)
                {
                    var index = decoder.DequeueOutputBuffer(info, 0);
                    if (index < 0) break;
                    drained = true;
                    var now = (long)(System.Diagnostics.Stopwatch.GetTimestamp() * (1_000_000d / System.Diagnostics.Stopwatch.Frequency));
                    var elapsed = info.PresentationTimeUs > 0 ? now - info.PresentationTimeUs : (long?)null;
                    decoder.ReleaseOutputBuffer(index, true);startup.Frame();Interlocked.Increment(ref submitted);framePresented(elapsed);
#if VD_TEST_PROFILE
                    if(submitted==1||submitted%60==0)global::Android.Util.Log.Info("VDValidation","surface-submitted="+submitted);
#endif
                }
            }
            long recent = Volatile.Read(ref lastQueuedTicks);
            // 帧刚入队后的 25 ms 活跃窗口内按 1 ms 短等待尽快取片，空闲后回到 5 ms 节省电量。
            bool active = drained || (recent != 0 && System.Diagnostics.Stopwatch.GetTimestamp() - recent <= System.Diagnostics.Stopwatch.Frequency / 40);
            try { await frameSignal.WaitAsync(active ? 1 : 5, stop.Token); }
            catch (OperationCanceledException) { return; }
        }
    }
    private void OnVideo(object e, string field)
    {
        long arrival = System.Diagnostics.Stopwatch.GetTimestamp();
        var header = e.GetType().GetField(field)!.GetValue(e)!; var length = (int)header.GetType().GetField("DataSize")!.GetValue(header)!;
        if (length <= 0 || length > 32 * 1024 * 1024) throw new InvalidDataException("视频包长度无效");
        if (field == "Metadata" && header.GetType().GetField("EncodeTime")?.GetValue(header) is float encMs && encMs > 0)
            EncodeTimeReported?.Invoke(encMs);
        startup.Data();VideoRate.Add(length);payloadReceived(length);
        System.IO.Stream source = (System.IO.Stream)e.GetType().GetField("Stream")!.GetValue(e)!;
        byte[] bytes = ArrayPool<byte>.Shared.Rent(length);
        try
        {
            // 租借数组经常大于协议帧。不能把下一帧的数据也读进来，必须严格按头部声明的长度读取。
            source.ReadExactly(bytes, 0, length);
            SubmitVideo(bytes, length, field, arrival);
        }
        finally { ArrayPool<byte>.Shared.Return(bytes, clearArray: true); }
    }

    private void SubmitVideo(byte[] bytes, int length, string field, long arrival)
    {
        lock (gate)
        {
            if (disposed) return;
            if (framePackets + slicePackets == 0) firstVideoTicks = arrival;
            lastVideoTicks = Math.Max(lastVideoTicks, arrival);
            if (field == "Metadata") framePackets++; else slicePackets++;
            if (lastVideoReport == 0 || arrival - lastVideoReport >= System.Diagnostics.Stopwatch.Frequency * 5)
            {
                lastVideoReport = arrival; ReportVideoTiming();
            }
            if (decoder == null || disposed) return;
            var index = decoder.DequeueInputBuffer(0); if (index < 0) return;
            using var buffer = decoder.GetInputBuffer(index); if (buffer == null) return;
            buffer.Clear();
            if (buffer.Remaining() < length) { decoder.QueueInputBuffer(index, 0, 0, 0, MediaCodecBufferFlags.None); report("视频帧超过解码缓冲区"); return; }
            // 直接写入 MediaCodec 管理的输入缓冲，避免绑定层为每帧在 Java 堆上再创建一份大数组。
            // 只在取得输入槽后访问有效范围，提交后不再引用该地址。非直接缓冲仍可正常解码。
            IntPtr address = buffer.IsDirect ? buffer.GetDirectBufferAddress() : IntPtr.Zero;
            if (address != IntPtr.Zero) Marshal.Copy(bytes, 0, address, length);
            else buffer.Put(bytes, 0, length);
            // 在帧体完整读完、即将入队硬解时采样单调时钟，确保解码耗时不混入网络收帧等待时间。
            long queued = System.Diagnostics.Stopwatch.GetTimestamp();
            var timestamp = videoClock.Next(queued);
            decoder.QueueInputBuffer(index, 0, length, timestamp, MediaCodecBufferFlags.None);
            Volatile.Write(ref lastQueuedTicks, queued);
        }
        SignalFrame();
    }
    private void ReportVideoTiming()
    {
        // 完整帧包和切片独立统计，不能把两者相加当作完整画面FPS；不推算跨机器延迟。
        double seconds = framePackets + slicePackets < 2 ? 0 :
            (lastVideoTicks - firstVideoTicks) / (double)System.Diagnostics.Stopwatch.Frequency;
        global::Android.Util.Log.Info("VDClient", $"video-arrival frames={framePackets} slices={slicePackets} elapsedSeconds={seconds:F3} clock=local-monotonic-microseconds");
    }
    private void OnAudio(object e)
    {
#if VD_TEST_PROFILE
        if(LanTest)Interlocked.Increment(ref pcmCallbacks);
#endif
        var type=e.GetType();int length=(int)type.GetField("DataSize")!.GetValue(e)!;
        var data=(IntPtr)type.GetField("Data")!.GetValue(e)!;
        // 一个采样帧占四字节。长度非法或无数据指针时，不交给播放器，也不计入有效载荷。
        if(length is <=0 or >1024*1024||length%4!=0||data==IntPtr.Zero){
#if VD_TEST_PROFILE
            if(LanTest)Interlocked.Increment(ref pcmRejected);
#endif
            return;
        }
        // 局域网直连统计 PCM 有效载荷；公网聚合已通过 tunnel.AudioNetworkBytes 统计真实压缩音频网络字节，避免码率虚高 +1.54 Mbps。
        if(tunnel==null)payloadReceived(length);
        byte[] bytes = ArrayPool<byte>.Shared.Rent(length);
        try
        {
            Marshal.Copy(data, bytes, 0, length);
            SubmitPcm(bytes, length);
        }
        finally { ArrayPool<byte>.Shared.Return(bytes, clearArray: true); }
    }

    // 重试时重新填充本次尚未写入的区间。音轨游标由系统更新，不能假设第一次写入已消费全部数据。
    private int WritePcm(AudioTrack track, byte[] bytes, int offset, int count)
    {
        int size = Math.Min(PcmChunkBytes, count);
        pcmBuffer?.Clear();
        IntPtr address = pcmBuffer?.GetDirectBufferAddress() ?? IntPtr.Zero;
        if (address == IntPtr.Zero) return track.Write(bytes, offset, size, WriteMode.NonBlocking);
        Marshal.Copy(bytes, offset, address, size);
        return track.Write(pcmBuffer!, size, WriteMode.NonBlocking);
    }

    private void SubmitPcm(byte[] bytes, int length)
    {
        long deadline = Environment.TickCount64 + 100;
        int offset = 0;
        bool audible = false;
        // 每条原厂音频连接只有一个顺序回调。队列满时仅等待该通道，不持锁阻塞关闭。
        bool firstWrite = true;
        while (offset < length)
        {
            lock (audioGate)
            {
                if (stop.IsCancellationRequested) return;
                if (firstWrite)
                {
                    long current = Environment.TickCount64;
                    if (previousPcmAt != 0) longestPcmGap = Math.Max(longestPcmGap, current - previousPcmAt);
                    previousPcmAt = current;
#if VD_TEST_PROFILE
                    if (LanTest) pcmReceived += length;
#endif
                    firstWrite = false;
                }
                if (audio == null)
                {
                    const global::Android.Media.Encoding format = global::Android.Media.Encoding.Pcm16bit;
                    int minimum = AudioTrack.GetMinBufferSize(48000, ChannelOut.Stereo, format);
                    audio = new AudioTrack(global::Android.Media.Stream.Music, 48000, ChannelOut.Stereo,
                        format, DirectPlaybackPolicy.BufferBytes(minimum), AudioTrackMode.Stream);
                    pcmBuffer = Java.Nio.ByteBuffer.AllocateDirect(PcmChunkBytes);
                }
                int amount = WritePcm(audio, bytes, offset, length - offset);
                if (amount < 0 || amount > Math.Min(PcmChunkBytes, length - offset) || amount % 4 != 0)
                    throw new IOException("音轨写入失败 " + amount);
                acceptedPcm += amount;
                if (!audible && bytes.AsSpan(offset, amount).IndexOfAnyExcept((byte)0) >= 0)
                {
                    audible = true;
                    audibleBlocks++;
                }
                if (playback.BeginAudio(amount))
                {
#if VD_TEST_PROFILE
                    if (LanTest) audio.SetVolume(silentLoopback ? 0f : 0.05f);
#endif
                    audio.Play();
                }
#if VD_TEST_PROFILE
                if (amount > 0)
                {
                    if (pcmWritten == 0) global::Android.Util.Log.Info("VDValidation", "pcm-first-bytes=" + amount);
                    if (LanTest && audible) pcmNotSilent = true;
                    pcmWritten += amount;
                }
#endif
                offset += amount;
                if (acceptedPcm >= nextPcmReport)
                {
                    ReportAudio();
                    nextPcmReport = acceptedPcm + 48000 * 4 * 15;
                }
                if (offset == length) return;
                if (Environment.TickCount64 >= deadline)
                {
                    skippedPcm += length - offset;
                    return;
                }
            }
            if (stop.Token.WaitHandle.WaitOne(2)) return;
        }
    }

    private void ReportAudio()
    {
        if (audio == null) return;
        // 只记录实际计数，不读取系统音量，不保存 PCM。诊断失败不打断音视频或回收。
        try
        {
            global::Android.Util.Log.Info("VDClient", $"audio-playback bytes={acceptedPcm} nonSilentBlocks={audibleBlocks} head={audio.PlaybackHeadPosition} underruns={audio.UnderrunCount} skipped={skippedPcm} maxGapMs={longestPcmGap}");
        }
        catch (Exception) { global::Android.Util.Log.Warn("VDClient", "音轨状态不可用"); }
    }

    public void Dispose()
    {
        IDisposable[] ownedChannels;
        InputBridge? ownedInput;
        Task? ownedMeasure;
        lock (gate)
        {
            if (disposed) return; disposed = true; stop.Cancel();
            lock (audioGate)
            {
#if VD_TEST_PROFILE
                CaptureLanStop();
#endif
                ReportAudio();
                try { audio?.Stop(); audio?.Release(); }
                finally
                {
                    audio?.Dispose(); audio = null;
                    pcmBuffer?.Dispose(); pcmBuffer = null;
                }
            }
            ReportVideoTiming();
            ownedChannels = channels.ToArray(); channels.Clear();
            ownedInput = input; input = null;
            ownedMeasure = measureTask; measureTask = null;
            Quality=null;
            rendering.Stop(decoder);
            decoder?.Stop(); decoder?.Release(); decoder?.Dispose(); decoder = null;
        }
        // 释放网络连接可能等待回调线程，必须在退出锁之后进行。
        ownedInput?.Dispose();
        foreach (var channel in ownedChannels) channel.Dispose();
        // 等待后台 RunAsync 与测速排空退出后再释放证书，避免 TLS 握手与页面关闭并发使用。
        activeTunnelAccount="";
        Released = Task.Run(async () => {
            try{
                if (ownedMeasure != null) try { await ownedMeasure; } catch (Exception) { }
                if (Volatile.Read(ref runStarted) != 0) await runEnded.Task;
                if (tunnel != null) await tunnel.DisposeAsync();
            }finally{tunnelOptions?.Certificate.Dispose();}
        });
    }

    internal string SetStreamQuality(StreamTarget value)
    {
        lock (gate)
        {
            if (disposed || stop.IsCancellationRequested || Quality==null)
                throw new InvalidOperationException("请先连接视频");
            return Quality.Apply(value);
        }
    }

    public bool ViewOnly {get;set;}
    private InputBridge? ActiveInput=>ViewOnly?null:input;
    public void Key(ushort code, bool down) => ActiveInput?.Key(code, down);
    public void Pointer(float x, float y, bool active, bool left, bool right = false,bool middle=false) => ActiveInput?.Pointer(x, y, active, left, right,middle);
    public void MouseButton(int code,bool down,bool physical=false)=>ActiveInput?.MouseButton(code,down,physical);
    public void MappedMotion(int dx,int dy,int wheel=0)=>ActiveInput?.MappedMotion(dx,dy,wheel);
    public void Mouse(float dx, float dy, bool left, bool right, bool middle, int scroll = 0) => ActiveInput?.Mouse(dx, dy, left, right, middle, scroll);
    public void Gamepad(short buttons, short lx, short ly, short rx, short ry, byte lt, byte rt) => ActiveInput?.Gamepad(buttons, lx, ly, rx, ry, lt, rt);
    public void ReleaseInput() => input?.ReleaseAll();
}
