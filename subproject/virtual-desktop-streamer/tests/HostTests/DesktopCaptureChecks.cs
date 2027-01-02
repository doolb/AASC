using System.Runtime.InteropServices;
using Aasc.Streamer.Plugin.RemoteGamepad;

internal static class DesktopCaptureChecks
{
    public static async Task Run(Action<bool, string> check)
    {
        DesktopPixels first = new(new byte[] { 1, 2, 3, 255 }, 1, 1);
        DesktopPixels second = new(new byte[] { 4, 5, 6, 255, 7, 8, 9, 255 }, 2, 1);
        using (MemoryStream wire = new())
        {
            SecureCaptureWire.WriteRequest(wire, "dxgi", 85); wire.Position = 0;
            var request = SecureCaptureWire.ReadRequest(wire);
            check(request.mode == "dxgi" && request.quality == 85, "安全截图协议保留方式和画质");
        }
        using (MemoryStream wire = new())
        {
            SecureCaptureWire.WriteFrame(wire, new CapturedFrame(new byte[] { 1, 2, 3 }, 1, 1, "gdi")); wire.Position = 0;
            CapturedFrame frame = SecureCaptureWire.ReadFrame(wire);
            check(frame.Capture == "gdi" && frame.Width == 1 && frame.Data.SequenceEqual(new byte[] { 1, 2, 3 }), "安全截图协议保留画面与方式");
        }
        using (MemoryStream wire = new(new byte[] { 1, 3, 80 }))
        {
            bool denied = false; try { SecureCaptureWire.ReadRequest(wire); } catch (InvalidDataException) { denied = true; }
            check(denied, "安全截图拒绝非法请求");
        }
        using (MemoryStream wire = new())
        {
            using (BinaryWriter writer = new(wire, System.Text.Encoding.UTF8, true))
            { writer.Write((byte)0); writer.Write(1); writer.Write(1); writer.Write((byte)1); writer.Write(64 * 1024 * 1024 + 1); }
            wire.Position = 0;
            bool denied = false; try { SecureCaptureWire.ReadFrame(wire); } catch (InvalidDataException) { denied = true; }
            check(denied, "安全截图拒绝超限响应，且不分配超限缓冲区");
        }
        using (MemoryStream wire = new(new byte[] { 1, 4, 0, 0, 0, 65 }))
        {
            bool denied = false; try { SecureCaptureWire.ReadFrame(wire); } catch (EndOfStreamException) { denied = true; }
            check(denied, "安全截图拒绝截断的错误响应");
        }
        int creates = 0;
        string topology = "screen-a/1x1/0";
        Source source = new();
        using (DesktopFrameCache cache = new(() => topology, () => { creates++; return source; }))
        {
            bool coldTimeout = false;
            try { cache.Read(); } catch (TimeoutException) { coldTimeout = true; }
            check(coldTimeout && creates == 1 && source.Disposals == 0, "DXGI 冷启动超时保留会话且不伪造帧");
            source.Next = _ => first;
            check(ReferenceEquals(cache.Read(), first), "DXGI 首个桌面更新建立有效像素缓存");
            source.Next = _ => null;
            for (int i = 0; i < 10; i++) check(ReferenceEquals(cache.Read(), first), "DXGI 静态截图复用最近有效帧 " + i);
            check(creates == 1 && source.Timeouts.Skip(2).All(t => t == 0), "DXGI 静态截图零等待且复用原会话");
            source.Next = _ => second;
            check(ReferenceEquals(cache.Read(), second), "DXGI 新资源替换缓存像素与尺寸");
            cache.Dispose(); cache.Dispose();
            bool stopped = false;
            try { cache.Read(); } catch (ObjectDisposedException) { stopped = true; }
            check(stopped && source.Disposals == 1 && creates == 1, "DXGI 停用幂等并禁止迟到请求重建");
        }

        Source pointer = new() { PointerOnly = true };
        using (DesktopFrameCache cache = new(() => "stable", () => pointer))
        {
            bool missing = false;
            try { cache.Read(); } catch (TimeoutException) { missing = true; }
            check(missing && pointer.Timeouts.Count == 8 && pointer.Disposals == 0, "DXGI 冷启动仅鼠标事件不缓存未初始化纹理，处理有界且保留会话");
            pointer.Next = _ => first;
            cache.Read();
            pointer.Next = _ => null;
            check(ReferenceEquals(cache.Read(), first), "DXGI 仅鼠标事件沿用已建立的桌面缓存");
            pointer.Next = _ => new DesktopPixels(new byte[4], 1, 1);
            check(cache.Read().Pixels.All(b => b == 0), "DXGI 合法全黑桌面更新正常替换缓存");
        }

        // 分别验证主屏、分辨率和方向变化，不能把老模式缓存带到新会话。
        foreach (string changed in new[] { "screen-b/1x1/0", "screen-a/2x1/0", "screen-a/1x1/180" })
        {
            topology = "screen-a/1x1/0";
            Source old = new() { Next = _ => first }, fresh = new();
            int count = 0;
            using DesktopFrameCache cache = new(() => topology, () => ++count == 1 ? old : fresh);
            cache.Read(); topology = changed;
            bool missing = false;
            try { cache.Read(); } catch (TimeoutException) { missing = true; }
            check(missing && old.Disposals == 1 && count == 2, "DXGI 显示变化清空旧缓存：" + changed);
            fresh.Next = _ => second;
            check(ReferenceEquals(cache.Read(), second), "DXGI 显示变化后可接收新模式首帧：" + changed);
        }

        string desktop = "Default";
        Source ordinary = new() { Next = _ => first }, secure = new();
        int desktopCreates = 0;
        using (DesktopFrameCache cache = new(() => "screen-a/1x1/0/" + desktop, () => ++desktopCreates == 1 ? ordinary : secure))
        {
            cache.Read(); desktop = "Winlogon";
            bool missing = false;
            try { cache.Read(); } catch (TimeoutException) { missing = true; }
            check(missing && ordinary.Disposals == 1 && desktopCreates == 2, "切换安全桌面后不能返回普通桌面的 DXGI 缓存");
        }

        foreach (int hr in new[] { unchecked((int)0x887A0026), unchecked((int)0x887A0005) })
        {
            Source old = new() { Next = _ => first }, fresh = new();
            int count = 0;
            using DesktopFrameCache cache = new(() => "stable", () => ++count == 1 ? old : fresh);
            cache.Read(); old.Next = _ => throw new COMException("设备或会话失效", hr);
            bool missing = false;
            try { cache.Read(); } catch (TimeoutException) { missing = true; }
            check(missing && old.Disposals == 1 && count == 2, "DXGI 失效重建不返回旧缓存：" + hr);
        }

        int failedCreates = 0;
        Source broken = new() { Next = _ => throw new COMException("持续失效") };
        using (DesktopFrameCache cache = new(() => "stable", () => { failedCreates++; return broken; }))
        {
            bool failed = false;
            try { cache.Read(); } catch (COMException) { failed = true; }
            check(failed && failedCreates == 2 && broken.Disposals == 2, "DXGI 持续失效仅重建一次且释放两次失败会话");
        }

        topology = "before";
        Source changing = new() { Next = _ => { topology = "after"; return first; } }, stable = new() { Next = _ => second };
        int generation = 0;
        using (DesktopFrameCache cache = new(() => topology, () => ++generation == 1 ? changing : stable))
            check(ReferenceEquals(cache.Read(), second) && changing.Disposals == 1, "DXGI 采集中切换模式时丢弃旧代次图像");

        bool queryFails = false;
        Source queried = new() { Next = _ => first };
        using (DesktopFrameCache cache = new(() => queryFails ? throw new InvalidOperationException("无法查询显示") : "stable", () => queried))
        {
            cache.Read(); queryFails = true;
            bool failed = false;
            try { cache.Read(); } catch (InvalidOperationException) { failed = true; }
            check(failed && queried.Disposals == 1, "DXGI 显示查询失败也释放旧会话和缓存");
        }

        using ManualResetEventSlim entered = new(), release = new();
        Source blocking = new() { Next = _ => { entered.Set(); if (!release.Wait(3000)) throw new TimeoutException(); return first; } };
        using (DesktopFrameCache cache = new(() => "stable", () => blocking))
        {
            Task<DesktopPixels> read = Task.Run(cache.Read);
            check(entered.Wait(3000), "DXGI 并发测试已进入采集");
            Task dispose = Task.Run(cache.Dispose);
            await Task.Delay(30);
            bool waits = !dispose.IsCompleted && blocking.Disposals == 0;
            release.Set();
            await Task.WhenAll(read, dispose).WaitAsync(TimeSpan.FromSeconds(3));
            check(waits && blocking.Disposals == 1, "DXGI 停用等待在途采集结束后才释放会话");
        }

        // 验证非主屏归一化坐标映射至 Windows 虚拟桌面坐标（含右侧副屏与负坐标左侧副屏）。
        bool mappedRight = DirectScreenCapture.MapRectToVirtualDesktop(1920, 0, 1920, 1080, 0, 0, 3840, 1080, 0.5f, 0.5f, out float rx, out float ry);
        check(mappedRight && Math.Abs(rx - 0.75f) < 0.002f && Math.Abs(ry - 0.5f) < 0.002f, "右侧副屏中心映射到虚拟桌面 0.75, 0.5");
        bool mappedLeft = DirectScreenCapture.MapRectToVirtualDesktop(-1920, 0, 1920, 1080, -1920, 0, 3840, 1080, 0.0f, 1.0f, out float lx, out float ly);
        check(mappedLeft && Math.Abs(lx - 0.0f) < 0.001f && Math.Abs(ly - 1.0f) < 0.001f, "负坐标左侧副屏左下角映射到虚拟桌面 0, 1");
        bool mappedBad = DirectScreenCapture.MapRectToVirtualDesktop(0, 0, 0, 1080, 0, 0, 1920, 1080, 0.5f, 0.5f, out _, out _);
        check(!mappedBad, "无效显示器宽度拒绝虚拟桌面坐标映射");
    }

    private sealed class Source : IDesktopFrameSource
    {
        public Func<uint, DesktopPixels?> Next = _ => null;
        public readonly List<uint> Timeouts = new();
        public int Disposals;
        public bool PointerOnly;
        public DesktopFrameUpdate Acquire(uint timeoutMilliseconds)
        {
            Timeouts.Add(timeoutMilliseconds);
            DesktopPixels? pixels = Next(timeoutMilliseconds);
            return new DesktopFrameUpdate(pixels, pixels == null && !PointerOnly);
        }
        public void Dispose() { Disposals++; }
    }
}
