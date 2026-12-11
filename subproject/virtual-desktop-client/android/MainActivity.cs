using Android.App;
using Android.Content;
using Android.Graphics;
using Android.OS;
using Android.Views;
using Android.Views.InputMethods;
using Android.Hardware.Input;
using Android.Widget;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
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
    private ScrollView keyBar = null!;
    private VirtualPadView virtualPad = null!;
    private ScrollView centerScroll = null!;
    private ImeEditText ime = null!;
    private ScaleGestureDetector? scaleDetector;
    private DirectSession? session;
    private KeyMappingController? keyMapping;
    private KeyInputArbiter? keyArbiter;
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
    private PluginSessionClient? auxPlugin;
    private Button clipPullButton = null!, clipPushButton = null!, clipImagePullButton = null!, clipImagePushButton = null!, pointerModeButton = null!;
    private Switch clipSyncSwitch = null!;
    private bool auxPluginReady, auxTextSupported, auxClipboardSupported, auxClipboardImageSupported, pendingClipboardImagePull, pointerTouchMode;
    private string? lastSyncedClipboard, lastSyncedClipboardImageHash, pendingClipboardPullId;
    private bool tunnelMode;
    private bool tunnelPreparing;
    private EditText? tunnelPort,tunnelFingerprint,tunnelPassword,tunnelRelayUrl,tunnelRelayFingerprint,tunnelHostId,tunnelStun;
    private TextView? tunnelCertificateStatus;
    private global::Android.Net.Uri? tunnelCertificateUri;
    private const int SelectTunnelCertificate=47091;

    protected override void OnCreate(Bundle? state)
    {
        base.OnCreate(state);
        keyArbiter=new KeyInputArbiter((code,down)=>session?.Key((ushort)code,down));
        tunnelMode=Intent?.GetBooleanExtra("tunnel",false)==true;
        ActionBar?.Hide();var ui=new NativeUi(this);
        var root=new LinearLayout(this){Orientation=Orientation.Vertical};root.SetBackgroundColor(Color.ParseColor(ClientUi.Background));
        var header=ui.Row();header.SetPadding(ui.Dp(10),ui.Dp(5),ui.Dp(10),ui.Dp(5));
        header.AddView(ui.Button("‹ 设备",()=>{StopSession();Finish();}),new LinearLayout.LayoutParams(-2,-2));header.AddView(ui.Text("远控工作台",18),new LinearLayout.LayoutParams(0,-2,1));
        menu=ui.Button("☰",()=>{});menu.ContentDescription="控制中心";header.Visibility=ViewStates.Gone;root.AddView(header);
        status=ui.Text("准备连接原协议视频",12,"#66758C");status.SetPadding(ui.Dp(14),0,ui.Dp(14),ui.Dp(5));root.AddView(status);
        var picture=new FrameLayout(this);picture.SetBackgroundColor(Color.Black);root.AddView(picture,new LinearLayout.LayoutParams(-1,0,1));
        surface=new AspectSurfaceView(this){Clickable=true,FocusableInTouchMode=true};picture.AddView(surface,new FrameLayout.LayoutParams(-1,-1,GravityFlags.Center));
        virtualPad=new VirtualPadView(this){Visibility=ViewStates.Gone};virtualPad.Changed=(buttons,lx,ly,rx,ry,lt,rt)=>{virtualButtons=buttons;virtualLx=lx;virtualLy=ly;virtualRx=rx;virtualRy=ry;virtualLt=lt;virtualRt=rt;SendGamepad();};picture.AddView(virtualPad,new FrameLayout.LayoutParams(-1,-1));
        picture.AddView(menu,new FrameLayout.LayoutParams(ui.Dp(52),ui.Dp(48),GravityFlags.Left|GravityFlags.Top){LeftMargin=ui.Dp(8),TopMargin=ui.Dp(8)});
        metricsView=ui.Text("帧率：--  网络往返：--",11,"#66758C");metricsView.Visibility=ViewStates.Gone;root.AddView(metricsView);
        controls=ui.Column();controls.SetPadding(ui.Dp(14),ui.Dp(6),ui.Dp(14),ui.Dp(10));controls.AddView(ui.Text("控制中心",19));controls.AddView(ui.Button("返回设备",()=>{StopSession();Finish();}));
        var groups=new Dictionary<string,LinearLayout>();var tabs=ui.Grid(controls,2);
        foreach(var pair in new[]{("画面 / 声音","media"),("键盘 / 鼠标","input"),("手柄","gamepad"),("设备","device")})
            ui.Cell(tabs,ui.Button(pair.Item1,()=>{ReleaseControls();foreach(var group in groups)group.Value.Visibility=group.Key==pair.Item2?ViewStates.Visible:ViewStates.Gone;}),136);
        foreach(string name in new[]{"media","input","gamepad","device"}){var panel=ui.Column();panel.Visibility=name=="media"?ViewStates.Visible:ViewStates.Gone;groups[name]=panel;controls.AddView(panel);}
        var devicePanel=groups["device"];address=ui.Field(devicePanel,"宿主地址",Intent?.GetStringExtra("address")??"");account=ui.Field(devicePanel,"原厂账号",Intent?.GetStringExtra("account")??"");
        if(tunnelMode){
            devicePanel.AddView(ui.Text("原协议 UDP 聚合认证",16));
            tunnelPort=ui.Field(devicePanel,"聚合网关 TCP 端口","38961");tunnelPort.InputType=global::Android.Text.InputTypes.ClassNumber;
            tunnelFingerprint=ui.Field(devicePanel,"网关证书 SHA-256 指纹");
            devicePanel.AddView(ui.Button("选择设备证书 PFX",()=>{
                var picker=new Intent(Intent.ActionOpenDocument);picker.AddCategory(Intent.CategoryOpenable);picker.SetType("*/*");StartActivityForResult(picker,SelectTunnelCertificate);
            }));
            tunnelCertificateStatus=ui.Text("尚未选择设备证书",12,"#66758C");devicePanel.AddView(tunnelCertificateStatus);
            tunnelPassword=ui.Field(devicePanel,"证书密码（不保存）",secret:true);
            tunnelRelayUrl=ui.Field(devicePanel,"Relay 目录 WSS 地址（可选）");
            tunnelRelayFingerprint=ui.Field(devicePanel,"Relay 证书 SHA-256 指纹（可选）");
            tunnelHostId=ui.Field(devicePanel,"宿主设备证书 SHA-256 指纹（Relay 授权时填写）");
            tunnelStun=ui.Field(devicePanel,"STUN 地址（内网可留空）");
        }
        var buttons=ui.Row();var connect=ui.Button("连接",()=>{},true);var disconnect=ui.Button("断开",()=>{});buttons.AddView(connect,new LinearLayout.LayoutParams(0,-2,1));buttons.AddView(disconnect,new LinearLayout.LayoutParams(0,-2,1));devicePanel.AddView(buttons);
        var keyboard=ui.Button("系统键盘",()=>{});var keys=ui.Button("快捷键",()=>{});var pad=ui.Button("虚拟手柄",()=>{});var mode=ui.Button("模式：触控",()=>{});var resetZoom=ui.Button("重置缩放",()=>{});
        groups["media"].AddView(ui.Text("声音通过系统音量调节，视频使用原协议原生播放。",12,"#66758C"));groups["media"].AddView(resetZoom);
        clipPullButton = ui.Button("读取宿主剪贴板并复制", () => { pendingClipboardPullId = Guid.NewGuid().ToString("N"); _ = SendAuxAsync(new { type = "clipboard.get", id = pendingClipboardPullId }); });
        clipPushButton = ui.Button("发送本机剪贴板到宿主", PushLocalClipboard);
        clipImagePullButton = ui.Button("读取宿主图片并复制", () => { if (!auxClipboardImageSupported) return; pendingClipboardImagePull = true; _ = SendAuxAsync(new { type = "clipboard.image.get", id = Guid.NewGuid().ToString("N") }); });
        clipImagePushButton = ui.Button("发送本机图片到宿主", PushLocalClipboardImage);
        clipSyncSwitch = new Switch(this) { Text = "自动双向同步剪贴板", Checked = true };
        clipSyncSwitch.SetTextColor(Color.ParseColor(ClientUi.Ink));
        clipSyncSwitch.CheckedChange += (_, e) => { if (!auxClipboardSupported) return; _ = SendAuxAsync(new { type = "clipboard.subscribe", enabled = e.IsChecked }); if (e.IsChecked) SyncLocalClipboardToHost(); };
        pointerModeButton = ui.Button("绝对指针：普通鼠标", () => { if (!auxPluginReady) return; string next = pointerTouchMode ? "mouse" : "touch"; _ = SendAuxAsync(new { type = "config.set", scope = "input.pointerMode", id = "pointer-mode-" + Guid.NewGuid().ToString("N"), absolutePointerMode = next }); });
        clipPullButton.Enabled = clipPushButton.Enabled = clipImagePullButton.Enabled = clipImagePushButton.Enabled = clipSyncSwitch.Enabled = pointerModeButton.Enabled = false;
        groups["input"].AddView(keyboard);groups["input"].AddView(keys);groups["input"].AddView(mode);groups["input"].AddView(pointerModeButton);groups["input"].AddView(clipPullButton);groups["input"].AddView(clipPushButton);groups["input"].AddView(clipImagePullButton);groups["input"].AddView(clipImagePushButton);groups["input"].AddView(clipSyncSwitch);groups["gamepad"].AddView(ui.Text("实体手柄自动接入；可按需开启屏幕手柄。",12,"#66758C"));groups["gamepad"].AddView(pad);
        keyMapping=new KeyMappingController(this,ui,picture,groups["input"],(key,down)=>SendKey("mapping",(ushort)key.ScanCode,down),()=>connected&&session!=null,ReleaseControls,text=>status.Text=text);menu.BringToFront();
        // 控制中心限定高度并独立滚动，不将视频挤到页面外，也不盖住SurfaceView。
        centerScroll=new ScrollView(this);centerScroll.AddView(controls);root.AddView(centerScroll,new LinearLayout.LayoutParams(-1,ui.Dp(Resources?.Configuration?.Orientation==global::Android.Content.Res.Orientation.Landscape?160:280)));
        keyBar=new ScrollView(this){Visibility=ViewStates.Gone};var keyPanel=ui.Column();keyPanel.SetPadding(ui.Dp(12),ui.Dp(6),ui.Dp(12),ui.Dp(6));var keyRow=ui.Grid(keyPanel,4);
        foreach(var pair in ClientUi.Keys){var key=ui.Button(pair.Label,()=>{});bool isModifier=pair.Scan is 29 or 42 or 54 or 56 or 58 or 57373 or 57400;NativeUi.Hold(key,()=>SendKey("shortcut",pair.Scan,true,!isModifier),()=>SendKey("shortcut",pair.Scan,false),repeat:!isModifier);ui.Cell(keyRow,key,64);}
        foreach(var pair in new[]{("左键",1),("右键",2),("中键",3)}){var button=ui.Button(pair.Item1,()=>{});NativeUi.Hold(button,()=>session?.Mouse(0,0,pair.Item2==1,pair.Item2==2,pair.Item2==3),()=>session?.Mouse(0,0,false,false,false));ui.Cell(keyRow,button,64);}
        foreach(var pair in new[]{("滚↑",15),("滚↓",-15)})ui.Cell(keyRow,ui.Button(pair.Item1,()=>session?.Mouse(0,0,false,false,false,pair.Item2)),64);
        keyBar.AddView(keyPanel);root.AddView(keyBar,new LinearLayout.LayoutParams(-1,ui.Dp(170)));
        ime=new ImeEditText(this){Alpha=.05f,FocusableInTouchMode=true};root.AddView(ime,new LinearLayout.LayoutParams(ui.Dp(2),ui.Dp(2)));SetContentView(root);Window?.SetSoftInputMode(SoftInput.AdjustResize);
        inputManager = GetSystemService(InputService) as InputManager;
        deviceListener = new DeviceListener(this); inputManager?.RegisterInputDeviceListener(deviceListener, null);
        menu.Click += (_, _) => { ReleaseControls();centerScroll.Visibility = centerScroll.Visibility == ViewStates.Visible ? ViewStates.Gone : ViewStates.Visible; };
        keyboard.Click += (_, _) => { ReleaseControls();ime.RequestFocus(); ((InputMethodManager?)GetSystemService(InputMethodService))?.ShowSoftInput(ime, ShowFlags.Implicit); centerScroll.Visibility = ViewStates.Gone; };
        ime.TextCommitted = SendText; ime.DeleteRequested = () => _ = TapKey(14); ime.EnterRequested = () => _ = TapKey(28);
        keys.Click += (_, _) => { ReleaseControls();virtualPad.Visibility=ViewStates.Gone;keyBar.Visibility = keyBar.Visibility == ViewStates.Visible ? ViewStates.Gone : ViewStates.Visible; centerScroll.Visibility = ViewStates.Gone; };
        pad.Click += (_, _) => { ReleaseControls();keyBar.Visibility=ViewStates.Gone;virtualPad.Visibility = virtualPad.Visibility == ViewStates.Visible ? ViewStates.Gone : ViewStates.Visible; if (virtualPad.Visibility == ViewStates.Gone) { virtualButtons = virtualLx = virtualLy = virtualRx = virtualRy = 0; virtualLt = virtualRt = 0; SendGamepad(); } centerScroll.Visibility = ViewStates.Gone; };
        mode.Click += (_, _) => { ReleaseControls();session?.Pointer(0, 0, false, false); directTouch = !directTouch; mode.Text = directTouch ? "模式：触控" : "模式：鼠标"; centerScroll.Visibility = ViewStates.Gone; };
        resetZoom.Click += (_, _) => { zoom = 1; surface.ScaleX = surface.ScaleY = 1; surface.TranslationX = surface.TranslationY = 0; centerScroll.Visibility = ViewStates.Gone; };
        scaleDetector = new ScaleGestureDetector(this, new ScaleListener(this));
        surface.Touch += HandleSurfaceTouch;
        connect.Click += async (_, _) =>
        {
            if (session != null || tunnelPreparing) return;
            if (!IPAddress.TryParse(address.Text, out var ip) || ip.AddressFamily != AddressFamily.InterNetwork || string.IsNullOrWhiteSpace(account.Text))
            { status.Text = "请填写 IPv4 地址和账号"; return; }
            if (surface.Holder?.Surface is not { IsValid: true } target) { status.Text = "画面尚未准备好"; return; }
            var username = account.Text!.Trim();
            OriginalTunnelOptions? tunnelOptions=null;
            if(tunnelMode){
                tunnelPreparing=true;connect.Enabled=false;
                try{tunnelOptions=await LoadTunnelOptionsAsync(ip);}catch(Exception error){status.Text="聚合认证设置失败："+error.GetBaseException().Message;return;}
                finally{tunnelPreparing=false;connect.Enabled=true;}
                if(IsFinishing||IsDestroyed){tunnelOptions.Certificate.Dispose();return;}
            }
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
                bytes => monitor?.AddPayload(bytes),tunnelOptions);
            current.Feedback = (left, right) => RunOnUiThread(() => { if(ReferenceEquals(session,current))ApplyVibration(left,right); });
            session = current;
            monitor = new PerformanceMonitor(ip, (fps, rtt, decode, mbps) => RunOnUiThread(() =>
            {
                if (ReferenceEquals(session, current)) metricsView.Text = $"{codecName}  {fps:F1} FPS  网络：{(rtt.HasValue ? $"{rtt} ms" : "不可用")}  帧延迟：{(decode.HasValue ? $"{decode:F1} ms" : "--")}  载荷：{mbps:F1} Mbps" + (inputError == null ? "" : "  " + inputError);
            }));
            metrics = monitor;
            int pluginPort = Intent?.GetIntExtra("port", 38960) ?? 38960;
            if(!tunnelMode)_ = ConnectAuxiliaryPluginAsync(ip.ToString(), pluginPort is >= 1024 and <= 65535 ? pluginPort : 38960, username);
            try { await Task.Run(async () => { VendorLoader.Initialize(Assets!, CacheDir!.AbsolutePath, FilesDir!.AbsolutePath); await current.RunAsync(ip, username); }); }
            catch (System.OperationCanceledException) { }
            catch (Exception ex) { if (ReferenceEquals(session, current)) status.Text = "连接结束：" + ex.GetBaseException().Message; }
            finally { if (ReferenceEquals(session, current)) StopSession(); }
        };
        disconnect.Click += (_, _) => { StopSession(); status.Text = "已断开"; };
        if(!tunnelMode&&Intent?.GetBooleanExtra("automatic",false)==true)surface.PostDelayed(()=>connect.PerformClick(),600);
        else foreach(var group in groups)group.Value.Visibility=group.Key=="device"?ViewStates.Visible:ViewStates.Gone;
    }

    protected override void OnActivityResult(int requestCode,Result resultCode,Intent? data)
    {
        base.OnActivityResult(requestCode,resultCode,data);
        if(requestCode!=SelectTunnelCertificate)return;
        tunnelCertificateUri=resultCode==Result.Ok?data?.Data:null;
        if(tunnelCertificateStatus!=null)tunnelCertificateStatus.Text=tunnelCertificateUri==null?"未选择设备证书":"已选择设备证书";
    }

    private async Task<OriginalTunnelOptions> LoadTunnelOptionsAsync(IPAddress addressValue)
    {
        if(tunnelCertificateUri==null)throw new InvalidOperationException("请先选择设备证书 PFX");
        if(!int.TryParse(tunnelPort?.Text,out int gatewayPort)||gatewayPort<1024||gatewayPort>65535)throw new ArgumentException("聚合网关端口无效");
        Uri? relay=string.IsNullOrWhiteSpace(tunnelRelayUrl?.Text)?null:new Uri(tunnelRelayUrl!.Text!.Trim());
        using var source=ContentResolver?.OpenInputStream(tunnelCertificateUri)??throw new IOException("无法读取设备证书");
        using var buffer=new MemoryStream();var chunk=new byte[8192];byte[]? bytes=null;X509Certificate2? certificate=null;
        try {
            while(true){int count=await source.ReadAsync(chunk);if(count==0)break;if(buffer.Length+count>1024*1024)throw new IOException("设备证书文件过大");buffer.Write(chunk,0,count);}
            bytes=buffer.ToArray();
            certificate=X509CertificateLoader.LoadPkcs12(bytes,tunnelPassword?.Text??"",X509KeyStorageFlags.EphemeralKeySet);
            var options=new OriginalTunnelOptions(new UriBuilder("wss",addressValue.ToString(),gatewayPort,"/original").Uri,tunnelFingerprint?.Text?.Trim()??"",certificate,relay,tunnelRelayFingerprint?.Text?.Trim()??"",tunnelHostId?.Text?.Trim()??"",tunnelStun?.Text?.Trim()??"");
            certificate=null;return options;
        } finally {if(bytes!=null)CryptographicOperations.ZeroMemory(bytes);CryptographicOperations.ZeroMemory(chunk);if(buffer.TryGetBuffer(out var memory))CryptographicOperations.ZeroMemory(memory.AsSpan());if(tunnelPassword!=null)tunnelPassword.Text="";certificate?.Dispose();}
    }

    private void SetConnected(bool value)
    {
        connected = value;
        centerScroll.Visibility = value ? ViewStates.Gone : ViewStates.Visible;
        metricsView.Visibility = value ? ViewStates.Visible : ViewStates.Gone;
        menu.Visibility = ViewStates.Visible;
        if (!value) { keyBar.Visibility = ViewStates.Gone; virtualPad.Visibility = ViewStates.Gone; zoom = 1; surface.ScaleX = surface.ScaleY = 1; surface.TranslationX = surface.TranslationY = 0; }
        if (value) { surface.RequestFocus(); ActionBar?.Hide(); Window?.AddFlags(WindowManagerFlags.KeepScreenOn); Window?.SetFlags(WindowManagerFlags.Fullscreen, WindowManagerFlags.Fullscreen); }
        else { Window?.ClearFlags(WindowManagerFlags.Fullscreen | WindowManagerFlags.KeepScreenOn); ActionBar?.Hide(); }
    }

    private void ReleaseControls()
    {
        touchGeneration++;keyMapping?.ReleaseAll();keyArbiter?.Clear();virtualPad.Reset();session?.ReleaseInput();physicalKeys.Clear();physicalButtons=virtualButtons=physicalLx=physicalLy=physicalRx=physicalRy=virtualLx=virtualLy=virtualRx=virtualRy=0;physicalLt=physicalRt=virtualLt=virtualRt=0;ApplyVibration(0,0);
    }
    public override void OnBackPressed()
    {
        ReleaseControls();
        if(keyMapping?.IsEditing==true){keyMapping.CancelEdit();return;}
        if(connected&&(centerScroll.Visibility==ViewStates.Visible||keyBar.Visibility==ViewStates.Visible||virtualPad.Visibility==ViewStates.Visible)){centerScroll.Visibility=keyBar.Visibility=virtualPad.Visibility=ViewStates.Gone;return;}
        StopSession();Finish();
    }
    private void StopSession()
    {
        ReleaseControls();var current = session; session = null; metrics?.Dispose(); metrics = null;
        auxPluginReady = auxTextSupported = auxClipboardSupported = auxClipboardImageSupported = pendingClipboardImagePull = false;
        lastSyncedClipboard = lastSyncedClipboardImageHash = pendingClipboardPullId = null;
        clipPullButton.Enabled = clipPushButton.Enabled = clipImagePullButton.Enabled = clipImagePushButton.Enabled = clipSyncSwitch.Enabled = false;
        var aux = auxPlugin; auxPlugin = null; if (aux != null) _ = aux.DisposeAsync();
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
            foreach (var code in owner.physicalKeys) owner.SendKey("physical",code,false);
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
        // 实体鼠标不套用触屏左键逻辑；坐标为等比Surface自身坐标。
        if((e.Source&InputSourceType.Mouse)==InputSourceType.Mouse){
            int flags=e.ActionMasked is MotionEventActions.Up or MotionEventActions.Cancel?0:(int)e.ButtonState;
            session?.Pointer(Math.Clamp(e.GetX()/Math.Max(1,surface.Width),0,1),Math.Clamp(e.GetY()/Math.Max(1,surface.Height),0,1),true,(flags&1)!=0,(flags&2)!=0);return;
        }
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
        var current = session; if(current==null)return;SendKey("text",code,true); await Task.Delay(50);
        if (ReferenceEquals(session, current)) SendKey("text",code,false);
    }
    private void SendKey(string source,ushort code,bool down,bool repeat=false){if(session!=null)keyArbiter?.Set(source,code,down,repeat);}
    private async void SendText(string text)
    {
        if (string.IsNullOrEmpty(text)) return;
        if (auxPlugin != null && auxPluginReady && auxTextSupported)
        {
            await SendAuxAsync(new { type = "input.send", kind = "TextInput", data = text });
            return;
        }
        foreach (var character in text)
        {
            var (code, shift) = AndroidKeyMap.Character(character);
            if (code == 0) { RunOnUiThread(() => Toast.MakeText(this, "当前软键盘仅支持 PC 基础字符（辅助插件未连接）", ToastLength.Short)?.Show()); continue; }
            if (shift) SendKey("text-shift",42,true); await TapKey(code); if (shift) SendKey("text-shift",42,false);
        }
    }
    private async Task ConnectAuxiliaryPluginAsync(string host, int pluginPort, string username)
    {
        if (string.IsNullOrWhiteSpace(username)) return;
        var aux = new PluginSessionClient();
        auxPlugin = aux;
        aux.Message = message => RunOnUiThread(() => { if (ReferenceEquals(auxPlugin, aux)) OnAuxMessage(message); });
        aux.ClipboardImage = bytes => { var copy = bytes.ToArray(); RunOnUiThread(() => { if (ReferenceEquals(auxPlugin, aux)) OnAuxClipboardImage(copy); }); };
        aux.Failed = _ => RunOnUiThread(() => { if (ReferenceEquals(auxPlugin, aux)) { auxPluginReady = auxTextSupported = auxClipboardSupported = auxClipboardImageSupported = false; clipPullButton.Enabled = clipPushButton.Enabled = clipImagePullButton.Enabled = clipImagePushButton.Enabled = clipSyncSwitch.Enabled = pointerModeButton.Enabled = false; } });
        try
        {
            await aux.ConnectAsync(host, pluginPort, username, startVideo: false);
            if (!ReferenceEquals(auxPlugin, aux) || session == null) { await aux.DisposeAsync(); return; }
            auxPluginReady = true;
            RunOnUiThread(() => { if (ReferenceEquals(auxPlugin, aux)) OnAuxMessage(aux.Capabilities); });
        }
        catch (Exception)
        {
            if (ReferenceEquals(auxPlugin, aux)) auxPlugin = null;
            try { await aux.DisposeAsync(); } catch (Exception) { }
        }
    }
    private void OnAuxMessage(JsonElement message)
    {
        try
        {
            switch (message.GetProperty("type").GetString())
            {
                case "session.ready":
                    auxTextSupported = ClientUi.Capability(message, "textInput");
                    auxClipboardSupported = ClientUi.Capability(message, "clipboard");
                    auxClipboardImageSupported = ClientUi.Capability(message, "clipboardImage");
                    clipPullButton.Enabled = clipPushButton.Enabled = clipSyncSwitch.Enabled = auxClipboardSupported;
                    clipImagePullButton.Enabled = clipImagePushButton.Enabled = auxClipboardImageSupported;
                    pointerModeButton.Enabled = true;
                    if (auxClipboardSupported && clipSyncSwitch.Checked) _ = SendAuxAsync(new { type = "clipboard.subscribe", enabled = true });
                    break;
                case "config.current":
                    if (message.TryGetProperty("data", out var cfgData) && cfgData.ValueKind == JsonValueKind.String)
                    {
                        using var cfg = JsonDocument.Parse(cfgData.GetString() ?? "{}");
                        if (cfg.RootElement.TryGetProperty("absolutePointerMode", out var pm) && pm.ValueKind == JsonValueKind.String)
                        {
                            pointerTouchMode = pm.GetString() == "touch";
                            pointerModeButton.Text = pointerTouchMode ? "绝对指针：Windows 触屏" : "绝对指针：普通鼠标";
                        }
                    }
                    break;
                case "clipboard.text":
                {
                    string value = message.TryGetProperty("data", out var item) ? item.GetString() ?? "" : "";
                    string? id = message.TryGetProperty("id", out var replyId) ? replyId.GetString() : null;
                    bool manual = id != null && id == pendingClipboardPullId;
                    if (manual) pendingClipboardPullId = null;
                    lastSyncedClipboard = value;
                    if (!string.IsNullOrEmpty(value) && (manual || clipSyncSwitch.Checked))
                    {
                        try { var manager = GetSystemService(ClipboardService) as ClipboardManager; if (manager != null) manager.PrimaryClip = ClipData.NewPlainText("VirtualDesktop", value); } catch (Exception) { }
                    }
                    if (manual || clipSyncSwitch.Checked)
                        Toast.MakeText(this, string.IsNullOrEmpty(value) ? "宿主剪贴板为空" : $"已同步宿主剪贴板（{value.Length} 字）", ToastLength.Short)?.Show();
                    break;
                }
                case "clipboard.accepted": Toast.MakeText(this, "已同步到宿主剪贴板", ToastLength.Short)?.Show(); break;
                case "clipboard.image":
                    if (!message.TryGetProperty("size", out var sz) || sz.GetInt32() <= 0)
                    {
                        pendingClipboardImagePull = false;
                        Toast.MakeText(this, "宿主剪贴板暂无图片", ToastLength.Short)?.Show();
                    }
                    break;
                case "clipboard.image.accepted": Toast.MakeText(this, "图片已同步到宿主剪贴板", ToastLength.Short)?.Show(); break;
            }
        }
        catch (Exception) { }
    }
    private async Task SendAuxAsync(object payload)
    {
        var aux = auxPlugin;
        if (aux == null || !auxPluginReady) return;
        try { await aux.SendAsync(payload); }
        catch (Exception error) { RunOnUiThread(() => Toast.MakeText(this, "辅助控制发送失败：" + error.Message, ToastLength.Short)?.Show()); }
    }
    private async Task SendAuxBinaryAsync(byte kind, ReadOnlyMemory<byte> payload)
    {
        var aux = auxPlugin;
        if (aux == null || !auxPluginReady) return;
        try { await aux.SendBinaryAsync(kind, payload); }
        catch (Exception error) { RunOnUiThread(() => Toast.MakeText(this, "图片发送失败：" + error.Message, ToastLength.Short)?.Show()); }
    }
    private void OnAuxClipboardImage(byte[] png)
    {
        bool manual = pendingClipboardImagePull;
        pendingClipboardImagePull = false;
        if (png.Length < 33 || png.Length > 8 * 1024 * 1024) return;
        string hash = ClipboardImageProvider.HashBytes(png);
        if (!manual && hash == lastSyncedClipboardImageHash) return;
        lastSyncedClipboardImageHash = hash;
        if (manual || clipSyncSwitch.Checked)
        {
            try
            {
                ClipboardImageProvider.WriteLatestPng(this, png);
                var manager = GetSystemService(ClipboardService) as ClipboardManager;
                if (manager != null) manager.PrimaryClip = ClipData.NewUri(ContentResolver, "VirtualDesktop Image", ClipboardImageProvider.LatestUri);
                Toast.MakeText(this, $"已同步宿主图片剪贴板（{Math.Max(1, png.Length / 1024)} KB）", ToastLength.Short)?.Show();
            }
            catch (Exception) { }
        }
    }
    private string? ReadAndroidClipboard()
    {
        try { var manager = GetSystemService(ClipboardService) as ClipboardManager; var item = manager?.PrimaryClip?.ItemCount > 0 ? manager.PrimaryClip.GetItemAt(0) : null; return item?.CoerceToText(this)?.ToString(); } catch (Exception) { return null; }
    }
    private void SyncLocalClipboardToHost()
    {
        if (!auxClipboardSupported || !clipSyncSwitch.Checked || auxPlugin == null || !auxPluginReady) return;
        if (auxClipboardImageSupported)
        {
            byte[]? png = ClipboardImageProvider.ReadClipboardImagePng(this, out _);
            if (png != null)
            {
                string hash = ClipboardImageProvider.HashBytes(png);
                if (hash != lastSyncedClipboardImageHash)
                {
                    lastSyncedClipboardImageHash = hash;
                    _ = SendAuxBinaryAsync(4, png);
                }
                return;
            }
        }
        string? text = ReadAndroidClipboard();
        if (string.IsNullOrEmpty(text) || text == lastSyncedClipboard || text.Length > 262144) return;
        lastSyncedClipboard = text;
        _ = SendAuxAsync(new { type = "clipboard.set", id = Guid.NewGuid().ToString("N"), data = text });
    }
    private void PushLocalClipboard()
    {
        if (!auxClipboardSupported) return;
        string? text = ReadAndroidClipboard();
        if (string.IsNullOrEmpty(text)) { Toast.MakeText(this, "本机剪贴板为空", ToastLength.Short)?.Show(); return; }
        lastSyncedClipboard = text;
        _ = SendAuxAsync(new { type = "clipboard.set", id = Guid.NewGuid().ToString("N"), data = text });
    }
    private void PushLocalClipboardImage()
    {
        if (!auxClipboardImageSupported) return;
        byte[]? png = ClipboardImageProvider.ReadClipboardImagePng(this, out string? error);
        if (png == null) { Toast.MakeText(this, error ?? "本机剪贴板没有图片", ToastLength.Short)?.Show(); return; }
        lastSyncedClipboardImageHash = ClipboardImageProvider.HashBytes(png);
        _ = SendAuxBinaryAsync(4, png);
    }
    private static short AxisValue(float value) => Math.Abs(value) < .12f ? (short)0 : (short)(Math.Clamp(value, -1, 1) * short.MaxValue);
    private void SendGamepad() => session?.Gamepad(unchecked((short)(physicalButtons | virtualButtons)), virtualLx != 0 ? virtualLx : physicalLx, virtualLy != 0 ? virtualLy : physicalLy, virtualRx != 0 ? virtualRx : physicalRx, virtualRy != 0 ? virtualRy : physicalRy, Math.Max(physicalLt, virtualLt), Math.Max(physicalRt, virtualRt));

    public override bool DispatchKeyEvent(KeyEvent? e)
    {
        if (connected && (CurrentFocus is not EditText || ReferenceEquals(CurrentFocus,ime)) && e != null && e.Action is KeyEventActions.Down or KeyEventActions.Up)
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
                bool isModifier = e.KeyCode is Keycode.CtrlLeft or Keycode.CtrlRight or Keycode.ShiftLeft or Keycode.ShiftRight or Keycode.AltLeft or Keycode.AltRight or Keycode.MetaLeft or Keycode.MetaRight or Keycode.CapsLock;
                if (code != 0) { if (e.RepeatCount == 0 || !down || !isModifier) { if (down) physicalKeys.Add(code); else physicalKeys.Remove(code); SendKey("physical",code,down,down&&e.RepeatCount>0); } return true; }
            }
        }
        return base.DispatchKeyEvent(e);
    }
    public override bool DispatchGenericMotionEvent(MotionEvent? e)
    {
        if (connected && e != null && (e.Source & InputSourceType.Mouse) == InputSourceType.Mouse)
        {
            var location=new int[2];surface.GetLocationOnScreen(location);
            float x=(e.RawX-location[0])/Math.Max(1,surface.Width*surface.ScaleX),y=(e.RawY-location[1])/Math.Max(1,surface.Height*surface.ScaleY);
            // 工具面板和黑边不向宿主发鼠标，防止点击本地按钮时误操作远端。
            if(centerScroll.Visibility==ViewStates.Visible||x<0||x>1||y<0||y>1)return base.DispatchGenericMotionEvent(e);
            if(e.ActionMasked==MotionEventActions.Scroll){session?.Mouse(0,0,false,false,false,Math.Sign(e.GetAxisValue(Axis.Vscroll))*15);return true;}
            if(e.ActionMasked is MotionEventActions.HoverMove or MotionEventActions.Move or MotionEventActions.ButtonPress or MotionEventActions.ButtonRelease){int flags=(int)e.ButtonState;session?.Pointer(x,y,true,(flags&1)!=0,(flags&2)!=0);return true;}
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
    public override void OnWindowFocusChanged(bool hasFocus) { base.OnWindowFocusChanged(hasFocus); if (hasFocus) SyncLocalClipboardToHost(); }
    protected override void OnResume(){base.OnResume();allowFeedback=true;keyMapping?.Reload();}
    protected override void OnPause()
    {
        allowFeedback=false;keyMapping?.ReleaseAll();keyArbiter?.Clear();ApplyVibration(0,0);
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
