using System.Diagnostics;
using System.Text.Json;
using VirtualDesktop.Server.Config;
using VirtualDesktop.Server.Platform;

namespace ServerTests;

internal static partial class Suite
{
    private static async Task DesktopDoctorTestsAsync(PrivateDirectory dir, DesktopOptions settings, bool audio, CancellationToken cancel)
    {
        string json = await CliAsync(dir.FullPath, ["doctor"], cancel);
        JsonElement check = JsonSerializer.Deserialize<JsonElement>(json);
        Check(check.GetProperty("canAttemptVideo").GetBoolean() &&
            check.GetProperty("tools").GetProperty("source").GetString() == "x11grab" &&
            check.GetProperty("tools").GetProperty("mjpeg").GetBoolean() &&
            check.GetProperty("tools").GetProperty("encoders")[0].GetString() == "libx264" &&
            check.GetProperty("input").GetBoolean() && check.GetProperty("clipboard").GetBoolean() &&
            check.GetProperty("audio").GetBoolean() == audio && check.GetProperty("width").GetInt32() == 800 &&
            check.GetProperty("height").GetInt32() == 600, "实际显示器与编解码依赖检查");
        Check(!json.Contains(dir.FullPath) && !json.Contains(settings.EncoderPath) &&
            !json.Contains("vd-test.monitor") && !json.Contains("Fingerprint", StringComparison.OrdinalIgnoreCase),
            "诊断不含路径、身份或设备名");
        DesktopOptions missing = settings with { Ffmpeg = "/no/such/ffmpeg", Monitor = 22 };
        JsonElement negative = JsonSerializer.SerializeToElement(await DesktopDoctor.InspectAsync(dir, missing, cancel), ServerConfig.Json);
        string?[] codes = negative.GetProperty("findings").EnumerateArray().Select(f => f.GetProperty("code").GetString()).ToArray();
        Check(!negative.GetProperty("canAttemptVideo").GetBoolean() && codes.Contains("ffmpeg_missing") &&
            codes.Contains("monitor_unavailable"), "缺少编码器和屏幕时应说明原因");
        JsonElement disabled = JsonSerializer.SerializeToElement(
            await DesktopDoctor.InspectAsync(dir, missing with { Enabled = false }, cancel), ServerConfig.Json);
        Check(!disabled.TryGetProperty("tools", out _) && !disabled.GetProperty("desktop").GetBoolean(), "纯转发跳过图形探测");
        Console.WriteLine("通过  D25 本机 doctor 真实依赖、配置、无头跳过、缺失提示与脱敏");
    }

    private static async Task DesktopTypingAsync(string root, DesktopProbe probe, CancellationToken cancel)
    {
        string script = Path.GetFullPath("../../../desktop-entry.py", AppContext.BaseDirectory);
        Process window = Child("/usr/bin/python3", root, script);
        Task<string> errors = window.StandardError.ReadToEndAsync(cancel);
        try
        {
            Check(await window.StandardOutput.ReadLineAsync(cancel).AsTask().WaitAsync(TimeSpan.FromSeconds(35), cancel)
                == "focused", "隔离 GTK 输入框必须获得焦点");
            await probe.Session.SendAsync(new { type = "input.send", kind = "TextInput", data = "桌面 Aasc 42 · 拼音🙂", id = "typing" });
            await probe.ExpectAsync("input.accepted", "typing", cancel);
            await window.WaitForExitAsync(cancel).WaitAsync(TimeSpan.FromSeconds(16), cancel);
            Check(window.ExitCode == 0 && await window.StandardOutput.ReadLineAsync(cancel) == "match",
                "GTK 文本框与原始 Unicode 样本不一致");
            Console.WriteLine("通过  D24 真实 GTK3 输入框的中文、英文、空格、标点和扩展 Unicode 字符");
        }
        finally
        {
            await StopAsync(window);
            string failure = await errors;
            if (failure.Length != 0) Console.Error.WriteLine(failure);
        }
    }
}
