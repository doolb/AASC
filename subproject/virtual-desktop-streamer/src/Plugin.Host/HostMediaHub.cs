using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using Aasc.Streamer.Plugin.Sdk;

namespace Aasc.Streamer.Plugin.Host
{
    /// <summary>主域后端边界；真实后端只调用已有厂商能力，测试后端验证租约和队列。</summary>
    public interface IHostMediaBackend : IDisposable
    {
        event Action? Revoked;
        HostMediaCapabilities GetCapabilities();
        void StartAudio(Action<byte[], int, int> publish);
        void StopAudio();
        void SendInput(HostInputCommand command);
        void ReleaseInput();
    }

    public interface IHostInputFeedbackBackend
    {
        HostGamepadFeedback? ReadInputFeedback();
    }

    public interface IHostNativePeerBackend
    {
        HostNativePeer StartNativePeer(bool requireH264 = false);
        void StopNativePeer();
    }

    public interface IHostAccountBackend
    {
        bool AuthenticateAccount(string account);
    }

    public interface IHostClipboardBackend
    {
        HostClipboardSnapshot? GetClipboardText();
        void SetClipboardText(string text);
        HostClipboardSnapshot? ReadClipboardChange(long lastSequence);
    }

    public interface IHostClipboardImageBackend
    {
        HostClipboardSnapshot? GetClipboardImage();
        void SetClipboardImage(byte[] pngBytes);
        HostClipboardSnapshot? ReadClipboardAnyChange(long lastSequence);
    }

    public interface IHostPointerModeBackend
    {
        bool GetTouchInputEnabled();
        bool SetTouchInputEnabled(bool enabled);
    }
    public sealed partial class HostMediaHub : IDisposable
    {
        private readonly object gate = new object();
        private readonly object audioGate = new object();
        private readonly object inputGate = new object();
        private readonly IHostMediaBackend backend;
        private readonly HostConfig config;
        private readonly HostAuthenticationSettings? authentication;
        private readonly IHostVirtualMonitorServices monitors;
        private readonly HashSet<HostMediaSession> sessions = new HashSet<HostMediaSession>();
        private HostMediaSession? inputOwner;
        private readonly object nativeGate=new object();
        private HostMediaSession? nativeOwner;
        private bool disposed;

        public HostMediaHub(IHostMediaBackend backend, HostConfig config, HostAuthenticationSettings? authentication = null, IHostVirtualMonitorServices? monitors = null)
        { this.backend = backend; tablet = backend is NativeMediaBackend ? new WindowsTabletOutput() : null; pen = (backend as IHostPenBackend)?.PenOutput ?? (backend is NativeMediaBackend ? new WindowsPenOutput() : null); this.config = config; this.authentication = authentication; this.monitors = monitors ?? new HostVirtualMonitors(); backend.Revoked += Revoke; }
        internal IHostVirtualMonitorServices Monitors => monitors;
        internal IHostDesktopVideoServices? DesktopVideo => backend as IHostDesktopVideoServices;
        internal IHostPlatformVideoServices? PlatformVideo => backend as IHostPlatformVideoServices;
        internal HostAuthenticationState GetAuthenticationState() => authentication?.Read() ?? new HostAuthenticationState();
        internal HostAuthenticationState SetAuthenticationToken(string token) =>
            authentication?.Set(token) ?? throw new NotSupportedException("宿主未提供令牌设置");
        public HostPluginMediaServices CreateServices() => new HostPluginMediaServices(this);
        internal HostMediaCapabilities GetCapabilities()
        {
            HostMediaCapabilities result = backend.GetCapabilities();
            result.ListenAddress = config.EffectiveAddress;
            result.ManagementPort = config.EffectivePort;
            result.UseReservedLoopbackPrefix = config.UseReservedLoopbackPrefix;
            return result;
        }
        internal bool Authenticate(string value) => config.Authenticate(value);
        internal bool AuthenticateAccount(string account) => !string.IsNullOrWhiteSpace(account) && (backend as IHostAccountBackend)?.AuthenticateAccount(account) == true;
        internal bool GetTouchInputEnabled() => (backend as IHostPointerModeBackend)?.GetTouchInputEnabled() == true;
        internal bool SetTouchInputEnabled(bool enabled) => (backend as IHostPointerModeBackend)?.SetTouchInputEnabled(enabled) ?? enabled;
        internal HostClipboardSnapshot? GetClipboardText(HostMediaSession session)
        {
            session.CheckOpen();
            IHostClipboardBackend clipboard = backend as IHostClipboardBackend ?? throw new NotSupportedException("宿主不支持剪贴板读取");
            return clipboard.GetClipboardText();
        }
        internal void SetClipboardText(HostMediaSession session, string text)
        {
            session.CheckOpen();
            if (text == null || text.Length > Win32TextClipboard.MaxClipboardChars) throw new ArgumentException("剪贴板文本长度超出范围");
            IHostClipboardBackend clipboard = backend as IHostClipboardBackend ?? throw new NotSupportedException("宿主不支持剪贴板写入");
            clipboard.SetClipboardText(text);
        }
        internal HostClipboardSnapshot? ReadClipboardChange(HostMediaSession session, long lastSequence)
        {
            session.CheckOpen();
            return (backend as IHostClipboardBackend)?.ReadClipboardChange(lastSequence);
        }
        internal HostClipboardSnapshot? GetClipboardImage(HostMediaSession session)
        {
            session.CheckOpen();
            IHostClipboardImageBackend clipboard = backend as IHostClipboardImageBackend ?? throw new NotSupportedException("宿主不支持图片剪贴板读取");
            return clipboard.GetClipboardImage();
        }
        internal void SetClipboardImage(HostMediaSession session, byte[] pngBytes)
        {
            session.CheckOpen();
            if (!ClipboardImageCodec.IsValidPng(pngBytes)) throw new ArgumentException("剪贴板图片格式或大小无效");
            IHostClipboardImageBackend clipboard = backend as IHostClipboardImageBackend ?? throw new NotSupportedException("宿主不支持图片剪贴板写入");
            clipboard.SetClipboardImage(pngBytes);
        }
        internal HostClipboardSnapshot? ReadClipboardAnyChange(HostMediaSession session, long lastSequence)
        {
            session.CheckOpen();
            if (backend is IHostClipboardImageBackend imageBackend) return imageBackend.ReadClipboardAnyChange(lastSequence);
            return (backend as IHostClipboardBackend)?.ReadClipboardChange(lastSequence);
        }
        internal void CheckAudio() { if (!backend.GetCapabilities().Audio) throw new InvalidOperationException("宿主音频已不可用"); }
        internal HostMediaSession Open()
        {
            lock (gate)
            {
                if (disposed) throw new ObjectDisposedException(nameof(HostMediaHub));
                if (sessions.Count >= 16) throw new InvalidOperationException("宿主会话数量已达上限");
                HostMediaSession session = new HostMediaSession(this);
                sessions.Add(session);
                return session;
            }
        }
        internal void StartAudio(HostMediaSession session)
        {
            lock (audioGate)
            {
                session.CheckOpen();
                if (!backend.GetCapabilities().Audio) throw new InvalidOperationException("宿主音频当前不可用");
                if (session.AudioEnabled) return;
                bool first;
                lock (gate) first = !sessions.Any(value => value.AudioEnabled);
                session.SetAudio(true);
                try { if (first) backend.StartAudio(Publish); }
                catch { session.SetAudio(false); throw; }
            }
        }
        internal void StopAudio(HostMediaSession session)
        {
            lock (audioGate)
            {
                if (!session.AudioEnabled) return;
                session.SetAudio(false);
                bool last;
                lock (gate) last = !sessions.Any(value => value.AudioEnabled);
                if (last) backend.StopAudio();
            }
        }
        private void Publish(byte[] buffer, int offset, int count)
        {
            if (count <= 0) return;
            if (offset < 0 || count > 65536 || offset > buffer.Length - count || count % 4 != 0)
                throw new ArgumentException("宿主音频帧不符合 PCM16 双声道契约");
            // 厂商缓冲会复用；只复制一次，后续各插件域通过序列化得到自己的副本。
            byte[] copy = new byte[count];
            Buffer.BlockCopy(buffer, offset, copy, 0, count);
            HostMediaSession[] recipients;
            lock (gate) recipients = sessions.ToArray();
            foreach (HostMediaSession recipient in recipients) recipient.Enqueue(copy);
        }
        internal void Input(HostMediaSession session, HostInputCommand command)
        {
            ValidateInput(command);
            lock (inputGate)
            {
                session.CheckOpen();
                if (command.Kind == HostInputKind.ReleaseAll) { ReleaseInput(session); return; }
                if (inputOwner != null && inputOwner != session) throw new InvalidOperationException("已有其他控制会话");
                inputOwner = session;
                if(contacts.Length!=0&&command.Kind is HostInputKind.MouseMove or HostInputKind.MouseDown or HostInputKind.MouseUp or HostInputKind.MouseRelative or HostInputKind.Scroll)
                    throw new InvalidOperationException("touch_active");
                if(penActive&&command.Kind is HostInputKind.MouseMove or HostInputKind.MouseDown or HostInputKind.MouseUp or HostInputKind.MouseRelative or HostInputKind.Scroll)
                    throw new InvalidOperationException("pen_active");
                touchOwnsLease=false;
                penOwnsLease=false;
                try { backend.SendInput(command); }
                catch
                {
                    try { DropOwner(); } catch (Exception) { }
                    throw;
                }
            }
        }
        internal void ReleaseInput(HostMediaSession session)
        {
            lock (inputGate)
            {
                if (inputOwner != session) return;
                DropOwner();
            }
        }
        internal HostGamepadFeedback? Feedback(HostMediaSession session)
        {
            lock (inputGate)
            {
                session.CheckOpen();
                return inputOwner == session ? (backend as IHostInputFeedbackBackend)?.ReadInputFeedback() : null;
            }
        }
        internal HostNativePeer StartNative(HostMediaSession session,bool requireH264) {
            lock(nativeGate) {
                session.CheckOpen();
                if(nativeOwner!=null)throw new InvalidOperationException("原生会话已有占用者");
                var provider=backend as IHostNativePeerBackend??throw new NotSupportedException("宿主未提供原生会话入口");
                nativeOwner=session;
                try{return provider.StartNativePeer(requireH264);}catch{nativeOwner=null;throw;}
            }
        }
        internal void StopNative(HostMediaSession session) {
            lock(nativeGate) { if(nativeOwner!=session)return;try{(backend as IHostNativePeerBackend)?.StopNativePeer();}finally{nativeOwner=null;} }
        }
        internal void Close(HostMediaSession session)
        {
            // 各类租约独立归还，某一路失败也必须继续清理其余资源。
            session.MarkClosed();
            try { StopNative(session); }
            finally {
                try { StopAudio(session); }
                finally { try { ReleaseInput(session); } finally { lock(gate)sessions.Remove(session); } }
            }
        }
        private void Revoke()
        {
            try
            {
                lock (audioGate)
                {
                    HostMediaSession[] remaining;
                    lock (gate) remaining = sessions.ToArray();
                    foreach (HostMediaSession session in remaining) session.SetAudio(false);
                    backend.StopAudio();
                }
            }
            finally { lock (inputGate) DropOwner(); }
        }
        public static void ValidateInput(HostInputCommand command)
        {
            if (command == null || !Enum.IsDefined(typeof(HostInputKind), command.Kind)) throw new ArgumentException("未知输入类型");
            switch (command.Kind)
            {
                case HostInputKind.KeyDown:
                case HostInputKind.KeyUp:
                    if (command.Code < 1 || command.Code > 254) throw new ArgumentException("键码超出范围");
                    break;
                case HostInputKind.MouseDown:
                case HostInputKind.MouseUp:
                    if (command.Code < 1 || command.Code > 5) throw new ArgumentException("鼠标按钮超出范围");
                    break;
                case HostInputKind.MouseMove:
                    if (float.IsNaN(command.X) || float.IsInfinity(command.X) || float.IsNaN(command.Y) || float.IsInfinity(command.Y) || command.X < 0 || command.X > 1 || command.Y < 0 || command.Y > 1)
                        throw new ArgumentException("鼠标坐标必须为 0 至 1");
                    break;
                case HostInputKind.Scroll:
                    if (Math.Abs((double)command.X) > 1200 || Math.Abs((double)command.Y) > 1200 || float.IsNaN(command.X) || float.IsNaN(command.Y)) throw new ArgumentException("滚轮增量超出范围");
                    break;
                case HostInputKind.MouseRelative:
                    if (float.IsNaN(command.X) || float.IsInfinity(command.X) || float.IsNaN(command.Y) || float.IsInfinity(command.Y) || Math.Abs(command.X) > 32767 || Math.Abs(command.Y) > 32767)
                        throw new ArgumentException("相对鼠标位移超出范围");
                    break;
                case HostInputKind.Gamepad:
                    if (command.Buttons < 0 || command.Buttons > 65535 || command.LeftTrigger < 0 || command.LeftTrigger > 255 || command.RightTrigger < 0 || command.RightTrigger > 255 ||
                        new[] { command.LeftX, command.LeftY, command.RightX, command.RightY }.Any(value => value < -32768 || value > 32767)) throw new ArgumentException("手柄状态超出范围");
                    break;
                case HostInputKind.TextInput:
                    if (string.IsNullOrEmpty(command.Text) || command.Text!.Length > Win32TextClipboard.MaxTextInputChars)
                        throw new ArgumentException("文本输入长度无效");
                    break;
            }
        }
        public void Dispose()
        {
            HostMediaSession[] remaining;
            lock (gate) { if (disposed) return; disposed = true; remaining = sessions.ToArray(); }
            foreach (HostMediaSession session in remaining) try { session.Close(); } catch (Exception) { }
            try { pen?.Dispose(); } catch (Exception) { }
            backend.Revoked -= Revoke;
            backend.Dispose();
        }
    }

    /// <summary>每个插件独占的主域代理；停用后即使插件仍持有透明代理也不能再创建会话。</summary>
    public sealed class HostPluginMediaServices : MarshalByRefObject, IHostMediaServices, IHostAccountAuthentication, IHostAuthenticationSettings, IHostVirtualMonitorServices, IHostSessionDisplayServices, IHostDesktopVideoServices, IHostPlatformVideoServices, IHostNativeEncoderSettings, IHostPointerModeSettings, IDisposable
    {
        private readonly object gate = new object();
        private readonly HostMediaHub hub;
        private readonly List<HostMediaSession> sessions = new List<HostMediaSession>();
        private readonly List<IDesktopVideoSession> desktops = new List<IDesktopVideoSession>();
        private bool disposed,fullyClosed;
        private int monitorOperations;
        public HostPluginMediaServices(HostMediaHub hub) { this.hub = hub; }
#if NETFRAMEWORK
        public override object InitializeLifetimeService() => null!;
#endif
        public HostMediaCapabilities GetCapabilities() { lock (gate) { CheckOpen(); return hub.GetCapabilities(); } }
        public bool Authenticate(string authorization) { lock (gate) { CheckOpen(); return hub.Authenticate(authorization); } }
        public bool AuthenticateAccount(string account) { lock (gate) { CheckOpen(); return hub.AuthenticateAccount(account); } }
        public HostAuthenticationState GetAuthenticationState() { lock (gate) { CheckOpen(); return hub.GetAuthenticationState(); } }
        public HostAuthenticationState SetAuthenticationToken(string token) { lock (gate) { CheckOpen(); return hub.SetAuthenticationToken(token); } }
        public NativeEncoderState GetNativeEncoderState() { lock(gate) {CheckOpen();return NativeEncoderBridge.GetState();} }
        public NativeEncoderState SetNativeComputeEnabled(bool enabled) { lock(gate) {CheckOpen();return NativeEncoderBridge.Configure(enabled);} }
        public bool GetTouchInputEnabled() { lock (gate) { CheckOpen(); return hub.GetTouchInputEnabled(); } }
        public bool SetTouchInputEnabled(bool enabled) { lock (gate) { CheckOpen(); return hub.SetTouchInputEnabled(enabled); } }
        public VirtualMonitorState GetVirtualMonitorState() => MonitorOperation(() => hub.Monitors.GetVirtualMonitorState());
        public VirtualMonitorState EnsureVirtualMonitor(int width, int height) => MonitorOperation(() => hub.Monitors.EnsureVirtualMonitor(width, height));
        public VirtualMonitorState AddVirtualMonitor(int width, int height) => MonitorOperation(() => hub.Monitors.AddVirtualMonitor(width, height));
        public VirtualMonitorState RemoveVirtualMonitor(string target) => MonitorOperation(() => hub.Monitors.RemoveVirtualMonitor(target));
        public VirtualMonitorState SetVirtualMonitorMode(string target, int width, int height) => MonitorOperation(() => hub.Monitors.SetVirtualMonitorMode(target, width, height));
        // 显示稳定性采样有 500ms 等待，不能持有桌面 ReadFrame 共用的服务锁。
        // 计数保证停用会等待已受理的慢调用，避免在插件域卸载后仍使用代理。
        private VirtualMonitorState WithSessionDisplay(Func<IHostSessionDisplayServices,VirtualMonitorState> action) =>
            MonitorOperation(()=>hub.Monitors is IHostSessionDisplayServices control?action(control):new VirtualMonitorState{Error="unsupported"});
        public VirtualMonitorState AddSessionDisplay(int width,int height)=>WithSessionDisplay(control=>control.AddSessionDisplay(width,height));
        public VirtualMonitorState SetSessionDisplay(string target,int width,int height)=>WithSessionDisplay(control=>control.SetSessionDisplay(target,width,height));
        public VirtualMonitorState RemoveSessionDisplay(string target)=>WithSessionDisplay(control=>control.RemoveSessionDisplay(target));

        private VirtualMonitorState MonitorOperation(Func<VirtualMonitorState> action)
        {
            lock(gate) { CheckOpen(); monitorOperations++; }
            try { return action(); }
            finally { lock(gate) { monitorOperations--; Monitor.PulseAll(gate); } }
        }
        public bool DesktopVideoAvailable { get { lock(gate) { CheckOpen(); return hub.DesktopVideo?.DesktopVideoAvailable ?? HostVideoEncoders.DesktopAvailable; } } }
        public bool PlatformVideoAvailable { get { lock (gate) { CheckOpen(); return hub.PlatformVideo?.PlatformVideoAvailable == true; } } }
        public IDesktopVideoSession OpenDesktopVideo(DesktopVideoConfiguration configuration) =>
            OpenVideo(() => hub.DesktopVideo?.OpenDesktopVideo(configuration) ?? HostVideoEncoders.OpenDesktop(configuration));
        public IDesktopVideoSession OpenPlatformVideo(DesktopVideoConfiguration configuration) =>
            OpenVideo(() => hub.PlatformVideo?.OpenPlatformVideo(configuration) ?? throw new NotSupportedException("宿主未提供平台采集"));
        private IDesktopVideoSession OpenVideo(Func<IDesktopVideoSession> open)
        {
            lock (gate)
            {
                CheckOpen();
                if (desktops.Count >= 4) throw new InvalidOperationException("桌面会话数量已达上限");
                DesktopLease session = new DesktopLease(this, open());
                desktops.Add(session);
                return session;
            }
        }
        private sealed class DesktopLease : MarshalByRefObject, IDesktopVideoSession
        {
            private readonly HostPluginMediaServices owner;
            private IDesktopVideoSession? inner;
            public DesktopLease(HostPluginMediaServices owner,IDesktopVideoSession inner) { this.owner=owner;this.inner=inner; }
#if NETFRAMEWORK
            public override object InitializeLifetimeService() => null!;
#endif
            public DesktopVideoFrame? ReadFrame() { lock(owner.gate) { owner.CheckOpen(); return (inner ?? throw new ObjectDisposedException("桌面租约")).ReadFrame(); } }
            public void Configure(int bitrate,bool keyFrame) { lock(owner.gate) { owner.CheckOpen(); (inner ?? throw new ObjectDisposedException("桌面租约")).Configure(bitrate,keyFrame); } }
            public void Dispose() { lock(owner.gate) { IDesktopVideoSession? closing=inner; inner=null; owner.desktops.Remove(this); closing?.Dispose(); } }
        }
        public IHostMediaSession OpenSession()
        {
            lock (gate)
            {
                CheckOpen();
                sessions.RemoveAll(value => value.Closed);
                if (sessions.Count >= 4) throw new InvalidOperationException("插件会话数量已达上限");
                HostMediaSession session = hub.Open();
                sessions.Add(session);
                return session;
            }
        }
        private void CheckOpen() { if (disposed) throw new ObjectDisposedException(nameof(HostPluginMediaServices)); }
        public void Dispose()
        {
            lock (gate)
            {
                if (disposed) { while(!fullyClosed)Monitor.Wait(gate); return; }
                disposed = true;
                try {
                    while(monitorOperations>0)Monitor.Wait(gate);
                    foreach (IDesktopVideoSession desktop in desktops.ToArray()) try { desktop.Dispose(); } catch (Exception) { }
                    foreach (HostMediaSession session in sessions) try { session.Close(); } catch (Exception) { }
                    sessions.Clear();
                } finally { fullyClosed=true;Monitor.PulseAll(gate); }
            }
        }
    }

    public sealed class HostMediaSession : MarshalByRefObject, IHostMediaSession, IHostTabletSession, IHostPenSession, IHostInputFeedbackSession, IHostNativePeerSession, IHostClipboardSession, IHostClipboardImageSession
    {
        private readonly object gate = new object();
        private readonly Queue<byte[]> audio = new Queue<byte[]>();
        private readonly HostMediaHub hub;
        public bool Closed { get; private set; }
        public bool AudioEnabled { get; private set; }
        public HostMediaSession(HostMediaHub hub) { this.hub = hub; }
#if NETFRAMEWORK
        public override object InitializeLifetimeService() => null!;
#endif
        internal void CheckOpen() { lock (gate) if (Closed) throw new ObjectDisposedException(nameof(HostMediaSession)); }
        internal void MarkClosed() { lock (gate) { Closed = true; Monitor.PulseAll(gate); } }
        internal void SetAudio(bool enabled) { lock (gate) { AudioEnabled = enabled; audio.Clear(); Monitor.PulseAll(gate); } }
        internal void Enqueue(byte[] frame)
        {
            lock (gate)
            {
                if (Closed || !AudioEnabled) return;
                while (audio.Count >= 12) audio.Dequeue();
                audio.Enqueue(frame);
                Monitor.PulseAll(gate);
            }
        }
        public HostAudioFormat StartAudio() { hub.StartAudio(this); return new HostAudioFormat(); }
        public byte[]? ReadAudio(int timeoutMilliseconds)
        {
            if (timeoutMilliseconds < 0 || timeoutMilliseconds > 500) throw new ArgumentException("音频等待必须在 0 至 500 毫秒");
            lock (gate)
            {
                CheckOpen();
                hub.CheckAudio();
                if (!AudioEnabled) throw new InvalidOperationException("音频尚未订阅");
                if (audio.Count == 0) Monitor.Wait(gate, timeoutMilliseconds);
                return audio.Count > 0 ? audio.Dequeue() : null;
            }
        }
        public void StopAudio() => hub.StopAudio(this);
        public bool TabletAvailable { get { CheckOpen();return hub.TabletAvailable; } }
        public void SendTablet(string phase,int[] contacts)=>hub.Touch(this,phase,contacts);
        public bool PenAvailable { get { CheckOpen(); return hub.PenAvailable; } }
        public string? PenBackend { get { CheckOpen(); return hub.PenBackend; } }
        public void SendPen(HostPenFrame frame) => hub.SendPen(this, frame);
        public void CancelPen() => hub.CancelPen(this);
        public void SendInput(HostInputCommand command) => hub.Input(this, command);
        public void ReleaseInput() => hub.ReleaseInput(this);
        public HostGamepadFeedback? ReadInputFeedback() => hub.Feedback(this);
        public HostNativePeer StartNativePeer(bool requireH264 = false) => hub.StartNative(this,requireH264);
        public void StopNativePeer() => hub.StopNative(this);
        public HostClipboardSnapshot? GetClipboardText() => hub.GetClipboardText(this);
        public void SetClipboardText(string text) => hub.SetClipboardText(this, text);
        public HostClipboardSnapshot? ReadClipboardChange(long lastSequence) => hub.ReadClipboardChange(this, lastSequence);
        public HostClipboardSnapshot? GetClipboardImage() => hub.GetClipboardImage(this);
        public void SetClipboardImage(byte[] pngBytes) => hub.SetClipboardImage(this, pngBytes);
        public HostClipboardSnapshot? ReadClipboardAnyChange(long lastSequence) => hub.ReadClipboardAnyChange(this, lastSequence);
        public void Close() => hub.Close(this);
    }
}
