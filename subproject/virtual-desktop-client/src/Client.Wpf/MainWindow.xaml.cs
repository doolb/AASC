using System.Buffers.Binary;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Windows;
using System.Windows.Media.Imaging;
using System.Windows.Input;
using System.Text.Json;
using System.Runtime.InteropServices;
using NAudio.Wave;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient;

public partial class MainWindow : Window
{
    private Process? worker;
    private BufferedWaveProvider? audioBuffer;
    private WaveOutEvent? audioOutput;
    private CancellationTokenSource? cancellation;
    private PerformanceMonitor? metrics;
    private readonly HashSet<ushort> heldKeys = new();
    private bool mouseLeft, mouseRight, mouseMiddle;
    [DllImport("user32.dll")] private static extern uint MapVirtualKey(uint code, uint mapType);

    public MainWindow(string? target=null,string? account=null)
    {
        InitializeComponent();
        Address.Text=target??"";Account.Text=account??"";
        var bundled=Path.GetFullPath(Path.Combine(AppContext.BaseDirectory,"..","assemblies"));
        if(Directory.Exists(bundled))Assemblies.Text=bundled;
        var ffmpeg=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),"Virtual Desktop Streamer","ffmpeg.exe");
        if(File.Exists(ffmpeg))Ffmpeg.Text=ffmpeg;
        PreviewKeyDown += (_, e) => ForwardKey(e, true);
        PreviewKeyUp += (_, e) => ForwardKey(e, false);
        Deactivated += (_, _) => ReleaseInput();
        Video.LostKeyboardFocus += (_, _) => ReleaseInput();
        Video.MouseMove += (_, e) => ForwardPointer(e.GetPosition(Video));
        Video.MouseDown += (_, e) => { Video.Focus(); Video.CaptureMouse(); UpdateMouse(e, true); };
        Video.MouseUp += (_, e) => { UpdateMouse(e, false); if (!mouseLeft && !mouseRight && !mouseMiddle) Video.ReleaseMouseCapture(); };
        Video.LostMouseCapture += (_, _) => ReleaseInput();
        Video.MouseWheel += (_, e) =>
        {
            if ((Keyboard.Modifiers & ModifierKeys.Control) != 0)
            { VideoScale.ScaleX = VideoScale.ScaleY = Math.Clamp(VideoScale.ScaleX * (e.Delta > 0 ? 1.15 : 1 / 1.15), 1, 4); }
            else SendInput(new { kind = "mouse", dx = 0, dy = 0, left = false, right = false, middle = false, scroll = e.Delta / 120 });
            e.Handled = true;
        };
        Closed += (_, _) => Disconnect();
    }

    private async void ConnectClick(object sender, RoutedEventArgs e)
    {
        if (worker != null) return;
        if (!IPAddress.TryParse(Address.Text.Trim(), out var ip) || ip.AddressFamily != AddressFamily.InterNetwork || string.IsNullOrWhiteSpace(Account.Text))
        { Status.Text = "请填写 IPv4 地址和账号"; return; }
        var directory = Assemblies.Text.Trim();
        var ffmpeg = Ffmpeg.Text.Trim();
        if (!File.Exists(Path.Combine(directory, "VirtualDesktop.Net.dll")) || !File.Exists(Path.Combine(directory, "VirtualDesktop.Mobile.Shared.dll")) || !File.Exists(ffmpeg))
        { Status.Text = "请检查程序集目录和 FFmpeg 路径"; return; }
        var coreExe = Path.Combine(AppContext.BaseDirectory, "core", "Client.Core.exe");
        var core = Path.Combine(AppContext.BaseDirectory, "core", "Client.Core.dll");
        if (!File.Exists(core)) { Status.Text = "找不到客户端核心程序"; return; }
        cancellation = new CancellationTokenSource();
        var session = cancellation;
        var token = session.Token;
        Codec.Text = "视频编码：尚未协商";
        metrics = new PerformanceMonitor(ip, (fps, rtt, decode, mbps) => Dispatcher.BeginInvoke(() =>
        {
            if (ReferenceEquals(cancellation, session)) Metrics.Text = $"帧率：{fps:F1} FPS  网络往返：{(rtt.HasValue ? $"{rtt} ms" : "不可用")}  解码：不可用  载荷：{mbps:F1} Mbps";
        }));
        try
        {
            audioBuffer = new BufferedWaveProvider(new WaveFormat(48000, 16, 2)) { BufferDuration = TimeSpan.FromSeconds(1), DiscardOnBufferOverflow = true };
            audioOutput = new WaveOutEvent(); audioOutput.Init(audioBuffer); audioOutput.Play();
            var start = new ProcessStartInfo(File.Exists(coreExe) ? coreExe : "dotnet") { UseShellExecute = false, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true, CreateNoWindow = true };
            if(!File.Exists(coreExe)) start.ArgumentList.Add(core);
            foreach (var arg in new[] { ip.ToString(), Path.GetTempPath(), Account.Text.Trim(), ffmpeg, "--live" }) start.ArgumentList.Add(arg);
            start.Environment["VD_LAN_ASSEMBLIES"] = directory;
            worker = Process.Start(start) ?? throw new IOException("无法启动客户端核心程序");
            var current = worker;
            ConnectButton.IsEnabled = false; Status.Text = "正在连接…";
            _ = ReadErrorsAsync(current, token);
            _ = PollGamepadAsync(session, token);
            await ReadPacketsAsync(current.StandardOutput.BaseStream, token);
            if (!token.IsCancellationRequested) Status.Text = "连接已结束";
        }
        catch (OperationCanceledException) { }
        catch (Exception ex) { Status.Text = "连接失败：" + ex.Message; }
        finally { if (ReferenceEquals(cancellation, session)) Disconnect(); }
    }

    private void SendInput(object value)
    {
        try { if (worker is { HasExited: false } process) { process.StandardInput.WriteLine(JsonSerializer.Serialize(value)); process.StandardInput.Flush(); } }
        catch (IOException) { }
        catch (InvalidOperationException) { }
    }
    private void ForwardKey(KeyEventArgs e, bool down)
    {
        if (worker == null || !Video.IsKeyboardFocusWithin) return;
        var key = e.Key == Key.System ? e.SystemKey : e.Key;
        var code = (ushort)MapVirtualKey((uint)KeyInterop.VirtualKeyFromKey(key), 4);
        if (code == 0) return;
        if (down) { if (!heldKeys.Add(code)) { e.Handled = true; return; } } else heldKeys.Remove(code);
        SendInput(new { kind = "key", code, down }); e.Handled = true;
    }
    private void ForwardPointer(System.Windows.Point point)
    {
        if (worker == null || Video.Source is not BitmapSource bitmap) return;
        var scale = Math.Min(Video.ActualWidth / bitmap.PixelWidth, Video.ActualHeight / bitmap.PixelHeight);
        var width = bitmap.PixelWidth * scale; var height = bitmap.PixelHeight * scale;
        if (width <= 0 || height <= 0) return;
        var x = (point.X - (Video.ActualWidth - width) / 2) / width;
        var y = (point.Y - (Video.ActualHeight - height) / 2) / height;
        SendInput(new { kind = "pointer", x = Math.Clamp(x, 0, 1), y = Math.Clamp(y, 0, 1), active = true, left = mouseLeft, right = mouseRight, middle = mouseMiddle });
    }
    private void UpdateMouse(MouseButtonEventArgs e, bool down)
    {
        if (e.ChangedButton == MouseButton.Left) mouseLeft = down;
        if (e.ChangedButton == MouseButton.Right) mouseRight = down;
        if (e.ChangedButton == MouseButton.Middle) mouseMiddle = down;
        ForwardPointer(e.GetPosition(Video)); e.Handled = true;
    }
    private long feedbackUntil;
    private void ReleaseInput()
    {
        GamepadInput.Vibrate(0, 0); feedbackUntil = 0;
        heldKeys.Clear(); mouseLeft = mouseRight = mouseMiddle = false;
        SendInput(new { kind = "release" });
    }
    private async Task PollGamepadAsync(CancellationTokenSource session, CancellationToken token)
    {
        uint lastPacket = uint.MaxValue; bool wasConnected = false;
        try
        {
            while (!token.IsCancellationRequested && ReferenceEquals(cancellation, session))
            {
                if (IsActive && Video.IsKeyboardFocusWithin && GamepadInput.TryRead(out var state))
                {
                    if (!wasConnected || state.Packet != lastPacket)
                    {
                        var p = state.Pad;
                        SendInput(new { kind = "gamepad", buttons = unchecked((short)p.Buttons), lx = p.LeftX, ly = p.LeftY, rx = p.RightX, ry = p.RightY, lt = p.LeftTrigger, rt = p.RightTrigger });
                        lastPacket = state.Packet; wasConnected = true;
                    }
                }
                else if (wasConnected) { SendInput(new { kind = "gamepad" }); wasConnected = false; }
                if (feedbackUntil>0&&Environment.TickCount64>=feedbackUntil) { GamepadInput.Vibrate(0,0);feedbackUntil=0; }
                await Task.Delay(16, token);
            }
        }
        catch (OperationCanceledException) { }
    }

    private async Task ReadErrorsAsync(Process process, CancellationToken token)
    {
        try { while (await process.StandardError.ReadLineAsync().WaitAsync(token) is { } line) await Dispatcher.InvokeAsync(() => Status.Text = line); }
        catch (OperationCanceledException) { }
        catch (ObjectDisposedException) { }
    }

    private async Task ReadPacketsAsync(Stream stream, CancellationToken token)
    {
        var header = new byte[5];
        using var image = new MemoryStream();
        var previous = -1;
        while (true)
        {
            await StreamRead.ExactlyAsync(stream, header, token);
            var size = BinaryPrimitives.ReadInt32LittleEndian(header.AsSpan(1));
            if (size < 0 || size > 32 * 1024 * 1024) throw new InvalidDataException("数据包长度无效");
            var data = new byte[size]; await StreamRead.ExactlyAsync(stream, data, token);
            if (header[0] == 2) { audioBuffer?.AddSamples(data, 0, data.Length); continue; }
            if (header[0] == 3) { Codec.Text = "视频编码：" + Encoding.UTF8.GetString(data); continue; }
            if (header[0] == 7 && data.Length == 8) {
                if (IsActive && Video.IsKeyboardFocusWithin) { GamepadInput.Vibrate(BinaryPrimitives.ReadSingleLittleEndian(data), BinaryPrimitives.ReadSingleLittleEndian(data.AsSpan(4))); feedbackUntil = Environment.TickCount64 + 250; }
                continue;
            }
            if (header[0] == 5 && data.Length == 8) { metrics?.AddPayload(BinaryPrimitives.ReadInt64LittleEndian(data)); continue; }
            if (header[0] != 1) continue;
            // JPEG 标记可能跨越读取块，逐字节重组并限制缓存大小。
            foreach (var value in data)
            {
                if (image.Length == 0 && previous == 0xff && value == 0xd8) { image.WriteByte(0xff); image.WriteByte(value); }
                else if (image.Length > 0) image.WriteByte(value);
                if (image.Length > 0 && previous == 0xff && value == 0xd9)
                {
                    var bitmap = new BitmapImage(); bitmap.BeginInit(); bitmap.CacheOption = BitmapCacheOption.OnLoad;
                    image.Position = 0; bitmap.StreamSource = image; bitmap.EndInit(); bitmap.Freeze(); Video.Source = bitmap;
                    metrics?.FramePresented();
                    image.SetLength(0);
                }
                if (image.Length > 16 * 1024 * 1024) image.SetLength(0);
                previous = value;
            }
        }
    }

    private void DisconnectClick(object sender, RoutedEventArgs e) => Disconnect();
    private void ResetZoomClick(object sender, RoutedEventArgs e) => VideoScale.ScaleX = VideoScale.ScaleY = 1;
    private void Disconnect()
    {
        cancellation?.Cancel(); cancellation?.Dispose(); cancellation = null;
        metrics?.Dispose(); metrics = null; Metrics.Text = "帧率：--  网络往返：--";
        var retired = worker;
        if (retired != null)
        {
            SendInput(new { kind = "close" }); worker = null;
            _ = Task.Run(async () =>
            {
                try { await retired.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(2)); }
                catch (TimeoutException) { try { retired.Kill(true); } catch (InvalidOperationException) { } }
                finally { retired.Dispose(); }
            });
        }
        audioOutput?.Stop(); audioOutput?.Dispose(); audioOutput = null; audioBuffer = null;
        ConnectButton.IsEnabled = true;
    }
}
