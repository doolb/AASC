using Android.App;
using Android.Graphics;
using Android.OS;
using Android.Views;
using Android.Views.InputMethods;
using Android.Hardware.Input;
using Android.Widget;
using System.Net;
using System.Net.Sockets;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

[Activity(Label = "Virtual Desktop 直连", MainLauncher = false, Exported = true)]
public sealed class MainActivity : Activity
{
    private EditText address = null!;
    private EditText account = null!;
    private TextView status = null!;
    private TextView metricsView = null!;
    private LinearLayout controls = null!;
    private AspectSurfaceView surface = null!;
    private Button menu = null!;
    private HorizontalScrollView keyBar = null!;
    private HorizontalScrollView actionsScroll = null!;
    private VirtualPadView virtualPad = null!;
    private ImeEditText ime = null!;
    private ScaleGestureDetector? scaleDetector;
    private DirectSession? session;
    private PerformanceMonitor? metrics;
    private bool connected;
    private bool allowFeedback;
    private bool directTouch = true, touchMoved, scaling;
    private float lastX, lastY, startX, startY, zoom = 1, pinchX, pinchY;
    private long touchStarted;
    private int touchGeneration;
    private short physicalButtons, virtualButtons, physicalLx, physicalLy, physicalRx, physicalRy, virtualLx, virtualLy, virtualRx, virtualRy;
    private byte physicalLt, physicalRt, virtualLt, virtualRt;
    private string? inputError;
    private InputManager? inputManager;
    private DeviceListener? deviceListener;
    private readonly HashSet<ushort> physicalKeys = new();

    protected override void OnCreate(Bundle? state)
    {
        base.OnCreate(state);
        var root = new FrameLayout(this); root.SetBackgroundColor(Color.Black);
        surface = new AspectSurfaceView(this) { Clickable = true, FocusableInTouchMode = true };
        root.AddView(surface, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MatchParent, ViewGroup.LayoutParams.MatchParent, GravityFlags.Center));
        virtualPad = new VirtualPadView(this) { Visibility = ViewStates.Gone };
        virtualPad.Changed = (buttons, lx, ly, rx, ry, lt, rt) => { virtualButtons = buttons; virtualLx = lx; virtualLy = ly; virtualRx = rx; virtualRy = ry; virtualLt = lt; virtualRt = rt; SendGamepad(); };
        root.AddView(virtualPad, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MatchParent, ViewGroup.LayoutParams.MatchParent));
        controls = new LinearLayout(this) { Orientation = Orientation.Vertical };
        controls.SetBackgroundColor(Color.White);
        address = new EditText(this) { Hint = "Streamer IPv4 地址" }; address.SetSingleLine(true);
        account = new EditText(this) { Hint = "账号" }; account.SetSingleLine(true);
        address.SetTextColor(Color.Black); address.SetHintTextColor(Color.DarkGray);
        account.SetTextColor(Color.Black); account.SetHintTextColor(Color.DarkGray);
        address.Text=Intent?.GetStringExtra("address")??"";account.Text=Intent?.GetStringExtra("account")??"";
        var buttons = new LinearLayout(this) { Orientation = Orientation.Horizontal };
        var connect = new Button(this) { Text = "连接" };
        var disconnect = new Button(this) { Text = "断开" };
        var keyboard = new Button(this) { Text = "键盘" };
        var keys = new Button(this) { Text = "按键" };
        var pad = new Button(this) { Text = "手柄" };
        var mode = new Button(this) { Text = "模式：触控" };
        var resetZoom = new Button(this) { Text = "重置缩放" };
        status = new TextView(this) { Text = "等待连接" }; status.SetTextColor(Color.Black);
        metricsView = new TextView(this) { Text = "帧率：--  网络往返：--", Visibility = ViewStates.Gone, TextSize = 11 };
        metricsView.SetTextColor(Color.White); metricsView.SetBackgroundColor(Color.Argb(180, 0, 0, 0)); metricsView.SetPadding(6, 3, 6, 3);
        buttons.AddView(connect); buttons.AddView(disconnect);
        controls.AddView(address); controls.AddView(account); controls.AddView(buttons); controls.AddView(status);
        var actions = new LinearLayout(this) { Orientation = Orientation.Horizontal };
        actions.AddView(keyboard); actions.AddView(keys); actions.AddView(pad); actions.AddView(mode); actions.AddView(resetZoom);
        actionsScroll = new HorizontalScrollView(this) { Visibility = ViewStates.Gone }; actionsScroll.AddView(actions); controls.AddView(actionsScroll);
        root.AddView(controls, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MatchParent, ViewGroup.LayoutParams.WrapContent, GravityFlags.Top));
        root.AddView(metricsView, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.WrapContent, ViewGroup.LayoutParams.WrapContent, GravityFlags.Top | GravityFlags.Right));
        keyBar = new HorizontalScrollView(this) { Visibility = ViewStates.Gone };
        var keyRow = new LinearLayout(this) { Orientation = Orientation.Horizontal };
        foreach (var pair in new (string Label, ushort Code)[] { ("Esc", 1), ("Tab", 15), ("Ctrl", 29), ("Shift", 42), ("Alt", 56), ("W", 17), ("A", 30), ("S", 31), ("D", 32), ("空格", 57), ("回车", 28), ("↑", 57416), ("↓", 57424), ("←", 57419), ("→", 57421) })
        {
            var key = new Button(this) { Text = pair.Label }; key.SetAllCaps(false);
            key.Touch += (_, args) => { if (args.Event == null) return; if (args.Event.ActionMasked == MotionEventActions.Down) session?.Key(pair.Code, true); if (args.Event.ActionMasked is MotionEventActions.Up or MotionEventActions.Cancel) session?.Key(pair.Code, false); args.Handled = true; };
            keyRow.AddView(key);
        }
        foreach (var pair in new (string Label, int Kind)[] { ("左键", 1), ("右键", 2), ("中键", 3) })
        {
            var button = new Button(this) { Text = pair.Label };
            button.Touch += (_, args) =>
            {
                if (args.Event == null) return;
                if (args.Event.ActionMasked is MotionEventActions.Down or MotionEventActions.Up or MotionEventActions.Cancel)
                {
                    var pressed = args.Event.ActionMasked == MotionEventActions.Down;
                    session?.Mouse(0, 0, pressed && pair.Kind == 1, pressed && pair.Kind == 2, pressed && pair.Kind == 3);
                }
                args.Handled = true;
            };
            keyRow.AddView(button);
        }
        foreach (var pair in new (string Label, int Scroll)[] { ("滚↑", 1), ("滚↓", -1) })
        { var button = new Button(this) { Text = pair.Label }; button.Click += (_, _) => session?.Mouse(0, 0, false, false, false, pair.Scroll); keyRow.AddView(button); }
        keyBar.AddView(keyRow); root.AddView(keyBar, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.WrapContent, ViewGroup.LayoutParams.WrapContent, GravityFlags.Bottom | GravityFlags.CenterHorizontal));
        menu = new Button(this) { Text = "菜单", Visibility = ViewStates.Gone, TextSize = 11 }; menu.SetAllCaps(false); menu.SetPadding(0, 0, 0, 0);
        var density = Resources?.DisplayMetrics?.Density ?? 1;
        root.AddView(menu, new FrameLayout.LayoutParams((int)(60 * density), (int)(40 * density), GravityFlags.Top | GravityFlags.Left));
        ime = new ImeEditText(this) { Alpha = 0.01f, FocusableInTouchMode = true };
        root.AddView(ime, new FrameLayout.LayoutParams(1, 1, GravityFlags.Bottom));
        SetContentView(root);
        inputManager = GetSystemService(InputService) as InputManager;
        deviceListener = new DeviceListener(this); inputManager?.RegisterInputDeviceListener(deviceListener, null);
        menu.Click += (_, _) => { if (connected) controls.Visibility = controls.Visibility == ViewStates.Visible ? ViewStates.Gone : ViewStates.Visible; };
        keyboard.Click += (_, _) => { ime.RequestFocus(); ((InputMethodManager?)GetSystemService(InputMethodService))?.ShowSoftInput(ime, ShowFlags.Implicit); controls.Visibility = ViewStates.Gone; };
        ime.TextCommitted = SendText; ime.DeleteRequested = () => _ = TapKey(14);
        keys.Click += (_, _) => { keyBar.Visibility = keyBar.Visibility == ViewStates.Visible ? ViewStates.Gone : ViewStates.Visible; controls.Visibility = ViewStates.Gone; };
        pad.Click += (_, _) => { virtualPad.Visibility = virtualPad.Visibility == ViewStates.Visible ? ViewStates.Gone : ViewStates.Visible; if (virtualPad.Visibility == ViewStates.Gone) { virtualButtons = virtualLx = virtualLy = virtualRx = virtualRy = 0; virtualLt = virtualRt = 0; SendGamepad(); } controls.Visibility = ViewStates.Gone; };
        mode.Click += (_, _) => { session?.Pointer(0, 0, false, false); directTouch = !directTouch; mode.Text = directTouch ? "模式：触控" : "模式：鼠标"; controls.Visibility = ViewStates.Gone; };
        resetZoom.Click += (_, _) => { zoom = 1; surface.ScaleX = surface.ScaleY = 1; surface.TranslationX = surface.TranslationY = 0; controls.Visibility = ViewStates.Gone; };
        scaleDetector = new ScaleGestureDetector(this, new ScaleListener(this));
        surface.Touch += HandleSurfaceTouch;
        connect.Click += async (_, _) =>
        {
            if (session != null) return;
            if (!IPAddress.TryParse(address.Text, out var ip) || ip.AddressFamily != AddressFamily.InterNetwork || string.IsNullOrWhiteSpace(account.Text))
            { status.Text = "请填写 IPv4 地址和账号"; return; }
            if (surface.Holder?.Surface is not { IsValid: true } target) { status.Text = "画面尚未准备好"; return; }
            var username = account.Text!.Trim();
            inputError = null;
            DirectSession? current = null;
            var codecName = "--";
            PerformanceMonitor? monitor = null;
            current = new DirectSession(target,
                text => RunOnUiThread(() => { if (ReferenceEquals(session, current)) { status.Text = text; if (text.StartsWith("输入通道错误", StringComparison.Ordinal)) inputError = text; } }),
                (codec, width, height) => RunOnUiThread(() =>
                {
                    if (!ReferenceEquals(session, current)) return;
                    codecName = codec; surface.SetVideoSize(width, height); SetConnected(true);
                }),
                decodeUs => monitor?.FramePresented(decodeUs),
                bytes => monitor?.AddPayload(bytes));
            current.Feedback = (left, right) => RunOnUiThread(() => { if(ReferenceEquals(session,current))ApplyVibration(left,right); });
            session = current;
            monitor = new PerformanceMonitor(ip, (fps, rtt, decode, mbps) => RunOnUiThread(() =>
            {
                if (ReferenceEquals(session, current)) metricsView.Text = $"{codecName}  {fps:F1} FPS  网络：{(rtt.HasValue ? $"{rtt} ms" : "不可用")}  解码：{(decode.HasValue ? $"{decode:F1} ms" : "--")}  载荷：{mbps:F1} Mbps" + (inputError == null ? "" : "  " + inputError);
            }));
            metrics = monitor;
            try { await Task.Run(async () => { VendorLoader.Initialize(Assets!, CacheDir!.AbsolutePath, FilesDir!.AbsolutePath); await current.RunAsync(ip, username); }); }
            catch (System.OperationCanceledException) { }
            catch (Exception ex) { if (ReferenceEquals(session, current)) status.Text = "连接结束：" + ex.GetBaseException().Message; }
            finally { if (ReferenceEquals(session, current)) StopSession(); }
        };
        disconnect.Click += (_, _) => { StopSession(); status.Text = "已断开"; };
    }

    private void SetConnected(bool value)
    {
        connected = value;
        controls.Visibility = value ? ViewStates.Gone : ViewStates.Visible;
        metricsView.Visibility = value ? ViewStates.Visible : ViewStates.Gone;
        actionsScroll.Visibility = value ? ViewStates.Visible : ViewStates.Gone;
        menu.Visibility = value ? ViewStates.Visible : ViewStates.Gone;
        if (!value) { keyBar.Visibility = ViewStates.Gone; virtualPad.Visibility = ViewStates.Gone; zoom = 1; surface.ScaleX = surface.ScaleY = 1; surface.TranslationX = surface.TranslationY = 0; }
        if (value) { surface.RequestFocus(); ActionBar?.Hide(); Window?.AddFlags(WindowManagerFlags.KeepScreenOn); Window?.SetFlags(WindowManagerFlags.Fullscreen, WindowManagerFlags.Fullscreen); }
        else { Window?.ClearFlags(WindowManagerFlags.Fullscreen | WindowManagerFlags.KeepScreenOn); ActionBar?.Show(); }
    }

    private void StopSession()
    {
        var current = session; session = null; metrics?.Dispose(); metrics = null;
        physicalKeys.Clear(); physicalButtons = virtualButtons = physicalLx = physicalLy = physicalRx = physicalRy = virtualLx = virtualLy = virtualRx = virtualRy = 0;
        physicalLt = physicalRt = virtualLt = virtualRt = 0;
        SetConnected(false); current?.Dispose();
    }

    private sealed class DeviceListener : Java.Lang.Object, InputManager.IInputDeviceListener
    {
        private readonly MainActivity owner;
        public DeviceListener(MainActivity owner) { this.owner = owner; }
        public void OnInputDeviceAdded(int deviceId) { }
        public void OnInputDeviceChanged(int deviceId) { }
        public void OnInputDeviceRemoved(int deviceId)
        {
            foreach (var code in owner.physicalKeys) owner.session?.Key(code, false);
            owner.physicalKeys.Clear(); owner.physicalButtons = owner.physicalLx = owner.physicalLy = owner.physicalRx = owner.physicalRy = 0;
            owner.physicalLt = owner.physicalRt = 0; owner.SendGamepad();
        }
    }

    private sealed class ScaleListener : ScaleGestureDetector.SimpleOnScaleGestureListener
    {
        private readonly MainActivity owner;
        public ScaleListener(MainActivity owner) { this.owner = owner; }
        public override bool OnScale(ScaleGestureDetector detector)
        {
            owner.scaling = true; owner.zoom = Math.Clamp(owner.zoom * detector.ScaleFactor, 1, 4);
            owner.surface.ScaleX = owner.surface.ScaleY = owner.zoom; return true;
        }
    }
    private async void HandleSurfaceTouch(object? sender, View.TouchEventArgs args)
    {
        var e = args.Event; if (!connected || e == null) return;
        args.Handled = true;
        scaleDetector?.OnTouchEvent(e);
        if (e.PointerCount > 1)
        {
            var centerX = (e.GetX(0) + e.GetX(1)) / 2; var centerY = (e.GetY(0) + e.GetY(1)) / 2;
            if (e.ActionMasked == MotionEventActions.PointerDown) { pinchX = centerX; pinchY = centerY; }
            else if (e.ActionMasked == MotionEventActions.Move && zoom > 1)
            {
                var limitX = surface.Width * (zoom - 1) / 2; var limitY = surface.Height * (zoom - 1) / 2;
                surface.TranslationX = Math.Clamp(surface.TranslationX + (centerX - pinchX) * zoom, -limitX, limitX);
                surface.TranslationY = Math.Clamp(surface.TranslationY + (centerY - pinchY) * zoom, -limitY, limitY);
                pinchX = centerX; pinchY = centerY;
            }
            scaling = true; session?.Pointer(0, 0, false, false); args.Handled = true; return;
        }
        var x = e.GetX(); var y = e.GetY();
        switch (e.ActionMasked)
        {
            case MotionEventActions.Down:
                scaling = false; touchMoved = false; startX = lastX = x; startY = lastY = y;
                touchStarted = System.Diagnostics.Stopwatch.GetTimestamp(); touchGeneration++;
                global::Android.Util.Log.Debug("VDClient", $"指针落点 {x:F0},{y:F0} 画面 {surface.Width}x{surface.Height} 模式={(directTouch ? "触控" : "鼠标")}");
                if (directTouch) session?.Pointer(x / Math.Max(1, surface.Width), y / Math.Max(1, surface.Height), true, true);
                break;
            case MotionEventActions.Move:
                if (Math.Abs(x - startX) + Math.Abs(y - startY) > 12) touchMoved = true;
                if (!scaling)
                {
                    if (directTouch) session?.Pointer(x / Math.Max(1, surface.Width), y / Math.Max(1, surface.Height), true, true);
                    else session?.Mouse(x - lastX, y - lastY, false, false, false);
                }
                lastX = x; lastY = y; break;
            case MotionEventActions.Up:
                if (!scaling)
                {
                    if (directTouch)
                    {
                        var current = session; var generation = touchGeneration;
                        var wait = 50 - System.Diagnostics.Stopwatch.GetElapsedTime(touchStarted).TotalMilliseconds;
                        if (wait > 0) await Task.Delay(TimeSpan.FromMilliseconds(wait));
                        if (generation == touchGeneration && ReferenceEquals(session, current)) current?.Pointer(x / Math.Max(1, surface.Width), y / Math.Max(1, surface.Height), true, false);
                    }
                    else if (!touchMoved) { var current = session; current?.Mouse(0, 0, true, false, false); await Task.Delay(50); if (ReferenceEquals(session, current)) current?.Mouse(0, 0, false, false, false); }
                }
                scaling = false; break;
            case MotionEventActions.Cancel: session?.Pointer(0, 0, false, false); scaling = false; break;
        }
    }
    private async Task TapKey(ushort code)
    {
        var current = session; current?.Key(code, true); await Task.Delay(50);
        if (ReferenceEquals(session, current)) current?.Key(code, false);
    }
    private async void SendText(string text)
    {
        foreach (var character in text)
        {
            var (code, shift) = AndroidKeyMap.Character(character);
            if (code == 0) { RunOnUiThread(() => Toast.MakeText(this, "当前软键盘仅支持 PC 基础字符", ToastLength.Short)?.Show()); continue; }
            if (shift) session?.Key(42, true); await TapKey(code); if (shift) session?.Key(42, false);
        }
    }
    private static short AxisValue(float value) => Math.Abs(value) < .12f ? (short)0 : (short)(Math.Clamp(value, -1, 1) * short.MaxValue);
    private void SendGamepad() => session?.Gamepad(unchecked((short)(physicalButtons | virtualButtons)), virtualLx != 0 ? virtualLx : physicalLx, virtualLy != 0 ? virtualLy : physicalLy, virtualRx != 0 ? virtualRx : physicalRx, virtualRy != 0 ? virtualRy : physicalRy, Math.Max(physicalLt, virtualLt), Math.Max(physicalRt, virtualRt));

    public override bool DispatchKeyEvent(KeyEvent? e)
    {
        if (connected && e != null && e.Action is KeyEventActions.Down or KeyEventActions.Up)
        {
            var down = e.Action == KeyEventActions.Down;
            if (((e.Source & InputSourceType.Gamepad) == InputSourceType.Gamepad) || ((e.Source & InputSourceType.Joystick) == InputSourceType.Joystick))
            {
                var flag = e.KeyCode switch { Keycode.ButtonA => 4096, Keycode.ButtonB => 8192, Keycode.ButtonX => 16384, Keycode.ButtonY => 32768, Keycode.ButtonL1 => 256, Keycode.ButtonR1 => 512, Keycode.ButtonStart => 16, Keycode.ButtonSelect => 32, Keycode.ButtonThumbl => 64, Keycode.ButtonThumbr => 128, Keycode.DpadUp => 1, Keycode.DpadDown => 2, Keycode.DpadLeft => 4, Keycode.DpadRight => 8, _ => 0 };
                if (flag != 0) { var current = unchecked((ushort)physicalButtons); physicalButtons = unchecked((short)(down ? current | flag : current & ~flag)); SendGamepad(); return true; }
            }
            if (!ime.HasFocus && !address.HasFocus && !account.HasFocus)
            {
                var code = AndroidKeyMap.Scan(e.KeyCode);
                if (code != 0) { if (e.RepeatCount == 0 || !down) { if (down) physicalKeys.Add(code); else physicalKeys.Remove(code); session?.Key(code, down); } return true; }
            }
        }
        return base.DispatchKeyEvent(e);
    }
    public override bool DispatchGenericMotionEvent(MotionEvent? e)
    {
        if (connected && e != null && (e.Source & InputSourceType.Mouse) == InputSourceType.Mouse)
        {
            if (e.ActionMasked == MotionEventActions.Scroll)
            { session?.Mouse(0, 0, false, false, false, Math.Sign(e.GetAxisValue(Axis.Vscroll))); return true; }
            if (e.ActionMasked is MotionEventActions.HoverMove or MotionEventActions.Move or MotionEventActions.ButtonPress or MotionEventActions.ButtonRelease)
            {
                var location = new int[2]; surface.GetLocationOnScreen(location);
                var width = Math.Max(1, surface.Width * surface.ScaleX); var height = Math.Max(1, surface.Height * surface.ScaleY);
                var x = (e.RawX - location[0]) / width; var y = (e.RawY - location[1]) / height;
                var flags = (int)e.ButtonState;
                session?.Pointer(x, y, true, (flags & 1) != 0, (flags & 2) != 0);
                return true;
            }
        }
        if (connected && e != null && e.ActionMasked == MotionEventActions.Move && (e.Source & InputSourceType.Joystick) == InputSourceType.Joystick)
        {
            physicalLx = AxisValue(e.GetAxisValue(Axis.X)); physicalLy = AxisValue(-e.GetAxisValue(Axis.Y));
            physicalRx = AxisValue(e.GetAxisValue(Axis.Z)); physicalRy = AxisValue(-e.GetAxisValue(Axis.Rz));
            physicalLt = (byte)(Math.Clamp(e.GetAxisValue(Axis.Ltrigger), 0, 1) * 255); physicalRt = (byte)(Math.Clamp(e.GetAxisValue(Axis.Rtrigger), 0, 1) * 255);
            SendGamepad(); return true;
        }
        return base.DispatchGenericMotionEvent(e);
    }
    protected override void OnResume(){base.OnResume();allowFeedback=true;}
    protected override void OnPause()
    {
        allowFeedback=false;ApplyVibration(0,0);
        if (connected) { session?.ReleaseInput(); physicalKeys.Clear(); physicalButtons = virtualButtons = physicalLx = physicalLy = physicalRx = physicalRy = virtualLx = virtualLy = virtualRx = virtualRy = 0; physicalLt = physicalRt = virtualLt = virtualRt = 0; }
        base.OnPause();
    }
    private void ApplyVibration(float left, float right)
    {
        // 优先物理输入设备振动器；短脉冲在丢帧、断线时自然归零。
        if(!allowFeedback&&(left>0||right>0))return;
        int strength = (int)(Math.Clamp(Math.Max(left, right), 0, 1) * 255);
        foreach (int id in InputDevice.GetDeviceIds()??Array.Empty<int>()) {
            using var device = InputDevice.GetDevice(id);
            var vibrator = device?.Vibrator;
            if (vibrator?.HasVibrator != true) continue;
            if (strength == 0) vibrator.Cancel();
            else vibrator.Vibrate(VibrationEffect.CreateOneShot(120, strength));
        }
    }
    protected override void OnDestroy() { ApplyVibration(0,0); inputManager?.UnregisterInputDeviceListener(deviceListener); deviceListener?.Dispose(); StopSession(); base.OnDestroy(); }
}
