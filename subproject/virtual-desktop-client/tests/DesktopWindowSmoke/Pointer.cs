using System.IO;
using System.Net.WebSockets;
using System.Runtime.CompilerServices;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Interop;
using System.Windows.Threading;
using VirtualDesktopClient;

internal static partial class WindowSmoke
{
    // 在实际会话序列化之后截取消息。此类型不建立网络连接，不能把测试输入发给插件或远端。
    private sealed class InputRecorder : WebSocket
    {
        internal readonly List<JsonElement> Events = [];
        internal readonly List<JsonElement> WindowEvents = [];
        private bool closed;
        public override WebSocketState State => closed ? WebSocketState.Closed : WebSocketState.Open;
        public override string? SubProtocol => null;
        public override string? CloseStatusDescription => null;
        public override WebSocketCloseStatus? CloseStatus => null;
        public override void Abort() => closed = true;
        public override void Dispose() => closed = true;
        public override Task CloseOutputAsync(WebSocketCloseStatus status, string? reason, CancellationToken token)
        {
            closed = true;
            return Task.CompletedTask;
        }
        public override Task CloseAsync(WebSocketCloseStatus status, string? reason, CancellationToken token) =>
            CloseOutputAsync(status, reason, token);
        public override Task<WebSocketReceiveResult> ReceiveAsync(ArraySegment<byte> buffer, CancellationToken token) =>
            throw new NotSupportedException();

        public override Task SendAsync(ArraySegment<byte> buffer, WebSocketMessageType type, bool end,
            CancellationToken token)
        {
            token.ThrowIfCancellationRequested();
            if (!end || type != WebSocketMessageType.Text) throw new InvalidDataException("测试只接收完整文本消息");
            JsonElement message = JsonSerializer.Deserialize<JsonElement>(buffer.AsSpan());
            if (message.GetProperty("type").GetString() is "input.send" or "input.release") Events.Add(message);
            if (message.GetProperty("type").GetString()?.StartsWith("window.", StringComparison.Ordinal) == true)
                WindowEvents.Add(message);
            return Task.CompletedTask;
        }
    }

    private static async Task CheckPointerAsync(NativeVideoWindow window, object client)
    {
        Check(window.IsVisible && window.IsActive, "必须在隔离的交互桌面显示窗口");
        ((DispatcherTimer)Get(window, "poll")).Stop();
        ((WebSocket)Get(client, "socket")).Dispose();
        InputRecorder sink = new();
        Field(client, "socket").SetValue(client, sink);
        // 只设置已经收到首帧后的尺寸信息。无解码器、D3D 资源或后台播放线程，不访问真实桌面。
        object playback = RuntimeHelpers.GetUninitializedObject(Field(window, "playback").FieldType);
        Field(playback, "Width").SetValue(playback, 1920);
        Field(playback, "Height").SetValue(playback, 1080);
        Field(playback, "Frames").SetValue(playback, 1L);
        Field(playback, "ViewScale").SetValue(playback, 1f);
        nint parent = new WindowInteropHelper(window).Handle;
        List<object> layouts = [];

        async Task<(nint Video, int X, int Y)> TargetAsync(string layout, double u, double v)
        {
            window.UpdateLayout();
            await Dispatcher.Yield(DispatcherPriority.ApplicationIdle);
            await Task.Delay(250);
            nint video = NativeInputProbe.Find(parent);
            Check(window.IsActive && video != 0 && NativeInputProbe.GetForegroundWindow() == parent, "测试窗口失焦或视频句柄缺失");
            Check(NativeInputProbe.GetClientRect(video, out NativeInputProbe.Rect rect), "读取视频客户区");
            double scale = Math.Min(rect.Right / 1920d, rect.Bottom / 1080d);
            int width = (int)(1920 * scale), height = (int)(1080 * scale);
            Check(width >= 320 && height >= 180, "测试画面过小");
            int x = (rect.Right - width) / 2 + (int)((width - 1) * u);
            int y = (rect.Bottom - height) / 2 + (int)((height - 1) * v);
            // 系统调用时不能阻塞 WPF Dispatcher，否则真实的鼠标命中和按钮事件无法送达。
            await Task.Run(() => NativeInputProbe.RealMove(parent, video, x, y));
            if (layout != "") layouts.Add(new { layout, width = rect.Right, height = rect.Bottom, x, y, expectedX = u, expectedY = v });
            return (video, x, y);
        }

        try
        {
            Field(window, "playback").SetValue(window, playback);
            Field(window, "sessionReady").SetValue(window, true);
            ((FrameworkElement)Get(window, "VideoContainer")).Visibility = Visibility.Visible;
            Invoke(window, "SetDrawer", false);
            (nint video, int x, int y) = await TargetAsync("", .25, .75);
            foreach ((uint down, uint up) in new[] { (2u, 4u), (2u, 4u), (8u, 16u), (32u, 64u) })
                await Task.Run(() => NativeInputProbe.RealClick(parent, video, x, y, down, up));

            NativeInputProbe.Wheel(video, x, y, false);
            NativeInputProbe.Wheel(video, x, y, true);
            for (int side = 1; side <= 2; side++)
            {
                NativeInputProbe.ExtraButton(video, 0x20b, x, y, side);
                NativeInputProbe.ExtraButton(video, 0x20c, x, y, side);
            }
            // 只记录消息类型，确认 Ctrl 按住期间没有被 WPF 重复取焦打断。
            List<int> clickMessages = [];
            Field(window, "enhancementProbeInput").SetValue(window,
                (Action<int, nint, nint>)((message, _, _) => clickMessages.Add(message)));
            NativeInputProbe.Key(video, 0x100, 17);
            NativeInputProbe.Mouse(video, 0x201, x, y);
            NativeInputProbe.Mouse(video, 0x202, x, y);
            NativeInputProbe.Key(video, 0x101, 17);
            Field(window, "enhancementProbeInput").SetValue(window, null);
            Console.WriteLine("Ctrl+click " + string.Join(" ", clickMessages.Select(m => m.ToString("X4"))));
            Check(!clickMessages.Any(m => m is 0x8 or 0x215 or 0x1f), "组合点击期间视频丢失焦点或鼠标捕获");
            NativeInputProbe.Mouse(video, 0x201, x, y);
            NativeInputProbe.Mouse(video, 0x200, -40, -40);
            NativeInputProbe.Mouse(video, 0x202, -40, -40);
            NativeInputProbe.Key(video, 0x100, 17);
            int beforeRelease = sink.Events.Count;
            NativeInputProbe.Key(video, 0x100, 27);
            Check(((CheckBox)Get(window, "InputToggle")).IsChecked == false &&
                sink.Events.Skip(beforeRelease).Any(e => e.GetProperty("type").GetString() == "input.release"), "Ctrl+Esc 释放控制");
            int count = sink.Events.Count;
            NativeInputProbe.Mouse(video, 0x201, x, y);
            NativeInputProbe.Mouse(video, 0x202, x, y);
            // 原生视频重新获得焦点时会再发释放。只要没有产生按键、移动或点击即可。
            Check(sink.Events.Skip(count).All(e => e.GetProperty("type").GetString() == "input.release"), "关闭输入后不能转发点击");
            Invoke(window, "ToggleInput");
            Invoke(window, "SelectMouseMode", true);
            NativeInputProbe.Mouse(video, 0x200, x, y);
            NativeInputProbe.Mouse(video, 0x200, x + 25, y + 12);
            Invoke(window, "SelectMouseMode", false);
            Invoke(window, "SetDrawer", true);
            await TargetAsync("drawer-open", .2, .3);
            Invoke(window, "SetZoom", 1.1);
            await TargetAsync("tools-110-percent", .35, .45);
            Invoke(window, "SetZoom", 1d);
            Invoke(window, "FullscreenClick", window, new RoutedEventArgs());
            await TargetAsync("fullscreen", .65, .55);
            Invoke(window, "FullscreenClick", window, new RoutedEventArgs());
            await TargetAsync("restored", .8, .7);
            // 最后把焦点从视频移到同一测试程序的工具栏。真实失焦仍必须释放。
            NativeInputProbe.Mouse(video, 0x201, x, y);
            NativeInputProbe.Mouse(video, 0x202, x, y);
            NativeInputProbe.Key(video, 0x100, 16);
            int beforeBlur = sink.Events.Count;
            Check(((Button)Get(window, "VideoStartButton")).Focus(), "工具栏取得焦点");
            await Dispatcher.Yield(DispatcherPriority.ApplicationIdle);
            Check(sink.Events.Skip(beforeBlur).Any(e => e.GetProperty("type").GetString() == "input.release"), "失焦释放修饰键");
            Invoke(window, "SmallWindowClick", window, new RoutedEventArgs());
            (nint small, int sx, int sy) = await TargetAsync("", .5, .5);
            Check(window.WindowStyle == WindowStyle.None && Math.Abs(window.ActualWidth - window.ActualHeight * 16 / 9) < 2,
                "小窗保持无边框和视频比例");
            int beforeSide = sink.Events.Count;
            NativeInputProbe.Key(small, 0x100, 17);
            NativeInputProbe.ExtraButton(small, 0x20b, sx, sy, 1);
            NativeInputProbe.ExtraButton(small, 0x20c, sx, sy, 1);
            NativeInputProbe.Key(small, 0x101, 17);
            string[] sequence = sink.Events.Skip(beforeSide)
                .Select(e => e.TryGetProperty("kind", out JsonElement kind) ? kind.GetString()! : "release")
                .Where(kind => kind != "MouseMove").ToArray();
            Check(sequence.SequenceEqual(["KeyDown", "MouseDown", "MouseUp", "KeyUp"]), "小窗 Ctrl 加侧键不能误释放");
            NativeInputProbe.Key(small, 0x100, 122);
            await Dispatcher.Yield(DispatcherPriority.ApplicationIdle);
            Check(window.WindowStyle == WindowStyle.SingleBorderWindow && Get(window, "previousWindow") == null,
                "F11 恢复工作台");
            string directory = Path.Combine(AppContext.BaseDirectory, "pointer-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(directory);
            File.WriteAllText(Path.Combine(directory, "input.json"), JsonSerializer.Serialize(sink.Events));
            File.WriteAllText(Path.Combine(directory, "layout.json"), JsonSerializer.Serialize(new
            {
                wheelStep = 15, verifySideChord = true, systemPointerRouting = true, pointerProbe = new { layouts }
            }));
            Console.WriteLine($"WPF input records {sink.Events.Count} in {directory}");
        }
        finally
        {
            // 视口只持有几何信息，断开时不能把它交给真实播放器的清理代码。
            Field(window, "playback").SetValue(window, null);
            Field(window, "enhancementProbeInput").SetValue(window, null);
            Invoke(window, "ReleaseInput");
            Field(window, "sessionReady").SetValue(window, false);
        }
    }
}
