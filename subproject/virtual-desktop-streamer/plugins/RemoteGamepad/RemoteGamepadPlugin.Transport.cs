using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Aasc.Streamer.Plugin.Sdk;
using VirtualDesktopClient.Shared;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    // 监听、帧发送、控制通道校验和快照等传输辅助方法，主会话只负责认证、分派与生命周期。
    public sealed partial class RemoteGamepadPlugin
    {
        // 启动仅供原协议公网隧道 Plugin DataChannel 访问的专用本机回环监听，强制 Relay 短期签发鉴权，严禁回环免认证。
        private void StartTunnelPluginListener()
        {
            for (int attempt = 0; attempt < 8; attempt++)
            {
                int candidatePort;
                try
                {
                    var probe = new TcpListener(IPAddress.Loopback, 0);
                    probe.Start();
                    candidatePort = ((IPEndPoint)probe.LocalEndpoint).Port;
                    probe.Stop();
                }
                catch (Exception) { return; }
                if (candidatePort < 1024 || candidatePort > 65535 || candidatePort == config.Port) continue;
                var dedicated = new HttpListener();
                dedicated.Prefixes.Add("http://127.0.0.1:" + candidatePort + "/");
                try
                {
                    dedicated.Start();
                    tunnelPluginListener = dedicated;
                    tunnelPluginPort = candidatePort;
                    tunnelPluginAccept = Task.Run(AcceptTunnelPluginAsync);
                    return;
                }
                catch (Exception)
                {
                    try { dedicated.Close(); } catch (Exception) { }
                }
            }
        }

        private void StopTunnelPluginListener()
        {
            HttpListener? dedicated = tunnelPluginListener;
            tunnelPluginListener = null;
            tunnelPluginPort = 0;
            if (dedicated != null)
            {
                try { dedicated.Close(); } catch (Exception) { }
            }
            try { tunnelPluginAccept?.GetAwaiter().GetResult(); } catch (Exception) { }
            tunnelPluginAccept = null;
        }

        private async Task AcceptTunnelPluginAsync()
        {
            while (stop != null && !stop.IsCancellationRequested)
            {
                HttpListenerContext context;
                try { context = await tunnelPluginListener!.GetContextAsync().ConfigureAwait(false); }
                catch (Exception) { break; }
                lock (gate)
                {
                    workers.RemoveWhere(task => task.IsCompleted);
                    if (workers.Count >= 12) { context.Response.StatusCode = 503; context.Response.Close(); continue; }
                    workers.Add(Task.Run(() => HandleAsync(context, tunnelOnly: true)));
                }
            }
        }

        private async Task AcceptAsync()
        {
            while (!stop!.IsCancellationRequested)
            {
                HttpListenerContext context;
                try { context = await listener!.GetContextAsync().ConfigureAwait(false); }
                catch (Exception) when (stop.IsCancellationRequested) { break; }
                // 强通配是 HTTP.sys 保留项的注册形式。即使带有效令牌也不可经 LAN 在此入口升级。
                if (reservedLoopback && !LoopbackAccessPolicy.IsAllowed(context.Request, managementPort))
                {
                    context.Response.StatusCode = 403;
                    context.Response.Close();
                    continue;
                }
                lock (gate)
                {
                    workers.RemoveWhere(task => task.IsCompleted);
                    if (workers.Count >= 12) { context.Response.StatusCode = 503; context.Response.Close(); continue; }
                    // 独立处理认证和媒体，慢客户端不能阻塞整个监听器。
                    workers.Add(Task.Run(() => HandleAsync(context)));
                }
            }
        }

        private static RemoteReply TextInputReply(IHostMediaSession session, RemoteRequest request)
        {
            RemoteReply reply = new RemoteReply { Id = request.Id, Type = "operation.error", Error = "invalid_text_input" };
            if (string.IsNullOrEmpty(request.Data) || request.Data!.Length > 65536) return reply;
            try
            {
                session.SendInput(new HostInputCommand { Kind = HostInputKind.TextInput, Text = request.Data });
                return new RemoteReply { Type = "input.accepted", Id = request.Id };
            }
            catch (ArgumentException) { return reply; }
            catch (InvalidOperationException) { reply.Error = "input_busy"; }
            catch (Exception ex) when (ex is System.ComponentModel.Win32Exception || ex is TimeoutException)
            { reply.Error = "text_input_failed"; reply.Data = ex.Message; }
            return reply;
        }

        private bool NativeVideoAvailable => File.Exists(config.CorePath)&&File.Exists(config.FfmpegPath)&&Directory.Exists(config.AssembliesDirectory);
        private bool VideoAvailable =>
#if !LEGACY_PLUGIN_SDK
            (host as IHostPlatformVideoServices)?.PlatformVideoAvailable == true ||
#endif
            (host as IHostDesktopVideoServices)?.DesktopVideoAvailable==true || NativeVideoAvailable;
        private static bool IsPenAvailable(IHostMediaSession session)
        {
#if !LEGACY_PLUGIN_SDK
            return session is IHostPenSession pen && pen.PenAvailable;
#else
            return false;
#endif
        }

        private static string? ReadPenBackend(IHostMediaSession session)
        {
#if !LEGACY_PLUGIN_SDK
            return session is IHostPenSession pen && pen.PenAvailable ? pen.PenBackend : null;
#else
            return null;
#endif
        }

        private string? HandlePen(IHostMediaSession session, RemoteAccess access, AssistedPeer participant, RemoteRequest request)
        {
#if !LEGACY_PLUGIN_SDK
            if (!(session is IHostPenSession pen)) return "pen_unavailable";
            if (!access.Has("input") || access.Expired || participant.Closing || (access.Assisted && !assistance.Authorizes(participant)))
                return "access_denied";
            if (request.BinaryData == null || !PenWire.TryDecode(request.BinaryData, 0, request.BinaryData.Length, out PenWire.Packet packet))
            {
                try { pen.CancelPen(); } catch (Exception) { }
                return "invalid_pen_frame";
            }
            try
            {
                pen.SendPen(new HostPenFrame
                {
                    Sequence = packet.Sequence,
                    X = packet.X,
                    Y = packet.Y,
                    Pressure = packet.Pressure,
                    TiltX = packet.TiltX,
                    TiltY = packet.TiltY,
                    Twist = packet.Twist,
                    Distance = packet.Distance,
                    Flags = packet.Flags
                });
                return null;
            }
            catch (Exception error) when (error is ArgumentException || error is InvalidOperationException)
            {
                return error.Message;
            }
#else
            return "pen_unavailable";
#endif
        }

        private string? HandleTablet(IHostMediaSession session,IMediaSource? source,string? stream,
            RemoteAccess access,AssistedPeer participant,RemoteRequest request)
        {
            if(stream==null||request.TabletStream!=stream||!(source is DirectVideoBridge)||!source.Active||
                !(session is IHostTabletSession tablet))return "touch_unavailable";
            if(!access.HasTablet||access.Expired||participant.Closing||access.Assisted&&!assistance.Authorizes(participant))
                return "access_denied";
            try{
                if(request.Contacts==null){tablet.SendTablet("cancel",Array.Empty<int>());return "invalid_contacts";}
                tablet.SendTablet(request.Kind??"",request.Contacts);
                return null;
            }catch(ArgumentException){return "invalid_contacts";}
            catch(InvalidOperationException error){return error.Message=="input_busy"?"input_busy":"touch_unavailable";}
            catch(Exception){return "touch_unavailable";}
        }

        private IMediaSource CreateMediaSource(string source,IHostMediaSession session,bool rtc)
        {
            source=OptionStore.NormalizeSource(source);
            IHostDesktopVideoServices? desktop=host as IHostDesktopVideoServices;
#if !LEGACY_PLUGIN_SDK
            // 统一宿主直接把平台编码帧交给插件，避免原厂辅助进程争用已在服务的四个端口。
            if (source != "compute" && desktop != null && host is IHostPlatformVideoServices platform && platform.PlatformVideoAvailable)
                return new DirectVideoBridge(desktop, session, rtc, host.GetCapabilities().Audio, options!.Read(), platform.OpenPlatformVideo);
#endif
            if(source!="native" && desktop?.DesktopVideoAvailable==true) return new DirectVideoBridge(desktop,session,rtc,host!.GetCapabilities().Audio,options!.Read());
            if(source=="compute")throw new NotSupportedException("compute_unavailable");
            return new NativeVideoBridge(host!.GetCapabilities().NativePeer?session as IHostNativePeerSession:null);
        }
        private static async Task PumpAudioAsync(WebSocket socket, SemaphoreSlim send, IHostMediaSession session, CancellationTokenSource cancel, int protocol, CancellationToken lifetime)
        {
            // 复用带类型前缀的发送缓冲和单个链接超时源，消除每包分配与频繁创建 CancellationTokenSource；
            // 同时无额外等待地合并队列中已积压的连续 PCM 帧，减少高频小包 WebSocket 写入。
            byte[] sendBuffer = new byte[8193];
            int prefix = protocol == 2 ? 1 : 0;
            if (prefix == 1) sendBuffer[0] = 1;
            using var sendTimeout = CancellationTokenSource.CreateLinkedTokenSource(lifetime);
            try
            {
                while (!cancel.IsCancellationRequested)
                {
                    byte[]? frame = session.ReadAudio(200);
                    if (frame == null) continue;
                    int total = frame.Length;
                    if (prefix + total > sendBuffer.Length)
                    {
                        sendBuffer = new byte[Math.Max(prefix + total, sendBuffer.Length * 2)];
                        if (prefix == 1) sendBuffer[0] = 1;
                    }
                    Buffer.BlockCopy(frame, 0, sendBuffer, prefix, total);
                    while (total < 7680 && !cancel.IsCancellationRequested)
                    {
                        byte[]? next = session.ReadAudio(0);
                        if (next == null) break;
                        if (prefix + total + next.Length > sendBuffer.Length)
                        {
                            byte[] grown = new byte[Math.Max(prefix + total + next.Length, sendBuffer.Length * 2)];
                            Buffer.BlockCopy(sendBuffer, 0, grown, 0, prefix + total);
                            sendBuffer = grown;
                        }
                        Buffer.BlockCopy(next, 0, sendBuffer, prefix + total, next.Length);
                        total += next.Length;
                    }
                    await send.WaitAsync(cancel.Token).ConfigureAwait(false);
                    try
                    {
                        cancel.Token.ThrowIfCancellationRequested();
                        sendTimeout.CancelAfter(2000);
                        await socket.SendAsync(new ArraySegment<byte>(sendBuffer, 0, prefix + total),
                            WebSocketMessageType.Binary, true, sendTimeout.Token).ConfigureAwait(false);
                        sendTimeout.CancelAfter(Timeout.Infinite);
                    }
                    finally { send.Release(); }
                }
            }
            catch (Exception) when (cancel.IsCancellationRequested) { }
            catch (Exception) { cancel.Cancel(); socket.Abort(); }
        }
        internal static bool IsLocalOriginalBind(string text)=>IPAddress.TryParse(text,out var ip)&&OriginalNetwork.Assigned(ip);
        private async Task WaitNativeIdleAsync(CancellationToken token) {
            for(int retry=0;retry<50&&host!.GetCapabilities().UnavailableReason=="native_session_active";retry++)await Task.Delay(100,token).ConfigureAwait(false);
        }
        private static string Json<T>(T value) {
            using(var stream=new MemoryStream()) { new DataContractJsonSerializer(typeof(T)).WriteObject(stream,value); return Encoding.UTF8.GetString(stream.ToArray()); }
        }
        private static T Deserialize<T>(byte[] value) {
            using(var stream=new MemoryStream(value))return (T)new DataContractJsonSerializer(typeof(T)).ReadObject(stream)!;
        }
        internal static async Task BinaryAsync(WebSocket socket, SemaphoreSlim send, byte[] bytes, byte kind,
            int protocol, CancellationToken token, CancellationToken? lifetime = null)
        {
            if (protocol == 2)
            {
                byte[] framed = new byte[bytes.Length+1];
                framed[0] = kind;
                Buffer.BlockCopy(bytes, 0, framed, 1, bytes.Length);
                bytes = framed;
            }
            // 仍在排队的帧可随单路停止一起取消。WebSocket 在写入中途被取消会中断整条连接，
            // 因此已开始的帧只服从会话撤权和发送时限，停止回执会排在最后一帧之后。
            await send.WaitAsync(token).ConfigureAwait(false);
            try
            {
                token.ThrowIfCancellationRequested();
                using var timeout = CancellationTokenSource.CreateLinkedTokenSource(lifetime ?? token);
                timeout.CancelAfter(kind == 4 ? 10000 : 2000);
                await socket.SendAsync(new ArraySegment<byte>(bytes), WebSocketMessageType.Binary, true, timeout.Token).ConfigureAwait(false);
            }
            finally { send.Release(); }
        }
        private async Task BroadcastAsync(RemoteReply reply,CancellationToken token,bool telemetryOnly=false) {
            KeyValuePair<WebSocket,SemaphoreSlim>[] peers;lock(gate) peers=authenticated.Where(peer=>(reply.Scope!="host.auth"||accessBySocket[peer.Key].Profile==null)&&(reply.Type!="config.current"||modernPeers.Contains(peer.Key))&&(reply.Type!="monitor.current"||monitorPeers.Contains(peer.Key))&&(!telemetryOnly||telemetryPeers.Contains(peer.Key))).ToArray();
            await Task.WhenAll(peers.Select(async peer => { try { using(var timeout=CancellationTokenSource.CreateLinkedTokenSource(token)) { timeout.CancelAfter(2000);await ReplyAsync(peer.Key,peer.Value,reply,timeout.Token).ConfigureAwait(false); } } catch(Exception) { peer.Key.Abort(); } })).ConfigureAwait(false);
        }
        private async Task StartTelemetryAsync(WebSocket peer,CancellationToken token) {
            await telemetryGate.WaitAsync(token).ConfigureAwait(false);
            try {
                lock(gate)telemetryPeers.Add(peer);
                if(telemetry != null && !telemetry.HasExited) return;
                LocalWorker.Stop(telemetry);
                telemetry=LocalWorker.Start(config.FeaturesPath,"");
                var current=telemetry;
                telemetryOutput=Task.Run(async () => {
                    try {
                        string? line;
                        while((line=await current.StandardOutput.ReadLineAsync().ConfigureAwait(false))!=null) {
                            if(line.Length>65536) throw new InvalidDataException("监控数据过大");
                            await BroadcastAsync(new RemoteReply { Type="telemetry.sample",Data=line },stop!.Token,true).ConfigureAwait(false);
                        }
                    } catch(Exception) when(stop!.IsCancellationRequested) { }
                });
            } finally { telemetryGate.Release(); }
        }
        private async Task RemoveTelemetryAsync(WebSocket peer) {
            await telemetryGate.WaitAsync().ConfigureAwait(false);
            try {
                lock(gate) { telemetryPeers.Remove(peer); if(telemetryPeers.Count>0)return; }
                LocalWorker.Stop(telemetry);telemetry=null;
                if(telemetryOutput!=null)try{await telemetryOutput.ConfigureAwait(false);}catch(Exception){}
                telemetryOutput=null;
            } finally { telemetryGate.Release(); }
        }
        private static async Task<RemoteRequest> ReceiveAsync(WebSocket socket, CancellationToken token)
        {
            byte[] bytes = new byte[16384];
            using (var message = new MemoryStream()) {
            WebSocketReceiveResult result;
            WebSocketMessageType firstType = WebSocketMessageType.Close;
            bool started = false;
            do
            {
                result = await socket.ReceiveAsync(new ArraySegment<byte>(bytes), token).ConfigureAwait(false);
                if (result.MessageType == WebSocketMessageType.Close) throw new IOException("客户端已关闭连接");
                if (!started) { firstType = result.MessageType; started = true; }
                else if (result.MessageType != firstType) throw new InvalidDataException("消息帧类型不一致");
                message.Write(bytes, 0, result.Count);
                // 文本控制消息上限 1 MiB；图片剪贴板二进制帧（前缀 4 + PNG）上限 8 MiB + 1。
                int limit = firstType == WebSocketMessageType.Binary ? (8 * 1024 * 1024 + 1) : (1024 * 1024);
                if (message.Length > limit) throw new InvalidDataException("消息过大");
            } while (!result.EndOfMessage);
            if (firstType == WebSocketMessageType.Binary)
            {
                byte[] raw = message.ToArray();
                if (raw.Length < 1) throw new InvalidDataException("不支持的二进制消息类型");
                switch (raw[0])
                {
                    case 4:
                    {
                        byte[] payload = new byte[raw.Length - 1];
                        Buffer.BlockCopy(raw, 1, payload, 0, payload.Length);
                        return new RemoteRequest { Type = "clipboard.image.binary", BinaryData = payload };
                    }
                    case PenWire.Kind:
                    {
                        if (raw.Length != 1 + PenWire.PayloadLength) throw new InvalidDataException("invalid_pen_frame");
                        byte[] payload = new byte[PenWire.PayloadLength];
                        Buffer.BlockCopy(raw, 1, payload, 0, PenWire.PayloadLength);
                        return new RemoteRequest { Type = "input.pen", BinaryData = payload };
                    }
                    default:
                        throw new InvalidDataException("不支持的二进制消息类型");
                }
            }
            message.Position = 0;
            return (RemoteRequest)new DataContractJsonSerializer(typeof(RemoteRequest)).ReadObject(message)!;
            }
        }
        /// <summary>校验经由 WebRTC DataChannel 收到的控制消息：仅允许授权输入且拒绝非输入管理指令。</summary>
        internal static bool IsControlChannelAllowed(RemoteRequest? request, RemoteAccess access)
        {
            if (request == null || access == null || access.Expired) return false;
            if (request.Type == "input.release") return true;
            if (request.Type != "input.send") return false;
            if (request.Kind == "TextInput" && (string.IsNullOrEmpty(request.Data) || request.Data!.Length > 4096)) return false;
            return access.Allows(request);
        }

        /// <summary>过滤连续指针更新中的乱序旧包，同时绝不丢弃离散按键/滚轮/释放边沿。</summary>
        internal sealed class PointerSequenceGate
        {
            private long lastPointerSequence;
            private readonly object sync = new object();
            internal bool Accept(RemoteRequest request)
            {
                if (request.Type != "input.send" || request.Sequence <= 0) return true;
                if (request.Kind != "MouseMove" && request.Kind != "MouseAbs") return true;
                lock (sync)
                {
                    if (request.Sequence <= lastPointerSequence) return false;
                    lastPointerSequence = request.Sequence;
                    return true;
                }
            }
        }

        private async Task HandleRtcControlAsync(string? raw, RemoteAccess access, AssistedPeer participant, IMediaSource currentVideo, IHostMediaSession session, InputTiming inputTiming, PointerSequenceGate pointerGate, CancellationToken token)
        {
            if (string.IsNullOrEmpty(raw) || raw!.Length > 4096 || token.IsCancellationRequested || !assistance.Authorizes(participant)) return;
            RemoteRequest request;
            try { request = Deserialize<RemoteRequest>(Encoding.UTF8.GetBytes(raw)); }
            catch (Exception) { return; }
            if (!IsControlChannelAllowed(request, access) || !pointerGate.Accept(request)) return;
            try
            {
                if (request.Type == "input.release")
                {
                    if (currentVideo.Active) currentVideo.Send(request);
                    else session.ReleaseInput();
                    inputTiming.Reset();
                    return;
                }
                if (request.Kind == "TextInput")
                {
                    session.SendInput(new HostInputCommand { Kind = HostInputKind.TextInput, Text = request.Data });
                    return;
                }
                if (currentVideo.Active)
                {
                    await inputTiming.BeforeAsync(request.Kind, request.Code, token).ConfigureAwait(false);
                    currentVideo.Send(request);
                    inputTiming.Delivered(request.Kind, request.Code);
                    return;
                }
                if (!Enum.TryParse(request.Kind, false, out HostInputKind kind) || !Enum.IsDefined(typeof(HostInputKind), kind)) return;
                await inputTiming.BeforeAsync(request.Kind, request.Code, token).ConfigureAwait(false);
                session.SendInput(new HostInputCommand
                {
                    Kind = kind, VirtualDesktop = request.VirtualDesktop, Code = request.Code,
                    X = request.X, Y = request.Y, Buttons = request.Buttons,
                    LeftTrigger = request.LeftTrigger, RightTrigger = request.RightTrigger,
                    LeftX = request.LeftX, LeftY = request.LeftY, RightX = request.RightX, RightY = request.RightY
                });
                inputTiming.Delivered(request.Kind, request.Code);
            }
            catch (Exception) { /* 单条非法或瞬时冲突输入丢弃，不中断媒体管道。 */ }
        }

        private static async Task ReplyAsync(WebSocket socket, SemaphoreSlim send, RemoteReply reply, CancellationToken token)
        {
            byte[] bytes;
            using (MemoryStream stream = new MemoryStream()) { new DataContractJsonSerializer(typeof(RemoteReply)).WriteObject(stream, reply); bytes = stream.ToArray(); }
            await send.WaitAsync(token).ConfigureAwait(false);
            try { await socket.SendAsync(new ArraySegment<byte>(bytes), WebSocketMessageType.Text, true, token).ConfigureAwait(false); }
            finally { send.Release(); }
        }
        [DataContract]
        private sealed class SnapshotMetadata
        {
            [DataMember(Name = "capture")] public string Capture { get; set; } = "";
            [DataMember(Name = "width")] public int Width { get; set; }
            [DataMember(Name = "height")] public int Height { get; set; }
        }

        private async Task HandleSnapshotAsync(WebSocket socket, SemaphoreSlim send, RemoteRequest request, int protocol, CancellationToken token)
        {
            string mode;
            int quality;
            try
            {
                mode = DirectScreenCapture.NormalizeMode(request.Capture);
                quality = DirectScreenCapture.NormalizeQuality(request.Quality);
            }
            catch (ArgumentException ex)
            {
                await ReplyAsync(socket, send, new RemoteReply { Type = "operation.error", Id = request.Id, Error = "invalid_snapshot_request", Data = ex.Message }, token).ConfigureAwait(false);
                return;
            }
            DirectScreenCapture captureService = screenCapture ?? throw new ObjectDisposedException(nameof(RemoteGamepadPlugin));
            string? requestId = request.Id;
            await ReplyAsync(socket, send, new RemoteReply { Type = "desktop.pending", Id = requestId }, token).ConfigureAwait(false);
            _ = Task.Run(async () =>
            {
                bool acquired = false;
                try
                {
                    acquired = await snapshotGate.WaitAsync(10000, token).ConfigureAwait(false);
                    if (!acquired) throw new TimeoutException("抓屏并发排队超时");
                    token.ThrowIfCancellationRequested();
                    CapturedFrame frame = captureService.Capture(mode, quality);
                    await BinaryAsync(socket, send, frame.Data, 3, protocol, token).ConfigureAwait(false);
                    string metadata = Json(new SnapshotMetadata { Capture = frame.Capture, Width = frame.Width, Height = frame.Height });
                    await ReplyAsync(socket, send, new RemoteReply { Type = "desktop.ready", Id = requestId, Data = metadata }, token).ConfigureAwait(false);
                }
                catch (Exception ex) when (!(ex is OperationCanceledException && token.IsCancellationRequested))
                {
                    if (!string.IsNullOrEmpty(dataDirectory))
                    {
                        try { File.WriteAllText(Path.Combine(dataDirectory!, "last-snapshot-error.log"), ex.ToString()); } catch (Exception) { }
                    }
                    try { await ReplyAsync(socket, send, new RemoteReply { Type = "operation.error", Id = requestId, Error = "snapshot_failed", Data = ex.Message }, token).ConfigureAwait(false); } catch (Exception) { }
                }
                finally
                {
                    if (acquired) snapshotGate.Release();
                }
            }, token);
        }
    }
}
