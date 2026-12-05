using System.Runtime.InteropServices;
using Aasc.Streamer.Plugin.Host;

internal static class NativeInputMergeChecks
{
    [StructLayout(LayoutKind.Sequential, Size = 104)]
    private struct InputFrame { public byte First; }

    internal static async Task Run(Action<bool, string> check)
    {
        var layout = new NativeInputLayout { Size = 104, Keyboard = 0, Keys = Enumerable.Range(0, 8).Select(i => i * 3).ToArray(), Mouse = 32, MouseX = 40, MouseY = 44, ControllerMode = 50, Gamepad = 56, TriggerLeft = 58, TriggerRight = 59, Axes = new[] { 60, 62, 64, 66 }, GamepadActive = 68 };
        byte[] native = new byte[104], overlay = new byte[104];
        native[0] = 10; native[2] = 1; native[3] = 11; native[5] = 1;
        overlay[0] = 10; overlay[2] = 1; overlay[3] = 12; overlay[5] = 1;
        native[33] = 1; overlay[34] = 1; native[40] = 20; overlay[40] = 40;
        native[56] = 1; overlay[56] = 2; native[58] = 20; overlay[58] = 30;
        BitConverter.GetBytes((short)-100).CopyTo(native, 60); BitConverter.GetBytes((short)200).CopyTo(overlay, 60);
        check(NativeInputMerge.Merge(native, overlay, layout, false) && native[0] == 10 && native[3] == 11 && native[6] == 12 && native[8] == 1, "原协议与插件键盘状态去重合并");
        overlay[2] = 3;
        check(NativeInputMerge.Merge(native, overlay, layout, false) && native[2] == 3, "原协议已有按键槽位时应透传长按 Pressed(2) 标志");
        overlay[2] = 1;
        check(native[33] == 1 && native[34] == 1 && native[40] == 20 && native[56] == 3 && native[58] == 30 && BitConverter.ToInt16(native, 60) == 200, "鼠标按钮和手柄合并且保留原指针");
        check(NativeInputMerge.Merge(native, overlay, layout, true) && native[40] == 40, "插件操作时使用插件指针坐标");
        byte[] full = new byte[104];
        for (int i = 0; i < 8; i++) { full[i * 3] = (byte)(20 + i); full[i * 3 + 2] = 1; }
        byte[] before = (byte[])full.Clone();
        check(!NativeInputMerge.Merge(full, overlay, layout, true) && full.SequenceEqual(before), "按键槽不足时拒绝并保持原始状态");
        var merge = new NativeInputMerge(layout);
        object original = new InputFrame { First = 7 }, copy = new InputFrame { First = 7 };
        byte[] desired = new byte[104]; desired[0] = 9; desired[2] = 1;
        Task published = Task.Run(() => merge.Publish(desired, false));
        for (int i = 0; i < 100 && !published.IsCompleted; i++) { merge.Apply(copy); await Task.Delay(5); }
        await published;
        var pinned = GCHandle.Alloc(copy, GCHandleType.Pinned);
        try { check(Marshal.ReadByte(pinned.AddrOfPinnedObject(), 0) == 9 && ((InputFrame)original).First == 7, "仅合并副本并确认输入帧"); }
        finally { pinned.Free(); }
        merge.Clear();
        object untouched = new InputFrame { First = 5 };
        check(ReferenceEquals(merge.Apply(untouched), untouched) && ((InputFrame)untouched).First == 5, "清理后原协议输入直接通过");
        bool timedOut = false;
        try { merge.Publish(desired, false); } catch (TimeoutException) { timedOut = true; }
        check(timedOut && ((InputFrame)merge.Apply(new InputFrame { First = 3 })).First == 3, "缺失原协议帧时超时且不会延迟注入");
    }
}
