using System.Buffers.Binary;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace VirtualDesktop.Server.Platform;

/// <summary>Linux 64 位 ff_effect 的纯状态机，控制端沿用左侧强马达、右侧弱马达的归一化反馈。</summary>
internal sealed class LinuxRumble
{
    internal const int Capacity = 16;
    private readonly Effect?[] slots = new Effect?[Capacity];
    private int gain = 65535;

    private sealed record Effect(int Strong, int Weak, int Delay, int Length)
    {
        internal long Started;
        internal int Repeats;
        internal bool Playing(long now)
        {
            if (Repeats <= 0 || now < Started + Delay) return false;
            if (Length == 0) return true;
            long elapsed = now - Started;
            int period = Length + Delay;
            return elapsed < (long)Repeats * period && elapsed % period >= Delay;
        }
    }

    internal bool Upload(ReadOnlySpan<byte> data)
    {
        // ff_effect 的联合体按 8 字节对齐，回放字段从第 10 字节开始。
        if (data.Length != 48 || BinaryPrimitives.ReadUInt16LittleEndian(data) != 0x50) return false;
        int index = BinaryPrimitives.ReadInt16LittleEndian(data[2..]);
        if (index is < 0 or >= Capacity) return false;
        Effect? previous = slots[index];
        slots[index] = new(BinaryPrimitives.ReadUInt16LittleEndian(data[16..]), BinaryPrimitives.ReadUInt16LittleEndian(data[18..]),
            BinaryPrimitives.ReadUInt16LittleEndian(data[12..]), BinaryPrimitives.ReadUInt16LittleEndian(data[10..]))
        {
            Started = previous?.Started ?? 0, Repeats = previous?.Repeats ?? 0
        };
        return true;
    }

    internal bool Erase(int index)
    {
        if (index is < 0 or >= Capacity) return false;
        slots[index] = null;
        return true;
    }

    internal void Play(int index, int value, long now)
    {
        if (index == 0x60) { gain = Math.Clamp(value, 0, 65535); return; }
        if (index is < 0 or >= Capacity || slots[index] is not { } effect) return;
        effect.Started = now;
        effect.Repeats = Math.Max(0, value);
    }

    internal int Feedback(long now)
    {
        int left = 0, right = 0;
        foreach (Effect? effect in slots)
        {
            if (effect?.Playing(now) != true) continue;
            left = Math.Max(left, effect.Strong);
            right = Math.Max(right, effect.Weak);
        }
        const long divisor = 65535L * 257;
        int Scale(int strength) => (int)(((long)strength * gain + divisor / 2) / divisor);
        return Scale(left) | (Scale(right) << 8);
    }
}

/// <summary>上传和擦除是内核的同步回调。独立消费 uinput 的输出队列，网络拥堵不能堵住本机游戏线程。</summary>
internal sealed class LinuxRumblePump : IDisposable
{
    [DllImport("libc", SetLastError = true)]
    private static extern nint read(SafeFileHandle file, [Out] byte[] buffer, nuint length);
    [DllImport("libc", SetLastError = true)]
    private static extern int ioctl(SafeFileHandle file, nuint request, [In, Out] byte[] buffer);

    private readonly SafeFileHandle device;
    private readonly LinuxRumble effects = new();
    private readonly CancellationTokenSource stop = new();
    private readonly Task running;
    private int motors;
    internal int Feedback => Volatile.Read(ref motors);

    internal LinuxRumblePump(SafeFileHandle device)
    {
        this.device = device;
        running = Task.Run(ReadAsync);
    }

    private void Handle(ReadOnlySpan<byte> input)
    {
        ushort type = BinaryPrimitives.ReadUInt16LittleEndian(input[16..]);
        ushort code = BinaryPrimitives.ReadUInt16LittleEndian(input[18..]);
        int value = BinaryPrimitives.ReadInt32LittleEndian(input[20..]);
        if (type == 21) { effects.Play(code, value, Environment.TickCount64); return; }
        if (type != 0x101 || code is not (1 or 2)) return;
        bool upload = code == 1;
        byte[] command = new byte[upload ? 104 : 12];
        BinaryPrimitives.WriteInt32LittleEndian(command, value);
        if (ioctl(device, upload ? 0xc06855c8u : 0xc00c55cau, command) != 0) return;
        bool ok = false;
        try
        {
            ok = upload ? effects.Upload(command.AsSpan(8, 48)) :
                effects.Erase(BinaryPrimitives.ReadInt32LittleEndian(command.AsSpan(8)));
        }
        finally
        {
            BinaryPrimitives.WriteInt32LittleEndian(command.AsSpan(4), ok ? 0 : -22);
            ioctl(device, upload ? 0x406855c9u : 0x400455cbu, command);
        }
    }

    private async Task ReadAsync()
    {
        byte[] input = new byte[24 * 16];
        try
        {
            while (!stop.IsCancellationRequested)
            {
                int count = (int)read(device, input, (nuint)input.Length);
                if (count < 0 && Marshal.GetLastPInvokeError() is not (4 or 11)) break;
                if (count == 0 || count > 0 && count % 24 != 0) break;
                for (int offset = 0; offset < count; offset += 24) Handle(input.AsSpan(offset, 24));
                Volatile.Write(ref motors, effects.Feedback(Environment.TickCount64));
                if (count < input.Length) await Task.Delay(10, stop.Token).ConfigureAwait(false);
            }
        }
        catch (OperationCanceledException) when (stop.IsCancellationRequested) { }
        finally { Volatile.Write(ref motors, 0); }
    }

    public void Dispose()
    {
        stop.Cancel();
        try { running.GetAwaiter().GetResult(); }
        catch (Exception) { /* 回收设备时内核可能已关闭输出队列。 */ }
        finally { stop.Dispose(); }
    }
}
