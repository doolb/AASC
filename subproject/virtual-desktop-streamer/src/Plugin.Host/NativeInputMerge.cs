using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

namespace Aasc.Streamer.Plugin.Host
{
    /// <summary>原厂状态布局；由已审计程序集的字段元数据计算，不能使用固定偏移猜测。</summary>
    internal sealed class NativeInputLayout
    {
        internal int Size, Keyboard, Mouse, MouseX, MouseY, Gamepad, TriggerLeft, TriggerRight, GamepadActive, ControllerMode;
        internal int[] Keys = Array.Empty<int>();
        internal int[] Axes = Array.Empty<int>();
    }

    /// <summary>插件和原协议持有独立状态；仅原厂输入线程对输入帧副本执行合并。</summary>
    internal sealed class NativeInputMerge
    {
        private readonly object gate = new object();
        private readonly NativeInputLayout layout;
        private byte[] desired;
        private long generation, applied;
        private string? failure;
        private long mouseDeadline;
        private bool enabled;
        internal NativeInputMerge(NativeInputLayout layout)
        {
            this.layout = layout;
            desired = new byte[layout.Size];
        }

        internal void Publish(byte[] state, bool pointerChanged)
        {
            lock (gate)
            {
                if (state.Length != layout.Size) throw new ArgumentException("插件输入状态大小无效");
                desired = (byte[])state.Clone(); enabled = true;
                if (pointerChanged) mouseDeadline = Stopwatch.GetTimestamp() + Stopwatch.Frequency / 2;
                long expected = ++generation;
                Stopwatch wait = Stopwatch.StartNew();
                while (applied < expected && generation == expected && wait.ElapsedMilliseconds < 1500)
                    Monitor.Wait(gate, Math.Max(1, 1500 - (int)wait.ElapsedMilliseconds));
                if (generation != expected) throw new InvalidOperationException("插件输入已取消");
                if (applied < expected)
                {
                    // 未确认的输入不能在稍后的帧中突然生效。
                    Array.Clear(desired, 0, desired.Length); enabled = false; generation++;
                    throw new TimeoutException("原协议输入帧未及时到达，插件输入未确认");
                }
                if (failure != null)
                {
                    string message = failure;
                    Array.Clear(desired, 0, desired.Length); enabled = false; generation++;
                    throw new InvalidOperationException(message);
                }
            }
        }

        internal void Clear()
        {
            lock (gate) { Array.Clear(desired, 0, desired.Length); enabled = false; mouseDeadline = 0; generation++; Monitor.PulseAll(gate); }
        }

        internal object Apply(object boxed)
        {
            lock (gate)
            {
                if (!enabled) return boxed;
                // 装箱对象是输入帧副本，仅在复制期间固定；原厂帧和托管引用均不受影响。
                GCHandle handle = GCHandle.Alloc(boxed, GCHandleType.Pinned);
                try
                {
                    IntPtr address = handle.AddrOfPinnedObject();
                    byte[] frame = new byte[layout.Size];
                    Marshal.Copy(address, frame, 0, frame.Length);
                    bool pointer = desired[layout.ControllerMode] != 0 && (Stopwatch.GetTimestamp() <= mouseDeadline || HasMouseButtons(desired, layout));
                    failure = Merge(frame, desired, layout, pointer) ? null : "原协议和插件合计超过八个按键";
                    if (failure == null) Marshal.Copy(frame, 0, address, frame.Length);
                    applied = generation;
                    Monitor.PulseAll(gate);
                    return boxed;
                }
                finally { handle.Free(); }
            }
        }

        internal static bool Merge(byte[] frame, byte[] overlay, NativeInputLayout layout, bool pointer)
        {
            if (frame.Length != layout.Size || overlay.Length != layout.Size) throw new ArgumentException("输入帧大小无效");
            // 先验证全部按键能放入空槽，失败时不能发布部分合并状态。
            int free = 0, missing = 0;
            foreach (int slot in layout.Keys) if (frame[layout.Keyboard + slot + 2] == 0) free++;
            foreach (int slot in layout.Keys)
            {
                int from = layout.Keyboard + slot;
                if (overlay[from + 2] == 0) continue;
                bool exists = false;
                foreach (int other in layout.Keys)
                {
                    int current = layout.Keyboard + other;
                    if (frame[current + 2] != 0 && frame[current] == overlay[from] && frame[current + 1] == overlay[from + 1]) { exists = true; break; }
                }
                if (!exists) missing++;
            }
            if (missing > free) return false;
            foreach (int slot in layout.Keys)
            {
                int from = layout.Keyboard + slot;
                if (overlay[from + 2] == 0) continue;
                int empty = -1; bool exists = false;
                foreach (int other in layout.Keys)
                {
                    int current = layout.Keyboard + other;
                    if (frame[current + 2] == 0) { if (empty < 0) empty = current; continue; }
                    if (frame[current] == overlay[from] && frame[current + 1] == overlay[from + 1])
                    {
                        // 透传长按重复 Pressed(2) 标志位，不覆盖原有 Down(1) 状态。
                        frame[current + 2] |= (byte)(overlay[from + 2] & 2);
                        exists = true;
                        break;
                    }
                }
                if (!exists) Buffer.BlockCopy(overlay, from, frame, empty, 3);
            }
            for (int button = 1; button <= 5; button++) frame[layout.Mouse + button] |= overlay[layout.Mouse + button];
            if (HasMouseButtons(overlay, layout)) frame[layout.Mouse] = 1;
            if (pointer)
            {
                frame[layout.Mouse] = 1;
                frame[layout.ControllerMode] = overlay[layout.ControllerMode];
                Buffer.BlockCopy(overlay, layout.MouseX, frame, layout.MouseX, 4);
                Buffer.BlockCopy(overlay, layout.MouseY, frame, layout.MouseY, 4);
            }
            frame[layout.Gamepad] |= overlay[layout.Gamepad]; frame[layout.Gamepad + 1] |= overlay[layout.Gamepad + 1];
            frame[layout.TriggerLeft] = Math.Max(frame[layout.TriggerLeft], overlay[layout.TriggerLeft]);
            frame[layout.TriggerRight] = Math.Max(frame[layout.TriggerRight], overlay[layout.TriggerRight]);
            foreach (int axis in layout.Axes)
            {
                short source = BitConverter.ToInt16(frame, axis), added = BitConverter.ToInt16(overlay, axis);
                if (Math.Abs((int)added) > Math.Abs((int)source)) Buffer.BlockCopy(overlay, axis, frame, axis, 2);
            }
            frame[layout.GamepadActive] |= overlay[layout.GamepadActive];
            return true;
        }

        private static bool HasMouseButtons(byte[] state, NativeInputLayout layout)
        { for (int i = 1; i <= 5; i++) if (state[layout.Mouse + i] != 0) return true; return false; }
    }
}
