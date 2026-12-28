extern alias Host;

using System.IO;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows;
using System.Windows.Media.Imaging;
using VirtualDesktopClient;
using Host::Aasc.Streamer.Plugin.RemoteGamepad;

internal static partial class FusionSmoke
{
    private static async Task TestBoundary()
    {
        long now = 100;
        bool allowed = true;
        List<JsonElement> sent = new();
        List<string> notices = new();
        int focused = 0;
        string Id() => sent.Last().GetProperty("id").GetString()!;
        static string RandomId() => Guid.NewGuid().ToString("N");
        TaskbarFusion test = new(request =>
        {
            sent.Add(JsonSerializer.SerializeToElement(request));
            return Task.CompletedTask;
        }, () => Task.FromResult(allowed), () => focused++, notices.Add, () => now);
        bool Receive(object reply) => TaskbarFusion.Route(test, JsonSerializer.SerializeToElement(reply));
        void Current(object[] windows) =>
            Receive(new { type = "window.current", id = Id(), windowRevision = RandomId(), windows });
        object Row() => new { id = RandomId(), title = "Window" };
        try
        {
            test.Start();
            string first = Id();
            for (int i = 0; i < 10; i++) { now += 300; test.Tick(); }
            Check(sent.Count == 1, "列表请求未返回时不重发");
            Check(!Receive(new { type = "operation.error", id = "other", error = "refused" }), "不拦截其他功能错误");
            now += 3000;
            test.Tick();
            Check(!test.Running && sent.Last().GetProperty("type").GetString() == "window.release", "六秒超时后释放");
            test.Start();
            Receive(new { type = "window.current", id = first, windowRevision = RandomId(), windows = new[] { Row() } });
            Check(test.Running && !test.HasList && test.Count == 0, "重新开启后忽略旧请求");
            Current([]);
            Check(test.HasList && test.Count == 0, "空目录与未收到清单区分处理");
            now += 1500;
            test.Tick();
            string target = RandomId();
            Current([new { id = target, title = "Window" }]);
            // 兼容层有时无法跨进程获取图标。仍需通过实际 HWND 取到像素，再用正式清单解析器逐字节核对。
            TaskbarEntry entry = Entries().Single();
            string pixels = WindowIcon.Read(Handle(entry)) ?? throw new InvalidOperationException("无法读取入口图标");
            now += 1500;
            test.Tick();
            Current([new { id = target, title = "Window", icon = pixels }]);
            byte[] output = new byte[24 * 24 * 4];
            ((BitmapSource)entry.Icon).CopyPixels(output, 24 * 4, 0);
            Check(Entries().Single() == entry && entry.Icon is not RenderTargetBitmap &&
                output.SequenceEqual(Convert.FromBase64String(pixels)), "图标像素由窗口读出并经清单无损还原");
            allowed = false;
            int initial = sent.Count;
            SystemCommands.RestoreWindow(Entries().Single());
            await Task.Delay(180);
            Check(initial == sent.Count && notices.Last().Contains("可控制"), "无输入权限时拒绝切换");
            allowed = true;
            SystemCommands.RestoreWindow(Entries().Single());
            await Until(() => test.Switching, "等待当前请求的切换确认");
            string switching = Id();
            Receive(new { type = "window.activated", id = first, maximized = true });
            Check(test.Switching && focused == 0, "错误请求不能获取焦点");
            now += 4001;
            test.Tick();
            Receive(new { type = "window.activated", id = switching, maximized = true });
            Check(!test.Running && Entries().Length == 0 && focused == 0, "切换超时后不抢焦点");
            foreach (object[] invalid in new object[][]
            {
                [new { id = "123", title = "Raw handle" }],
                [new { id = RandomId(), title = "bad\nname" }],
                [new { id = RandomId(), title = "bad\u202ename" }],
                [new { id = RandomId(), title = new string('a', 161) }],
                [new { id = RandomId(), title = "test", icon = "invalid" }],
                [new { id = RandomId(), title = "test", icon = new string('?', 3072) }],
                Enumerable.Repeat(Row(), 2).ToArray(),
                Enumerable.Range(0, 65).Select(_ => Row()).ToArray()
            })
            {
                test.Start();
                Current(invalid);
                Check(!test.Running && Entries().Length == 0, "拒绝异常窗口列表且不残留入口");
            }
            test.Start();
            Receive(new { type = "window.current", id = Id(), windowRevision = RandomId() });
            Check(!test.Running, "首次回执必须含完整窗口列表");
            test.Start();
            Receive(new { type = "operation.error", id = Id(), error = "access_denied" });
            Check(!test.Running && notices[^1].Contains("权限"), "拒绝权限后停止轮询");
            TaskbarFusion disconnected = new(_ => Task.FromException(new IOException()), () => Task.FromResult(true), () => { }, notices.Add);
            disconnected.Start();
            Check(!disconnected.Running, "发送异常释放入口");
        }
        finally { test.Stop(false); }
    }

    // 独立读取 Explorer 的属性存储，避免仅凭 ShowInTaskbar 判定取消分组。
    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    private struct Key
    {
        internal Guid Format;
        internal uint Number;
    }
    [StructLayout(LayoutKind.Explicit, Size = 24)]
    private struct Variant
    {
        [FieldOffset(0)] internal ushort Type;
        [FieldOffset(8)] internal nint Pointer;
        [FieldOffset(8)] internal short Boolean;
    }
    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellProperties
    {
        void GetCount(out uint count);
        void GetAt(uint index, out Key key);
        void GetValue(in Key key, out Variant value);
    }
    [DllImport("shell32.dll", ExactSpelling = true, PreserveSig = false)]
    private static extern void SHGetPropertyStoreForWindow(nint hwnd, in Guid iid,
        [MarshalAs(UnmanagedType.Interface)] out IShellProperties properties);
    [DllImport("ole32.dll")] private static extern int PropVariantClear(ref Variant value);

    private static bool ReadShellIdentity(nint hwnd, string id)
    {
        IShellProperties? properties = null;
        Variant app = default, noPin = default;
        try
        {
            SHGetPropertyStoreForWindow(hwnd, typeof(IShellProperties).GUID, out properties);
            Key key = new() { Format = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), Number = 5 };
            properties.GetValue(key, out app);
            key.Number = 9;
            properties.GetValue(key, out noPin);
            return app.Type == 31 && Marshal.PtrToStringUni(app.Pointer) == "Aasc.VirtualDesktop.Remote.W" + id &&
                noPin.Type == 11 && noPin.Boolean != 0;
        }
        catch (Exception) { return false; }
        finally
        {
            PropVariantClear(ref app);
            PropVariantClear(ref noPin);
            if (properties != null && Marshal.IsComObject(properties)) Marshal.ReleaseComObject(properties);
        }
    }
}
