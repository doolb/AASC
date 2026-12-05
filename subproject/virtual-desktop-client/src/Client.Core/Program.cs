using System.Collections;
using System.Diagnostics;
using System.Linq.Expressions;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Buffers.Binary;
using System.Runtime.Loader;
using System.Security.Cryptography;
using System.Text.Json;
using VirtualDesktopClient.Shared;

var hostPeer=args.Length==5&&args[4].StartsWith("--host-",StringComparison.Ordinal);
var web = args.Length == 5 && (args[4] == "--web"||args[4]=="--host-web");
var snapshot = args.Length == 5 && (args[4] == "--snapshot"||args[4]=="--host-snapshot");
var live = args.Length == 5 && (args[4] == "--live" || web || snapshot);
// 仅插件网页进程接收显式档位；WPF/Android与未传新参数的原有入口维持原设置。
var browserProfile=web&&Environment.GetEnvironmentVariable("VD_BROWSER_BANDWIDTH") is { } profileName?BrowserBandwidth.Parse(profileName):null;
int webFrameRate=browserProfile?.FrameRate??60;
if (!live || !IPAddress.TryParse(args[0], out var target) || target.AddressFamily != AddressFamily.InterNetwork)
{
    Console.Error.WriteLine("Usage: Client.Core <Streamer IPv4> <output directory> <account> <ffmpeg path> --live");
    return 2;
}
if (live) Console.SetOut(Console.Error);
var folder = Environment.GetEnvironmentVariable("VD_LAN_ASSEMBLIES") ?? throw new InvalidOperationException("Set VD_LAN_ASSEMBLIES to the extracted assembly directory");
var output = Path.GetFullPath(args[1]); Directory.CreateDirectory(output);
// 原厂 Android 提取目录含较新版本的系统库。默认绑定失败时先复用当前运行时自带库，
// 避免把 System.Net.* 9 加载进 .NET 6；厂商程序集仍从用户明确提供的目录读取。
var runtimeAssemblies = ((string)AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES")!).Split(Path.PathSeparator)
    .GroupBy(Path.GetFileNameWithoutExtension, StringComparer.OrdinalIgnoreCase)
    .ToDictionary(group => group.Key!, group => group.First(), StringComparer.OrdinalIgnoreCase);
AssemblyLoadContext.Default.Resolving += (ctx, name) => {
    if (runtimeAssemblies.TryGetValue(name.Name!, out var trusted)) return ctx.LoadFromAssemblyPath(trusted);
    var file = Path.Combine(folder, name.Name + ".dll");
    return File.Exists(file) ? ctx.LoadFromAssemblyPath(file) : null;
};
var intf = AssemblyLoadContext.Default.LoadFromAssemblyPath(Path.Combine(folder, "VirtualDesktop.Interfaces.dll"));
var net = AssemblyLoadContext.Default.LoadFromAssemblyPath(Path.Combine(folder, "VirtualDesktop.Net.dll"));
var platform = Enum.Parse(intf.GetType("VirtualDesktop.Interfaces.Platform")!, "OculusQuest");
var token = Activator.CreateInstance(intf.GetType("VirtualDesktop.Interfaces.PlatformAccessToken")!, platform, args[2]);
bool outbound=OperatingSystem.IsWindows()||Environment.GetEnvironmentVariable("VD_LAN_OUTBOUND_ONLY")=="1";
object? computer=null;
IPEndPoint? endpoint=null;
byte[] key,iv;
bool encrypted;
IPAddress connectTarget=target;
byte[]? hello=null;
int[]? hostPorts=null;
if(hostPeer) {
    var line=await Console.In.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(5))??throw new IOException("宿主没有提供本地会话");
    if(line.Length>4096)throw new InvalidDataException("本地会话描述过大");
    using var seed=JsonDocument.Parse(line);key=seed.RootElement.GetProperty("key").GetBytesFromBase64();iv=seed.RootElement.GetProperty("iv").GetBytesFromBase64();encrypted=seed.RootElement.GetProperty("encrypted").GetBoolean();
    hostPorts=seed.RootElement.GetProperty("ports").EnumerateArray().Select(value=>value.GetInt32()).ToArray();
    if(hostPorts.Length!=4||hostPorts.Any(port=>port<1||port>65535))throw new InvalidDataException("本地端口映射无效");
    connectTarget=IPAddress.Loopback;outbound=true;
} else {
    if(outbound)computer=await LocalDiscovery.FindAsync(net,target,token!);
    else {
        using var discovery=(IDisposable)Activator.CreateInstance(net.GetType("VirtualDesktop.Net.ComputerDiscoveryClient")!)!;
        ((IPEndPoint)discovery.GetType().GetField("IPv4BroadcastEP",BindingFlags.NonPublic|BindingFlags.Static)!.GetValue(null)!).Address=target;
        var task=(Task)discovery.GetType().GetMethod("FindComputersAsync")!.Invoke(discovery,new[]{token})!;
        await task.WaitAsync(TimeSpan.FromSeconds(15));
        var computers=(IEnumerable)task.GetType().GetProperty("Result")!.GetValue(task)!;
        foreach(var c in computers)if(((IPEndPoint)c.GetType().GetProperty("UdpEndPoint")!.GetValue(c)!).Address.Equals(target)){computer=c;break;}
    }
    if(computer==null){Console.Error.WriteLine("No discovery response from the requested Streamer.");return 3;}
    object Get(string n)=>computer.GetType().GetProperty(n)!.GetValue(computer)!;
    endpoint=(IPEndPoint)Get("UdpEndPoint");key=(byte[])Get("Key");iv=(byte[])Get("IV");encrypted=(bool)Get("EncryptLocalTraffic");
    hello=new byte[17];Array.Copy((byte[])Get("ConnectionID"),hello,16);hello[16]=Convert.ToByte(platform);
}
using var aes=Aes.Create();aes.Key=key;aes.IV=iv;aes.Padding=PaddingMode.None;
Array.Clear(key);Array.Clear(iv);
using var udp=hostPeer?null:new UdpClient(endpoint!.AddressFamily);
var addresses=new[]{target};
var messagingType = net.GetType("VirtualDesktop.Net.NetMessagingClient")!;
var videoType = net.GetType("VirtualDesktop.Net.NetVideoClient")!;
var audioType = net.GetType("VirtualDesktop.Net.NetAudioClient")!;
var baseType = net.GetType("VirtualDesktop.Net.NetDataClient")!;
using var messaging = (IDisposable)Activator.CreateInstance(messagingType, new IPEndPoint(IPAddress.IPv6Any, 0))!;
using var video = (IDisposable)Activator.CreateInstance(videoType, new IPEndPoint(IPAddress.IPv6Any, 0))!;
using var audio = (IDisposable)Activator.CreateInstance(audioType, new IPEndPoint(IPAddress.IPv6Any, 0))!;
var channels = new List<IDisposable>();
InputBridge? inputBridge = null;
using var closeRequested = new CancellationTokenSource();
// Streamer 等待设备设置和测得的网络带宽。
var shared = AssemblyLoadContext.Default.LoadFromAssemblyPath(Path.Combine(folder, "VirtualDesktop.Mobile.Shared.dll"));
object Settings(string name) {
    var type = shared.GetType("VirtualDesktop.Mobile." + name)!;
    var property = type.GetProperty("Default", BindingFlags.Public | BindingFlags.Static | BindingFlags.FlattenHierarchy)!;
    return property.GetValue(null)!;
}
var userSettings = Settings("SharedUserSettings");
var mobileSettings = Settings("SharedMobileSettings");
var streamerSettings = Settings("SharedStreamerSettings");
void Init(object settings, string method) => settings.GetType().GetMethod(method)!.Invoke(settings, new object[] { messaging });
Init(userSettings, "InitializeAsServer");
Init(mobileSettings, "InitializeAsServer");
Init(streamerSettings, "InitializeAsClient");
var hmdProperty = mobileSettings.GetType().GetProperty("HmdType")!;
hmdProperty.SetValue(mobileSettings, Enum.Parse(hmdProperty.PropertyType, "OculusQuest2"));
mobileSettings.GetType().GetProperty("UseAnnexB")!.SetValue(mobileSettings, true);
if (live) mobileSettings.GetType().GetProperty("DesktopFramerate")!.SetValue(mobileSettings, webFrameRate);
int currentBrowserBitrate=browserProfile?.VideoBitrate??100_000_000;
void SetBrowserBitrate(int bitrate)
{
    if(browserProfile?.Name!=BrowserBandwidth.Low)return;
    if(bitrate<350000||bitrate>browserProfile.VideoBitrate)throw new InvalidDataException("网页码率超出范围");
    mobileSettings.GetType().GetProperty("MeasuredBandwidth")!.SetValue(mobileSettings,bitrate);
    // 宿主只订阅用户码率上限变更来刷新活动编码器。按原值往返触发通知，最终保留用户原值。
    var limit=userSettings.GetType().GetProperty("DesktopBitrateLimit")!;
    float original=(float)limit.GetValue(userSettings)!;
    limit.SetValue(userSettings,original>0.5f?0f:1f);limit.SetValue(userSettings,original);
    currentBrowserBitrate=bitrate;
    Console.Error.WriteLine("Browser encoder target: "+bitrate+" bps, "+webFrameRate+" fps");
}
void RequestKeyFrame()
{
    var messageType=net.GetType("VirtualDesktop.Net.MessageType")!;var message=net.GetType("VirtualDesktop.Net.NetMessage")!;
    var outgoing=message.GetMethod("CreateOutgoing",new[]{messageType})!.Invoke(null,new[]{Enum.Parse(messageType,"ForceKeyFrame")})!;
    message.GetMethod("SendTo")!.Invoke(outgoing,new object[]{messaging});
}
async Task Connect(object c, int port, bool encrypt) {
    Console.Error.WriteLine("Connecting original channel "+port);
    int remotePort=hostPorts==null?port:hostPorts[Array.IndexOf(new[]{38810,38830,38840,38820},port)];
    if(outbound) await LocalPeer.ConnectAsync(c,aes,connectTarget,remotePort,encrypt);
    else {
        var method=c.GetType().GetMethod("ConnectToLocalPeerAsync")!;
        await ((Task)method.Invoke(c,new object[]{aes,IPAddress.IPv6Any,addresses,port,encrypt})!).WaitAsync(TimeSpan.FromSeconds(12));
    }
    var status = c.GetType().GetProperty("Status")!.GetValue(c)?.ToString();
    Console.WriteLine($"port {port}: {status}");
    if (status != "ConnectedToPeer") throw new IOException($"port {port} did not connect");
}
var ready = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
string codec = ""; long captured = 0; int frames = 0, slices = 0;
var rawPath = Path.Combine(output, "capture.bin");
using var raw = live ? null : new FileStream(rawPath, FileMode.Create, FileAccess.Write, FileShare.Read);
Process? decoder = null;
Task? decoderOutput = null;
Process? snapshotDecoder = null;
bool snapshotRequested = false, mimeSent = false;
var snapshotGate = new object();
void RequestSnapshot() { lock(snapshotGate) snapshotRequested = true; }
void FeedSnapshot(byte[] bytes) {
    lock(snapshotGate) {
        if(snapshotRequested && snapshotDecoder == null) {
            snapshotRequested = false;
            var psi = new ProcessStartInfo(args[3]) { UseShellExecute=false,CreateNoWindow=true,RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true };
            foreach(var a in new[]{"-hide_banner","-loglevel","error","-f",CodecFormat()!,"-i","pipe:0","-frames:v","1","-c:v","mjpeg","-f","image2pipe","pipe:1"})psi.ArgumentList.Add(a);
            var process = snapshotDecoder = Process.Start(psi)!;
            _ = Task.Run(async()=>{
                try {
                    using var limit = new CancellationTokenSource(15000);
                    using var image=new MemoryStream();var buffer=new byte[32768];int count;
                    while((count=await process.StandardOutput.BaseStream.ReadAsync(buffer,limit.Token))>0){if(image.Length+count>16*1024*1024)throw new IOException("Screenshot too large");await image.WriteAsync(buffer.AsMemory(0,count),limit.Token);}
                    if(image.Length>0){var data=image.ToArray();SendPacket(8,data,data.Length);}
                }catch(Exception ex){Console.Error.WriteLine("Screenshot: "+ex.Message);}
                finally { lock(snapshotGate){if(!process.HasExited)process.Kill(true);process.Dispose();if(ReferenceEquals(snapshotDecoder,process))snapshotDecoder=null;} }
            });
            _ = process.StandardError.BaseStream.CopyToAsync(Console.OpenStandardError());
        }
        if(snapshotDecoder is { HasExited:false } current)try{current.StandardInput.BaseStream.Write(bytes);}catch(IOException){}
    }
}
var stdout = Console.OpenStandardOutput();
var outputLock = new object();
void SendPacket(byte kind, byte[] buffer, int length) {
    lock (outputLock) {
        Span<byte> header = stackalloc byte[5]; header[0] = kind;
        BinaryPrimitives.WriteInt32LittleEndian(header[1..], length);
        stdout.Write(header); stdout.Write(buffer, 0, length); stdout.Flush();
    }
}
void ReportPayload(int size) { var bytes = new byte[8]; BinaryPrimitives.WriteInt64LittleEndian(bytes, size); SendPacket(5, bytes, bytes.Length); }
async Task ReadInputAsync()
{
    var pointerTiming = new PointerInputTiming();
    try {
    while (await Console.In.ReadLineAsync() is { } line)
    {
        try
        {
            using var document = JsonDocument.Parse(line); var v = document.RootElement;
            string kind = v.GetProperty("kind").GetString() ?? "";
            float Number(string name) => v.TryGetProperty(name, out var p) ? p.GetSingle() : 0;
            bool Flag(string name) => v.TryGetProperty(name, out var p) && p.GetBoolean();
            if (kind == "virtualKey") {
                if (!OperatingSystem.IsWindows()) throw new NotSupportedException("虚拟键转换需要 Windows");
                inputBridge?.Key(NativeKey.ToExtendedScanCode((int)Number("code")), Flag("down"));
                continue;
            }
            switch (kind)
            {
                case "media.settings":
                    SetBrowserBitrate(v.GetProperty("bitrate").GetInt32());
                    if(browserProfile?.Name==BrowserBandwidth.Low&&Flag("forceKeyFrame"))RequestKeyFrame();
                    break;
                case "snapshot": RequestSnapshot(); break;
                case "release": inputBridge?.ReleaseAll(); pointerTiming.Reset(); break;
                case "close": inputBridge?.ReleaseAll(); pointerTiming.Reset(); closeRequested.Cancel(); return;
                case "key": inputBridge?.Key((ushort)Number("code"), Flag("down")); break;
                case "pointer": {
                    float x=Number("x"), y=Number("y");
                    bool active=Flag("active"), left=Flag("left"), right=Flag("right"), middle=Flag("middle");
                    await pointerTiming.SendAsync(x,y,left,right,middle,()=>inputBridge?.Pointer(x,y,active,left,right,middle),closeRequested.Token);
                    break;
                }
                case "mouse": inputBridge?.Mouse(Number("dx"), Number("dy"), Flag("left"), Flag("right"), Flag("middle"), (int)Number("scroll")); break;
                case "gamepad": inputBridge?.Gamepad((short)Number("buttons"), (short)Number("lx"), (short)Number("ly"), (short)Number("rx"), (short)Number("ry"), (byte)Number("lt"), (byte)Number("rt")); break;
            }
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException or FormatException) { Console.Error.WriteLine("Invalid input: " + ex.Message); }
    }
    } finally {
        // 管道关闭、取消或解析循环异常时均释放输入，不能留下按住的按钮。
        inputBridge?.ReleaseAll(); pointerTiming.Reset(); closeRequested.Cancel();
    }
}
string? CodecFormat() => codec.Contains("264", StringComparison.OrdinalIgnoreCase) ? "h264" : codec.Contains("265", StringComparison.OrdinalIgnoreCase) || codec.Contains("HEVC", StringComparison.OrdinalIgnoreCase) ? "hevc" : codec.Contains("AV1", StringComparison.OrdinalIgnoreCase) ? "av1" : null;
void StartLiveDecoder() {
    var format = CodecFormat() ?? throw new InvalidDataException("Unsupported codec: " + codec);
    var psi = new ProcessStartInfo(args[3]) { UseShellExecute = false, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true };
    bool directH264 = web;
    if (web && format != "h264") throw new NotSupportedException("网页原码流需要宿主选择 H.264；不进行重新编码");
    var ffargs = new List<string> { "-hide_banner", "-loglevel", "error", "-probesize", "32", "-analyzeduration", "0", "-fflags", "+genpts" };
    if (directH264) {
        // 原协议可能按采集更新跳过编码，不能再用请求帧率合成时间；解析到达时钟只是中转端估计。
        ffargs.AddRange(new[] { "-use_wallclock_as_timestamps", "1", "-copyts", "-start_at_zero", "-f", "h264", "-i", "pipe:0", "-an", "-c:v", "copy", "-movflags", "+empty_moov+default_base_moof+frag_every_frame", "-flush_packets", "1", "-f", "mp4", "pipe:1" });
        Console.Error.WriteLine("Video output: direct H.264 (fragmented MP4), clock=relay-demux-arrival-estimate");
    } else {
        bool hardware = false;
        ffargs.AddRange(new[] { "-threads", "1", "-flags", "low_delay" });
        if (hardware) ffargs.AddRange(new[] { "-hwaccel", "vaapi", "-hwaccel_device", "/dev/dri/renderD128", "-hwaccel_output_format", "vaapi" });
        ffargs.AddRange(new[] { "-f", format, "-i", "pipe:0", "-an", "-vf", snapshot ? "null" : hardware ? "scale_vaapi=w=1280:h=-2:format=nv12,hwdownload,format=nv12" : "scale=1280:-2:flags=fast_bilinear", "-vsync", "0", "-c:v", "mjpeg", "-q:v", "7", "-f", "image2pipe", "pipe:1" });
        Console.Error.WriteLine("Video output: MJPEG fallback");
    }
    foreach (var arg in ffargs) psi.ArgumentList.Add(arg);
    decoder = Process.Start(psi) ?? throw new IOException("Could not start FFmpeg");
    decoderOutput = Task.Run(async () => {
        byte[] buffer = new byte[32768]; int n;
        while ((n = await decoder.StandardOutput.BaseStream.ReadAsync(buffer)) > 0) SendPacket(directH264 ? (byte)4 : (byte)1, buffer, n);
    });
    _ = decoder.StandardError.BaseStream.CopyToAsync(Console.OpenStandardError());
}
void Attach(object obj, string name, Action<object> handler) {
    var evt = obj.GetType().GetEvent(name)!; var signature = evt.EventHandlerType!.GetMethod("Invoke")!;
    var pars = signature.GetParameters().Select(p => Expression.Parameter(p.ParameterType, p.Name)).ToArray();
    var body = Expression.Invoke(Expression.Constant(handler), Expression.Convert(pars[1], typeof(object)));
    evt.AddEventHandler(obj, Expression.Lambda(evt.EventHandlerType, body, pars).Compile());
}
void ReadPacket(object e, string headerName) {
    var header = e.GetType().GetField(headerName)!.GetValue(e)!;
    var size = (int)header.GetType().GetField("DataSize")!.GetValue(header)!;
    if (size < 0 || size > 32 * 1024 * 1024) throw new InvalidDataException($"Unexpected packet size: {size}");
    var stream = (Stream)e.GetType().GetField("Stream")!.GetValue(e)!;
    var bytes = new byte[size]; StreamRead.Exactly(stream, bytes);
    if (web && !mimeSent) {
        for(int n=0;n+7<bytes.Length;n++) {
            int prefix=bytes[n]==0&&bytes[n+1]==0&&bytes[n+2]==1?3:bytes[n]==0&&bytes[n+1]==0&&bytes[n+2]==0&&bytes[n+3]==1?4:0;
            if(prefix>0&&(bytes[n+prefix]&31)==7){var mime=System.Text.Encoding.UTF8.GetBytes($"video/mp4; codecs=\"avc1.{bytes[n+prefix+1]:x2}{bytes[n+prefix+2]:x2}{bytes[n+prefix+3]:x2}\"");SendPacket(6,mime,mime.Length);mimeSent=true;break;}
        }
    }
    if(web) FeedSnapshot(bytes);
    if (live) ReportPayload(size);
    if (live) {
        if (decoder == null) StartLiveDecoder();
        decoder!.StandardInput.BaseStream.Write(bytes);
        decoder.StandardInput.BaseStream.Flush();
        captured += size;
    } else if (captured + size <= 64 * 1024 * 1024) { raw!.Write(bytes); captured += size; }
    if (headerName == "Metadata") {
        frames++;
        var feedback = FrameFeedback.Read(header);
        var motors = new byte[8];
        BinaryPrimitives.WriteSingleLittleEndian(motors, feedback.Left);
        BinaryPrimitives.WriteSingleLittleEndian(motors.AsSpan(4), feedback.Right);
        SendPacket(7, motors, motors.Length);
    } else slices++;
    if (!live || (frames + slices) % 300 == 0) Console.WriteLine($"{headerName}: {size} bytes (frames={frames}, slices={slices})");
    if (captured > 0) ready.TrySetResult();
}
Attach(video, "FormatChanged", e => {
    var f=e.GetType().GetProperty("Format")!.GetValue(e)!; codec=f.GetType().GetField("Codec")!.GetValue(f)?.ToString() ?? "";
    var bounds=f.GetType().GetField("Bounds")!.GetValue(f)!; var t=bounds.GetType();
    int Value(string name) => Convert.ToInt32(t.GetField(name)?.GetValue(bounds) ?? t.GetProperty(name)?.GetValue(bounds) ?? 0);
    inputBridge?.SetBounds(Value("X"), Value("Y"), Value("Width"), Value("Height"));
    if(web&&CodecFormat()!="h264"){ready.TrySetException(new NotSupportedException("网页需要宿主 H.264 原码流，当前为 "+codec));return;}
    Console.WriteLine($"Video format: {f}, codec={codec}"); if (live) { var bytes = System.Text.Encoding.UTF8.GetBytes(codec); SendPacket(3, bytes, bytes.Length); }
});
Attach(video, "FrameReceived", e => ReadPacket(e, "Metadata"));
Attach(video, "SliceReceived", e => ReadPacket(e, "Header"));
int audioPackets = 0;
Attach(audio, "SampleReceived", e => {
    if (!live) return;
    var type = e.GetType(); int size = (int)type.GetField("DataSize")!.GetValue(e)!;
    if (size <= 0 || size > 1024 * 1024 || size % 4 != 0) throw new InvalidDataException("Invalid audio packet size: " + size);
    var data = (IntPtr)type.GetField("Data")!.GetValue(e)!;
    var bytes = new byte[size]; Marshal.Copy(data, bytes, 0, size); SendPacket(2, bytes, size);
    ReportPayload(size);
    if (++audioPackets % 500 == 0) Console.Error.WriteLine($"Audio packets: {audioPackets}");
});
try {
    var dataChannel=(IDisposable)Activator.CreateInstance(baseType,new object[]{new IPEndPoint(IPAddress.IPv6Any,0)})!;channels.Add(dataChannel);
    if(outbound) {
        // 原服务端也会反向尝试连接；先准备四条出站连接，再发送 hello，避免同机连接回宿主自身。
        var connecting=Task.WhenAll(Connect(messaging,38810,true),Connect(video,38830,encrypted),Connect(audio,38840,encrypted),Connect(dataChannel,38820,encrypted));
        if(!hostPeer)await udp!.SendAsync(hello!,hello!.Length,endpoint!);
        await connecting;
    } else {
        if(!hostPeer)await udp!.SendAsync(hello!,hello!.Length,endpoint!);await Task.Delay(50);
        await Connect(messaging,38810,true);await Connect(video,38830,encrypted);await Connect(audio,38840,encrypted);await Connect(dataChannel,38820,encrypted);
    }
    inputBridge = new InputBridge(dataChannel, net, shared, intf, message => Console.Error.WriteLine(message));
    // 重定向的标准输入在部分运行时会同步等待；放到后台避免阻塞视频启动。
    _ = Task.Run(ReadInputAsync);
    videoType.GetMethod("StartReceiving")!.Invoke(video, null);
    if (live) audioType.GetMethod("StartReceiving")!.Invoke(audio, null);
    mobileSettings.GetType().GetProperty("MeasuredBandwidth")!.SetValue(mobileSettings,currentBrowserBitrate);
    SetBrowserBitrate(currentBrowserBitrate);
    Console.WriteLine("Headset settings sent; bandwidth "+currentBrowserBitrate+" bps, frame rate "+webFrameRate);
    var messageType = net.GetType("VirtualDesktop.Net.MessageType")!;
    var message = net.GetType("VirtualDesktop.Net.NetMessage")!;
    var keyframe = Enum.Parse(messageType, "ForceKeyFrame");
    var outgoing = message.GetMethod("CreateOutgoing", new[] { messageType })!.Invoke(null, new[] { keyframe })!;
    message.GetMethod("SendTo")!.Invoke(outgoing, new object[] { messaging });
    Console.WriteLine("Waiting up to 20 seconds for video data...");
    try { await ready.Task.WaitAsync(TimeSpan.FromSeconds(20)); }
    catch (TimeoutException) { Console.Error.WriteLine("No video payload received; the Streamer may require additional client state."); return 4; }
    if (live) {
        var keyFrameTimer = Stopwatch.StartNew();
        while (!closeRequested.IsCancellationRequested && videoType.GetProperty("Status")!.GetValue(video)?.ToString() == "ConnectedToPeer" && decoderOutput is { IsCompleted: false } && decoder is { HasExited: false }) {
            await Task.Delay(250);
            if (keyFrameTimer.Elapsed >= TimeSpan.FromSeconds(10)) {
                var request = message.GetMethod("CreateOutgoing", new[] { messageType })!.Invoke(null, new[] { keyframe })!;
                message.GetMethod("SendTo")!.Invoke(request, new object[] { messaging });
                keyFrameTimer.Restart();
            }
        }
        if (decoderOutput?.IsFaulted == true) Console.Error.WriteLine("Viewer disconnected.");
        return 0;
    }
    await Task.Delay(1500);
    videoType.GetMethod("Disconnect")!.Invoke(video, null); raw!.Flush();
    Console.WriteLine($"Captured {captured} bytes, codec={codec}, frames={frames}, slices={slices}. File: {rawPath}");
    var format = CodecFormat();
    if (format == null) { Console.Error.WriteLine("Codec is unknown; raw video retained for inspection."); return 5; }
    var png=Path.Combine(output,"frame.png");
    var psi = new ProcessStartInfo("ffmpeg") { UseShellExecute=false, RedirectStandardError=true };
    foreach(var arg in new[]{"-hide_banner","-loglevel","error","-y","-f",format,"-i",rawPath,"-frames:v","1",png}) psi.ArgumentList.Add(arg);
    using var ff = Process.Start(psi)!; string err = await ff.StandardError.ReadToEndAsync(); await ff.WaitForExitAsync();
    if (ff.ExitCode != 0 || !File.Exists(png)) { Console.Error.WriteLine("Could not decode a frame: " + err); return 6; }
    Console.WriteLine("Frame saved: " + png); return 0;
} finally {
    if(browserProfile?.Name==BrowserBandwidth.Low)try {
        mobileSettings.GetType().GetProperty("DesktopFramerate")!.SetValue(mobileSettings,60);
        mobileSettings.GetType().GetProperty("MeasuredBandwidth")!.SetValue(mobileSettings,100_000_000);
        var limit=userSettings.GetType().GetProperty("DesktopBitrateLimit")!;float original=(float)limit.GetValue(userSettings)!;
        limit.SetValue(userSettings,original>0.5f?0f:1f);limit.SetValue(userSettings,original);
        await Task.Delay(100);
    }catch(Exception error){Console.Error.WriteLine("Browser settings cleanup: "+error.GetType().Name);}
    lock(snapshotGate) { if(snapshotDecoder is { HasExited:false })snapshotDecoder.Kill(true); }
    inputBridge?.Dispose();
    videoType.GetMethod("Disconnect")!.Invoke(video, null);
    if (decoder != null) { try { decoder.StandardInput.Close(); if (!decoder.HasExited) decoder.Kill(true); } catch (InvalidOperationException) { } decoder.Dispose(); }
    foreach(var c in channels) c.Dispose();
}

internal static class NativeKey
{
    [DllImport("user32.dll")] internal static extern uint MapVirtualKey(uint code, uint kind);
    internal static ushort ToExtendedScanCode(int code)
    {
        ushort scan = (ushort)MapVirtualKey((uint)code, 4);
        if (scan == 0 || (scan & 0xFF00) != 0) return scan;
        bool extended = code is (>= 0x21 and <= 0x28) or 0x2D or 0x2E or (>= 0x5B and <= 0x5D) or 0x6F or 0xA3 or 0xA5;
        return extended ? (ushort)(scan | 0xE000) : scan;
    }
}
