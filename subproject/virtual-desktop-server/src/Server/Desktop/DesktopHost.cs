using System.Collections.Concurrent;
using System.Net.WebSockets;
using System.Text.Json;
using Aasc.Streamer.Plugin.RemoteGamepad;
using SIPSorcery.Net;
using VirtualDesktop.Server.Config;
using VirtualDesktop.Server.Gateway;
using VirtualDesktop.Server.Platform;
using VirtualDesktopClient.Shared;

namespace VirtualDesktop.Server.Desktop;

/// <summary>同一宿主运行期只有一份权威媒体配置。远程只能收窄本机预算，不能写入程序路径和授权名单。</summary>
internal sealed record DesktopPreferences
{
    public string MediaSource { get; init; } = "auto";
    public string EncodingResolution { get; init; } = "source";
    public int MaxWidth { get; init; }
    public int MaxHeight { get; init; }
    public string BrowserBandwidth { get; init; } = "standard";
    public string AbsolutePointerMode { get; init; } = "mouse";
    public bool AutoSleep { get; init; }
    public int Monitor { get; init; }

    internal DesktopPreferences Update(RemoteRequest request)
    {
        DesktopPreferences next = request.Scope switch
        {
            "video.source" when request.MediaSource == "auto" => this,
            "video.resolution" => this with { EncodingResolution = request.EncodingResolution ?? "",
                MaxWidth = request.MaxWidth, MaxHeight = request.MaxHeight },
            "browser.media" => this with { BrowserBandwidth = request.BrowserBandwidth ?? "" },
            "input.pointerMode" => this with { AbsolutePointerMode = request.AbsolutePointerMode ?? "" },
            null or "" => this with { AutoSleep = request.AutoSleep },
            "desktop.monitor" when int.TryParse(request.Target, out int index) && index >= 0 &&
                index < DesktopScreen.List().Length => this with { Monitor = index },
            _ => throw new InvalidDataException("unsupported_setting")
        };
        next.Validate();
        return next;
    }

    internal void Validate()
    {
        if (Monitor is < 0 or > 63 || AbsolutePointerMode is not ("mouse" or "touch") ||
            MediaSource != "auto" || BrowserBandwidth is not ("low300" or "standard") ||
            EncodingResolution is not ("source" or "1080p" or "900p" or "720p" or "540p" or "360p" or "custom"))
            throw new InvalidDataException("invalid_video_options");
        if (EncodingResolution == "custom")
        {
            if (MaxWidth is < 16 or > 4096 || MaxHeight is < 16 or > 4096 || (MaxWidth | MaxHeight) % 2 != 0 ||
                (long)MaxWidth * MaxHeight > 4194304) throw new InvalidDataException("invalid_resolution");
        }
        else if (MaxWidth != 0 || MaxHeight != 0) throw new InvalidDataException("invalid_resolution");
    }

    internal (DesktopOptions Capture, int Height) Apply(DesktopOptions local)
    {
        (int width, int height) = EncodingResolution switch
        {
            "1080p" => (1920, 1080), "900p" => (1600, 900), "720p" => (1280, 720),
            "540p" => (960, 540), "360p" => (640, 360), "custom" => (MaxWidth, MaxHeight), _ => (7680, 4320)
        };
        BrowserBandwidth bandwidth = VirtualDesktopClient.Shared.BrowserBandwidth.Parse(BrowserBandwidth);
        return (local with
        {
            MaxWidth = Math.Min(width, local.MaxWidth), Monitor = Monitor,
            BitrateKbps = Math.Min(local.BitrateKbps, bandwidth.VideoBitrate / 1000),
            Fps = Math.Min(local.Fps, bandwidth.FrameRate)
        }, height);
    }
}

internal sealed partial class DesktopHost(PrivateDirectory dir, DesktopOptions options, Func<int>? sessions = null,
    ISessionSecurityPlatform? security = null, Func<Task>? suspend = null, Action<ShortcutTarget>? shortcut = null) : IDisposable
{
    internal readonly DesktopOptions Options = options;
    internal readonly string DirectoryPath = dir.FullPath;
    internal readonly AnnotationRooms Annotations = new();
    private readonly ConcurrentDictionary<DesktopSession, byte> active = new();
    private readonly SemaphoreSlim settings = new(1, 1);
    private DesktopSession? input;
    internal int Count => active.Count;
    internal DesktopPanel? Panel { get; private set; }
    internal DesktopPanel OpenPanel() => Panel ??= new(this);
    internal DesktopSession[] Controllers => active.Keys.Where(p => p.Visible).ToArray();
    internal IDesktopApproval? RequestConsent(DesktopSession peer, RemoteAccess grant) =>
        Panel == null ? DesktopConsent.Begin(dir, grant.RelayControllerId!, grant.Profile!.Allow) : Panel.Request(peer);
    internal bool Acquire(DesktopSession session) => Interlocked.CompareExchange(ref input, session, null) is not { } owner || owner == session;
    internal void Release(DesktopSession session) => Interlocked.CompareExchange(ref input, null, session);

    internal DesktopPreferences Read()
    {
        byte[]? data = dir.TryRead("desktop-settings.json");
        DesktopPreferences current = data == null ? new() { Monitor = Options.Monitor }
            : JsonSerializer.Deserialize<DesktopPreferences>(data, ServerConfig.Json) ?? throw new InvalidDataException("invalid_video_options");
        current.Validate();
        return current;
    }

    internal async Task UpdateAsync(DesktopSession origin, RemoteRequest request, CancellationToken cancel)
    {
        await settings.WaitAsync(cancel);
        try
        {
            DesktopPreferences next = Read().Update(request);
            dir.Write("desktop-settings.json", JsonSerializer.SerializeToUtf8Bytes(next, ServerConfig.Json));
            if (string.IsNullOrEmpty(request.Scope)) ConfigureSleep(next.AutoSleep);
            await Task.WhenAll(active.Keys.Select(peer => peer.ConfigAsync(next, request.Scope, peer == origin ? request.Id : null)));
        }
        finally { settings.Release(); }
    }

    internal async Task ServeAsync(RTCDataChannel channel, string controller, SessionAccess access,
        CancellationToken cancel, CancellationToken authorization, DesktopMediaTracks? media)
    {
        using DesktopChannelStream stream = new(channel, cancel);
        await stream.WaitAsync(cancel);
        using WebSocket socket = WebSocket.CreateFromStream(stream, true, null, Timeout.InfiniteTimeSpan);
        RemoteAccess grant = RemoteAccess.FromDesktop(controller, access.Scopes,
            () => !cancel.IsCancellationRequested && socket.State == WebSocketState.Open, Options.RequireConsent);
        DesktopSession peer = new(this, socket, grant, cancel, authorization, media);
        Register(peer);
        try { await peer.RunAsync(); }
        catch (Exception ex) when (!cancel.IsCancellationRequested && ex is not (OperationCanceledException or WebSocketException or EndOfStreamException))
        {
            Console.Error.WriteLine($"独立桌面会话结束  {ex.GetType().Name}  {ex.TargetSite?.DeclaringType?.Name}");
            throw;
        }
        finally
        {
            active.TryRemove(peer, out _);
            Release(peer);
            peer.MarkClosed();
        }
    }
}
