using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net.WebSockets;
using System.Threading;
using System.Threading.Tasks;
using VirtualDesktopClient.Shared;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    /// <summary>流标识、序号均相同的确认才会推进基线。旧会话的确认不能解除新会话的背压。</summary>
    internal sealed class OfficeStream
    {
        private readonly Guid id;
        private readonly OfficeProfile profile;
        private readonly object gate = new object();
        private int sequence;
        private TaskCompletionSource<bool>? pending;

        private readonly bool extended;
        private readonly OfficeWire.OfficeMode mode;
        private readonly Func<IOfficeCapture> openCapture;
        private readonly Func<OfficeCropRect?>? readCrop;

        internal OfficeStream(Guid id, OfficeProfile profile, bool extended, Func<IOfficeCapture> openCapture, bool yuv = false)
            : this(id, profile, extended, openCapture, yuv ? OfficeWire.OfficeMode.Yuv : OfficeWire.OfficeMode.Legacy, null) { }

        internal OfficeStream(Guid id, OfficeProfile profile, bool extended, Func<IOfficeCapture> openCapture,
            OfficeWire.OfficeMode mode, Func<OfficeCropRect?>? readCrop = null)
        {
            this.id = id;
            this.profile = profile;
            this.extended = extended || mode != OfficeWire.OfficeMode.Legacy;
            this.mode = mode;
            this.openCapture = openCapture;
            this.readCrop = readCrop;
        }

        internal void Receive(RemoteRequest request)
        {
            if (request.Id != id.ToString("N") || !int.TryParse(request.Data, NumberStyles.None,
                CultureInfo.InvariantCulture, out int ack)) return;
            lock (gate)
            {
                if (ack == sequence) pending?.TrySetResult(request.Type == "office.ack");
            }
        }

        internal async Task RunAsync(Func<bool> authorised, Func<byte[], Task> send, Func<RemoteReply,Task> reply,
            CancellationToken stop)
        {
            bool acquired = false;
            string code = "office_unavailable";
            try
            {
                acquired = MediaLease.Gate.Wait(0);
                if (!acquired) { code = "media_pending"; throw new InvalidOperationException(); }
                using IOfficeCapture capture = openCapture();
                OfficeEncoder encoder = new OfficeEncoder(profile, capture.Preview, extended, mode);
                var pacing = new OfficePacing(profile);
                var time = Stopwatch.StartNew();
                bool ready = false;
                int changing = 0;
                while (!stop.IsCancellationRequested)
                {
                    if (!authorised()) throw new UnauthorizedAccessException();
                    long start = time.ElapsedMilliseconds;
                    DesktopPixels frame;
                    bool changed;
                    try { frame = capture.ReadOffice(out changed); }
                    catch (OfficeDisplayChangedException) when (++changing <= 10)
                    {
                        // 采集过程中热插拔时整轮作废，不混用新旧坐标，等待显示拓扑稳定后重建。
                        encoder.Reset();
                        await Task.Delay(100, stop).ConfigureAwait(false);
                        continue;
                    }
                    changing = 0;
                    if (changed) encoder.Reset();
                    if (!ready)
                    {
                        await reply(new RemoteReply { Type = "office.ready", Id = id.ToString("N"), Data = profile.Name }).ConfigureAwait(false);
                        ready = true;
                    }
                    int next = checked(sequence + 1);
                    long sent = 0;
                    bool reset = encoder.NeedsReset(frame);
                    OfficeCropRect? crop = readCrop?.Invoke();
                    if (crop.HasValue) crop = crop.Value.Expand(16, frame.Width, frame.Height);
                    OfficeCropRect? dirtyBounds = capture is IOfficeDirtyHint dirtyHint ? dirtyHint.LastDirtyBounds : null;
                    TaskCompletionSource<bool>? waiter = null;
                    foreach (byte[] packet in OfficeWire.Pack(id, next, frame.Width, frame.Height, reset, encoder.Encode(frame, start, stop, pacing.Pressure, crop, dirtyBounds)))
                    {
                        stop.ThrowIfCancellationRequested();
                        capture.RequireDesktop();
                        if (!authorised()) throw new UnauthorizedAccessException();
                        if (waiter == null)
                        {
                            waiter = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
                            lock (gate) { pending = waiter; sequence = next; }
                        }
                        await send(packet).ConfigureAwait(false);
                        sent += packet.Length + 1;
                    }
                    if (waiter != null)
                    {
                        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop);
                        timeout.CancelAfter(15000);
                        using var cancel = timeout.Token.Register(() => waiter.TrySetCanceled());
                        if (!await waiter.Task.ConfigureAwait(false)) encoder.Reset();
                        lock (gate) pending = null;
                    }
                    // 只在图像变动时递增序号。慢接收端不会积攒整屏副本或旧输入事件。
                    int elapsed = (int)Math.Min(60000, time.ElapsedMilliseconds - start);
                    int remaining = extended ? pacing.Delay(sent, elapsed, reset) : profile.Interval - elapsed;
                    if (sent == 0 && !reset && !encoder.HasPendingRepair && capture is IOfficeWaitable waitable)
                    {
                        // 静止且无待补清区域时优先走平台事件阻塞等待（如 Linux poll(xcb_fd)），消除 40Hz 空轮询并实现 <1ms 瞬时唤醒。
                        await waitable.WaitForEventAsync(250, stop).ConfigureAwait(false);
                        continue;
                    }
                    // 静止空闲帧（0 字节变动）收紧空转采样间隔上限至 25ms，降低敲字/滚动的首帧响应延迟。
                    if (sent == 0 && !reset && remaining > 25) remaining = 25;
                    if (remaining > 0) await Task.Delay(remaining, stop).ConfigureAwait(false);
                }
            }
            catch (Exception) when (stop.IsCancellationRequested) { }
            catch (Exception error)
            {
                string reason = error switch {
                    UnauthorizedAccessException _ => "office_desktop",
                    OperationCanceledException _ => "office_timeout",
                    InvalidDataException _ => "office_size",
                    _ => code
                };
                try { await reply(new RemoteReply { Type = "office.failed", Id = id.ToString("N"), Error = reason }).ConfigureAwait(false); }
                catch (Exception) { /* 对端可能先行断开，仍由 finally 归还租约。 */ }
            }
            finally
            {
                lock (gate) pending = null;
                if (acquired) MediaLease.Gate.Release();
            }
        }
    }
}
