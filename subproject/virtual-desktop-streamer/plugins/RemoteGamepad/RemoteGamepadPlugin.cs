using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.WebSockets;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Aasc.Streamer.Plugin.Sdk;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    [DataContract]
    public sealed class RemoteRequest
    {
        [DataMember(Name = "type")] public string Type { get; set; } = "";
        [DataMember(Name = "token")] public string? Token { get; set; }
        [DataMember(Name = "kind")] public string? Kind { get; set; }
        [DataMember(Name = "code")] public int Code { get; set; }
        [DataMember(Name = "x")] public float X { get; set; }
        [DataMember(Name = "y")] public float Y { get; set; }
        [DataMember(Name = "buttons")] public int Buttons { get; set; }
        [DataMember(Name = "leftTrigger")] public int LeftTrigger { get; set; }
        [DataMember(Name = "rightTrigger")] public int RightTrigger { get; set; }
        [DataMember(Name = "leftX")] public int LeftX { get; set; }
        [DataMember(Name = "leftY")] public int LeftY { get; set; }
        [DataMember(Name = "rightX")] public int RightX { get; set; }
        [DataMember(Name = "rightY")] public int RightY { get; set; }
    }

    [DataContract]
    public sealed class RemoteReply
    {
        [DataMember(Name = "type")] public string Type { get; set; } = "";
        [DataMember(Name = "error", EmitDefaultValue = false)] public string? Error { get; set; }
        [DataMember(Name = "audio")] public bool Audio { get; set; }
        [DataMember(Name = "input")] public bool Input { get; set; }
        [DataMember(Name = "gamepad")] public bool Gamepad { get; set; }
        [DataMember(Name = "rumble")] public bool Rumble { get; set; }
        [DataMember(Name = "sampleRate")] public int SampleRate { get; set; }
        [DataMember(Name = "channels")] public int Channels { get; set; }
        [DataMember(Name = "bitsPerSample")] public int BitsPerSample { get; set; }
    }

    [DataContract]
    public sealed class RemoteConfig
    {
        [DataMember(Name = "port")] public int Port { get; set; } = 38960;
    }

    /// <summary>插件内置端口服务；无外部服务端进程，所有采集与注入均通过宿主能力代理。</summary>
    public sealed class RemoteGamepadPlugin : IStreamerPlugin, IPluginWebProvider
    {
        private readonly object gate = new object();
        private readonly HashSet<WebSocket> connections = new HashSet<WebSocket>();
        private readonly HashSet<Task> workers = new HashSet<Task>();
        private HttpListener? listener;
        private CancellationTokenSource? stop;
        private Task? accept;
        private IHostMediaServices? host;
        private string? dataDirectory;

        public void Start(PluginContext context)
        {
            if (listener != null) throw new InvalidOperationException("插件已启动");
            host = context.HostMedia ?? throw new InvalidOperationException("宿主未提供媒体接口");
            dataDirectory = context.DataDirectory;
            HostMediaCapabilities capabilities = host.GetCapabilities();
            if (!capabilities.Audio && !capabilities.Input && capabilities.UnavailableReason != "native_session_active") throw new InvalidOperationException("需要安装媒体桥接补丁");
            RemoteConfig config = new RemoteConfig();
            string path = Path.Combine(context.DataDirectory, "remote-gamepad.json");
            if (File.Exists(path)) using (FileStream stream = File.OpenRead(path)) config = (RemoteConfig)new DataContractJsonSerializer(typeof(RemoteConfig)).ReadObject(stream)!;
            if (config.Port < 1024 || config.Port > 65535) throw new InvalidDataException("插件端口必须在 1024 至 65535");
            if (!IPAddress.TryParse(capabilities.ListenAddress, out IPAddress? address)) throw new InvalidDataException("插件要求宿主显式 IP 地址");
            listener = new HttpListener();
            string ip = address!.AddressFamily == System.Net.Sockets.AddressFamily.InterNetworkV6 ? "[" + address + "]" : address.ToString();
            listener.Prefixes.Add("http://" + ip + ":" + config.Port + "/");
            if (!IPAddress.IsLoopback(address)) listener.Prefixes.Add("http://127.0.0.1:" + config.Port + "/");
            stop = new CancellationTokenSource();
            try { listener.Start(); accept = Task.Run(AcceptAsync); }
            catch { listener.Close(); listener = null; stop.Dispose(); stop = null; throw; }
        }

        private async Task AcceptAsync()
        {
            while (!stop!.IsCancellationRequested)
            {
                HttpListenerContext context;
                try { context = await listener!.GetContextAsync().ConfigureAwait(false); }
                catch (Exception) when (stop.IsCancellationRequested) { break; }
                lock (gate)
                {
                    workers.RemoveWhere(task => task.IsCompleted);
                    if (workers.Count >= 12) { context.Response.StatusCode = 503; context.Response.Close(); continue; }
                    // 独立处理认证和媒体，慢客户端不能阻塞整个监听器。
                    workers.Add(Task.Run(() => HandleAsync(context)));
                }
            }
        }

        private async Task HandleAsync(HttpListenerContext context)
        {
            WebSocket? socket = null;
            IHostMediaSession? session = null;
            Task? audio = null;
            using (SemaphoreSlim send = new SemaphoreSlim(1, 1))
            using (CancellationTokenSource cancel = CancellationTokenSource.CreateLinkedTokenSource(stop!.Token))
            {
                try
                {
                    if (context.Request.HttpMethod == "GET" && context.Request.Url!.AbsolutePath == "/" && !context.Request.IsWebSocketRequest)
                    {
                        byte[] html = Encoding.UTF8.GetBytes(GetPage("/")!.Content);
                        context.Response.ContentType = "text/html; charset=utf-8";
                        context.Response.Headers["Cache-Control"] = "no-store";
                        context.Response.ContentLength64 = html.Length;
                        await context.Response.OutputStream.WriteAsync(html, 0, html.Length, cancel.Token).ConfigureAwait(false);
                        return;
                    }
                    if (!context.Request.IsWebSocketRequest || context.Request.Url!.AbsolutePath != "/session" || !string.IsNullOrEmpty(context.Request.Url.Query))
                    { context.Response.StatusCode = 404; return; }
                    socket = (await context.AcceptWebSocketAsync(null).ConfigureAwait(false)).WebSocket;
                    lock (gate) connections.Add(socket);
                    RemoteRequest first;
                    using (CancellationTokenSource auth = CancellationTokenSource.CreateLinkedTokenSource(cancel.Token))
                    {
                        auth.CancelAfter(5000);
                        first = await ReceiveAsync(socket, auth.Token).ConfigureAwait(false);
                    }
                    bool authenticated = first.Type == "session.authenticate" && host!.Authenticate("Bearer " + first.Token);
                    first.Token = null;
                    if (!authenticated) { await ReplyAsync(socket, send, new RemoteReply { Type = "session.error", Error = "unauthorized" }, cancel.Token).ConfigureAwait(false); return; }
                    session = host!.OpenSession();
                    HostMediaCapabilities capabilities = host.GetCapabilities();
                    await ReplyAsync(socket, send, new RemoteReply { Type = "session.ready", Audio = capabilities.Audio, Input = capabilities.Input, Gamepad = capabilities.Gamepad, Rumble = capabilities.Rumble }, cancel.Token).ConfigureAwait(false);
                    while (!cancel.IsCancellationRequested && socket.State == WebSocketState.Open)
                    {
                        RemoteRequest request;
                        using (CancellationTokenSource idle = CancellationTokenSource.CreateLinkedTokenSource(cancel.Token))
                        { idle.CancelAfter(15000); request = await ReceiveAsync(socket, idle.Token).ConfigureAwait(false); }
                        switch (request.Type)
                        {
                            case "audio.start":
                                if (audio != null) throw new InvalidOperationException("音频已经启动");
                                HostAudioFormat format = session.StartAudio();
                                await ReplyAsync(socket, send, new RemoteReply { Type = "audio.ready", SampleRate = format.SampleRate, Channels = format.Channels, BitsPerSample = format.BitsPerSample }, cancel.Token).ConfigureAwait(false);
                                audio = Task.Run(() => PumpAudioAsync(socket, send, session, cancel));
                                break;
                            case "input.send":
                                if (!Enum.TryParse(request.Kind, false, out HostInputKind kind) || !Enum.IsDefined(typeof(HostInputKind), kind)) throw new InvalidDataException("未知输入类型");
                                session.SendInput(new HostInputCommand { Kind = kind, Code = request.Code, X = request.X, Y = request.Y, Buttons = request.Buttons, LeftTrigger = request.LeftTrigger, RightTrigger = request.RightTrigger, LeftX = request.LeftX, LeftY = request.LeftY, RightX = request.RightX, RightY = request.RightY });
                                await ReplyAsync(socket, send, new RemoteReply { Type = "input.accepted" }, cancel.Token).ConfigureAwait(false);
                                break;
                            case "input.release": session.ReleaseInput(); break;
                            case "session.ping": await ReplyAsync(socket, send, new RemoteReply { Type = "session.pong" }, cancel.Token).ConfigureAwait(false); break;
                            default: throw new InvalidDataException("未知消息类型");
                        }
                    }
                }
                catch (Exception ex)
                {
                    // 仅记录已认证会话的宿主操作故障，认证帧及令牌从不写入日志。
                    if (session != null && !(ex is WebSocketException) && !(ex is OperationCanceledException))
                        try { File.WriteAllText(Path.Combine(dataDirectory!, "last-host-error.log"), ex.ToString()); } catch (Exception) { }
                    if (socket?.State == WebSocketState.Open && !cancel.IsCancellationRequested)
                        try { await ReplyAsync(socket, send, new RemoteReply { Type = "session.error", Error = ex is ArgumentException || ex is InvalidDataException ? "invalid_request" : "host_unavailable" }, cancel.Token).ConfigureAwait(false); } catch (Exception) { }
                }
                finally
                {
                    cancel.Cancel();
                    try { session?.Close(); } catch (Exception) { }
                    if (audio != null) try { await audio.ConfigureAwait(false); } catch (Exception) { }
                    if (socket != null)
                    {
                        // 错误响应之后完成有界关闭握手，避免立即 Abort 的 TCP RST 丢弃认证结果。
                        if (socket.State == WebSocketState.Open || socket.State == WebSocketState.CloseReceived)
                            try
                            {
                                using (CancellationTokenSource closing = new CancellationTokenSource(1000))
                                    await socket.CloseAsync(WebSocketCloseStatus.NormalClosure, "", closing.Token).ConfigureAwait(false);
                            }
                            catch (Exception) { }
                        socket.Abort();
                        lock (gate) connections.Remove(socket);
                        socket.Dispose();
                    }
                    context.Response.Close();
                }
            }
        }

        private static async Task PumpAudioAsync(WebSocket socket, SemaphoreSlim send, IHostMediaSession session, CancellationTokenSource cancel)
        {
            try
            {
                while (!cancel.IsCancellationRequested)
                {
                    byte[]? frame = session.ReadAudio(200);
                    if (frame == null) continue;
                    await send.WaitAsync(cancel.Token).ConfigureAwait(false);
                    try
                    {
                        using (CancellationTokenSource slow = CancellationTokenSource.CreateLinkedTokenSource(cancel.Token))
                        { slow.CancelAfter(2000); await socket.SendAsync(new ArraySegment<byte>(frame), WebSocketMessageType.Binary, true, slow.Token).ConfigureAwait(false); }
                    }
                    finally { send.Release(); }
                }
            }
            catch (Exception) when (cancel.IsCancellationRequested) { }
            catch (Exception) { cancel.Cancel(); socket.Abort(); }
        }
        private static async Task<RemoteRequest> ReceiveAsync(WebSocket socket, CancellationToken token)
        {
            byte[] bytes = new byte[4096];
            int count = 0;
            WebSocketReceiveResult result;
            do
            {
                result = await socket.ReceiveAsync(new ArraySegment<byte>(bytes, count, bytes.Length - count), token).ConfigureAwait(false);
                if (result.MessageType != WebSocketMessageType.Text || result.Count == 0 || count + result.Count >= bytes.Length) throw new InvalidDataException("消息必须为小于 4096 字节的 JSON 文本");
                count += result.Count;
            } while (!result.EndOfMessage);
            using (MemoryStream stream = new MemoryStream(bytes, 0, count, false)) return (RemoteRequest)new DataContractJsonSerializer(typeof(RemoteRequest)).ReadObject(stream)!;
        }
        private static async Task ReplyAsync(WebSocket socket, SemaphoreSlim send, RemoteReply reply, CancellationToken token)
        {
            byte[] bytes;
            using (MemoryStream stream = new MemoryStream()) { new DataContractJsonSerializer(typeof(RemoteReply)).WriteObject(stream, reply); bytes = stream.ToArray(); }
            await send.WaitAsync(token).ConfigureAwait(false);
            try { await socket.SendAsync(new ArraySegment<byte>(bytes), WebSocketMessageType.Text, true, token).ConfigureAwait(false); }
            finally { send.Release(); }
        }
        public PluginWebPage? GetPage(string relativePath)
        {
            if (relativePath != "/") return null;
            using (Stream stream = typeof(RemoteGamepadPlugin).Assembly.GetManifestResourceStream("remote-gamepad.html")!)
            using (StreamReader reader = new StreamReader(stream, Encoding.UTF8)) return new PluginWebPage { ContentType = "text/html", Content = reader.ReadToEnd() };
        }
        public void Stop()
        {
            if (listener == null) return;
            stop!.Cancel();
            listener.Close();
            lock (gate) foreach (WebSocket socket in connections) socket.Abort();
            try { accept?.GetAwaiter().GetResult(); } catch (Exception) { }
            Task[] pending;
            lock (gate) pending = workers.ToArray();
            if (!Task.WaitAll(pending, 10000)) throw new TimeoutException("插件会话清理超时");
            listener = null; stop.Dispose(); stop = null; host = null;
        }
    }
}
