using System.Text;
using VirtualDesktop.Server.Config;
using VirtualDesktop.Server.Desktop;

namespace VirtualDesktop.Server.Platform;

/// <summary>
/// 本机显式运行的环境检查。只查询当前用户的依赖与显示器几何，不启动音视频、不注入输入，
/// 不把用户路径、音频端点名称、FFmpeg 原始输出或入网凭据带入报告。
/// </summary>
internal static class DesktopDoctor
{
    private sealed record Finding(string Code, string Advice);
    private sealed record Tools(string Source, bool Capture, bool Mp4, bool Mjpeg, string[] Encoders);

    internal static async Task<object> InspectAsync(PrivateDirectory dir, DesktopOptions options, CancellationToken cancel)
    {
        string platform = OperatingSystem.IsWindows() ? "windows" : "x11";
        List<Finding> findings = [];
        if (!options.Enabled)
        {
            findings.Add(new("desktop_disabled", "当前只提供转发。如需独立桌面，停服后执行 setup --desktop true。"));
            return new { platform, desktop = false, canAttemptVideo = false, findings };
        }
        DesktopScreen.Initialize();
        using DesktopHost host = new(dir, options);
        DesktopPreferences preferences = host.Read();
        (DesktopOptions effective, int maxHeight) = preferences.Apply(options);
        DesktopScreen[] screens = DesktopScreen.List();
        int selected = effective.Monitor;
        DesktopScreen? screen = screens.ElementAtOrDefault(selected);
        if (screens.Length == 0)
        {
            findings.Add(new("no_display", OperatingSystem.IsWindows()
                ? "请用已登录桌面的普通用户启动宿主。"
                : "请确认 X11 用户已登录，且 DISPLAY 与 XAUTHORITY 属于该会话。"));
        }
        else if (screen == null)
            findings.Add(new("monitor_unavailable", "保存的屏幕序号已不可用。确认屏幕后停服，执行 setup --monitor 0 可选回主屏。"));

        int width = 0, height = 0;
        if (screen != null)
        {
            try { (width, height) = DesktopCapture.Scale(screen, effective.MaxWidth, maxHeight); }
            catch (InvalidDataException) { findings.Add(new("invalid_screen_size", "请调整显示器模式或编码分辨率。")); }
        }
        Tools? tools = await CheckToolsAsync(options, findings, cancel);
        bool canAttemptVideo = width > 0 && tools is { Capture: true, Mp4: true, Encoders.Length: > 0 };
        bool audio = effective.Audio && await DesktopAudio.EndpointAsync(cancel) != null;
        if (effective.Audio && !audio)
            findings.Add(new("audio_unavailable", OperatingSystem.IsWindows()
                ? "请检查当前用户的默认播放设备与共享格式。" : "请检查 pactl、parec 和当前会话的默认播放输出。"));
        bool wantsInput = options.Scopes.Contains("input");
        using DesktopInput? input = wantsInput && screen != null ? DesktopInput.TryOpen(screen) : null;
        if (wantsInput && input == null && screen != null)
            findings.Add(new("input_unavailable", "请检查当前交互桌面。X11 还需要 XTEST、xcb-xtest 和 xcb-keysyms。"));
        bool wantsClipboard = options.Scopes.Contains("clipboard");
        using DesktopClipboard? clipboard = wantsClipboard && screen != null ? DesktopClipboard.TryOpen() : null;
        if (wantsClipboard && screen != null && clipboard == null)
            findings.Add(new("clipboard_unavailable", "请检查当前用户的剪贴板组件。X11 需要 xclip。"));

        return new
        {
            platform, desktop = true, canAttemptVideo,
            screenCount = screens.Length, selected, width, height, effective.Fps, effective.BitrateKbps, effective.Encoder,
            tools, audio, input = input != null, gamepad = input?.GamepadAvailable == true,
            rumble = input?.Rumble == true, clipboard = clipboard != null, findings
        };
    }

    // 每次检查按顺序读取三张列表。冷启动超时只补做失败的那一次，所有列表共用一次机会。
    internal sealed class ToolProbe(Func<string, CancellationToken, Task<byte[]>> read)
    {
        private bool retried;

        internal async Task<byte[]> QueryAsync(string flag, CancellationToken cancel)
        {
            cancel.ThrowIfCancellationRequested();
            try { return await read(flag, cancel); }
            catch (LocalProcess.ToolTimeoutException) when (!retried)
            {
                cancel.ThrowIfCancellationRequested();
                retried = true;
                return await read(flag, cancel);
            }
        }
    }

    private static async Task<Tools?> CheckToolsAsync(DesktopOptions options, List<Finding> findings, CancellationToken cancel)
    {
        if (!File.Exists(options.EncoderPath))
        {
            findings.Add(new("ffmpeg_missing", "请安装可信 FFmpeg，或停服后用 setup --ffmpeg 指定绝对路径。"));
            return null;
        }
        try
        {
            ToolProbe probe = new((flag, token) => LocalProcess.ReadAsync(options.EncoderPath,
                ["-nostdin", "-hide_banner", flag], 1024 * 1024, token, 10));
            async Task<HashSet<string>> ListAsync(string flag, char kind)
            {
                byte[] data = await probe.QueryAsync(flag, cancel);
                HashSet<string> found = new(StringComparer.Ordinal);
                foreach (string line in Encoding.UTF8.GetString(data).Split('\n'))
                {
                    string[] parts = line.Split((char[]?)null, 3, StringSplitOptions.RemoveEmptyEntries);
                    if (parts.Length >= 2 && parts[0].Contains(kind)) found.Add(parts[1]);
                }
                return found;
            }
            string source = OperatingSystem.IsWindows() ? "gdigrab" : "x11grab";
            bool capture = (await ListAsync("-devices", 'D')).Contains(source);
            HashSet<string> video = await ListAsync("-encoders", 'V');
            bool mp4 = (await ListAsync("-muxers", 'E')).Contains("mp4");
            string[] encoders = DesktopCapture.Candidates(options.Encoder).Where(video.Contains).ToArray();
            if (!capture) findings.Add(new("capture_missing", "FFmpeg 缺少 " + source + " 采集支持。"));
            if (!mp4) findings.Add(new("mp4_missing", "FFmpeg 缺少 MP4 封装支持。"));
            if (encoders.Length == 0) findings.Add(new("encoder_missing", "请核对 FFmpeg 提供的 H.264 编码器和本机 --encoder 选项。"));
            if (!video.Contains("mjpeg")) findings.Add(new("mjpeg_missing", "FFmpeg 缺少截图所需的 MJPEG 编码器。"));
            return new(source, capture, mp4, video.Contains("mjpeg"), encoders);
        }
        catch (LocalProcess.ToolTimeoutException) when (!cancel.IsCancellationRequested)
        {
            findings.Add(new("ffmpeg_probe_timeout", "FFmpeg 查询超时，请检查本机负载与磁盘响应，稍后重新运行 doctor。"));
            return null;
        }
        catch (Exception) when (!cancel.IsCancellationRequested)
        {
            findings.Add(new("ffmpeg_probe_failed", "无法完成 FFmpeg 能力检查，请核对程序权限、运行库与版本。"));
            return null;
        }
    }
}
