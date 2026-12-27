using VirtualDesktop.Server.Platform;

namespace VirtualDesktop.Server.Config;

/// <summary>桌面权限只能由本机管理员配置。允许转发与允许控制屏幕是两份独立的名单。</summary>
internal sealed record DesktopOptions
{
    public bool Enabled { get; init; }
    public bool RequireConsent { get; init; }
    public bool ClipboardFiles { get; init; }
    public bool SessionDisplay { get; init; }
    public string VirtualOutput { get; init; } = "";
    public string[] AllowedControllerPins { get; init; } = [];
    public string[] Scopes { get; init; } = ["media", "input"];
    public string Ffmpeg { get; init; } = "";
    public string Encoder { get; init; } = "libx264";
    public int Monitor { get; init; }
    public int Fps { get; init; } = 30;
    public int BitrateKbps { get; init; } = 6000;
    public int MaxWidth { get; init; } = 1920;
    public bool Audio { get; init; } = true;
    internal static readonly string[] KnownScopes = ["media", "input", "input.touch", "clipboard", "telemetry",
        "display", "settings", "power", "files.read", "files.write", "apps", "wake", "annotate", "workstation.lock", "audio.mute"];

    internal string EncoderPath => Ffmpeg != "" ? Ffmpeg : OperatingSystem.IsWindows()
        ? Path.Combine(AppContext.BaseDirectory, "ffmpeg.exe") : "/usr/bin/ffmpeg";

    internal DesktopOptions Configure(Arguments args) => this with
    {
        Enabled = args.Bool("desktop", Enabled),
        RequireConsent = args.Bool("require-consent", RequireConsent),
        ClipboardFiles = args.Bool("clipboard-files", ClipboardFiles),
        SessionDisplay = args.Bool("session-display", SessionDisplay),
        VirtualOutput = args.Get("virtual-output") ?? VirtualOutput,
        Scopes = args.Get("desktop-scopes")?.Split(',', StringSplitOptions.TrimEntries) ?? Scopes,
        Ffmpeg = args.Get("ffmpeg") ?? Ffmpeg, Encoder = args.Get("encoder") ?? Encoder,
        Monitor = args.Number("monitor", Monitor), Fps = args.Number("fps", Fps),
        BitrateKbps = args.Number("bitrate-kbps", BitrateKbps), MaxWidth = args.Number("max-width", MaxWidth),
        Audio = args.Bool("audio", Audio)
    };

    internal void Validate()
    {
        if (VirtualOutput != "" && !X11SessionDisplay.ValidVirtualOutput(VirtualOutput))
            throw new InvalidDataException("invalid_virtual_output");
        if (AllowedControllerPins.Length > 64 ||
            AllowedControllerPins.Select(ServerConfig.NormalizePin).Distinct().Count() != AllowedControllerPins.Length ||
            Scopes.Length > KnownScopes.Length || !Scopes.Contains("media") ||
            Scopes.Except(KnownScopes).Any() || Scopes.Distinct().Count() != Scopes.Length ||
            Scopes.Contains("input.touch") && !Scopes.Contains("input") ||
            !RequireConsent && Scopes.Any(s => s is "workstation.lock" or "audio.mute"))
            throw new InvalidDataException("invalid_desktop_permissions");
        if (Fps is < 5 or > 60 || BitrateKbps is < 256 or > 50000 || MaxWidth is < 320 or > 7680 ||
            Monitor is < 0 or > 63 || Encoder is not ("auto" or "libx264" or "h264_nvenc" or "h264_qsv" or "h264_amf" or "h264_vaapi") ||
            Ffmpeg != "" && (!Path.IsPathFullyQualified(Ffmpeg) || Ffmpeg.Any(char.IsControl) ||
                Ffmpeg.StartsWith(@"\\", StringComparison.Ordinal) || Ffmpeg.StartsWith("//", StringComparison.Ordinal)))
            throw new InvalidDataException("invalid_desktop_config");
    }

    internal bool Trusted(ReadOnlySpan<byte> hash) => Enabled && ServerConfig.MatchesPin(AllowedControllerPins, hash);

    internal object Status() => new
    {
        Enabled, RequireConsent, ClipboardFiles, SessionDisplay, VirtualOutput, platform = OperatingSystem.IsWindows() ? "windows" : "x11",
        trusted = AllowedControllerPins.Length,
        Scopes, Encoder, Monitor, Fps, BitrateKbps, MaxWidth, Audio,
        ffmpegPresent = File.Exists(EncoderPath),
        monitors = Enabled ? DesktopScreen.List().Select((s, index) => new { index, s.Width, s.Height, s.Primary }).ToArray() : []
    };
}
