using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Channels;
using NAudio.Wave;

namespace VirtualDesktop.Server.Platform;

/// <summary>只采集播放端点。Linux 显式选择输出监视源，未找到时不能回退到默认麦克风。</summary>
internal static class DesktopAudio
{
    private const short PollIn = 0x0001;
    private const short PollErr = 0x0008;
    private const short PollHup = 0x0010;
    private const int Eintr = 4;

    [StructLayout(LayoutKind.Sequential)]
    private struct PollFd
    {
        public int Fd;
        public short Events;
        public short Revents;
    }

    [DllImport("libc", EntryPoint = "poll", SetLastError = true)]
    private static extern int LibcPoll(ref PollFd fds, nuint nfds, int timeoutMs);

    /// <summary>启动 Linux parec 监视子进程，供独立阻塞音频线程零线程池直读。</summary>
    internal static Process StartLinuxProcess(string endpoint)
    {
        if (!endpoint.EndsWith(".monitor", StringComparison.Ordinal)) throw new InvalidDataException("invalid_audio_source");
        return LocalProcess.Start("/usr/bin/parec",
            ["--device=" + endpoint, "--raw", "--format=s16le", "--rate=48000", "--channels=2", "--latency-msec=20"]);
    }

    /// <summary>等待 Linux 管道可读或对端关闭；返回 true 表示可读/EOF，false 表示超时。</summary>
    internal static bool WaitReadableLinux(SafeHandle handle, int timeoutMs, CancellationToken cancel)
    {
        bool added = false;
        try
        {
            handle.DangerousAddRef(ref added);
            int fd = checked((int)handle.DangerousGetHandle());
            while (!cancel.IsCancellationRequested)
            {
                PollFd pfd = new() { Fd = fd, Events = PollIn };
                int rc = LibcPoll(ref pfd, 1, timeoutMs);
                if (rc > 0) return (pfd.Revents & (PollIn | PollErr | PollHup)) != 0;
                if (rc == 0) return false;
                if (Marshal.GetLastPInvokeError() != Eintr) return true;
            }
            return false;
        }
        finally
        {
            if (added) handle.DangerousRelease();
        }
    }

    internal static async Task<string?> EndpointAsync(CancellationToken cancel)
    {
        try
        {
            if (OperatingSystem.IsWindows())
            {
                using WasapiLoopbackCapture probe = new();
                _ = new PlaybackConverter(probe.WaveFormat);
                return "wasapi";
            }
            if (!File.Exists("/usr/bin/parec")) return null;
            byte[] output = await LocalProcess.ReadAsync("/usr/bin/pactl", ["get-default-sink"], 1024, cancel, 2);
            string sink = Encoding.UTF8.GetString(output).Trim();
            return sink.Length is > 0 and <= 240 && sink.All(c => char.IsAsciiLetterOrDigit(c) || c is '.' or '_' or '-')
                ? sink + ".monitor" : null;
        }
        catch (Exception) when (!cancel.IsCancellationRequested) { return null; }
    }

    internal static async Task RunAsync(string endpoint, Func<byte[], Task> deliver, CancellationToken cancel)
    {
        if (OperatingSystem.IsWindows()) { await WindowsAsync(deliver, cancel); return; }
        if (!endpoint.EndsWith(".monitor", StringComparison.Ordinal)) throw new InvalidDataException("invalid_audio_source");
        using Process capture = LocalProcess.Start("/usr/bin/parec",
            ["--device=" + endpoint, "--raw", "--format=s16le", "--rate=48000", "--channels=2", "--latency-msec=20"]);
        using CancellationTokenRegistration registration = cancel.Register(() => LocalProcess.Kill(capture));
        try
        {
            // 复用 20ms PCM 读取缓冲（消费端同步拷贝分片），避免音频线程每秒分配 50 次临时数组。
            byte[] pcm = new byte[3840];
            while (!cancel.IsCancellationRequested)
            {
                await capture.StandardOutput.BaseStream.ReadExactlyAsync(pcm, cancel);
                await deliver(pcm);
            }
        }
        finally { LocalProcess.Kill(capture); }
    }

    private static async Task WindowsAsync(Func<byte[], Task> deliver, CancellationToken cancel)
    {
        using WasapiLoopbackCapture capture = new();
        PlaybackConverter converter = new(capture.WaveFormat);
        Channel<byte[]> queue = Channel.CreateBounded<byte[]>(new BoundedChannelOptions(4)
            { SingleReader = true, FullMode = BoundedChannelFullMode.DropOldest });
        capture.DataAvailable += (_, frame) =>
        {
            if (frame.BytesRecorded > 0) queue.Writer.TryWrite(frame.Buffer.AsSpan(0, frame.BytesRecorded).ToArray());
        };
        capture.RecordingStopped += (_, _) => queue.Writer.TryComplete();
        capture.StartRecording();
        try
        {
            await foreach (byte[] frame in queue.Reader.ReadAllAsync(cancel))
            {
                byte[] pcm = converter.ConvertFrame(frame);
                if (pcm.Length != 0) await deliver(pcm);
            }
            if (!cancel.IsCancellationRequested) throw new IOException("audio_device_stopped");
        }
        finally { capture.StopRecording(); }
    }
}
