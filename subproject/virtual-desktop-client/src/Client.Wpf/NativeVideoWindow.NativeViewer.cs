using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using NAudio.Wave;
using VirtualDesktopClient.Media;
using VirtualDesktopClient.Native;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient;

// 在统一工作台（WorkspacePanel）内承载 VNC / RDP / scrcpy 单活动会话，共用全屏、小窗、控制中心与侧栏返回。
public partial class NativeVideoWindow
{
    private NativeSession? nativeSession;
    private NativeProfile? nativeActiveProfile;
    private NativeNotice? nativeActiveTopology;
    private NativeScreen[] nativeViewerScreens = [];
    private PhoneRequest? nativeChoice;
    private Task? nativeRunning;
    private NativePlayback? nativePrimary, nativeSecondary;
    private D3D11VideoHost? nativeSecondaryHost;
    private int nativePrimaryGen, nativeWidth, nativeHeight, nativePending, nativeRotation;
    private long nativeDrawn, nativeLastDrawn, nativeLastTime, nativeLastBytes;
    private bool nativeSwitching, nativeOriginalZoom, nativeSaved;
    private WriteableBitmap? nativeBitmap;
    private WaveOutEvent? nativeAudioOut;
    private BufferedWaveProvider? nativeAudioBuf;
    private uint nativeClipboardNumber;
    private int nativeClipboardDirection = 3;
    private bool nativeComposing, nativeCaptured, nativeSensitiveOpen;
    private int nativeMask;
    private long nativeLastDexMove;

    [DllImport("user32.dll")] private static extern nint SetFocus(nint hwnd);

    private void InitializeNativeViewerControls()
    {
        NativeScreenChoice.SelectionChanged += (_, _) =>
        {
            if (NativeScreenChoice.SelectedIndex < 0 || NativeScreenChoice.SelectedIndex >= nativeViewerScreens.Length) return;
            var modes = nativeViewerScreens[NativeScreenChoice.SelectedIndex].Modes;
            NativeModeChoice.ItemsSource = modes.Select(NativeChoices.ModeName).ToArray();
            NativeModeChoice.SelectedIndex = 0;
        };
        TextCompositionManager.AddPreviewTextInputStartHandler(NativeDesktopIme, (_, _) =>
        {
            if (nativeSession is { Active: true, Connected: true })
            {
                nativeComposing = true;
                NativeDesktopIme.Opacity = 1;
            }
        });
        NativeDesktopIme.PreviewTextInput += (_, e) =>
        {
            if (NativeDesktopIme.IsKeyboardFocusWithin && nativeSession is { Active: true, Connected: true } item &&
                !string.IsNullOrEmpty(e.Text))
                item.Text(e.Text);
            e.Handled = true;
            ClearNativeIme();
        };
        NativeDesktopIme.LostKeyboardFocus += (_, _) => { ClearNativeIme(); nativeSession?.ReleaseInput(); };
        DataObject.AddPastingHandler(NativeDesktopIme, (_, e) => e.CancelCommand());

        NativeDesktopImage.MouseDown += (_, e) =>
        {
            var p = e.GetPosition(NativeDesktopImage);
            if (!MapNativeImage(p, out int x, out int y)) return;
            var anchor = e.GetPosition(NativeDesktopLayer);
            NativeDesktopIme.Margin = new Thickness(
                Math.Clamp(anchor.X, 0, Math.Max(0, NativeDesktopLayer.ActualWidth - 225)),
                Math.Clamp(anchor.Y, 0, Math.Max(0, NativeDesktopLayer.ActualHeight - 40)), 0, 0);
            FocusNativeView();
            if (!NativeDesktopImage.CaptureMouse()) return;
            nativeMask |= NativeButtonMask(e.ChangedButton);
            nativeSession?.Pointer(x, y, nativeMask);
            e.Handled = true;
        };
        NativeDesktopImage.MouseUp += (_, e) =>
        {
            if (nativeMask == 0) return;
            var p = e.GetPosition(NativeDesktopImage);
            if (MapNativeImage(p, out int x, out int y))
            {
                nativeMask &= ~NativeButtonMask(e.ChangedButton);
                nativeSession?.Pointer(x, y, nativeMask);
            }
            if (nativeMask == 0) NativeDesktopImage.ReleaseMouseCapture();
            e.Handled = true;
        };
        NativeDesktopImage.MouseMove += (_, e) =>
        {
            if (MapNativeImage(e.GetPosition(NativeDesktopImage), out int x, out int y))
                nativeSession?.Pointer(x, y, nativeMask);
        };
        NativeDesktopImage.PreviewMouseWheel += (_, e) =>
        {
            if (MapNativeImage(e.GetPosition(NativeDesktopImage), out int x, out int y))
            {
                nativeSession?.Pointer(x, y, nativeMask, Math.Sign(e.Delta));
                e.Handled = true;
            }
        };
        NativeDesktopImage.LostMouseCapture += (_, _) => ClearNativeButtons();
        NativeDesktopImage.LostKeyboardFocus += (_, _) => nativeSession?.ReleaseInput();
        PreviewKeyUp += (_, e) => HandleNativeDesktopKey(e, false);
    }

    private void NativeRotateClick(object sender, RoutedEventArgs e)
    {
        nativeRotation = (nativeRotation + 90) % 360;
        string label = nativeRotation == 0 ? "旋转 90°" : $"旋转 {nativeRotation}°";
        if (NativeRotateButton != null) NativeRotateButton.Content = label;
        if (NativePhoneRotateButton != null) NativePhoneRotateButton.Content = label;
        if (nativeChoice == null)
            NativeDesktopImage.LayoutTransform = nativeRotation == 0 ? null : new RotateTransform(nativeRotation);
        else if (nativePrimary != null)
            nativePrimary.RotationDegrees = nativeRotation;
    }

    private static int NativeButtonMask(MouseButton button) => button switch
    {
        MouseButton.Left => 1,
        MouseButton.Middle => 2,
        MouseButton.Right => 4,
        _ => 0
    };

    private void ClearNativeIme()
    {
        nativeComposing = false;
        if (NativeDesktopIme == null) return;
        NativeDesktopIme.Opacity = 0;
        if (NativeDesktopIme.Text.Length > 0) NativeDesktopIme.Clear();
    }

    private void FocusNativeView()
    {
        if (nativeSession == null || pages.Current != ClientPage.Workspace) return;
        if (nativeChoice == null)
        {
            NativeDesktopIme.Focus();
            Keyboard.Focus(NativeDesktopIme);
        }
        else if (video.VideoHandle != 0)
        {
            SetFocus(video.VideoHandle);
        }
    }

    private bool HandleNativeDesktopKey(KeyEventArgs e, bool down)
    {
        if (nativeSession == null || nativeChoice != null || pages.Current != ClientPage.Workspace ||
            !NativeDesktopIme.IsKeyboardFocusWithin || !nativeSession.Active)
            return false;
        if (e.Key is Key.ImeProcessed or Key.DeadCharProcessed || (nativeComposing && down)) return true;
        int vk = KeyInterop.VirtualKeyFromKey(e.Key == Key.System ? e.SystemKey : e.Key);
        if (NativeKeys.FromVirtual(vk).Keysym == 0) return false;
        // 少数输入法将首个拼音键按普通 A-Z 派发；IME 开启且无修饰键时交由文本框组合后通过 PreviewTextInput 一次性提交。
        if (down && vk is (0x20 or >= 0x30 and <= 0x39 or >= 0x41 and <= 0x5a or >= 0xba and <= 0xc0 or >= 0xdb and <= 0xde) &&
            (Keyboard.Modifiers & (ModifierKeys.Control | ModifierKeys.Alt | ModifierKeys.Windows)) == 0 &&
            InputMethod.Current?.ImeState == InputMethodState.On)
            return true;
        nativeSession.Key(vk, down);
        e.Handled = true;
        return true;
    }

    private bool MapNativeImage(Point p, out int x, out int y) => NativeGeometry.Map(
        p.X, p.Y, NativeDesktopImage.ActualWidth, NativeDesktopImage.ActualHeight,
        nativeWidth, nativeHeight, nativeMask != 0, out x, out y);

    private void StartNativeWorkspaceSession(NativeProfile profile, string password, PhoneRequest? choice, NativeNotice? topology)
    {
        nativeActiveProfile = profile;
        nativeActiveTopology = topology;
        nativeChoice = choice;
        nativeOriginalZoom = false;
        nativeSaved = false;
        nativeClipboardDirection = 3;
        UpdateNativeClipboardMenuUi();

        bool mobile = choice != null;
        bool vnc = profile.Protocol == "vnc";
        VdWorkspaceTools.Visibility = Visibility.Collapsed;
        NativeWorkspaceTools.Visibility = Visibility.Visible;
        NativeDesktopControls.Visibility = mobile ? Visibility.Collapsed : Visibility.Visible;
        NativePhoneControls.Visibility = mobile ? Visibility.Visible : Visibility.Collapsed;
        NativeClipboardMode.Visibility = vnc ? Visibility.Visible : Visibility.Collapsed;
        NativeClipboardMode.IsEnabled = vnc;
        NativeCertificateBox.Visibility = Visibility.Collapsed;
        NativeCertificateBox.Text = "";
        NativeZoomButton.Content = "原始大小";
        NativeDesktopView.VerticalScrollBarVisibility = NativeDesktopView.HorizontalScrollBarVisibility = ScrollBarVisibility.Disabled;
        NativeDesktopImage.Stretch = Stretch.Uniform;

        nativeViewerScreens = topology?.Screens?.Where(x => x.Available).ToArray() ?? [];
        NativeScreenChoice.ItemsSource = nativeViewerScreens.Select(NativeChoices.DisplayName).ToArray();
        NativeScreenChoice.SelectedIndex = Array.FindIndex(nativeViewerScreens, x => x.Id == choice?.Screen);
        if (NativeScreenChoice.SelectedIndex >= 0 && choice != null)
            NativeModeChoice.SelectedIndex = Array.IndexOf(nativeViewerScreens[NativeScreenChoice.SelectedIndex].Modes, choice.Mode);

        VideoPlaceholder.Visibility = Visibility.Collapsed;
        StillPanel.Visibility = Visibility.Collapsed;
        NativeDesktopLayer.Visibility = mobile ? Visibility.Collapsed : Visibility.Visible;
        VideoContainer.Visibility = mobile ? Visibility.Visible : Visibility.Hidden;
        NativePreviewPanel.Visibility = choice?.Preview != null ? Visibility.Visible : Visibility.Collapsed;
        if (choice?.Preview != null && nativeSecondaryHost == null)
        {
            nativeSecondaryHost = new D3D11VideoHost { Focusable = false };
            NativePreviewContainer.Child = nativeSecondaryHost;
        }

        int startedAt = pages.BeginSession();
        ShowPublicTarget(profile.Label, profile.ProtocolLabel);
        SetDeviceConnected(true);
        DeviceAddress.Text = profile.Label;
        DeviceAddress.ToolTip = profile.ToString();
        ConnectionMode.IsEnabled = false;
        if (pages.EnterWorkspace(startedAt)) RenderPage();
        renderDevices?.Invoke();

        BeginNativeSession(password);
    }

    private void BeginNativeSession(string password)
    {
        if (closed || nativeActiveProfile is not { } profile) return;
        nativePending = nativeWidth = nativeHeight = 0;
        nativeLastBytes = nativeLastDrawn = nativeDrawn = 0;
        nativeLastTime = Environment.TickCount64;
        NativePauseButton.Content = "暂停输入";
        NativeSessionState.Text = "正在连接";
        Metrics.Text = $"{profile.ProtocolLabel} · 正在连接…";
        NativePreviewPanel.Visibility = nativeChoice?.Preview != null ? Visibility.Visible : Visibility.Collapsed;
        NativeCapturePointerButton.Visibility = PhoneModes.Relative(nativeChoice?.Mode) ? Visibility.Visible : Visibility.Collapsed;
        UpdateLayout();

        NativeSession item = null!;
        item = new NativeSession(nativeProfiles, profile, s => Post(() =>
        {
            NativeSessionState.Text = s;
            SetStatus(s);
        }), DecodeNativeJpeg)
        { ConfirmRdp = ConfirmNativeCertificate };
        nativeSession = item;
        item.Focus(IsActive && pages.Current == ClientPage.Workspace);
        // 仅在建立连接时采集一次剪贴板基线，确保连接前已有内容不会自动发送，但失焦期间新复制的内容切回后能自动同步。
        CaptureNativeClipboardBaseline();
        SetNativeClipboardMode();
        item.ClipboardText += text => ReceiveNativeClipboard(item, text);
        item.ClipboardSensitive += req => PromptNativeSensitiveClipboard(item, req);
        item.Surface.Changed += () =>
        {
            if (Interlocked.Exchange(ref nativePending, 1) != 0) return;
            Post(() =>
            {
                Interlocked.Exchange(ref nativePending, 0);
                item.Surface.Drain(RenderNativePixels);
            });
        };
        item.Format += (preview, gen, w, h) =>
        {
            if (closed) return;
            Dispatcher.Invoke(() =>
            {
                if (closed || nativeSession != item) return;
                var host = preview ? nativeSecondaryHost : video;
                if (host == null || host.VideoHandle == 0) throw new InvalidOperationException("视频窗口尚未就绪");
                if (preview)
                {
                    nativeSecondary?.Dispose();
                    nativeSecondary = new NativePlayback(host.VideoHandle);
                    nativeSecondary.Failed = _ => Post(() =>
                    {
                        NativePreviewPanel.Visibility = Visibility.Collapsed;
                        NativeSessionState.Text = "预览解码器不可用";
                    });
                }
                else
                {
                    nativePrimary?.Dispose();
                    nativePrimary = new NativePlayback(host.VideoHandle) { Failed = item.Fail, RotationDegrees = nativeRotation };
                    nativePrimaryGen = gen;
                    nativeWidth = w;
                    nativeHeight = h;
                }
            });
        };
        item.Video += sample =>
        {
            var player = sample.Preview ? nativeSecondary : nativePrimary;
            player?.FeedSample(new EncodedVideoSample(sample.Data, checked(sample.TimeUs * 10),
                10000000 / (nativeChoice?.Fps ?? 60), sample.KeyFrame, sample.Width, sample.Height, Stopwatch.GetTimestamp()));
        };
        item.PreviewEnded += () => Post(() => NativePreviewPanel.Visibility = Visibility.Collapsed);
        item.Audio += PlayNativeAudio;
        nativeRunning = RunNativeSessionAsync(item, password);

        void Post(Action update)
        {
            if (!closed) Dispatcher.BeginInvoke(new Action(() =>
            {
                if (!closed && ReferenceEquals(nativeSession, item)) update();
            }));
        }
    }

    private async Task RunNativeSessionAsync(NativeSession item, string password)
    {
        string reason = "连接已结束";
        try { await Task.Run(() => item.RunAsync(password, nativeChoice, nativeActiveTopology?.Revision)); }
        catch (Exception e) { reason = e.Message; }
        finally
        {
            item.Dispose();
            if (!nativeSwitching || closed) nativeActiveProfile?.PhoneLogin?.Dispose();
            nativePrimary?.Dispose();
            nativeSecondary?.Dispose();
            nativePrimary = nativeSecondary = null;
            nativeAudioOut?.Dispose();
            nativeAudioOut = null;
            nativeAudioBuf = null;
            if (!closed && ReferenceEquals(nativeSession, item))
            {
                ReleaseNativeCapture();
                ClearNativeIme();
                NativeDesktopImage.Source = null;
                nativeBitmap = null;
                if (item.Certificate.Length > 0)
                {
                    NativeCertificateBox.Text = "目标证书 SHA-256   " + item.Certificate;
                    NativeCertificateBox.Visibility = Visibility.Visible;
                }
                nativeSession = null;
                if (!nativeSwitching)
                {
                    CleanupNativeWorkspaceUi(reason);
                }
            }
        }
    }

    private void CleanupNativeWorkspaceUi(string reason)
    {
        var finished = nativeActiveProfile;
        nativeActiveProfile = null;
        nativeActiveTopology = null;
        nativeChoice = null;
        nativeViewerScreens = [];
        nativeRotation = 0;
        NativeDesktopImage.LayoutTransform = null;
        if (NativeRotateButton != null) NativeRotateButton.Content = "旋转 90°";
        if (NativePhoneRotateButton != null) NativePhoneRotateButton.Content = "旋转 90°";
        NativeDesktopLayer.Visibility = Visibility.Collapsed;
        NativePreviewPanel.Visibility = Visibility.Collapsed;
        VideoContainer.Visibility = Visibility.Hidden;
        VideoPlaceholder.Visibility = Visibility.Visible;
        NativeWorkspaceTools.Visibility = Visibility.Collapsed;
        VdWorkspaceTools.Visibility = Visibility.Visible;
        SetDeviceConnected(false);
        ShowPublicTarget("", "未连接");
        ConnectionMode.IsEnabled = session == null && !connecting;
        NativeFormStatus.Text = reason;
        SetStatus(reason);
        Metrics.Text = "已断开";
        if (finished?.Protocol == "scrcpy" && (reason.Contains("屏幕") || reason.Contains("显示器")))
            ResetNativeScreens();
        if (finished != null && nativeCurrent.Id == finished.Id && finished.Protocol != "scrcpy")
        {
            try
            {
                var latest = nativeProfiles.Load().FirstOrDefault(x => x.Id == finished.Id);
                if (latest != null) FillNativeProfile(latest, switchMode: false);
            }
            catch (Exception) { }
        }
        renderDevices?.Invoke();
        if (!closing && !closed) ReturnFromSession();
    }

    private async Task DisconnectNativeAsync()
    {
        if (nativeSession == null) return;
        nativeSwitching = false;
        ReleaseNativeCapture();
        nativeSession.Dispose();
        var runningTask = nativeRunning;
        if (runningTask != null)
        {
            try { await runningTask; } catch (Exception) { }
        }
    }

    private void TickNativeWorkspace()
    {
        if (nativeSession is not { } item || nativeActiveProfile is not { } profile) return;
        if (nativePrimary is { } player && Interlocked.Read(ref player.Frames) > 0)
        {
            nativeDrawn = Interlocked.Read(ref player.Frames);
            item.Shown();
            item.Phone?.Presented(nativePrimaryGen);
        }
        if (item.Phone is { } phone)
        {
            NativeCalibrateButton.Visibility = phone.Calibrating ? Visibility.Visible : Visibility.Collapsed;
            NativeBackButton.IsEnabled = NativeHomeButton.IsEnabled = NativeRecentButton.IsEnabled =
                phone.Keyboard && nativeChoice?.Mode == "sdk";
        }
        if (!nativeSaved && nativeDrawn > 0)
        {
            nativeSaved = true;
            try
            {
                item.SaveConnected();
                renderDevices?.Invoke();
            }
            catch (Exception)
            {
                NativeSessionState.Text = profile.RememberPassword
                    ? "已连接，但本机密码保存失败，请检查系统凭据管理器"
                    : "已连接，但无法保存最近记录";
            }
        }
        if (item.Clipboard != null) PollNativeClipboard(item);
        long now = Environment.TickCount64, ms = now - nativeLastTime;
        if (ms < 1000) return;
        long bytes = item.Bytes;
        string rtt = item.Rtt is { } r ? $" · {r} ms" : "";
        string security = profile.Protocol switch
        {
            "vnc" => item.SecurityLabel + " · " + (item.Clipboard?.Label ?? "等待剪贴板"),
            "rdp" => profile.Nla ? "NLA + TLS" : "TLS",
            _ => NativeChoices.ModeName(nativeChoice!.Mode)
        };
        string queue = nativePrimary is { } vid ? $" · 排队 {vid.LastWaitMs} ms · 跳过 {vid.Dropped + vid.ReplacedDecodedFrames}" : "";
        string rates = item.Rates(ms, nativeDrawn - nativeLastDrawn, queue);
        Metrics.Text = $"{item.Route} · {security} · {nativeWidth}×{nativeHeight} · {rates} · 接收 {(bytes - nativeLastBytes) * 0.008 / ms:F2} Mbps{rtt}";
        nativeLastTime = now;
        nativeLastDrawn = nativeDrawn;
        nativeLastBytes = bytes;
    }

    private void PlayNativeAudio(byte[] pcm)
    {
        if (nativeAudioOut == null)
        {
            nativeAudioBuf = new BufferedWaveProvider(new WaveFormat(48000, 16, 2))
            {
                BufferDuration = TimeSpan.FromMilliseconds(350),
                DiscardOnBufferOverflow = true
            };
            nativeAudioOut = new WaveOutEvent { DesiredLatency = 80, NumberOfBuffers = 3 };
            nativeAudioOut.Init(nativeAudioBuf);
            nativeAudioOut.Play();
        }
        nativeAudioBuf!.AddSamples(pcm, 0, pcm.Length);
    }

    private static byte[] DecodeNativeJpeg(byte[] data, int w, int h)
    {
        using var stream = new MemoryStream(data, false);
        var src = new JpegBitmapDecoder(stream, BitmapCreateOptions.PreservePixelFormat, BitmapCacheOption.OnDemand).Frames[0];
        if (src.PixelWidth != w || src.PixelHeight != h) throw new InvalidDataException("VNC JPEG 尺寸不符");
        var image = new FormatConvertedBitmap(src, PixelFormats.Bgra32, null, 0);
        byte[] result = new byte[w * h * 4];
        image.CopyPixels(result, w * 4, 0);
        return result;
    }

    private void RenderNativePixels(int[] pixels, int w, int h, PixelRect region)
    {
        if (nativeBitmap == null || w != nativeWidth || h != nativeHeight)
        {
            nativeWidth = w;
            nativeHeight = h;
            nativeBitmap = new WriteableBitmap(w, h, 96, 96, PixelFormats.Bgr32, null);
            NativeDesktopImage.Source = nativeBitmap;
            if (nativeDrawn == 0 && IsActive && pages.Current == ClientPage.Workspace) FocusNativeView();
        }
        var rect = new Int32Rect(region.X, region.Y, region.Width, region.Height);
        nativeBitmap.WritePixels(rect, pixels, w * 4, rect.X, rect.Y);
        nativeSession?.Shown();
        nativeDrawn++;
    }

    private void HandleNativePhoneHostInput(int message, nint wp, nint lp)
    {
        if (nativeChoice == null || nativeSession is not { Active: true } item) return;
        if (message is 0x100 or 0x101 or 0x104 or 0x105)
        {
            bool press = message is 0x100 or 0x104;
            if ((int)wp == 0x1b && nativeCaptured) { ReleaseNativeCapture(); return; }
            if ((int)wp == 0x7a) { if (press) FullscreenClick(this, new RoutedEventArgs()); return; }
            item.Key((int)wp, press);
            return;
        }
        if (message is 0x8 or 0x1f or 0x215) { item.ReleaseKeys(); ReleaseNativeCapture(); return; }
        if (message is < 0x200 or > 0x20a || !GetClientRect(video.VideoHandle, out Vortice.RawRect bounds)) return;
        int x = (short)((long)lp & 65535), y = (short)((long)lp >> 16);
        int wheel = message == 0x20a ? Math.Sign((short)((long)wp >> 16)) : 0;
        if (wheel != 0)
        {
            var origin = new NativePoint();
            ClientToScreen(video.VideoHandle, ref origin);
            x -= origin.X;
            y -= origin.Y;
        }
        int next = ((int)wp & 1) | (((int)wp & 16) >> 3) | (((int)wp & 2) << 1);
        if (PhoneModes.Relative(nativeChoice.Mode))
        {
            if (!nativeCaptured) return;
            int dx = x - bounds.Right / 2, dy = y - bounds.Bottom / 2;
            if (message == 0x200 && dx == 0 && dy == 0) return;
            item.Relative(message == 0x200 ? dx : 0, message == 0x200 ? dy : 0, next, wheel);
            nativeMask = next;
            if (message == 0x200) CenterNativePointer();
            return;
        }
        int fitW = nativeRotation is 90 or 270 ? nativeHeight : nativeWidth;
        int fitH = nativeRotation is 90 or 270 ? nativeWidth : nativeHeight;
        if (!NativeGeometry.Map(x, y, bounds.Right, bounds.Bottom, fitW, fitH, nativeMask != 0, out int px, out int py)) return;
        if (nativeRotation != 0 && fitW > 0 && fitH > 0)
        {
            VideoRotation.InverseMap((float)px / Math.Max(1, fitW - 1), (float)py / Math.Max(1, fitH - 1), nativeRotation, out float rx, out float ry);
            px = (int)Math.Clamp(Math.Round(rx * Math.Max(1, nativeWidth - 1)), 0, Math.Max(0, nativeWidth - 1));
            py = (int)Math.Clamp(Math.Round(ry * Math.Max(1, nativeHeight - 1)), 0, Math.Max(0, nativeHeight - 1));
        }
        if (message == 0x204 && nativeChoice.Mode == "sdk" && item.Phone?.Keyboard == true) { SendNativePhoneKey(4); return; }
        if (message == 0x200 && nativeMask == 0 && next != 0) return;
        if (PhoneModes.Point(nativeChoice.Mode) && message == 0x200)
        {
            if (Environment.TickCount64 - nativeLastDexMove < 250) return;
            nativeLastDexMove = Environment.TickCount64;
        }
        nativeMask = next;
        item.Pointer(px, py, next, wheel);
    }

    private void ClearNativeButtons()
    {
        if (nativeMask != 0) nativeSession?.ReleaseInput();
        nativeMask = 0;
    }

    private void CenterNativePointer()
    {
        if (!nativeCaptured || !IsActive || !GetClientRect(video.VideoHandle, out Vortice.RawRect rect)) return;
        var p = new NativePoint { X = rect.Right / 2, Y = rect.Bottom / 2 };
        if (ClientToScreen(video.VideoHandle, ref p)) SetCursorPos(p.X, p.Y);
    }

    private void ReleaseNativeCapture()
    {
        if (nativeCaptured)
        {
            nativeCaptured = false;
            if (NativeCapturePointerButton != null) NativeCapturePointerButton.Content = "捕获鼠标";
            video.HideLocalPointer(false);
            nativeSession?.Relative(0, 0, 0);
        }
        ClearNativeButtons();
    }

    // 仅在会话开始、方向切回或本程序写回远端文本时刷新基线；窗口激活时不重置，从而支持跨窗口复制自动同步。
    private void CaptureNativeClipboardBaseline() => nativeClipboardNumber = GetClipboardSequenceNumber();
    private void SetNativeClipboardMode() =>
        nativeSession?.ClipboardMode((nativeClipboardDirection & 1) != 0, (nativeClipboardDirection & 2) != 0);

    private void UpdateNativeClipboardMenuUi()
    {
        if (NativeClipboardMode?.ContextMenu == null) return;
        foreach (var item in NativeClipboardMode.ContextMenu.Items.OfType<MenuItem>())
            if (item.Tag is string tag && int.TryParse(tag, out int d)) item.IsChecked = d == nativeClipboardDirection;
        NativeClipboardMode.Content = "剪贴板 · " + new[] { "手动", "仅发送", "仅接收", "双向" }[nativeClipboardDirection] + " ▾";
    }

    private void PollNativeClipboard(NativeSession item)
    {
        item.Clipboard?.Poll();
        if (!IsActive || pages.Current != ClientPage.Workspace || !item.Active || (nativeClipboardDirection & 1) == 0 || nativeSensitiveOpen)
            return;
        uint sequence = GetClipboardSequenceNumber();
        if (sequence == nativeClipboardNumber) return;
        if (OfferNativeClipboard(item, false)) nativeClipboardNumber = sequence;
    }

    private bool OfferNativeClipboard(NativeSession item, bool manual)
    {
        if (!IsActive || item.Clipboard == null || !item.Active || !item.Connected) return true;
        try
        {
            if (Clipboard.ContainsText(TextDataFormat.UnicodeText))
                item.Clipboard.Offer(Clipboard.GetText(TextDataFormat.UnicodeText), manual);
            else
            {
                item.Clipboard.Retire();
                if (manual) NativeSessionState.Text = "本地剪贴板没有纯文本";
            }
            return true;
        }
        catch (COMException)
        {
            if (manual) NativeSessionState.Text = "本地剪贴板正忙，请稍后重试";
            return false;
        }
        catch (Exception ex)
        {
            NativeSessionState.Text = ex.Message;
            return true;
        }
    }

    private void PromptNativeSensitiveClipboard(NativeSession item, SensitiveClipboardRequest req)
    {
        Dispatcher.BeginInvoke(new Action(() =>
        {
            if (closed || nativeSession != item || item.Clipboard is not { } clip || nativeSensitiveOpen) return;
            nativeSensitiveOpen = true;
            try
            {
                var dialog = new NativeSensitiveWindow(this, item.Profile.Label, req);
                dialog.ShowDialog();
                if (!closed && nativeSession == item)
                    clip.ApproveSensitive(req.Revision, dialog.Approved);
            }
            finally
            {
                nativeSensitiveOpen = false;
                FocusNativeView();
            }
        }));
    }

    private void ReceiveNativeClipboard(NativeSession item, string text)
    {
        var clip = item.Clipboard!;
        uint before = GetClipboardSequenceNumber();
        int revision = clip.Revision;
        _ = Dispatcher.InvokeAsync(async () =>
        {
            for (int i = 0; i < 4; i++)
            {
                if (closed || nativeSession != item || !IsActive || !item.Connected || !clip.IsCurrent(revision)) return;
                if (before != GetClipboardSequenceNumber())
                {
                    NativeSessionState.Text = "本地已复制新内容，远端文本可手动取回";
                    return;
                }
                try
                {
                    Clipboard.SetText(text.Replace("\n", "\r\n"), TextDataFormat.UnicodeText);
                    CaptureNativeClipboardBaseline();
                    clip.Written(revision, text);
                    NativeSessionState.Text = "已取回远端文本";
                    return;
                }
                catch (COMException) { await Task.Delay(40 * (i + 1)); }
                catch (Exception ex) { NativeSessionState.Text = ex.Message; return; }
            }
            NativeSessionState.Text = "本地剪贴板忙，请点取回远端文本重试";
        }, DispatcherPriority.Normal);
    }

    private async void NativeDisconnectClick(object sender, RoutedEventArgs e) => await DisconnectNativeAsync();
    private void NativePauseClick(object sender, RoutedEventArgs e)
    {
        if (nativeSession == null) return;
        ReleaseNativeCapture();
        nativeSession.Pause(!nativeSession.Paused);
        NativePauseButton.Content = nativeSession.Paused ? "恢复输入" : "暂停输入";
        NativeClipboardMode.IsEnabled = !nativeSession.Paused;
        if (nativeSession.Paused) ClearNativeIme();
        FocusNativeView();
    }
    private void NativeZoomClick(object sender, RoutedEventArgs e)
    {
        nativeOriginalZoom = !nativeOriginalZoom;
        NativeZoomButton.Content = nativeOriginalZoom ? "适应窗口" : "原始大小";
        NativeDesktopView.VerticalScrollBarVisibility = NativeDesktopView.HorizontalScrollBarVisibility =
            nativeOriginalZoom ? ScrollBarVisibility.Auto : ScrollBarVisibility.Disabled;
        NativeDesktopImage.Stretch = nativeOriginalZoom ? Stretch.None : Stretch.Uniform;
        FocusNativeView();
    }
    private void NativeKeysClick(object sender, RoutedEventArgs e) { nativeSession?.Chord(17, 18, 46); FocusNativeView(); }
    private void NativeClipboardMenuClick(object sender, RoutedEventArgs e)
    {
        var menu = NativeClipboardMode.ContextMenu;
        menu.PlacementTarget = NativeClipboardMode;
        menu.IsOpen = true;
    }
    private void NativeClipboardDirection(object sender, RoutedEventArgs e)
    {
        if (sender is not MenuItem selected || !int.TryParse(selected.Tag as string, out int direction)) return;
        nativeClipboardDirection = direction;
        UpdateNativeClipboardMenuUi();
        SetNativeClipboardMode();
        FocusNativeView();
    }
    private void NativePasteClick(object sender, RoutedEventArgs e)
    {
        if (nativeSession != null) OfferNativeClipboard(nativeSession, true);
        FocusNativeView();
    }
    private void NativeCopyClick(object sender, RoutedEventArgs e)
    {
        try { if (nativeSession is { Active: true } item) item.Clipboard?.Fetch(); }
        catch (Exception ex) { NativeSessionState.Text = ex.Message; }
        FocusNativeView();
    }
    private void NativeCapturePointerClick(object sender, RoutedEventArgs e)
    {
        if (nativeCaptured) { ReleaseNativeCapture(); return; }
        if (nativeSession?.Phone is not { } phone || (!phone.Enabled && !phone.Calibrating)) return;
        FocusNativeView();
        nativeCaptured = true;
        NativeCapturePointerButton.Content = "Esc 释放鼠标";
        video.HideLocalPointer(true);
        CenterNativePointer();
    }
    private void NativePhoneBackClick(object sender, RoutedEventArgs e) => SendNativePhoneKey(4);
    private void NativePhoneHomeClick(object sender, RoutedEventArgs e) => SendNativePhoneKey(3);
    private void NativePhoneRecentClick(object sender, RoutedEventArgs e) => SendNativePhoneKey(187);
    private void SendNativePhoneKey(int code)
    {
        nativeSession?.Phone?.Key(code, true);
        nativeSession?.Phone?.Key(code, false);
        FocusNativeView();
    }
    private void NativeCalibrateClick(object sender, RoutedEventArgs e) { nativeSession?.Phone?.Calibrate(); FocusNativeView(); }

    private async void NativeSwitchScreenClick(object sender, RoutedEventArgs e)
    {
        if (nativeSwitching || nativeChoice == null || NativeScreenChoice.SelectedIndex < 0 || NativeModeChoice.SelectedIndex < 0)
            return;
        var next = nativeViewerScreens[NativeScreenChoice.SelectedIndex];
        string? preview = nativeChoice.Preview == next.Id ? nativeChoice.Screen : nativeChoice.Preview;
        nativeChoice = nativeChoice with { Screen = next.Id, Mode = next.Modes[NativeModeChoice.SelectedIndex], Preview = preview };
        nativeSwitching = true;
        NativeSwitchScreenButton.IsEnabled = false;
        try
        {
            ReleaseNativeCapture();
            nativeSession?.Phone?.RequestSwitch();
            nativeSession?.Dispose();
            if (nativeRunning != null) await nativeRunning;
            if (!closed) BeginNativeSession("");
            else nativeActiveProfile?.PhoneLogin?.Dispose();
        }
        catch (Exception ex)
        {
            nativeActiveProfile?.PhoneLogin?.Dispose();
            NativeSessionState.Text = ex.Message;
        }
        finally
        {
            nativeSwitching = false;
            NativeSwitchScreenButton.IsEnabled = true;
        }
    }
}
