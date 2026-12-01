using System;
using System.Diagnostics;
using System.Runtime.InteropServices;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    /// <summary>已按显示方向整理的完整 BGRA 帧；发布后不再修改像素，编码可安全持有旧引用。</summary>
    internal sealed class DesktopPixels
    {
        public DesktopPixels(byte[] pixels, int width, int height)
        {
            Pixels = pixels;
            Width = width;
            Height = height;
        }
        public byte[] Pixels { get; }
        public int Width { get; }
        public int Height { get; }
    }

    /// <summary>区分等待超时、仅指针事件与实际桌面更新，避免把成功事件误当成有效桌面像素。</summary>
    internal sealed class DesktopFrameUpdate
    {
        public DesktopFrameUpdate(DesktopPixels? pixels, bool timedOut = false) { Pixels = pixels; TimedOut = timedOut; }
        public DesktopPixels? Pixels { get; }
        public bool TimedOut { get; }
    }

    internal interface IDesktopFrameSource : IDisposable
    {
        DesktopFrameUpdate Acquire(uint timeoutMilliseconds);
    }

    /// <summary>独立于原生 API 的持久会话状态机，负责缓存归属、失败清理和并发停用。</summary>
    internal sealed class DesktopFrameCache : IDisposable
    {
        private readonly object gate = new object();
        private readonly Func<string> readTopology;
        private readonly Func<IDesktopFrameSource> createSource;
        private IDesktopFrameSource? source;
        private DesktopPixels? latest;
        private string? topology;
        private bool disposed;

        public DesktopFrameCache(Func<string> readTopology, Func<IDesktopFrameSource> createSource)
        {
            this.readTopology = readTopology;
            this.createSource = createSource;
        }

        public DesktopPixels Read()
        {
            lock (gate)
            {
                if (disposed) throw new ObjectDisposedException(nameof(DesktopFrameCache));
                for (int attempt = 0; attempt < 2; attempt++)
                {
                    try
                    {
                        string current = readTopology();
                        if (topology != current) Reset();
                        if (source == null)
                        {
                            source = createSource();
                            topology = current;
                        }
                        DesktopPixels? next = ReadUpdate();
                        // 采集期间也可能切屏，不能发布属于上一代显示模式的图像。
                        if (readTopology() != current)
                        {
                            Reset();
                            continue;
                        }
                        if (next != null) latest = next;
                    }
                    catch (COMException) when (attempt == 0)
                    {
                        Reset();
                        continue;
                    }
                    catch
                    {
                        Reset();
                        throw;
                    }
                    // 冷启动超时保留会话，下一次请求仍可接收其首帧。
                    return latest ?? throw new TimeoutException("DXGI 尚未获取到有效桌面帧");
                }
                throw new InvalidOperationException("显示模式持续变化，DXGI 会话等待稳定后重试");
            }
        }

        private DesktopPixels? ReadUpdate()
        {
            Stopwatch wait = Stopwatch.StartNew();
            for (int events = 0; events < 8; events++)
            {
                uint remaining = latest == null ? (uint)Math.Max(0, 150 - wait.ElapsedMilliseconds) : 0;
                DesktopFrameUpdate update = source!.Acquire(remaining);
                if (update.Pixels != null) return update.Pixels;
                if (update.TimedOut) break;
                // 仅鼠标更新也已被正常处理和归还；继续查找桌面更新，不覆盖已有像素。
                if (latest == null && wait.ElapsedMilliseconds >= 150) break;
            }
            return null;
        }

        private void Reset()
        {
            IDesktopFrameSource? previous = source;
            source = null;
            latest = null;
            topology = null;
            previous?.Dispose();
        }

        public void Dispose()
        {
            lock (gate)
            {
                disposed = true;
                Reset();
            }
        }
    }
}
