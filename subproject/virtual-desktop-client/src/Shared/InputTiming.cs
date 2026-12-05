using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Threading;
using System.Threading.Tasks;

namespace VirtualDesktopClient.Shared
{
    // 以实际投递完成时刻计时，避免首次初始化造成已排队的状态被瞬间覆盖。
    internal sealed class InputTiming
    {
        private const int MoveSettleMilliseconds = 50;
        private const int MinimumPressMilliseconds = 120;
        private readonly Dictionary<int, long> pressed = new Dictionary<int, long>();
        private long? moved;

        private static async Task WaitSinceAsync(long timestamp, int milliseconds, CancellationToken token)
        {
            while (true)
            {
                double elapsed = (Stopwatch.GetTimestamp() - timestamp) * 1000d / Stopwatch.Frequency;
                int remaining = (int)Math.Ceiling(milliseconds - elapsed);
                if (remaining <= 0) return;
                await Task.Delay(remaining, token).ConfigureAwait(false);
            }
        }

        public async Task BeforeAsync(string? kind, int code, CancellationToken token)
        {
            if (kind == "MouseDown" && !pressed.ContainsKey(code) && moved.HasValue)
                await WaitSinceAsync(moved.Value, MoveSettleMilliseconds, token).ConfigureAwait(false);
            if (kind == "MouseUp" && pressed.TryGetValue(code, out long started))
                await WaitSinceAsync(started, MinimumPressMilliseconds, token).ConfigureAwait(false);
        }

        public void Delivered(string? kind, int code)
        {
            if (kind == "MouseMove") moved = Stopwatch.GetTimestamp();
            if (kind == "MouseDown" && !pressed.ContainsKey(code)) pressed.Add(code, Stopwatch.GetTimestamp());
            if (kind == "MouseUp") pressed.Remove(code);
            if (kind == "ReleaseAll") Reset();
        }

        public void Reset() { moved = null; pressed.Clear(); }
    }

    // 原协议管道可能积压：以工作进程的指针投递为准，而不是以写入管道的时间为准。
    internal sealed class PointerInputTiming
    {
        private readonly InputTiming timing = new InputTiming();
        private bool hasPosition, left, right, middle;
        private float x, y;

        public async Task SendAsync(float nextX, float nextY, bool nextLeft, bool nextRight, bool nextMiddle, Action deliver, CancellationToken token)
        {
            bool[] previous = { left, right, middle };
            bool[] next = { nextLeft, nextRight, nextMiddle };
            for (int i = 0; i < next.Length; i++)
                if (previous[i] != next[i]) await timing.BeforeAsync(next[i] ? "MouseDown" : "MouseUp", i + 1, token).ConfigureAwait(false);
            deliver();
            if (!hasPosition || x != nextX || y != nextY) timing.Delivered("MouseMove", 0);
            for (int i = 0; i < next.Length; i++)
                if (previous[i] != next[i]) timing.Delivered(next[i] ? "MouseDown" : "MouseUp", i + 1);
            hasPosition = true; x = nextX; y = nextY; left = nextLeft; right = nextRight; middle = nextMiddle;
        }

        public void Reset() { timing.Reset(); hasPosition = left = right = middle = false; }
    }
}
