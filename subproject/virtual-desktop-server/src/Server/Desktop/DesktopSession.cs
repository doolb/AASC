using System.Net.WebSockets;
using System.Runtime.Serialization.Json;
using System.Text.Json;
using System.Text.Json.Serialization;
using Aasc.Streamer.Plugin.RemoteGamepad;
using VirtualDesktop.Server.Platform;
using VirtualDesktopClient.Shared;

namespace VirtualDesktop.Server.Desktop;

/// <summary>鉴权在网关完成。这里仍逐项检查 scope、平台能力、会话归属和数据长度。</summary>
internal sealed partial class DesktopSession(DesktopHost host, WebSocket socket, RemoteAccess grant,
    CancellationToken parent, CancellationToken authorization, DesktopMediaTracks? media)
{
    private static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase, DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        AllowDuplicateProperties = false, MaxDepth = 16
    };
    private readonly CancellationTokenSource lifetime = CancellationTokenSource.CreateLinkedTokenSource(parent);
    private readonly SemaphoreSlim sending = new(1, 1);
    private CancellationToken Cancel { get; set; }
    private bool opus;
    private FileTransferSession? files;
    private AnnotationRooms.Peer? ink;
    private string? audioEndpoint;
    private volatile bool ready;
    private DesktopScreen[] screens = [];
    private DesktopInput? input;
    private readonly InputTiming timing = new();
    private DesktopClipboard? clipboard;
    private DesktopClipboardFiles? clipFiles;
    private bool VideoAvailable => screens.Length != 0 && File.Exists(host.Options.EncoderPath);
    private int selected;
    private readonly List<Task> background = [];

    internal async Task RunAsync()
    {
        Cancel = lifetime.Token;
        using CancellationTokenRegistration abort = Cancel.Register(socket.Abort);
        try
        {
            RemoteRequest first = await ReceiveAsync(10);
            if (first.Type != "session.authenticate" || first.Protocol != 2 || first.Kind != "desktop" ||
                first.Token != null || !grant.Has("media"))
            {
                await ReplyAsync(new { type = "session.error", error = "unauthorized" });
                return;
            }
            if (!host.AvailableFor(this)) { await DeclineAsync("monitor_busy"); return; }
            if (!await AuthorizeDesktopAsync()) return;
            opus = first.DesktopAudio == "opus";
            screens = DesktopScreen.List();
            if (grant.Has("display") && screens.Length != 0) monitors = host.DisplayControl();
            DesktopPreferences config = host.Read();
            await StartActionsAsync();
            selected = config.Monitor;
            if (host.Options.Audio) audioEndpoint = await DesktopAudio.EndpointAsync(Cancel);
            if (grant.Has("input") && selected < screens.Length)
                input = DesktopInput.TryOpen(screens[selected]);
            if (grant.HasTablet && input != null && screens.Length == 1)
                tablet = DesktopTablet.Open();
            if (grant.Has("clipboard") && screens.Length > 0)
                clipboard = DesktopClipboard.TryOpen();
            if (grant.Has("files.read") || grant.Has("files.write"))
                files = new(host.DirectoryPath, grant);
            if (host.Options.ClipboardFiles && clipboard != null && files != null)
                clipFiles = new(host.DirectoryPath, clipboard, AccessActive);
            if (grant.HasAnnotations)
                ink = new(() => ready && !Cancel.IsCancellationRequested, message => ReplyAsync(message));
            CheckActive();
            await ReplyAsync(Capabilities());
            ready = true;
            if (screens.Length != 0) background.Add(WatchScreensAsync());
            if (tablet != null) background.Add(WatchTabletAsync());
            await ConfigAsync(host.Read(), null, null);
            if (grant.HasShortcuts) await DeliverShortcutsAsync(null);
            while (!Cancel.IsCancellationRequested)
            {
                RemoteRequest request = await ReceiveAsync(20);
                CheckActive();
                await HandleAsync(request);
            }
        }
        finally
        {
            ready = false;
            lifetime.Cancel();
            host.Annotations.Leave(ink);
            try
            {
                ReleaseInput(true);
                await StopVideoAsync();
                await StopAudioAsync();
                try { await Task.WhenAll(background).WaitAsync(TimeSpan.FromSeconds(4)); }
                catch (OperationCanceledException) when (Cancel.IsCancellationRequested) { }
                catch (Exception) { released = false; }
            }
            catch (Exception) { released = false; throw; }
            finally
            {
                await RestoreDisplaysAsync();
                EndActions();
                // 单个设备的清理异常不能阻断其他回收步骤，也不能向接待者报告交接成功。
                CloseResource(tablet);
                CloseResource(input);
                CloseResource(files);
                CloseResource(clipboard);
                CloseResource(clipFiles);
                CloseResource(approval);
                lifetime.Dispose();
                finishedCleanup = true;
            }
        }
    }

    private object Capabilities() => new
    {
        type = "session.ready", protocol = 2, desktop = true, assisted = grant.Assisted, controllerCount = host.Count, access = grant.Profile!.Allow,
        platform = OperatingSystem.IsWindows() ? "windows" : "x11",
        video = VideoAvailable && selected < screens.Length,
        webrtc = media != null && opus && VideoAvailable && selected < screens.Length, snapshot = VideoAvailable && selected < screens.Length,
        screens = screens.Select((s, index) => new { index, s.Width, s.Height, s.Primary }), monitor = selected,
        audio = audioEndpoint != null, desktopAudio = audioEndpoint == null ? null : opus ? "opus" : "pcm",
        input = input != null, textInput = input != null,
        pointerTouch = tablet != null,
        sessionDisplay = monitors != null,
        power = canSleep, workstationLock = security?.MayLock == true, endpointMute = security?.MayMute == true,
        shortcuts = grant.HasShortcuts,
        gamepad = input?.GamepadAvailable == true, rumble = input?.Rumble == true,
        clipboard = clipboard != null, clipboardImage = clipboard != null, annotations = ink != null,
        clipboardFiles = clipFiles != null, clipboardFileLimit = clipFiles == null ? 0 : DesktopClipboardFiles.Limit,
        clipboardFileRead = clipFiles != null && grant.Has("files.read"),
        clipboardFileWrite = clipFiles != null && grant.Has("files.write"),
        fileRead = grant.Has("files.read"), fileWrite = grant.Has("files.write"),
        fileLimit = files == null ? 0 : FileTransferSession.Limit, telemetry = grant.Has("telemetry"),
        encoder = host.Options.Encoder, desktopTransport = "webrtc-datachannel-fmp4"
    };

    private async Task<RemoteRequest> ReceiveAsync(int seconds)
    {
        using CancellationTokenSource timer = CancellationTokenSource.CreateLinkedTokenSource(Cancel);
        timer.CancelAfter(TimeSpan.FromSeconds(seconds));
        using MemoryStream data = new();
        byte[] buffer = new byte[16384];
        ValueWebSocketReceiveResult part;
        do
        {
            part = await socket.ReceiveAsync(buffer.AsMemory(), timer.Token);
            if (part.MessageType == WebSocketMessageType.Close) throw new EndOfStreamException();
            int max = part.MessageType == WebSocketMessageType.Binary && clipboard != null ? ClipboardImageTransfer.Limit + 1 : 1048576;
            if (data.Length + part.Count > max) throw new InvalidDataException("message_too_large");
            data.Write(buffer, 0, part.Count);
        } while (!part.EndOfMessage);
        if (part.MessageType == WebSocketMessageType.Binary)
        {
            if (data.Length <= 1 || data.GetBuffer()[0] != 4) throw new InvalidDataException("invalid_binary_message");
            return new() { Type = "clipboard.image.binary", BinaryData = data.GetBuffer().AsSpan(1, (int)data.Length - 1).ToArray() };
        }
        RemoteRequest request = JsonSerializer.Deserialize<RemoteRequest>(data.GetBuffer().AsSpan(0, (int)data.Length), Json)
            ?? throw new InvalidDataException("invalid_request");
        if (request.Type is not {Length: > 0 and <= 64} || request.Id?.Length > 128 || request.BinaryData != null)
            throw new InvalidDataException("invalid_request");
        return request;
    }

    private async Task HandleAsync(RemoteRequest request)
    {
        bool monitor = request.Type == "config.set" && request.Scope == "desktop.monitor";
        if (!(monitor ? grant.Has("display") : grant.Allows(request)))
        {
            await ErrorAsync(request.Id, "access_denied");
            return;
        }
        try
        {
            switch (request.Type)
            {
                case "session.ping":
                    await ReplyAsync(new { type = "session.pong", id = request.Id, controllerCount = host.Count }); return;
                case "video.start": await StartVideoAsync(request); return;
                case "video.stop":
                    ReleaseInput(true);
                    await StopVideoAsync();
                    await StopAudioAsync();
                    ReleaseInput(true);
                    return;
                case "audio.start": await StartAudioAsync(request.Id); return;
                case "audio.stop": await StopAudioAsync(); return;
                case "desktop.snapshot": await SnapshotAsync(request); return;
                case "input.send": await SendInputAsync(request); return;
                case "input.touch": SendTouch(request); return;
                case "input.release": ReleaseInput(); return;
                case "telemetry.start": StartTelemetry(); return;
                case "security.lock" or "security.arm" or "security.disarm" or "security.status" or "security.mute" or "security.restore":
                    await SecurityAsync(request); return;
                case "power.sleep": await SleepAsync(request); return;
                case "monitor.session.status" or "monitor.session.add" or "monitor.session.mode" or "monitor.session.end":
                    await SessionDisplayAsync(request); return;
                case "shortcut.list" or "shortcut.launch" or "shortcut.wake":
                case "config.set" when request.Scope == "access.shortcuts":
                    await DeliverShortcutsAsync(request);
                    return;
                case "config.set":
                    if (string.IsNullOrEmpty(request.Scope) && !canSleep) throw new InvalidDataException("power_unavailable");
                    if (monitor && !SameScreens()) throw new InvalidDataException("display_unavailable");
                    if (monitor && temporary.Active)
                    {
                        DesktopPreferences next = host.Read().Update(request);
                        temporaryChoice = next.Monitor;
                        await ConfigAsync(next, request.Scope, request.Id);
                        return;
                    }
                    if (request.Scope == "input.pointerMode" && tablet == null)
                        throw new InvalidDataException("touch_unavailable");
                    await host.UpdateAsync(this, request, Cancel);
                    return;
            }
            if (request.Type.StartsWith("file.", StringComparison.Ordinal) && files != null)
            {
                await ReplyAsync(files.Execute(request, false));
                return;
            }
            if (request.Type.StartsWith("annotation.", StringComparison.Ordinal) && ink != null)
            {
                RemoteReply? reply = await host.Annotations.ExecuteAsync(ink, request);
                if (reply != null) await ReplyAsync(reply);
                return;
            }
            if (request.Type.StartsWith("clipboard.", StringComparison.Ordinal) && clipboard != null)
            {
                await ClipboardAsync(request);
                return;
            }
            await ErrorAsync(request.Id, "unsupported_operation");
        }
        catch (Exception ex) when (!Cancel.IsCancellationRequested && ex is not WebSocketException)
        {
            if (request.Type.StartsWith("input.", StringComparison.Ordinal)) ReleaseInput();
            string code = ex is InvalidDataException && ex.Message.Length is > 0 and < 64 &&
                ex.Message.All(c => char.IsAsciiLetterLower(c) || c == '_') ? ex.Message : "operation_failed";
            await ErrorAsync(request.Id, code);
        }
    }

    internal async Task ConfigAsync(DesktopPreferences preferences, string? scope, string? id)
    {
        if (!ready || !(grant.Has("settings") || grant.Has("display") || tablet != null || canSleep)) return;
        try
        {
            if (temporaryChoice.HasValue) preferences = preferences with { Monitor = temporaryChoice.Value };
            if (scope == "desktop.monitor" && videoTask is not { IsCompleted: false } && (uint)preferences.Monitor < screens.Length)
                SelectViewport(preferences.Monitor);
            lock (inputGate) tablet?.PointerMode(preferences.AbsolutePointerMode == "touch");
            // display 与 settings 分项授权。只持有显示权限的控制端不能误启用编码设置。
            string pointer = tablet != null ? preferences.AbsolutePointerMode : "mouse";
            object authorized = grant.Has("settings") ? preferences with { AbsolutePointerMode = pointer, AutoSleep = canSleep && preferences.AutoSleep }
                : new { preferences.Monitor, absolutePointerMode = pointer, autoSleep = canSleep && preferences.AutoSleep };
            await ReplyAsync(new { type = "config.current", id, scope, data = JsonSerializer.Serialize(authorized, Json) });
        }
        catch (Exception) { if (ready) lifetime.Cancel(); }
    }

    private Task ErrorAsync(string? id, string error) => ReplyAsync(new { type = "operation.error", id, error });
    private Task ReplyAsync(object value)
    {
        // 共享插件的 wire 字段以 DataMember 为准，尤其是 RemoteFileEntry.Hash 必须写为 sha256。
        if (value is not RemoteReply reply)
            return SendAsync(JsonSerializer.SerializeToUtf8Bytes(value, Json), WebSocketMessageType.Text);
        using MemoryStream output = new();
        new DataContractJsonSerializer(typeof(RemoteReply)).WriteObject(output, reply);
        return SendAsync(output.ToArray(), WebSocketMessageType.Text);
    }
    private Task BinaryAsync(byte kind, byte[] data)
    {
        byte[] frame = new byte[data.Length + 1];
        frame[0] = kind;
        data.CopyTo(frame, 1);
        return SendAsync(frame, WebSocketMessageType.Binary);
    }

    private async Task SendAsync(byte[] bytes, WebSocketMessageType type)
    {
        using CancellationTokenSource timeout = CancellationTokenSource.CreateLinkedTokenSource(Cancel);
        timeout.CancelAfter(TimeSpan.FromSeconds(10));
        try
        {
            await sending.WaitAsync(timeout.Token);
            try { await socket.SendAsync(bytes.AsMemory(), type, true, timeout.Token); }
            finally { sending.Release(); }
        }
        catch { if (ready) lifetime.Cancel(); throw; }
    }
}
