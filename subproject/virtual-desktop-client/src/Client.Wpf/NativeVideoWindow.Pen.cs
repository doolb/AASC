using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using VirtualDesktopClient.Media;
using VirtualDesktopClient.Sessions;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient;

/// <summary>
/// WPF 客户端纯 Wintab 远程数位板控制逻辑：
/// 仅在宿主声明 pen=true 且用户开启开关时接管本地 wintab32.dll 事件，复用画布/单窗口坐标映射，
/// 经二进制帧（PenWire.Kind=6）高频保序发送，笔悬停时抑制重复鼠标事件但保留键盘快捷键。
/// </summary>
public partial class NativeVideoWindow
{
    private WintabCapture? wintab;
    private Button? penButton;
    private bool penAvailable, penEnabled, penInRange;
    private string penBackend = "";
    private uint penSequence;
    private ushort lastPenDiscreteFlags;

    // 轻量保序发送泵：边沿事件（入屏/离屏/落笔/抬笔/按键/橡皮擦）入 FIFO 不丢包，连续移动仅保留最新一帧防拥塞。
    private readonly object penSendLock = new();
    private readonly Queue<byte[]> penDiscreteQueue = new();
    private byte[]? penLatestMove;
    private bool penPumping;

    internal bool PenSuppressingMouse => penEnabled && penInRange;

    private bool PenReady => AllowInput && session is PluginRemoteSession && IsActive &&
        playback is { Frames: > 0 } && enhancementView == null && !immersive &&
        VideoContainer.IsVisible && mappingPanel?.Enabled != true && tablet?.Enabled != true;

    private void InitializePen()
    {
        wintab = new WintabCapture
        {
            OnSample = HandleWintabSample,
            OnProximityOut = HandleWintabProximityOut
        };
        penButton = new Button { Content = "开启 Wintab 数位板", Visibility = Visibility.Collapsed };
        InputTools.Children.Add(penButton);
        penButton.Click += (_, _) =>
        {
            bool wantEnable = !penEnabled;
            ReleaseInput();
            if (!wantEnable) return;
            if (!PenReady || !penAvailable)
            {
                Status.Text = "请在插件画面中关闭按键映射、平板触控、沉浸鼠标和仅观看后重试";
                return;
            }
            SetDrawer(false);
            UpdateLayout();
            if (!PenReady || video.VideoHandle == 0) return;
            if (!wintab.TryOpen(video.VideoHandle, out string error))
            {
                Status.Text = error;
                return;
            }
            penEnabled = true;
            penInRange = false;
            lastPenDiscreteFlags = 0;
            video.WintabMessage = wintab.HandleMessage;
            penButton.Content = "退出 Wintab 数位板";
            string backendLabel = penBackend == "uinput" ? "Linux uinput" : "Windows Wintab";
            Status.Text = $"Wintab 数位板已开启（{backendLabel}）· 笔靠近画面自动接管，键盘快捷键可用，Esc 退出";
        };
        VideoContainer.IsVisibleChanged += (_, _) => { if (!VideoContainer.IsVisible && penEnabled) ClosePen(); };
        Deactivated += (_, _) => { if (penEnabled) ClosePen(); };
        Closed += (_, _) => ClosePen(true);
    }

    private void BindPen(JsonElement ready)
    {
        ClosePen(true);
        penAvailable = ready.ValueKind == JsonValueKind.Object && ClientUi.Capability(ready, "pen");
        penBackend = ready.ValueKind == JsonValueKind.Object &&
                     ready.TryGetProperty("penBackend", out JsonElement b) && b.ValueKind == JsonValueKind.String
            ? b.GetString() ?? ""
            : "";
        if (penButton != null)
            penButton.Visibility = penAvailable && session is PluginRemoteSession ? Visibility.Visible : Visibility.Collapsed;
    }

    private void ClosePen(bool detach = false)
    {
        if (penInRange) SendPenCancel();
        penInRange = false;
        penEnabled = false;
        lastPenDiscreteFlags = 0;
        if (video != null) video.WintabMessage = null;
        wintab?.Close();
        lock (penSendLock)
        {
            penDiscreteQueue.Clear();
            penLatestMove = null;
        }
        if (penButton != null)
        {
            penButton.Content = "开启 Wintab 数位板";
            if (detach)
            {
                penAvailable = false;
                penBackend = "";
                penButton.Visibility = Visibility.Collapsed;
            }
        }
    }

    private void HandleWintabProximityOut()
    {
        if (!penEnabled || !penInRange) return;
        penInRange = false;
        lastPenDiscreteFlags = 0;
        SendPenCancel();
    }

    private void HandleWintabSample(WintabCapture.Sample sample)
    {
        if (!penEnabled || !PenReady || video.VideoHandle == 0 || playback == null)
        {
            ClosePen();
            return;
        }

        NativePoint pt = new() { X = sample.ScreenX, Y = sample.ScreenY };
        if (!ScreenToClient(video.VideoHandle, ref pt)) return;

        bool mapped;
        float u, v;
        if (playback is { OfficeCrop: { } singleCrop })
        {
            GetClientRect(video.VideoHandle, out Vortice.RawRect rect);
            int dw = playback.CropDesktopWidth > 0 ? playback.CropDesktopWidth : playback.Width;
            int dh = playback.CropDesktopHeight > 0 ? playback.CropDesktopHeight : playback.Height;
            mapped = SingleWindowGeometry.MapClientToDesktop(pt.X, pt.Y, rect.Right, rect.Bottom, singleCrop, dw, dh, sample.TipDown, out u, out v);
        }
        else
        {
            VideoViewport viewport = CurrentViewport();
            mapped = viewport.Map(pt.X, pt.Y, sample.TipDown, out u, out v);
            if (mapped)
            {
                float factor = playback.Zoom;
                u = VideoFrameLayout.MapZoom(u, playback.Width, factor);
                v = VideoFrameLayout.MapZoom(v, playback.Height, factor);
            }
        }

        if (!mapped)
        {
            if (penInRange && !sample.TipDown)
            {
                penInRange = false;
                lastPenDiscreteFlags = 0;
                SendPenCancel();
            }
            return;
        }

        ushort flags = PenWire.FlagInRange;
        if (sample.TipDown) flags |= PenWire.FlagTipDown;
        if (sample.Barrel1) flags |= PenWire.FlagBarrel1;
        if (sample.Barrel2) flags |= PenWire.FlagBarrel2;
        if (sample.Eraser) flags |= PenWire.FlagEraser;

        bool edgeChange = !penInRange || flags != lastPenDiscreteFlags;
        penInRange = true;
        lastPenDiscreteFlags = flags;

        PenWire.Packet packet = new()
        {
            Sequence = ++penSequence,
            X = (ushort)Math.Round(Math.Clamp(u, 0f, 1f) * 65535f),
            Y = (ushort)Math.Round(Math.Clamp(v, 0f, 1f) * 65535f),
            Pressure = sample.Pressure,
            TiltX = sample.TiltX,
            TiltY = sample.TiltY,
            Twist = sample.Twist,
            Distance = sample.Distance,
            Flags = flags
        };
        EnqueuePenPayload(PenWire.Encode(in packet), discrete: edgeChange);
    }

    private void SendPenCancel()
    {
        PenWire.Packet cancel = new()
        {
            Sequence = ++penSequence,
            Flags = PenWire.FlagCancel
        };
        EnqueuePenPayload(PenWire.Encode(in cancel), discrete: true);
    }

    private void EnqueuePenPayload(byte[] payload, bool discrete)
    {
        RemoteSession? target = session;
        if (target is not PluginRemoteSession) return;
        bool startPump = false;
        lock (penSendLock)
        {
            if (discrete)
            {
                penLatestMove = null;
                if (penDiscreteQueue.Count < 32) penDiscreteQueue.Enqueue(payload);
            }
            else
            {
                penLatestMove = payload;
            }
            if (!penPumping)
            {
                penPumping = true;
                startPump = true;
            }
        }
        if (startPump) _ = PumpPenQueueAsync(target);
    }

    private async Task PumpPenQueueAsync(RemoteSession target)
    {
        while (true)
        {
            byte[]? next;
            lock (penSendLock)
            {
                if (penDiscreteQueue.Count > 0) next = penDiscreteQueue.Dequeue();
                else if (penLatestMove != null) { next = penLatestMove; penLatestMove = null; }
                else { penPumping = false; return; }
            }
            if (!ReferenceEquals(session, target))
            {
                lock (penSendLock) { penDiscreteQueue.Clear(); penLatestMove = null; penPumping = false; }
                return;
            }
            try { await target.SendBinaryAsync(PenWire.Kind, next).ConfigureAwait(false); }
            catch (Exception)
            {
                lock (penSendLock) { penDiscreteQueue.Clear(); penLatestMove = null; penPumping = false; }
                return;
            }
        }
    }
}
