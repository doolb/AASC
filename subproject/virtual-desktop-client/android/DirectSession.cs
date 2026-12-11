using Android.Media;
using Android.Views;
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
internal sealed class DirectSession : IDisposable
{
    public Action<float, float>? Feedback { get; set; }
    private readonly Surface surface;
    private readonly Action<string> report;
    private readonly Action<string, int, int> videoSize;
    private readonly Action<long?> framePresented;
    private readonly Action<int> payloadReceived;
    private readonly CancellationTokenSource stop = new();
    private readonly OriginalTunnelOptions? tunnelOptions;
    private OriginalTunnelClient? tunnel;
    private static readonly SemaphoreSlim discoveryGate = new(1, 1);
    private readonly TaskCompletionSource runEnded = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private int runStarted;
    private readonly List<IDisposable> channels = new();
    private readonly object gate = new();
    private MediaCodec? decoder;
    private AudioTrack? audio;
    private InputBridge? input;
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
                if (!stop.IsCancellationRequested) { report("接收失败：" + ex.GetBaseException().Message); stop.Cancel(); }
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
        finally { runEnded.TrySetResult(); }
    }

    private async Task RunCoreAsync(IPAddress address, string account)
    {
        var intf = Assembly.Load("VirtualDesktop.Interfaces");
        var net = Assembly.Load("VirtualDesktop.Net");
        var shared = Assembly.Load("VirtualDesktop.Mobile.Shared");
        var platform = Enum.Parse(intf.GetType("VirtualDesktop.Interfaces.Platform")!, "OculusQuest");
        var token = Activator.CreateInstance(intf.GetType("VirtualDesktop.Interfaces.PlatformAccessToken")!, platform, account);
        if (tunnelOptions != null)
        {
            report("正在认证原协议 UDP 聚合网关…");
            var created = await OriginalTunnelClient.ConnectAsync(tunnelOptions, error => { if (!stop.IsCancellationRequested) { report("UDP 聚合连接失败：" + error.Message); stop.Cancel(); } }, stop.Token);
            bool rejected; lock (gate) { rejected = disposed; if (!rejected) tunnel = created; }
            if (rejected) { await created.DisposeAsync(); throw new OperationCanceledException(); }
            address = IPAddress.Loopback;
        }
        using var discovery = (IDisposable)Activator.CreateInstance(net.GetType("VirtualDesktop.Net.ComputerDiscoveryClient")!)!;
        report("正在查找 Streamer…");
        object? computer = null;
        await discoveryGate.WaitAsync(stop.Token);
        try
        {
            var broadcast = (IPEndPoint)discovery.GetType().GetField("IPv4BroadcastEP", BindingFlags.NonPublic | BindingFlags.Static)!.GetValue(null)!;
            var previousAddress = broadcast.Address; int previousPort = broadcast.Port;
            try
            {
                broadcast.Address = address; if (tunnel != null) broadcast.Port = tunnel.DiscoveryPort;
                var find = (Task)discovery.GetType().GetMethod("FindComputersAsync")!.Invoke(discovery, new[] { token })!;
                await find.WaitAsync(TimeSpan.FromSeconds(15), stop.Token);
                var results = (IEnumerable)find.GetType().GetProperty("Result")!.GetValue(find)!;
                foreach (var c in results) if (((IPEndPoint)c.GetType().GetProperty("UdpEndPoint")!.GetValue(c)!).Address.Equals(address)) { computer = c; break; }
            }
            finally { if (tunnel != null) { broadcast.Address = previousAddress; broadcast.Port = previousPort; } }
        }
        finally { discoveryGate.Release(); }
        if (computer == null) throw new IOException("未找到 Streamer");
        object Get(string name) => computer.GetType().GetProperty(name)!.GetValue(computer)!;
        var endpoint = (IPEndPoint)Get("UdpEndPoint");
        using var aes = Aes.Create(); aes.IV = (byte[])Get("IV"); aes.Key = (byte[])Get("Key"); aes.Padding = PaddingMode.None;
        using var udp = new UdpClient(endpoint.AddressFamily);
        var hello = new byte[17]; Array.Copy((byte[])Get("ConnectionID"), hello, 16); hello[16] = Convert.ToByte(platform);
        await udp.SendAsync(hello, hello.Length, endpoint); await Task.Delay(50, stop.Token);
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
        userSettings.GetType().GetMethod("InitializeAsServer")!.Invoke(userSettings, new[] { messaging });
        mobile.GetType().GetMethod("InitializeAsServer")!.Invoke(mobile, new[] { messaging });
        streamer.GetType().GetMethod("InitializeAsClient")!.Invoke(streamer, new[] { messaging });
        var hmd = mobile.GetType().GetProperty("HmdType")!; hmd.SetValue(mobile, Enum.Parse(hmd.PropertyType, "OculusQuest2"));
        mobile.GetType().GetProperty("UseAnnexB")!.SetValue(mobile, true);
        mobile.GetType().GetProperty("DesktopFramerate")!.SetValue(mobile, 60);
        Listen(video, "FormatChanged", OnFormat);
        Listen(video, "FrameReceived", e => { var metadata = e.GetType().GetField("Metadata")!.GetValue(e)!; var motors = FrameFeedback.Read(metadata); Feedback?.Invoke(motors.Left, motors.Right); OnVideo(e, "Metadata"); });
        Listen(video, "SliceReceived", e => OnVideo(e, "Header"));
        Listen(audioClient, "SampleReceived", OnAudio);
        async Task Connect(object channel, int port, bool encrypted)
        {
            var task = (Task)channel.GetType().GetMethod("ConnectToLocalPeerAsync")!.Invoke(channel, new object[] { aes, IPAddress.IPv6Any, new[] { address }, port, encrypted })!;
            await task.WaitAsync(TimeSpan.FromSeconds(12), stop.Token);
            if (channel.GetType().GetProperty("Status")!.GetValue(channel)?.ToString() != "ConnectedToPeer") throw new IOException($"端口 {port} 连接失败");
        }
        await Connect(messaging, tunnel?.Port("Messaging") ?? 38810, true);
        var encrypt = (bool)Get("EncryptLocalTraffic");
        await Connect(video, tunnel?.Port("Video") ?? 38830, encrypt); await Connect(audioClient, tunnel?.Port("Audio") ?? 38840, encrypt); await Connect(data, tunnel?.Port("Input") ?? 38820, encrypt);
        if (tunnel != null) await tunnel.WaitForTcpAsync(stop.Token);
        lock (gate) { if (!disposed) input = new InputBridge(data, net, shared, intf, report); }
        video.GetType().GetMethod("StartReceiving")!.Invoke(video, null); audioClient.GetType().GetMethod("StartReceiving")!.Invoke(audioClient, null);
        mobile.GetType().GetProperty("MeasuredBandwidth")!.SetValue(mobile, 100_000_000);
        var messageType = net.GetType("VirtualDesktop.Net.MessageType")!; var message = net.GetType("VirtualDesktop.Net.NetMessage")!;
        void Keyframe() { var request = message.GetMethod("CreateOutgoing", new[] { messageType })!.Invoke(null, new[] { Enum.Parse(messageType, "ForceKeyFrame") })!; message.GetMethod("SendTo")!.Invoke(request, new[] { messaging }); }
        Keyframe(); report("已连接，等待视频格式…");
        while (!stop.IsCancellationRequested && video.GetType().GetProperty("Status")!.GetValue(video)?.ToString() == "ConnectedToPeer")
        { await Task.Delay(TimeSpan.FromSeconds(10), stop.Token); Keyframe(); }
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
            input?.SetBounds(Dimension(bounds, "X"), Dimension(bounds, "Y"), Dimension(bounds, "Width"), Dimension(bounds, "Height"));
            decoder?.Stop(); decoder?.Release(); decoder?.Dispose();
            decoder = MediaCodec.CreateDecoderByType(mime) ?? throw new IOException("没有可用的视频解码器");
            using var media = MediaFormat.CreateVideoFormat(mime, width, height);
            decoder.Configure(media, surface, null, MediaCodecConfigFlags.None); decoder.Start();
            videoClock.Reset();
            generation = ++renderGeneration;
        }
        report($"视频：{codec} {width}×{height}");
        videoSize(codec, width, height);
        _ = Task.Run(() => RenderAsync(generation));
    }
    private async Task RenderAsync(int generation)
    {
        using var info = new MediaCodec.BufferInfo();
        while (!stop.IsCancellationRequested)
        {
            lock (gate)
            {
                if (decoder == null || disposed || generation != renderGeneration) return;
                var index = decoder.DequeueOutputBuffer(info, 0);
                if (index >= 0)
                {
                    var now = (long)(System.Diagnostics.Stopwatch.GetTimestamp() * (1_000_000d / System.Diagnostics.Stopwatch.Frequency));
                    var elapsed = info.PresentationTimeUs > 0 ? now - info.PresentationTimeUs : (long?)null;
                    decoder.ReleaseOutputBuffer(index, true); framePresented(elapsed);
                }
            }
            await Task.Delay(5);
        }
    }
    private void OnVideo(object e, string field)
    {
        long arrival = System.Diagnostics.Stopwatch.GetTimestamp();
        var header = e.GetType().GetField(field)!.GetValue(e)!; var length = (int)header.GetType().GetField("DataSize")!.GetValue(header)!;
        if (length <= 0 || length > 32 * 1024 * 1024) throw new InvalidDataException("视频包长度无效");
        payloadReceived(length);
        var bytes = new byte[length]; ((System.IO.Stream)e.GetType().GetField("Stream")!.GetValue(e)!).ReadExactly(bytes);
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
            buffer.Put(bytes);
            var timestamp = videoClock.Next(arrival);
            decoder.QueueInputBuffer(index, 0, length, timestamp, MediaCodecBufferFlags.None);
        }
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
        var type = e.GetType(); var length = (int)type.GetField("DataSize")!.GetValue(e)!;
        if (length <= 0 || length > 1024 * 1024 || length % 4 != 0) return;
        payloadReceived(length);
        var bytes = new byte[length]; Marshal.Copy((IntPtr)type.GetField("Data")!.GetValue(e)!, bytes, 0, length);
        lock (gate)
        {
            if (disposed) return;
            audio ??= new AudioTrack(global::Android.Media.Stream.Music, 48000, ChannelOut.Stereo, global::Android.Media.Encoding.Pcm16bit, 192000, AudioTrackMode.Stream);
            if (audio.PlayState != PlayState.Playing) audio.Play();
            audio.Write(bytes, 0, bytes.Length, WriteMode.NonBlocking);
        }
    }
    public void Dispose()
    {
        IDisposable[] ownedChannels;
        InputBridge? ownedInput;
        lock (gate)
        {
            if (disposed) return; disposed = true; stop.Cancel();
            ReportVideoTiming();
            ownedChannels = channels.ToArray(); channels.Clear();
            ownedInput = input; input = null;
            decoder?.Stop(); decoder?.Release(); decoder?.Dispose(); decoder = null;
            audio?.Stop(); audio?.Release(); audio?.Dispose(); audio = null;
        }
        // 释放网络连接可能等待回调线程，必须在退出锁之后进行。
        ownedInput?.Dispose();
        foreach (var channel in ownedChannels) channel.Dispose();
        // 等待后台 RunAsync 退出后再释放证书，避免 TLS 握手与页面关闭并发使用。
        _ = Task.Run(async () => {
            if (Volatile.Read(ref runStarted) != 0) await runEnded.Task;
            if (tunnel != null) await tunnel.DisposeAsync();
            tunnelOptions?.Certificate.Dispose();
        });
    }

    public void Key(ushort code, bool down) => input?.Key(code, down);
    public void Pointer(float x, float y, bool active, bool left, bool right = false) => input?.Pointer(x, y, active, left, right);
    public void Mouse(float dx, float dy, bool left, bool right, bool middle, int scroll = 0) => input?.Mouse(dx, dy, left, right, middle, scroll);
    public void Gamepad(short buttons, short lx, short ly, short rx, short ry, byte lt, byte rt) => input?.Gamepad(buttons, lx, ly, rx, ry, lt, rt);
    public void ReleaseInput() => input?.ReleaseAll();
}
