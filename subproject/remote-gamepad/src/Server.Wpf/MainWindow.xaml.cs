using System.ComponentModel;
using System.IO;
using System.Net;
using System.Text;
using System.Windows;
using System.Windows.Controls;

namespace RemoteGamepad.ServerWpf;

public partial class MainWindow : Window
{
    private CancellationTokenSource? stop;
    private Task? running;
    private bool closing;
    private readonly TextWriter oldOut, oldError;
    public MainWindow()
    {
        InitializeComponent();
        oldOut = Console.Out; oldError = Console.Error;
        var writer = new LogWriter(line => Dispatcher.BeginInvoke(() => AppendLog(line)));
        Console.SetOut(writer); Console.SetError(writer);
    }
    private void AppendLog(string line)
    {
        if (closing && !IsVisible) return;
        LogList.Items.Add($"{DateTime.Now:HH:mm:ss}  {line}");
        while (LogList.Items.Count > 500) LogList.Items.RemoveAt(0);
        LogList.ScrollIntoView(LogList.Items[LogList.Items.Count - 1]);
    }
    private async void Start_Click(object sender, RoutedEventArgs e)
    {
        if (running != null) return;
        if (!IPAddress.TryParse(AddressBox.Text.Trim(), out var address) || !int.TryParse(PortBox.Text.Trim(), out int port) || port is < 1 or > 65535)
        { StatusText.Text = "请输入有效的监听 IP 和 1–65535 端口"; return; }
        PortsText.Text = $"控制 {port}   音频 {PortText(port, 1)}   聚合 {PortText(port, 2)}   截图 {PortText(port, 3)}";
        stop = new CancellationTokenSource();
        var localStop = stop;
        var screenOptions = new ScreenOptions((string)((ComboBoxItem)CaptureBox.SelectedItem).Tag, (string)((ComboBoxItem)EncoderBox.SelectedItem).Tag);
        SetControls(true); StatusText.Text = "启动中…";
        running = Task.Run(() => ServerHost.RunAsync(address, port, localStop.Token,
            () => Dispatcher.BeginInvoke(() => { if (!localStop.IsCancellationRequested) StatusText.Text = "服务运行中"; }), screenOptions));
        try { await running; }
        catch (OperationCanceledException) when (localStop.IsCancellationRequested) { }
        catch (Exception ex) { AppendLog($"服务端错误：{ex.Message}；请检查 ViGEmBus 和端口。"); StatusText.Text = "服务启动失败或异常退出"; }
        finally
        {
            bool cancelled = localStop.IsCancellationRequested;
            localStop.Dispose();
            if (ReferenceEquals(stop, localStop)) { stop = null; running = null; SetControls(false); if (cancelled) StatusText.Text = "已停止"; }
        }
    }
    private static string PortText(int port, int offset) => port <= 65535 - offset ? (port + offset).ToString() : "不可用";
    private void SetControls(bool active)
    {
        AddressBox.IsEnabled = PortBox.IsEnabled = CaptureBox.IsEnabled = EncoderBox.IsEnabled = StartButton.IsEnabled = !active;
        StopButton.IsEnabled = active;
    }
    private void Stop_Click(object sender, RoutedEventArgs e) { StopButton.IsEnabled = false; StatusText.Text = "正在停止…"; stop?.Cancel(); }
    private async void Window_Closing(object? sender, CancelEventArgs e)
    {
        if (closing) return;
        if (running != null)
        {
            e.Cancel = true; closing = true;
            StopButton.IsEnabled = false; StatusText.Text = "正在停止…";
            stop?.Cancel();
            try { await running; } catch { }
            Console.SetOut(oldOut); Console.SetError(oldError);
            Close();
        }
        else { closing = true; Console.SetOut(oldOut); Console.SetError(oldError); }
    }
    private sealed class LogWriter(Action<string> append) : TextWriter
    {
        private readonly object gate = new();
        private readonly StringBuilder partial = new();
        public override Encoding Encoding => Encoding.UTF8;
        public override void Write(char value)
        {
            lock (gate)
            {
                if (value == '\n') { var line = partial.ToString().TrimEnd('\r'); partial.Clear(); if (line.Length != 0) append(line); }
                else if (partial.Length < 4096) partial.Append(value);
            }
        }
        public override void Write(string? value) { if (value != null) foreach (char c in value) Write(c); }
        public override void WriteLine(string? value) { lock (gate) { Write(value); Write('\n'); } }
    }
}
