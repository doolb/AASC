using System;
using System.Diagnostics;
using System.Threading;
using Aasc.Streamer.Plugin.Sdk;

namespace Aasc.Streamer.Plugin.Host
{
    /// <summary>宿主数位板物理/虚拟输出抽象：Windows 走共享内存 Wintab 桥接，Linux 走 /dev/uinput，单测可注入替身。</summary>
    public interface IPenOutput : IDisposable
    {
        bool Available { get; }
        string BackendName { get; }
        void Send(HostPenFrame frame);
        void Cancel();
    }

    /// <summary>允许各平台 IHostMediaBackend（如 LinuxPluginBackend、WindowsPluginBackend）向 HostMediaHub 提供数位板后端。</summary>
    public interface IHostPenBackend
    {
        IPenOutput? PenOutput { get; }
    }

    internal static class PenFrameValidator
    {
        internal const ushort ValidFlags = 0x003F;

        internal static void Validate(HostPenFrame frame)
        {
            if (frame == null) throw new ArgumentException("invalid_pen_frame");
            if ((frame.Flags & ~ValidFlags) != 0) throw new ArgumentException("invalid_pen_frame");
            if (frame.Pressure > 8191 || frame.TiltX < -900 || frame.TiltX > 900 ||
                frame.TiltY < -900 || frame.TiltY > 900 || frame.Twist > 3599 || frame.Distance > 255)
                throw new ArgumentException("invalid_pen_frame");
        }
    }

#if !VD_SERVER
    public sealed partial class HostMediaHub
    {
        private readonly IPenOutput? pen;
        private readonly Stopwatch penAge = new Stopwatch();
        private Timer? penTimer;
        private object? penEpoch;
        private bool penActive;
        private bool penOwnsLease;
        private uint lastPenSeq;
        private bool hasPenSeq;

        internal HostMediaHub(IHostMediaBackend backend, HostConfig config, IPenOutput penOutput)
            : this(backend, config, null, null)
        {
            pen?.Dispose();
            pen = penOutput;
        }

        internal bool PenAvailable
        {
            get
            {
                try
                {
                    if (pen == null || disposed) return false;
                    HostMediaCapabilities state = backend.GetCapabilities();
                    return state.Input && state.UnavailableReason != "native_session_active" && pen.Available;
                }
                catch (Exception) { return false; }
            }
        }

        internal string? PenBackend => PenAvailable ? pen?.BackendName : null;

        internal void SendPen(HostMediaSession session, HostPenFrame frame)
        {
            lock (inputGate)
            {
                session.CheckOpen();
                if (inputOwner != null && inputOwner != session) throw new InvalidOperationException("input_busy");
                if (contacts.Length != 0) throw new InvalidOperationException("touch_active");
                try
                {
                    PenFrameValidator.Validate(frame);
                    bool cancelOrOut = (frame.Flags & HostPenFrame.FlagCancel) != 0 ||
                                       (frame.Flags & HostPenFrame.FlagInRange) == 0;
                    if (cancelOrOut)
                    {
                        CancelPenInternal();
                        return;
                    }
                    if (!PenAvailable) throw new InvalidOperationException("pen_unavailable");
                    // 忽略乱序旧序号包（支持 uint32 回绕窗口判断），避免网络抖动导致笔迹倒退。
                    if (penActive && hasPenSeq && frame.Sequence != lastPenSeq)
                    {
                        uint diff = unchecked(lastPenSeq - frame.Sequence);
                        if (diff < 0x80000000u) return;
                    }
                    HostPenFrame normalized = new HostPenFrame
                    {
                        Sequence = frame.Sequence,
                        X = frame.X,
                        Y = frame.Y,
                        Pressure = (frame.Flags & HostPenFrame.FlagTipDown) != 0 ? frame.Pressure : (ushort)0,
                        TiltX = frame.TiltX,
                        TiltY = frame.TiltY,
                        Twist = frame.Twist,
                        Distance = (frame.Flags & HostPenFrame.FlagTipDown) != 0 ? (ushort)0 : frame.Distance,
                        Flags = frame.Flags
                    };
                    pen!.Send(normalized);
                    if (!penActive) penOwnsLease = inputOwner == null;
                    inputOwner = session;
                    penActive = true;
                    lastPenSeq = frame.Sequence;
                    hasPenSeq = true;
                    penAge.Restart();
                    penTimer ??= new Timer(CheckPenTimeout, penEpoch = new object(), 250, 250);
                }
                catch
                {
                    CancelPenInternal();
                    throw;
                }
            }
        }

        internal void CancelPen(HostMediaSession session)
        {
            lock (inputGate)
            {
                if (inputOwner != null && inputOwner != session) return;
                CancelPenInternal();
            }
        }

        private void CheckPenTimeout(object? state)
        {
            lock (inputGate)
            {
                if (!penActive || !ReferenceEquals(state, penEpoch)) return;
                try
                {
                    inputOwner!.CheckOpen();
                    if (penAge.ElapsedMilliseconds >= 1500 || !PenAvailable) CancelPenInternal();
                }
                catch (Exception) { CancelPenInternal(); }
            }
        }

        private void CancelPenInternal()
        {
            penTimer?.Dispose();
            penTimer = null;
            penEpoch = null;
            penAge.Reset();
            bool wasActive = penActive;
            penActive = false;
            hasPenSeq = false;
            lastPenSeq = 0;
            if (penOwnsLease) inputOwner = null;
            penOwnsLease = false;
            if (!wasActive) return;
            try { pen?.Cancel(); }
            catch (Exception) { /* 桌面或显示器切换时不能阻塞本地状态清理。 */ }
        }
    }
#endif
}
