using System.Linq.Expressions;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Runtime.Loader;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Channels;
using Aasc.VirtualDesktop.Host;
using ObfN_1C02;
using ObfN_C28B;
using VirtualDesktopClient.Shared;
using static Program;

/// <summary>与真机使用同一套 Net、Mobile 和 InputBridge。真实采集只在显式 --live 时启动。</summary>
internal sealed class VendorInterop(bool isolated)
{
    private readonly Assembly net = Assembly.Load("VirtualDesktop.Net");
    private readonly Assembly shared = Assembly.Load("VirtualDesktop.Mobile.Shared");
    private readonly Assembly interfaces = Assembly.Load("VirtualDesktop.Interfaces");
    private readonly string account = Guid.NewGuid().ToString("N");
    private readonly IPAddress address = IPAddress.Loopback;
    private int discovery, refresh;
    private byte[]? previous;

    internal static async Task RunAsync(bool live, bool isolated)
    {
        string folder = Path.GetFullPath("../virtual-desktop-client/artifacts/direct-protocol");
        Assembly? Resolve(AssemblyLoadContext context, AssemblyName name)
        {
            string path = Path.Combine(folder, name.Name + ".dll");
            return File.Exists(path) ? context.LoadFromAssemblyPath(path) : null;
        }
        AssemblyLoadContext.Default.Resolving += Resolve;
        try
        {
            if (isolated) RequirePrivateDisplay();
            VendorInterop run = new(isolated);
            LocalPeer.Validate(run.net);
            run.Layout();
            if (live) await run.LiveAsync();
        }
        finally { AssemblyLoadContext.Default.Resolving -= Resolve; }
    }

    private static void RequirePrivateDisplay()
    {
        // 与脚本刚启动的 Xvnc 逐项核对，拒绝误在 :0 上启用剪贴板或写入测试数据。
        string? display = Environment.GetEnvironmentVariable("DISPLAY");
        string? auth = Environment.GetEnvironmentVariable("XAUTHORITY");
        if (!OperatingSystem.IsLinux() || display is null || auth is null ||
            !auth.StartsWith("/tmp/vd-isolated.", StringComparison.Ordinal) ||
            !int.TryParse(Environment.GetEnvironmentVariable("VD_ISOLATED_X_PID"), out int pid))
            throw new InvalidOperationException("请使用 npm run test:unified:isolated");
        string[] command = File.ReadAllText($"/proc/{pid}/cmdline").Split('\0');
        if (Path.GetFileName(command[0]) != "Xvnc" || command[1] != display || !command.Contains(auth) ||
            Environment.GetEnvironmentVariable("PULSE_SERVER") != "unix:" + Path.GetDirectoryName(auth) + "/no-audio")
            throw new InvalidOperationException("隔离显示器或音频地址不符");
    }

    private void Layout()
    {
        Type frame = shared.GetType("VirtualDesktop.Mobile.FrameData", true)!;
        Type state = frame.GetField("InputState")!.FieldType;
        Check((int)frame.GetField("BaseFrameDataSize")!.GetValue(null)! == ObfT_3DB4.ObfF_14B3E &&
            Marshal.OffsetOf(frame, "InputState") == Marshal.OffsetOf<ObfT_3DB4>(nameof(ObfT_3DB4.ObfF_14B43)),
            "厂商 FrameData 输入起点与 BaseFrameDataSize");
        string[] names = ["LeftPointerState", "RightPointerState", "KeyboardState", "MouseState", "GamepadState", "ControllerState", "GamepadModel"];
        FieldInfo[] fields = typeof(ObfT_3DA1).GetFields();
        Check(fields.Length == names.Length && names.Select((name, i) =>
            Marshal.OffsetOf(state, name) == Marshal.OffsetOf<ObfT_3DA1>(fields[i].Name)).All(value => value),
            "七个厂商输入子结构偏移一致");
    }

    private static void Listen(object channel, string name, Action<object> receive)
    {
        EventInfo info = channel.GetType().GetEvent(name)!;
        ParameterExpression[] args = info.EventHandlerType!.GetMethod("Invoke")!.GetParameters()
            .Select(item => Expression.Parameter(item.ParameterType)).ToArray();
        info.AddEventHandler(channel, Expression.Lambda(info.EventHandlerType,
            Expression.Invoke(Expression.Constant(receive), Expression.Convert(args[1], typeof(object))), args).Compile());
    }

    private void Report(string line)
    {
        Console.WriteLine(line);
        if (line.StartsWith("discovery ready")) Interlocked.Increment(ref discovery);
        if (line.StartsWith("video refresh requested")) Interlocked.Increment(ref refresh);
    }

    private async Task LiveAsync()
    {
        using CancellationTokenSource stop = new(TimeSpan.FromSeconds(60));
        UnifiedDesktopService service = new(UnifiedDesktopService.CreateIdentity([account]),
            new PlatformOptions(Width: 1280, Height: 720, Fps: 30, Kbps: 5000, Measure: true, Clipboard: isolated), Report);
        Task host = service.RunAsync(stop.Token);
        try
        {
            await service.Ready.WaitAsync(stop.Token);
            for (int i = 1; i <= 2; i++)
            {
                while (Volatile.Read(ref discovery) < i) await Task.Delay(20, stop.Token);
                await ConnectAsync(stop.Token);
            }
            while (Volatile.Read(ref discovery) < 3) await Task.Delay(20, stop.Token);
            Check(true, "关闭后再次发布发现");
        }
        finally { stop.Cancel(); await host; }
    }

    private async Task ConnectAsync(CancellationToken token)
    {
        object platform = Enum.Parse(interfaces.GetType("VirtualDesktop.Interfaces.Platform")!, "OculusQuest");
        object access = Activator.CreateInstance(interfaces.GetType("VirtualDesktop.Interfaces.PlatformAccessToken")!, platform, account)!;
        object pc = await LocalDiscovery.FindAsync(net, address, access, cancel: token) ?? throw new IOException("未发现本机");
        object Get(string name) => pc.GetType().GetProperty(name)!.GetValue(pc)!;
        byte[] id = (byte[])Get("ConnectionID");
        Check(previous == null || !previous.SequenceEqual(id), "重新发现获得独立连接 ID");
        previous = id;
        using Aes aes = Aes.Create();
        aes.Key = (byte[])Get("Key");
        aes.IV = (byte[])Get("IV");
        aes.Padding = PaddingMode.None;
        Check((bool)Get("EncryptLocalTraffic"), "四路原协议启用加密");
        IDisposable Channel(string name) => (IDisposable)Activator.CreateInstance(net.GetType("VirtualDesktop.Net." + name)!,
            new IPEndPoint(IPAddress.IPv6Any, 0))!;
        using IDisposable control = Channel("NetMessagingClient");
        using IDisposable video = Channel("NetVideoClient");
        using IDisposable audio = Channel("NetAudioClient");
        using IDisposable input = Channel("NetDataClient");
        object Bind(string name, string init)
        {
            Type type = shared.GetType("VirtualDesktop.Mobile.Shared" + name + "Settings", true)!;
            object settings = type.GetProperty("Default", BindingFlags.Public | BindingFlags.Static | BindingFlags.FlattenHierarchy)!.GetValue(null)!;
            type.GetMethod(init)!.Invoke(settings, [control]);
            return settings;
        }
        Bind("User", "InitializeAsServer");
        object mobile = Bind("Mobile", "InitializeAsServer");
        object streamer = Bind("Streamer", "InitializeAsClient");
        PropertyInfo hmd = mobile.GetType().GetProperty("HmdType")!;
        hmd.SetValue(mobile, Enum.Parse(hmd.PropertyType, "OculusQuest2"));
        mobile.GetType().GetProperty("UseAnnexB")!.SetValue(mobile, true);
        mobile.GetType().GetProperty("DesktopFramerate")!.SetValue(mobile, 30);
        int formats = 0, pcm = 0, pictures = 0, lastIndex = -1, syncFrames = 0;
        TaskCompletionSource failure = new(TaskCreationOptions.RunContinuationsAsynchronously);
        void Fail(Exception error) => failure.TrySetException(error);
        int left = -1, silent = 0;
        Listen(video, "FormatChanged", item =>
        {
            try
            {
                object format = item.GetType().GetProperty("Format")!.GetValue(item)!;
                object bounds = format.GetType().GetField("Bounds")!.GetValue(format)!;
                object? x = bounds.GetType().GetField("X")?.GetValue(bounds) ?? bounds.GetType().GetProperty("X")?.GetValue(bounds);
                Volatile.Write(ref left, (int)x!);
                Interlocked.Increment(ref formats);
            }
            catch (Exception error) { Fail(error); }
        });
        Listen(audio, "SampleReceived", item =>
        {
            int size = (int)item.GetType().GetField("DataSize")!.GetValue(item)!;
            if (size != 1920) Fail(new InvalidDataException("PCM 长度不正确"));
            else Interlocked.Increment(ref pcm);
            if (!isolated || size != 1920) return;
            byte[] block = new byte[size];
            Marshal.Copy((IntPtr)item.GetType().GetField("Data")!.GetValue(item)!, block, 0, size);
            if (block.AsSpan().ContainsAnyExcept((byte)0)) Fail(new InvalidDataException("静音帧出现非零样本"));
            else Interlocked.Increment(ref silent);
        });
        Listen(video, "FrameReceived", item =>
        {
            try
            {
                object header = item.GetType().GetField("Metadata")!.GetValue(item)!;
                object Field(string name) => header.GetType().GetField(name)!.GetValue(header)!;
                int size = (int)Field("DataSize");
                if (size is < 4 or > 8 * 1024 * 1024) throw new InvalidDataException("视频长度越界");
                byte[] bytes = new byte[size];
                ((Stream)item.GetType().GetField("Stream")!.GetValue(item)!).ReadExactly(bytes);
                if (!bytes.AsSpan().StartsWith(new byte[] { 0, 0, 1 })) throw new InvalidDataException("非 Annex-B");
                if ((bool)Field("IsSyncFrame"))
                {
                    if ((bytes[3] & 31) != 7) throw new InvalidDataException("关键帧缺少 SPS");
                    Interlocked.Increment(ref syncFrames);
                }
                Volatile.Write(ref lastIndex, (int)Field("FrameIndex"));
                Interlocked.Increment(ref pictures);
            }
            catch (Exception error) { Fail(error); }
        });
        using UdpClient hello = new(new IPEndPoint(address, 0));
        byte[] wake = [..id, Convert.ToByte(platform)];
        await hello.SendAsync(wake, (IPEndPoint)Get("UdpEndPoint"), token);
        await Task.WhenAll(LocalPeer.ConnectAsync(control, aes, address, 38810, true, token),
            LocalPeer.ConnectAsync(input, aes, address, 38820, true, token),
            LocalPeer.ConnectAsync(video, aes, address, 38830, true, token),
            LocalPeer.ConnectAsync(audio, aes, address, 38840, true, token));
        object[] measure = [0];
        Check((bool)input.GetType().GetMethod("TryMeasureBitrate")!.Invoke(input, measure)! && (int)measure[0] > 0,
            "原厂 TryMeasureBitrate 已读完非零测速数据");
        using InputBridge bridge = new(input, net, shared, interfaces, message => Fail(new IOException(message)));
        audio.GetType().GetMethod("StartReceiving")!.Invoke(audio, null);
        video.GetType().GetMethod("StartReceiving")!.Invoke(video, null);
        mobile.GetType().GetProperty("MeasuredBandwidth")!.SetValue(mobile, 8_000_000);
        async Task Wait(Func<bool> condition)
        {
            using CancellationTokenSource timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
            timeout.CancelAfter(TimeSpan.FromSeconds(12));
            while (!condition())
            {
                if (failure.Task.IsCompleted) await failure.Task;
                await Task.Delay(25, timeout.Token);
            }
        }
        await Wait(() => Volatile.Read(ref pictures) >= 16 && Volatile.Read(ref lastIndex) > 1 && Volatile.Read(ref pcm) > 20);
        Check(formats == 1 && syncFrames >= 1 && (bool)streamer.GetType().GetProperty("IsInitialized")!.GetValue(streamer)!,
            "宿主设置、真实 H264、原厂输入回显和 PCM");
        int before = Volatile.Read(ref syncFrames), count = Volatile.Read(ref refresh);
        Type kind = net.GetType("VirtualDesktop.Net.MessageType")!, messageType = net.GetType("VirtualDesktop.Net.NetMessage")!;
        void Send(string name, byte[]? payload = null)
        {
            object request = messageType.GetMethod("CreateOutgoing", [kind])!.Invoke(null, [Enum.Parse(kind, name)])!;
            if (payload != null)
            {
                object writer = messageType.GetProperty("Writer")!.GetValue(request)!;
                Stream stream = (Stream)writer.GetType().GetProperty("BaseStream")!.GetValue(writer)!;
                stream.Write(payload);
            }
            messageType.GetMethod("SendTo")!.Invoke(request, [control]);
        }
        Send("ForceKeyFrame");
        await Wait(() => Volatile.Read(ref refresh) > count && Volatile.Read(ref syncFrames) > before);
        Check(formats == 1, "ForceKeyFrame 后收到新 IDR 且格式未重复发送");
        if (!isolated) return;

        Check(silent >= 20 && left == 0 && (bool)streamer.GetType().GetProperty("CanSwitchMonitor")!.GetValue(streamer)!,
            "无声卡仍有静音 PCM，初始屏幕在左侧且允许切换");
        int startPcm = Volatile.Read(ref pcm);
        before = Volatile.Read(ref syncFrames);
        Send("SwitchMonitor");
        await Wait(() => Volatile.Read(ref formats) >= 2 && Volatile.Read(ref syncFrames) > before &&
            Volatile.Read(ref pcm) > startPcm + 5);
        Check(left == 400 && formats == 2, "同一连接切换右屏、发送一次新格式并继续传输音视频");
        await CheckClipboardAsync(control, Send, token);
    }

    private static async Task CheckClipboardAsync(object control, Action<string, byte[]?> send, CancellationToken token)
    {
        // 厂商消息由接收线程归还对象池，须在事件回调内完成复制。
        Channel<(string Type, byte[] Body)> replies = Channel.CreateUnbounded<(string, byte[])>();
        Listen(control, "Message", message =>
        {
            try
            {
                Type type = message.GetType();
                string name = type.GetProperty("MessageType")!.GetValue(message)!.ToString()!;
                if (name is not ("ClipboardCopied" or "ClipboardText" or "ClipboardImage")) return;
                int length = Convert.ToInt32(type.GetProperty("Length")!.GetValue(message)) - 5;
                if (length is < 0 or > 1024) throw new InvalidDataException("剪贴板测试样本长度不符");
                object reader = type.GetProperty("Reader")!.GetValue(message)!;
                byte[] payload = length == 0 ? [] : (byte[])reader.GetType().GetMethod("ReadBytes", [typeof(int)])!
                    .Invoke(reader, [length])!;
                if (payload.Length != length) throw new EndOfStreamException("剪贴板回执截断");
                replies.Writer.TryWrite((name, payload));
            }
            catch (Exception error) { replies.Writer.TryComplete(error); }
        });
        using CancellationTokenSource deadline = CancellationTokenSource.CreateLinkedTokenSource(token);
        deadline.CancelAfter(TimeSpan.FromSeconds(15));
        // 文本包含非 ASCII 和代理对，PNG 与 server 的 X11 剪贴板测试使用同一份像素样本。
        foreach ((string kind, byte[] content) in new[]
        {
            ("Text", Encoding.Unicode.GetBytes("原协议 X11 🖱 " + Guid.NewGuid().ToString("N") + '\0')),
            ("Image", Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="))
        })
        {
            send("Clipboard" + kind, content);
            var confirmation = await replies.Reader.ReadAsync(deadline.Token);
            Check(confirmation.Type == "ClipboardCopied", "原协议剪贴板写入回执 " + kind);
            send("ClipboardRequest" + kind, null);
            var read = await replies.Reader.ReadAsync(deadline.Token);
            Check(read.Type == "Clipboard" + kind && content.SequenceEqual(read.Body), "原协议 X11 剪贴板字节往返 " + kind);
        }
    }
}
