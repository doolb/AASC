using Android.App;
using Android.Content;
using Android.Graphics;
using Android.OS;
using Android.Views;
using Android.Views.InputMethods;
using Android.Widget;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

[Activity(SupportsPictureInPicture=true,ResizeableActivity=true,ConfigurationChanges=SessionHandle.LayoutChanges, Label = "Virtual Desktop 直连", MainLauncher = false, Exported = true)]
public sealed partial class MainActivity : Activity
{
    private EditText address = null!;
    private EditText account = null!;
    private TextView status = null!;
    private TextView metricsView = null!;
    private LinearLayout controls = null!;
    private AspectSurfaceView surface = null!;
    private SessionHandle? handle;
    private MeteredNetworkNotice? networkNotice;
    private Button menu = null!;
    private LinearLayout keyBar = null!;
    private VirtualPadView virtualPad = null!;
    private SessionPane pane = null!;
    private bool fromUnified;
    private bool discoveryUnavailable;
    private string? connectedLocal, hintHost;
    private LocalEndpoint? lanHint;
    private ImeEditText ime = null!;
    private VideoPointerController? videoPointer;
    private DirectSession? session;
    private bool viewOnly;
    private SessionWindow? smallWindow;
    private KeyMappingController? keyMapping;
    private KeyInputArbiter? keyArbiter;
    private PerformanceMonitor? metrics;
    private bool connected;
    private float previousZoom=1;
    private bool allowFeedback;
    private float zoom=1;
    private int touchGeneration;
    private readonly List<Action> stopHolding=[];
    private ComputerKeyboard? computer;
    private GamepadPanel? gamepad;
    private KeyInputArbiter? mappedMouse;
    private string? inputError;
    private readonly HashSet<ushort> physicalKeys = new();
    private PluginSessionClient? auxPlugin;
    private Button clipPullButton = null!, clipPushButton = null!, clipImagePullButton = null!, clipImagePushButton = null!, pointerModeButton = null!;
    private LinearLayout directDisplayPanel = null!, directX11Row = null!;
    private Spinner directX11Spinner = null!;
    private Button directSwitchMonitorButton = null!, directX11SwitchButton = null!;
    private TextView directDisplayNote = null!;
    private string[] directX11Targets = [];
    private int auxScreenCount;
    private string? pendingDirectDisplayId;
    private Switch clipSyncSwitch = null!;
    private readonly ClipboardImageTransfer clipboardImages=new();
    private bool auxPluginReady, auxTextSupported, auxClipboardSupported, auxClipboardImageSupported, pointerTouchMode;
    private string? lastSyncedClipboard, lastSyncedClipboardImageHash, pendingClipboardPullId;
    private bool tunnelMode;
    private CancellationTokenSource? tunnelPreparation;
    private Switch? reverseRelay,allowTurn,forceTurn;
    private Button? routeButton;
    private long? routeChanged;
    private EditText? gatewayName;
    private EditText? tunnelPort,tunnelFingerprint,tunnelPassword,tunnelRelayUrl,tunnelRelayFingerprint,tunnelHostId,tunnelStun;
    private TextView? tunnelCertificateStatus;
    private global::Android.Net.Uri? tunnelCertificateUri;
    private bool useBoundRelayCert;
    private const int SelectTunnelCertificate=47091;

    protected override void OnCreate(Bundle? state)
    {
        base.OnCreate(state);
        keyArbiter=new KeyInputArbiter((code,down)=>session?.Key((ushort)code,down));
        tunnelMode=Intent?.GetBooleanExtra("tunnel",false)==true;
        ActionBar?.Hide();var ui=new NativeUi(this);
        fromUnified=Intent?.GetBooleanExtra("fromUnified",false)==true&&CallingActivity?.PackageName==PackageName;
        const string returnLabel="返回设备";
        pane=new SessionPane(this,ui);
        LinearLayout root=pane.Root;
        menu=pane.Toggle;
        status=pane.Summary;
        status.Text="准备连接原协议视频";
        networkNotice=new MeteredNetworkNotice(this,ui,pane.Body);
        FrameLayout picture=pane.Picture;
        surface=new AspectSurfaceView(this){Clickable=true,FocusableInTouchMode=true};picture.AddView(surface,new FrameLayout.LayoutParams(-1,-1,GravityFlags.Center));
        virtualPad=new VirtualPadView(this){Visibility=ViewStates.Gone};picture.AddView(virtualPad,new FrameLayout.LayoutParams(-1,-1));
        metricsView=ui.Text("帧率：--  网络往返：--",11,"#66758C");
        metricsView.Visibility=ViewStates.Gone;
        pane.Body.AddView(metricsView);
        controls=ui.Column();
        controls.SetPadding(ui.Dp(12),ui.Dp(6),ui.Dp(12),ui.Dp(10));
        controls.AddView(ui.Text("控制中心",19));
        controls.AddView(ui.Button(returnLabel,()=>EndPlayer("已返回列表",forceClose:true)));
        Dictionary<string,LinearLayout> groups=new();
        void SelectGroup(string name)
        {
            ReleaseControls();
            foreach((string key,LinearLayout group) in groups)
                group.Visibility=key==name?ViewStates.Visible:ViewStates.Gone;
        }
        ui.Actions(controls,ui.Button("画面 / 声音",()=>SelectGroup("media")),ui.Button("键盘 / 鼠标",()=>SelectGroup("input")));
        ui.Actions(controls,ui.Button("手柄",()=>SelectGroup("gamepad")),ui.Button("设备",()=>SelectGroup("device")));
        foreach(string name in new[]{"media","input","gamepad","device"}){var panel=ui.Column();panel.Visibility=name=="media"?ViewStates.Visible:ViewStates.Gone;groups[name]=panel;controls.AddView(panel);}
        var devicePanel=groups["device"];address=ui.Field(devicePanel,"宿主地址",Intent?.GetStringExtra("address")??"");account=ui.Field(devicePanel,"原厂账号",Intent?.GetStringExtra("account")??"");
        if(tunnelMode){
            devicePanel.AddView(ui.Text("原协议 UDP 聚合认证",16));
            reverseRelay=new Switch(this){Text="反向 Relay（无需宿主 IP）",Checked=false};
            reverseRelay.SetTextColor(Color.ParseColor(ClientUi.Ink));
            devicePanel.AddView(reverseRelay);
            var reverseFields=ui.Column();
            gatewayName=ui.Field(reverseFields,"网关证书名称（DNS 或 IP）");
            reverseFields.AddView(ui.Text("请填写下方 Relay 目录、目录指纹及宿主设备指纹。网关证书名称用于验证身份。",12,"#66758C"));
            allowTurn=new Switch(this){Text="允许授权 TURN 中转（可能增加流量）"};
            allowTurn.SetTextColor(Color.ParseColor(ClientUi.Ink));
            reverseFields.AddView(allowTurn);
            forceTurn=new Switch(this){Text="本次仅中转，不尝试直达",Enabled=false};
            forceTurn.SetTextColor(Color.ParseColor(ClientUi.Ink));reverseFields.AddView(forceTurn);
            allowTurn.CheckedChange+=(_,e)=>{forceTurn.Enabled=e.IsChecked;if(!e.IsChecked)forceTurn.Checked=false;};
            reverseFields.Visibility=ViewStates.Gone;
            devicePanel.AddView(reverseFields);
            reverseRelay.CheckedChange+=(_,e)=>{
                address.Enabled=!e.IsChecked;
                if(!e.IsChecked)allowTurn.Checked=false;
                reverseFields.Visibility=e.IsChecked?ViewStates.Visible:ViewStates.Gone;
            };
            tunnelPort=ui.Field(devicePanel,"聚合网关 TCP 端口","38961");tunnelPort.InputType=global::Android.Text.InputTypes.ClassNumber;
            tunnelFingerprint=ui.Field(devicePanel,"网关证书 SHA-256 指纹");
            devicePanel.AddView(ui.Button("选择设备证书 PFX",()=>{
                var picker=new Intent(Intent.ActionOpenDocument);picker.AddCategory(Intent.CategoryOpenable);picker.SetType("*/*");StartActivityForResult(picker,SelectTunnelCertificate);
            }));
            tunnelCertificateStatus=ui.Text("尚未选择设备证书",12,"#66758C");devicePanel.AddView(tunnelCertificateStatus);
            tunnelPassword=ui.Field(devicePanel,"证书密码（不保存）",secret:true);
            devicePanel.AddView(ui.Text("直接聚合时，以下三项按宿主授权要求填写。反向模式下均必填。",12,"#66758C"));
            tunnelRelayUrl=ui.Field(devicePanel,"Relay 目录 WSS 地址（/devices）");
            tunnelRelayFingerprint=ui.Field(devicePanel,"Relay 证书 SHA-256 指纹");
            tunnelHostId=ui.Field(devicePanel,"宿主设备证书 SHA-256 指纹（Relay 授权时填写）");
            tunnelStun=ui.Field(devicePanel,"STUN 地址（内网可留空）");
            useBoundRelayCert=Intent?.GetBooleanExtra("useBoundRelayCert",false)==true;
            if(useBoundRelayCert){
                reverseRelay.Checked=true;
                allowTurn.Checked=Intent?.GetBooleanExtra("allowTurn",false)==true;
                if(Intent?.GetStringExtra("gatewayName") is {Length:>0} gwN)gatewayName.Text=gwN;
                int gwP=Intent?.GetIntExtra("gatewayPort",38961)??38961;
                if(gwP is >=1024 and <=65535)tunnelPort.Text=gwP.ToString();
                if(Intent?.GetStringExtra("gatewayFingerprint") is {Length:>0} gwF)tunnelFingerprint.Text=gwF;
                if(Intent?.GetStringExtra("relayUrl") is {Length:>0} rU)tunnelRelayUrl.Text=rU;
                if(Intent?.GetStringExtra("relayPin") is {Length:>0} rP)tunnelRelayFingerprint.Text=rP;
                if(Intent?.GetStringExtra("relayHostId") is {Length:>0} hId)tunnelHostId.Text=hId;
                if(Intent?.GetStringExtra("stun") is {Length:>0} st)tunnelStun.Text=st;
                tunnelCertificateStatus.Text="已自动加载本机公网绑定证书";
            }
        }
        var buttons=ui.Row();var connect=ui.Button("连接",()=>{},true);var disconnect=ui.Button("断开",()=>{});buttons.AddView(connect,new LinearLayout.LayoutParams(0,-2,1));buttons.AddView(disconnect,new LinearLayout.LayoutParams(0,-2,1));devicePanel.AddView(buttons);
        BuildPublicFiles(ui, devicePanel);
        var keyboard=ui.Button("系统键盘",()=>{});var keys=ui.Button("快捷键",()=>{});var pad=ui.Button("虚拟手柄",()=>{});var resetZoom=ui.Button("重置缩放",()=>{});
        var viewer=new Switch(this){Text="仅观看（停用键鼠、文字和手柄）"};
        viewer.SetTextColor(Color.ParseColor(ClientUi.Ink));groups["media"].AddView(viewer);
        viewer.CheckedChange+=(_,e)=>{
            ReleaseControls();viewOnly=e.IsChecked;
            if(session!=null)session.ViewOnly=viewOnly;
            status.Text=viewOnly?"仅观看，已释放全部输入":"已允许远端输入";
        };
        groups["media"].AddView(ui.Text("声音通过系统音量调节，视频使用原协议原生播放。",12,"#66758C"));groups["media"].AddView(resetZoom);
        BuildDirectDisplaySwitcher(ui,groups["media"]);
        BuildStreamQuality(ui,groups["media"]);
        clipPullButton = ui.Button("读取宿主剪贴板并复制", () => { pendingClipboardPullId = Guid.NewGuid().ToString("N"); _ = SendAuxAsync(new { type = "clipboard.get", id = pendingClipboardPullId }); });
        clipPushButton = ui.Button("发送本机剪贴板到宿主", PushLocalClipboard);
        clipImagePullButton = ui.Button("读取宿主图片并复制", () => { if (!auxClipboardImageSupported) return; _ = SendAuxAsync(new { type = "clipboard.image.get", id = clipboardImages.Begin() }); });
        clipImagePushButton = ui.Button("发送本机图片到宿主", PushLocalClipboardImage);
        clipSyncSwitch = new Switch(this) { Text = "自动双向同步剪贴板", Checked = true };
#if VD_TEST_PROFILE
        // 独立验收不应自动获取或覆盖用户的剪贴板。
        clipSyncSwitch.Checked=false;
#endif
        clipSyncSwitch.SetTextColor(Color.ParseColor(ClientUi.Ink));
        clipSyncSwitch.CheckedChange += (_, e) => { if (!auxClipboardSupported) return; clipboardImages.Reset();pendingClipboardPullId=null;_ = SendAuxAsync(new { type = "clipboard.subscribe", enabled = e.IsChecked }); if (e.IsChecked) SyncLocalClipboardToHost(); };
        pointerModeButton = ui.Button("绝对指针：普通鼠标", () => { if (!auxPluginReady) return; string next = pointerTouchMode ? "mouse" : "touch"; _ = SendAuxAsync(new { type = "config.set", scope = "input.pointerMode", id = "pointer-mode-" + Guid.NewGuid().ToString("N"), absolutePointerMode = next }); });
        clipPullButton.Enabled = clipPushButton.Enabled = clipImagePullButton.Enabled = clipImagePushButton.Enabled = clipSyncSwitch.Enabled = pointerModeButton.Enabled = false;
        groups["input"].AddView(keyboard);groups["input"].AddView(keys);groups["input"].AddView(pointerModeButton);groups["input"].AddView(clipPullButton);groups["input"].AddView(clipPushButton);groups["input"].AddView(clipImagePullButton);groups["input"].AddView(clipImagePushButton);groups["input"].AddView(clipSyncSwitch);groups["gamepad"].AddView(ui.Text("实体手柄自动接入；可按需开启屏幕手柄。",12,"#66758C"));groups["gamepad"].AddView(pad);
        keyMapping=new KeyMappingController(this,ui,picture,groups["input"],MappingInput,()=>CanSend,ReleaseControls,text=>status.Text=text,
            (dx,dy)=>session?.MappedMotion(dx,dy),MappingAction);
        pane.Body.AddView(controls);
        keyBar=ui.Column();
        keyBar.Visibility=ViewStates.Gone;
        keyBar.SetPadding(ui.Dp(8),ui.Dp(6),ui.Dp(8),ui.Dp(6));
        GridLayout keyRow=ui.Grid(keyBar,4);
        foreach(var pair in ClientUi.Keys){var key=ui.Button(pair.Label,()=>{});bool isModifier=pair.Scan is 29 or 42 or 54 or 56 or 58 or 57373 or 57400;stopHolding.Add(NativeUi.Hold(key,()=>SendKey("shortcut",pair.Scan,true,!isModifier),()=>SendKey("shortcut",pair.Scan,false),repeat:!isModifier));ui.Cell(keyRow,key,64);}
        foreach(var pair in new[]{("左键",1),("右键",2),("中键",3)}){var button=ui.Button(pair.Item1,()=>{});stopHolding.Add(NativeUi.Hold(button,()=>{if(CanSend) mappedMouse?.Set("shortcut",pair.Item2,true);},()=>mappedMouse?.Set("shortcut",pair.Item2,false)));ui.Cell(keyRow,button,64);}
        foreach(var pair in new[]{("滚↑",15),("滚↓",-15)})ui.Cell(keyRow,ui.Button(pair.Item1,()=>{if(CanSend)session?.MappedMotion(0,0,pair.Item2);}),64);
        pane.Body.AddView(keyBar);
        ime=new ImeEditText(this){Alpha=.05f,FocusableInTouchMode=true};
        picture.AddView(ime,new FrameLayout.LayoutParams(ui.Dp(2),ui.Dp(2)));
        SetContentView(root);
        Window?.SetSoftInputMode(SoftInput.AdjustResize);
        smallWindow=new SessionWindow(this,root,surface,ReleaseControls,small=>{
            pendingClipboardPullId=null;clipboardImages.Reset();
            if(session!=null)session.ViewOnly=small||viewOnly;
            if(!small)pane.Layout(Resources!.Configuration!);
            handle?.SetActive(!small&&allowFeedback&&connected);
        },text=>status.Text=text);
        groups["media"].AddView(ui.Button("小窗观看",()=>smallWindow.Enter(connected&&session?.Submitted>0&&keyMapping?.IsEditing!=true)));
        bool CanControl()=>CanSend;
        computer=new ComputerKeyboard(this,ui,groups["input"],ReleaseControls,CanControl,(source,key,down)=>SendKey(source,(ushort)key.ScanCode,down));
        mappedMouse=new KeyInputArbiter((code,down)=>session?.MouseButton(code,down));
        gamepad=new GamepadPanel(this,ui,groups["gamepad"],virtualPad,CanControl,ReleaseControls,()=>{
            foreach(var code in physicalKeys)SendKey("physical",code,false);
            physicalKeys.Clear();
        },p=>session?.Gamepad(unchecked((short)p.Buttons),(short)p.LeftX,(short)p.LeftY,(short)p.RightX,(short)p.RightY,(byte)p.LeftTrigger,(byte)p.RightTrigger),
            (key,down)=>{if(key.MouseButton!=0)mappedMouse.Set("pad",key.MouseButton,down);else SendKey("pad",(ushort)key.ScanCode,down);},
            (x,y,z)=>session?.MappedMotion(x,y,z));
        menu.Click += (_, _) => { ReleaseControls();ShowControls(!pane.Expanded); };
        handle=new SessionHandle(this,ui,picture,groups["media"],keyMapping,()=>{
            ReleaseControls();ShowControls(true);
        },ReleaseControls);
        keyboard.Click += (_, _) => { ReleaseControls();ime.RequestFocus(); ((InputMethodManager?)GetSystemService(InputMethodService))?.ShowSoftInput(ime, ShowFlags.Implicit); ShowControls(false); };
        ime.TextCommitted = SendText; ime.DeleteRequested = () => _ = TapKey(14); ime.EnterRequested = () => _ = TapKey(28);
        keys.Click += (_, _) => { ReleaseControls();virtualPad.Visibility=ViewStates.Gone;ShowControls(false,keys:true); };
        pad.Click += (_, _) => { ReleaseControls();keyBar.Visibility=ViewStates.Gone;virtualPad.Visibility = virtualPad.Visibility == ViewStates.Visible ? ViewStates.Gone : ViewStates.Visible; ShowControls(false); };
        videoPointer=new VideoPointerController(this,ui,surface,picture,groups["input"],keyMapping,
            ()=>connected,()=>CanSend,ReleaseControls,text=>status.Text=text,PhysicalPointer,
            (dx,dy,flags,wheel)=>{
                session?.MouseButton(4,(flags&8)!=0,true);session?.MouseButton(5,(flags&16)!=0,true);
                session?.Mouse(dx,dy,(flags&1)!=0,(flags&2)!=0,(flags&4)!=0,wheel);
            },scale=>{zoom=scale;surface.ScaleX=surface.ScaleY=scale;});
        resetZoom.Click += (_, _) => { ReleaseControls();zoom = 1; surface.ScaleX = surface.ScaleY = 1; surface.TranslationX = surface.TranslationY = 0; ShowControls(false); };
        connect.Click+=async (_,_)=>await BeginVideo(null);
        if(tunnelMode){
            routeButton=ui.Button("切换本次聚合路径",()=>{});
            routeButton.Visibility=ViewStates.Gone;
            groups["media"].AddView(routeButton);
            routeButton.Click+=(_,_)=>{
                if(session is not {Switchable:true} current||!connected||tunnelPreparation!=null)return;
                if(routeChanged is {} stamp&&System.Environment.TickCount64-stamp<10000){status.Text="两次切换请至少间隔 10 秒";return;}
                string target=current.ViaTurn?"直达，不再自动回退":"授权 TURN 中转，可能增加流量";
                new AlertDialog.Builder(this)!.SetTitle("切换原协议路径")!
                    .SetMessage("将释放输入，重连同一宿主。本次使用"+target+"。继续吗？")!
                    .SetNegativeButton("取消",(_,_)=>{})!
                    .SetPositiveButton("切换",async (_,_)=>{
                        if(session!=current||!current.Switchable||!allowFeedback)return;
                        try{
                            using var handoff=current.Reconnect();
                            routeChanged=System.Environment.TickCount64;
                            StopSession();status.Text="正在等待原连接退出…";
                            using var switching=new CancellationTokenSource();
                            tunnelPreparation=switching;connect.Enabled=false;
                            try{
                                await current.Released.WaitAsync(TimeSpan.FromSeconds(12),switching.Token);
                                switching.Token.ThrowIfCancellationRequested();
                            }finally{tunnelPreparation=null;connect.Enabled=true;}
                            if(allowFeedback&&!IsFinishing&&!IsDestroyed&&session==null)await BeginVideo(handoff);
                        }catch(System.OperationCanceledException){}
                        catch(Exception error){status.Text="切换失败。"+error.GetBaseException().Message;}
                    })!.Show();
            };
        }
        async Task BeginVideo(TunnelReconnect? transfer,bool initial=false)
        {
            void Invalid(string error)
            {
                // 手填参数可以就地修正。自动打开的播放器没有可用会话时，将失败原因带回原页。
                if(fromUnified&&(initial||transfer!=null))EndPlayer(error);
                else status.Text=error;
            }
            if (session != null || tunnelPreparation!=null) return;
            // 所有校验路径共用这一次提交的口令。即使地址或指纹无效也不在界面保留密码。
            string password=tunnelMode&&transfer==null?tunnelPassword?.Text??"":"";
            ClearTunnelPassword();
            bool reverse=transfer!=null||tunnelMode&&reverseRelay?.Checked==true;
            string username=transfer?.Account??account.Text?.Trim()??"";
#if VD_TEST_PROFILE
            if(lanTest!=null)username=lanAccount??"";
#endif
            if (!TunnelSettings.TryAddress(address.Text,reverse,out var ip,tunnelMode)||(!reverse&&string.IsNullOrWhiteSpace(username)))
            { Invalid(reverse?"聚合反向参数无效":tunnelMode?"请填写 IPv4 或 IPv6 ULA 网关和账号":"请填写 IPv4 地址和账号"); return; }
            if (surface.Holder?.Surface is not { IsValid: true } target) { Invalid("画面尚未准备好"); return; }
            OriginalTunnelOptions? tunnelOptions=transfer?.Take();
            if(tunnelMode&&transfer==null){
                using var preparation=new CancellationTokenSource();
                tunnelPreparation=preparation;connect.Enabled=false;
                try{
                    var settings=TunnelSettings.Parse(ip,reverse,gatewayName?.Text,tunnelPort?.Text,tunnelFingerprint?.Text,
                        tunnelRelayUrl?.Text,tunnelRelayFingerprint?.Text,tunnelHostId?.Text,tunnelStun?.Text);
                    tunnelOptions=await LoadTunnelOptionsAsync(settings,password,preparation.Token);
                }
                catch(System.OperationCanceledException) when(preparation.IsCancellationRequested){return;}
                catch(Exception error){if(!preparation.IsCancellationRequested)Invalid("聚合认证设置失败："+error.GetBaseException().Message);return;}
                finally{if(allowTurn!=null)allowTurn.Checked=false;tunnelPreparation=null;connect.Enabled=true;}
                // 读取证书时用户可能已按断开、切换到后台或重建了画面。
                if(preparation.IsCancellationRequested||IsFinishing||IsDestroyed||!target.IsValid||surface.Holder?.Surface!=target){
                    tunnelOptions.Certificate.Dispose();return;
                }
            }
            inputError = null;
            discoveryUnavailable=false;connectedLocal=hintHost=null;lanHint=null;
            DirectSession? current = null;
            var codecName = "--";
            PerformanceMonitor? monitor = null;
            current = new DirectSession(target,
                text => RunOnUiThread(() => { if (ReferenceEquals(session, current)) { status.Text = text; if (text.StartsWith("输入通道错误", StringComparison.Ordinal)) inputError = text; } }),
                (codec, width, height) => RunOnUiThread(() =>
                {
                    if (!ReferenceEquals(session, current)) return;
                    if(!tunnelMode)connectedLocal=ip+"|"+(Intent?.GetIntExtra("port",38960)??38960);
                    codecName = codec; surface.SetVideoSize(width, height); SetConnected(true);
#if VD_TEST_PROFILE
                    if(current!=null)SampleDirectSurface(current);
#endif
                }),
                decodeUs => monitor?.FramePresented(decodeUs),
                bytes => monitor?.AddPayload(bytes),tunnelOptions)
            {
                PreferLocal=fromUnified && !tunnelMode && initial && Intent?.GetBooleanExtra("preferLocal",false)==true,
                QualityFolder=FilesDir!.AbsolutePath
            };
            current.Feedback = (left, right) => RunOnUiThread(() => { if(ReferenceEquals(session,current))ApplyVibration(left,right); });
            current.MonitorSwitchChanged = () => RunOnUiThread(() => { if(ReferenceEquals(session,current))RefreshDirectDisplayUi(); });
            current.ViewOnly=viewOnly;session = current;
#if VD_TEST_PROFILE
            if(lanTest!=null){current.LanTest=true;current.Feedback=null;current.ViewOnly=true;}
#endif
            monitor = new PerformanceMonitor(reverse?null:ip, (fps, rtt, decode, mbps) => RunOnUiThread(() =>
            {
                if(!ReferenceEquals(session,current))return;
                if (connected && current.Quality!=null && boundQuality!=current.Quality) BindStreamQuality(current.Quality);
                string actual=current.VideoRate.Sample(System.Environment.TickCount64);
                string route=current.TunnelPath;
                if(route.Length==0)route=tunnelMode?"聚合路径待确认":"局域网直连";
                double? encode=monitor?.LastEncodeMs;
                double? oneWayNet=rtt.HasValue?rtt.Value/2.0:null;
                // 估算端到端帧延迟 = 编码 + 单向网络（RTT/2）+ 解码；缺少单段时仍清晰展示已测分项。
                double? totalDelay=(oneWayNet.HasValue||decode.HasValue||encode.HasValue)
                    ?(encode??0)+(oneWayNet??0)+(decode??0):null;
                string delayText=totalDelay.HasValue?$"~{totalDelay.Value:F1} ms":"--";
                string encText=encode.HasValue?$"{encode.Value:F1}":"--";
                string netText=oneWayNet.HasValue?$"{oneWayNet.Value:F1}":"--";
                string decText=decode.HasValue?$"{decode.Value:F1}":"--";
                string rttText=rtt.HasValue?$"{rtt.Value} ms":"--";
                string rttLabel=tunnelMode?"网络 RTT":"ICMP RTT";
                metricsView.Text=$"{codecName} · {fps:F1} fps · 帧延迟 {delayText}（编码 {encText} · 网络 {netText} · 解码 {decText} ms）\n"+
                    $"{route} · {rttLabel} {rttText} · 实际视频 {actual} · 目标 {current.Quality?.Target}"+(inputError==null?"":"  "+inputError);
            }), tunnelMode ? () => current.TunnelRttMs : null);
            current.EncodeTimeReported = encMs => monitor?.AddEncodeTime(encMs);
            metrics = monitor;
            int pluginPort = Intent?.GetIntExtra("port", 38960) ?? 38960;
            bool allowAux = true;
#if VD_TEST_PROFILE
            allowAux = lanTest == null && Intent?.GetBooleanExtra("mediaOnly", false) != true;
#endif
            if (allowAux && !tunnelMode)
                current.LocalReady=()=>RunOnUiThread(()=>{
                    if(ReferenceEquals(session,current))_ = ConnectAuxiliaryPluginAsync(ip.ToString(), pluginPort is >= 1024 and <= 65535 ? pluginPort : 38960, username);
                });
            else if (allowAux && tunnelMode)
                current.TunnelReady = () => RunOnUiThread(() =>
                {
                    if (!ReferenceEquals(session, current)) return;
                    if (current.TunnelPluginAvailable) _ = ConnectTunnelAuxiliaryPluginAsync(current);
                    // 统一入口保留了原有转发时，不能在另一台电脑上复用同一组监听端口。
                    bool dedicated = fromUnified && Intent?.GetBooleanExtra("dedicatedForward", false) == true;
                    if (!dedicated && current.PortForwardAvailable && current.PortForward != null)
                    {
                        var rules = new PortForwardStore(System.IO.Path.Combine(FilesDir!.AbsolutePath, "port-forwards.json")).Load();
                        if (rules.Any(r => r.Enabled)) current.PortForward.ApplyRules(rules);
                    }
                });
            string ended="远控会话已结束";
            try { await Task.Run(async () => { VendorLoader.Initialize(Assets!, CacheDir!.AbsolutePath, FilesDir!.AbsolutePath); await current.RunAsync(ip, username); }); }
            catch (LocalDiscoveryUnavailableException) when(current.PreferLocal && ReferenceEquals(session,current))
            {
                discoveryUnavailable=true;
                ended="本地原协议无响应";
            }
            catch (System.OperationCanceledException) when(!ReferenceEquals(session,current)) { }
            catch (Exception ex) {
#if VD_TEST_PROFILE
                if(current.LanTest)current.TraceLan(current.LanPhase,ex);
#endif
                if (ReferenceEquals(session, current)) ended = "连接结束：" + ex.GetBaseException().Message;
            }
            finally { if (ReferenceEquals(session, current)) EndPlayer(ended); }
        }
        disconnect.Click += (_, _) => EndPlayer("已断开");
#if VD_TEST_PROFILE
        if(StartLanTest(()=>BeginVideo(null)))return;
        TryFormTest(connect,disconnect);
#endif
        if((!tunnelMode&&Intent?.GetBooleanExtra("automatic",false)==true)||(tunnelMode&&Intent?.GetBooleanExtra("autoConnectRelay",false)==true))surface.PostDelayed(()=>{if(!IsFinishing&&!IsDestroyed&&allowFeedback&&session==null)_=BeginVideo(null,initial:true);},600);
        else foreach(var group in groups)group.Value.Visibility=group.Key=="device"?ViewStates.Visible:ViewStates.Gone;
    }

    protected override void OnActivityResult(int requestCode,Result resultCode,Intent? data)
    {
        base.OnActivityResult(requestCode,resultCode,data);
        if(FinishPublicFileSelection(requestCode,resultCode,data)||keyMapping?.OnFile(requestCode,resultCode,data)==true||requestCode!=SelectTunnelCertificate)return;
        tunnelCertificateUri=resultCode==Result.Ok?data?.Data:null;
        if(tunnelCertificateStatus!=null)tunnelCertificateStatus.Text=tunnelCertificateUri==null?"未选择设备证书":"已选择设备证书";
    }

    private async Task<OriginalTunnelOptions> LoadTunnelOptionsAsync(TunnelSettings settings,string password,CancellationToken cancel)
    {
        bool canRelay=settings.Reverse&&allowTurn?.Checked==true;
        bool require=canRelay&&forceTurn?.Checked==true;
        if(useBoundRelayCert&&tunnelCertificateUri==null){
            var store=new RelayAccountStore(System.IO.Path.Combine(FilesDir!.AbsolutePath,"relay-identity"));
            var (boundCert,_)=store.EnsureCertificate();
            // 与 WPF 公网设备卡一致。只在绑定身份的反向连接中重建一次直达，
            // 捕获本次用户选择，后续清空表单或切换页签都不能改变中转授权。
            return new OriginalTunnelOptions(settings.Gateway,settings.GatewayPin,boundCert,settings.Directory,settings.DirectoryPin,settings.HostId,settings.Stun,settings.Reverse)
            {
                AllowTurn=canRelay,
                RequireTurn=require,
                RetryDirect=settings.Reverse&&!canRelay
            };
        }
        if(tunnelCertificateUri==null)throw new InvalidOperationException("请先选择设备证书 PFX");
        using var source=ContentResolver?.OpenInputStream(tunnelCertificateUri)??throw new IOException("无法读取设备证书");
        using var buffer=new MemoryStream();var chunk=new byte[8192];byte[]? bytes=null;X509Certificate2? certificate=null;
        try {
            while(true){int count=await source.ReadAsync(chunk.AsMemory(),cancel);if(count==0)break;if(buffer.Length+count>1024*1024)throw new IOException("设备证书文件过大");buffer.Write(chunk,0,count);}
            bytes=buffer.ToArray();
            cancel.ThrowIfCancellationRequested();
            certificate=X509CertificateLoader.LoadPkcs12(bytes,password,X509KeyStorageFlags.EphemeralKeySet);
            if(!certificate.HasPrivateKey)throw new InvalidOperationException("设备证书缺少私钥");
            var options=new OriginalTunnelOptions(settings.Gateway,settings.GatewayPin,certificate,settings.Directory,settings.DirectoryPin,settings.HostId,settings.Stun,settings.Reverse){AllowTurn=canRelay,RequireTurn=require};
            certificate=null;return options;
        } finally {if(bytes!=null)CryptographicOperations.ZeroMemory(bytes);CryptographicOperations.ZeroMemory(chunk);if(buffer.TryGetBuffer(out var memory))CryptographicOperations.ZeroMemory(memory.AsSpan());certificate?.Dispose();}
    }

    private void ShowControls(bool open,bool keys=false)
    {
        controls.Visibility=open?ViewStates.Visible:ViewStates.Gone;
        keyBar.Visibility=keys?ViewStates.Visible:ViewStates.Gone;
        pane.Show(open||keys,resetScroll:keys||open);
    }

    // 切换传输路径只释放旧播放器。统一入口启动的最终会话才结束 Activity 并回到原列表。
    private void EndPlayer(string reason,bool forceClose=false)
    {
        StopSession();
        status.Text=reason;
        if(IsFinishing||IsDestroyed)return;
        if(fromUnified)
        {
            Intent result=new();
            result.PutExtra("videoNotice",reason);
            // 活动仍兼容原有外部直连入口，局域网提示只回传给本应用的设备页。
            if(CallingActivity?.PackageName==PackageName)
            {
                result.PutExtra("discoveryUnavailable",discoveryUnavailable);
                if(connectedLocal!=null)result.PutExtra("localConnected",connectedLocal);
                if(lanHint!=null && hintHost!=null)
                {
                    result.PutExtra("hintHost",hintHost);
                    result.PutExtra("lanAddress",lanHint.Address);
                    result.PutExtra("lanPort",lanHint.Port);
                }
            }
            SetResult(Result.Ok,result);
        }
        if(fromUnified||forceClose)Finish();
    }

    private DirectQuality? boundQuality;
    private LinearLayout qualityPanel=null!;
    private Spinner qualityRate=null!,qualityFps=null!;
    private TextView qualityStatus=null!;

    private void BuildDirectDisplaySwitcher(NativeUi ui, LinearLayout parent)
    {
        directDisplayPanel = ui.Column();
        directDisplayPanel.Visibility = ViewStates.Gone;
        parent.AddView(directDisplayPanel);
        directDisplayPanel.AddView(ui.Text("切换远程显示", 16));
        directDisplayNote = ui.Text("", 12, "#66758C");
        directDisplayPanel.AddView(directDisplayNote);

        directSwitchMonitorButton = ui.Button("切换下一块屏幕（原协议）", () =>
        {
            if (session?.SwitchMonitor() == true)
                directDisplayNote.Text = "已请求切换远程屏幕…";
            else
                directDisplayNote.Text = "当前会话暂不支持原协议切屏";
        }, true);
        directSwitchMonitorButton.Visibility = ViewStates.Gone;
        directDisplayPanel.AddView(directSwitchMonitorButton);

        directX11Row = ui.Row();
        directX11Row.Visibility = ViewStates.Gone;
        directX11Spinner = new Spinner(this) { ContentDescription = "远程 X11 会话" };
        directX11SwitchButton = ui.Button("切换会话", () =>
        {
            if (!auxPluginReady || pendingDirectDisplayId != null) return;
            int pos = directX11Spinner.SelectedItemPosition;
            if (pos < 0 || pos >= directX11Targets.Length) return;
            string target = directX11Targets[pos];
            pendingDirectDisplayId = "vd-disp-" + Guid.NewGuid().ToString("N");
            directX11SwitchButton.Enabled = false;
            directDisplayNote.Text = $"正在切换至 X11 会话 {target}…";
            _ = SendAuxAsync(new { type = "config.set", id = pendingDirectDisplayId, scope = "desktop.x11Display", target });
        }, true);
        directX11Row.AddView(directX11Spinner, new LinearLayout.LayoutParams(0, -2, 1));
        directX11Row.AddView(directX11SwitchButton, new LinearLayout.LayoutParams(-2, -2));
        directDisplayPanel.AddView(directX11Row);
    }

    private void BindAuxDisplays(JsonElement payload)
    {
        if (payload.ValueKind != JsonValueKind.Object) return;
        string currentX11 = payload.TryGetProperty("x11Display", out var curX11) && curX11.ValueKind == JsonValueKind.String
            ? curX11.GetString() ?? "" : "";
        List<string> labels = [], values = [];
        int selected = 0;
        if (payload.TryGetProperty("x11Displays", out var arr) && arr.ValueKind == JsonValueKind.Array)
        {
            foreach (JsonElement item in arr.EnumerateArray())
            {
                string disp = item.TryGetProperty("display", out var dEl) && dEl.ValueKind == JsonValueKind.String ? dEl.GetString() ?? "" : "";
                if (disp.Length == 0) continue;
                int w = item.TryGetProperty("width", out var wEl) && wEl.TryGetInt32(out int wv) ? wv : 0;
                int h = item.TryGetProperty("height", out var hEl) && hEl.TryGetInt32(out int hv) ? hv : 0;
                if (disp == currentX11) selected = values.Count;
                values.Add(disp);
                labels.Add(w > 0 && h > 0 ? $"{disp} · {w}×{h}" : disp);
            }
        }
        directX11Targets = values.ToArray();
        if (labels.Count > 0)
        {
            directX11Spinner.Adapter = new ArrayAdapter<string>(this, global::Android.Resource.Layout.SimpleSpinnerDropDownItem, labels);
            directX11Spinner.SetSelection(selected);
        }
        auxScreenCount = payload.TryGetProperty("screens", out var scr) && scr.ValueKind == JsonValueKind.Array
            ? scr.GetArrayLength() : 0;
        if (pendingDirectDisplayId == null)
        {
            directDisplayNote.Text = values.Count > 0
                ? $"当前 X11 会话：{currentX11}" + (auxScreenCount > 0 ? $" · 共 {auxScreenCount} 块屏幕" : "")
                : (auxScreenCount > 1 ? $"检测到 {auxScreenCount} 块屏幕，可点击轮切" : "");
        }
        RefreshDirectDisplayUi();
    }

    private void RefreshDirectDisplayUi()
    {
        if (IsDestroyed || directDisplayPanel == null) return;
        bool hasNativeSwitch = session != null && (session.CanSwitchMonitor || auxScreenCount > 1);
        bool hasX11 = auxPluginReady && directX11Targets.Length > 0;
        directSwitchMonitorButton.Visibility = hasNativeSwitch ? ViewStates.Visible : ViewStates.Gone;
        directSwitchMonitorButton.Enabled = hasNativeSwitch && connected;
        directX11Row.Visibility = hasX11 ? ViewStates.Visible : ViewStates.Gone;
        directX11SwitchButton.Enabled = hasX11 && pendingDirectDisplayId == null;
        directDisplayPanel.Visibility = (hasNativeSwitch || hasX11) ? ViewStates.Visible : ViewStates.Gone;
        if (hasNativeSwitch && !hasX11 && string.IsNullOrEmpty(directDisplayNote.Text))
            directDisplayNote.Text = "宿主存在多块显示器，点击按钮轮切画面。";
    }

    private void ResetAuxDisplayUi()
    {
        directX11Targets = [];
        auxScreenCount = 0;
        pendingDirectDisplayId = null;
        RefreshDirectDisplayUi();
    }

    private void ResetDirectDisplayUi()
    {
        directX11Targets = [];
        auxScreenCount = 0;
        pendingDirectDisplayId = null;
        if (directDisplayNote != null) directDisplayNote.Text = "";
        RefreshDirectDisplayUi();
    }

    private void BuildStreamQuality(NativeUi ui,LinearLayout parent)
    {
        qualityPanel=ui.Column();
        qualityPanel.Visibility=ViewStates.Gone;
        parent.AddView(qualityPanel);
        qualityStatus=ui.Text("",13,"#66758C");
        qualityPanel.AddView(qualityStatus);
        LinearLayout row=ui.Row();
        qualityPanel.AddView(row);
        Spinner Picker(string label,int[] values,string unit)
        {
            Spinner picker=new(this){ContentDescription=label};
            picker.Adapter=new ArrayAdapter<string>(this,global::Android.Resource.Layout.SimpleSpinnerDropDownItem,
                values.Select(n=>$"{n} {unit}").ToArray());
            row.AddView(picker,new LinearLayout.LayoutParams(0,-2,1));
            return picker;
        }
        qualityRate=Picker("目标码率",StreamTarget.Rates,"Mbps");
        qualityFps=Picker("目标帧率",StreamTarget.Frames,"FPS");
        qualityPanel.AddView(ui.Button("应用码率和帧率",()=>{
            if (session==null || boundQuality==null || session.Quality!=boundQuality) return;
            try
            {
                StreamTarget selected=new(StreamTarget.Rates[qualityRate.SelectedItemPosition],
                    StreamTarget.Frames[qualityFps.SelectedItemPosition]);
                qualityStatus.Text=session.SetStreamQuality(selected);
            }
            catch(Exception error) { qualityStatus.Text="应用失败 · "+error.GetBaseException().Message; }
        },true));
    }

    private void BindStreamQuality(DirectQuality? quality)
    {
        // 格式变化和每秒统计不能覆盖用户尚未应用的选择。
        if (quality==boundQuality) return;
        boundQuality=quality;
        qualityPanel.Visibility=quality==null?ViewStates.Gone:ViewStates.Visible;
        if (quality==null) return;
        qualityStatus.Text=$"{quality.Route}目标 · {quality.Target}";
        qualityRate.SetSelection(Array.IndexOf(StreamTarget.Rates,quality.Target.Mbps));
        qualityFps.SetSelection(Array.IndexOf(StreamTarget.Frames,quality.Target.Fps));
    }

    private void SetConnected(bool value)
    {
        if(routeButton!=null){
            bool available=value&&session?.Switchable==true;
            routeButton.Visibility=available?ViewStates.Visible:ViewStates.Gone;
            if(available)routeButton.Text=session!.TunnelPath+" · "+(session.ViaTurn?"重连切回直达":"重连切至授权中转");
        }
        BindStreamQuality(value?session?.Quality:null);
        RefreshDirectDisplayUi();
        connected = value;handle?.SetActive(value);if(!value)handle?.RestoreOrientation();
        ShowControls(!value);
        metricsView.Visibility = value ? ViewStates.Visible : ViewStates.Gone;
        menu.Visibility = ViewStates.Visible;
        if (!value) { keyBar.Visibility = ViewStates.Gone; virtualPad.Visibility = ViewStates.Gone; zoom = 1; surface.ScaleX = surface.ScaleY = 1; surface.TranslationX = surface.TranslationY = 0; }
        if (value) { surface.RequestFocus(); ActionBar?.Hide(); Window?.AddFlags(WindowManagerFlags.KeepScreenOn); Window?.SetFlags(WindowManagerFlags.Fullscreen, WindowManagerFlags.Fullscreen); }
        else { Window?.ClearFlags(WindowManagerFlags.Fullscreen | WindowManagerFlags.KeepScreenOn); ActionBar?.Hide(); }
    }

    private void MappingInput(MappingKey key,bool down)
    {
        if(key.MouseButton!=0){mappedMouse?.Set("mapping",key.MouseButton,down);return;}
        if(key.Wheel!=0){if(down)session?.MappedMotion(0,0,15*key.Wheel);return;}
        SendKey("mapping",(ushort)key.ScanCode,down);
    }
    private void MappingAction(string type,bool down)
    {
        if(type=="keyboard"){
            ime.RequestFocus();((InputMethodManager?)GetSystemService(InputMethodService))?.ShowSoftInput(ime,ShowFlags.Implicit);return;
        }
        if(down)previousZoom=zoom;
        zoom=down?Math.Min(4,previousZoom*2):previousZoom;
        surface.ScaleX=surface.ScaleY=zoom;
    }
    private void PhysicalPointer(float x,float y,int flags)
    {
        session?.MouseButton(4,(flags&8)!=0,true);session?.MouseButton(5,(flags&16)!=0,true);
        session?.Pointer(x,y,true,(flags&1)!=0,(flags&2)!=0,(flags&4)!=0);
    }
    private bool CanSend=>smallWindow?.Active!=true&&connected&&!viewOnly&&allowFeedback&&session!=null&&keyMapping?.IsEditing!=true;
    private void ReleaseControls()
    {
        ime?.CancelInput();
        foreach(var stop in stopHolding)stop();
        videoPointer?.Reset();touchGeneration++;computer?.Cancel();keyMapping?.ReleaseAll();gamepad?.Reset();virtualPad.Reset();
        keyArbiter?.Clear();mappedMouse?.Clear();session?.ReleaseInput();physicalKeys.Clear();
    }
    public override void OnBackPressed()
    {
        if(videoPointer?.Capturing==true){ReleaseControls();return;}
        ReleaseControls();
        if(keyMapping?.IsEditing==true){keyMapping.CancelEdit();return;}
        if(connected&&(pane.Expanded||virtualPad.Visibility==ViewStates.Visible)){ShowControls(false);virtualPad.Visibility=ViewStates.Gone;return;}
        EndPlayer("已返回列表",forceClose:true);
    }
    private void ClearTunnelPassword()
    {
        if(tunnelPassword!=null)tunnelPassword.Text="";
    }
    private void StopSession()
    {
        ClearTunnelPassword();
        tunnelPreparation?.Cancel();
        ReleaseControls();videoPointer?.Reset(true);var current = session; session = null; metrics?.Dispose(); metrics = null;
        auxPluginReady = auxTextSupported = auxClipboardSupported = auxClipboardImageSupported = false;clipboardImages.Reset();
        lastSyncedClipboard = lastSyncedClipboardImageHash = pendingClipboardPullId = null;
        ResetDirectDisplayUi();
        clipPullButton.Enabled = clipPushButton.Enabled = clipImagePullButton.Enabled = clipImagePushButton.Enabled = clipSyncSwitch.Enabled = pointerModeButton.Enabled = false;
        BindPublicFiles(null);
        var aux = auxPlugin; auxPlugin = null; if (aux != null) _ = aux.DisposeAsync();
        SetConnected(false); current?.Dispose();
    }

    private async Task TapKey(ushort code)
    {
        if(!CanSend)return;
        string source="ime-"+Guid.NewGuid().ToString("N");
        SendKey(source,code,true);await Task.Delay(50);SendKey(source,code,false);
    }
    private void SendKey(string source,ushort code,bool down,bool repeat=false){if(session!=null&&(!down||CanSend))keyArbiter?.Set(source,code,down,repeat);}
    private async void SendText(string text)
    {
        if(!CanSend||string.IsNullOrEmpty(text))return;
        var current=session;int generation=touchGeneration;
        if (auxPlugin != null && auxPluginReady && auxTextSupported)
        {
            await SendAuxAsync(new { type = "input.send", kind = "TextInput", data = text });
            return;
        }
        foreach (var character in text)
        {
            if(!CanSend||generation!=touchGeneration||!ReferenceEquals(session,current))return;
            var (code, shift) = AndroidKeyMap.Character(character);
            if (code == 0) { RunOnUiThread(() => Toast.MakeText(this, "当前软键盘仅支持 PC 基础字符（辅助插件未连接）", ToastLength.Short)?.Show()); continue; }
            string source="ime-shift-"+Guid.NewGuid().ToString("N");
            if (shift) SendKey(source,42,true); await TapKey(code); if (shift) SendKey(source,42,false);
        }
    }
    private async Task ConnectAuxiliaryPluginAsync(string host, int pluginPort, string username)
    {
        if (string.IsNullOrWhiteSpace(username)) return;
        var aux = CreateAuxPluginClient();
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
    /// <summary>在公网聚合会话内经由受控 Plugin DataChannel 建立辅助插件连接（Relay 短期签发鉴权），支持中文输入、图文剪贴板与绝对指针模式切换。</summary>
    private async Task ConnectTunnelAuxiliaryPluginAsync(DirectSession current)
    {
        int pluginPort = current.TunnelPluginPort;
        if (pluginPort is < 1024 or > 65535) return;
        var aux = CreateAuxPluginClient();
        try
        {
            await aux.ConnectWithRelayGrantAsync("127.0.0.1", pluginPort, current.RequestPluginGrantAsync, startVideo: false);
            if (!ReferenceEquals(auxPlugin, aux) || !ReferenceEquals(session, current)) { await aux.DisposeAsync(); return; }
            auxPluginReady = true;
            RunOnUiThread(() => {
                if (!ReferenceEquals(auxPlugin,aux)||!ReferenceEquals(session,current))return;
                hintHost=current.PublicHostId;
                lanHint=LocalEndpoint.Hint(aux.Capabilities);
                OnAuxMessage(aux.Capabilities);
            });
        }
        catch (Exception ex)
        {
            global::Android.Util.Log.Warn("VDClient", "[Tunnel] 辅助插件连接未就绪：" + ex.GetBaseException().GetType().Name);
            if (ReferenceEquals(auxPlugin, aux)) auxPlugin = null;
            try { await aux.DisposeAsync(); } catch (Exception) { }
        }
    }
    private PluginSessionClient CreateAuxPluginClient()
    {
        var aux = new PluginSessionClient();
        auxPlugin = aux;
        aux.Message = message => RunOnUiThread(() => { if (ReferenceEquals(auxPlugin, aux)) OnAuxMessage(message); });
        aux.ClipboardImage = bytes => { var copy = bytes.ToArray(); RunOnUiThread(() => { if (ReferenceEquals(auxPlugin, aux)) OnAuxClipboardImage(copy); }); };
        aux.Failed = _ => RunOnUiThread(() => { if (ReferenceEquals(auxPlugin, aux)) { auxPluginReady = auxTextSupported = auxClipboardSupported = auxClipboardImageSupported = false; clipboardImages.Reset(); pendingClipboardPullId = null; BindPublicFiles(null); ResetAuxDisplayUi(); clipPullButton.Enabled = clipPushButton.Enabled = clipImagePullButton.Enabled = clipImagePushButton.Enabled = clipSyncSwitch.Enabled = pointerModeButton.Enabled = false; } });
        return aux;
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
                    if (auxPlugin?.Files is { Enabled: true } pubFiles) BindPublicFiles(pubFiles);
                    if (auxClipboardSupported && clipSyncSwitch.Checked) _ = SendAuxAsync(new { type = "clipboard.subscribe", enabled = true });
                    BindAuxDisplays(message);
                    break;
                case "desktop.displays":
                    BindAuxDisplays(message);
                    break;
                case "operation.error":
                    if (message.TryGetProperty("id", out var errIdEl) && errIdEl.ValueKind == JsonValueKind.String && errIdEl.GetString() == pendingDirectDisplayId)
                    {
                        pendingDirectDisplayId = null;
                        string? err = message.TryGetProperty("error", out var eEl) && eEl.ValueKind == JsonValueKind.String ? eEl.GetString() : null;
                        directDisplayNote.Text = err == "display_unavailable" ? "目标 X11 会话不可用" : "切换显示失败：" + (err ?? "unknown");
                        RefreshDirectDisplayUi();
                    }
                    break;
                case "config.current":
                    if (message.TryGetProperty("id", out var cfgIdEl) && cfgIdEl.ValueKind == JsonValueKind.String && cfgIdEl.GetString() == pendingDirectDisplayId)
                    {
                        pendingDirectDisplayId = null;
                        directDisplayNote.Text = "已切换远程显示。";
                        RefreshDirectDisplayUi();
                    }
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
                    if(smallWindow?.Active==true||!auxClipboardSupported||!allowFeedback||(!manual&&(!clipSyncSwitch.Checked||!string.IsNullOrEmpty(id)))||value.Length>262144)break;
                    if (manual) pendingClipboardPullId = null;
                    if(!manual&&lastSyncedClipboard==value)break;
                    if(value.Length>0&&ClipboardImageProvider.CopyText(this,value) is {} warning){
                        Toast.MakeText(this,warning,ToastLength.Short)?.Show();break;
                    }
                    lastSyncedClipboard=value;
                    if (manual || clipSyncSwitch.Checked)
                        Toast.MakeText(this, string.IsNullOrEmpty(value) ? "宿主剪贴板为空" : $"已同步宿主剪贴板（{value.Length} 字）", ToastLength.Short)?.Show();
                    break;
                }
                case "clipboard.accepted": Toast.MakeText(this, "已同步到宿主剪贴板", ToastLength.Short)?.Show(); break;
                case "clipboard.image":
                    if (smallWindow?.Active!=true&&allowFeedback&&auxClipboardImageSupported&&clipboardImages.Announce(message,clipSyncSwitch.Checked)==0)
                    {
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
        if(!CanSend&&ClientUi.IsInput(payload))return;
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
        if(smallWindow?.Active==true||!allowFeedback||!auxClipboardImageSupported||
            !clipboardImages.Take(png,clipSyncSwitch.Checked,out bool manual))return;
        string hash=ClipboardImageProvider.HashBytes(png);
        if(!manual&&hash==lastSyncedClipboardImageHash)return;
        // 原协议页没有图片预览。与插件页共用发布和来源判断，完成后立即释放解码位图。
        using var decoded=ClipboardImageProvider.CopyImage(this,png,out string error);
        if(decoded==null){Toast.MakeText(this,error,ToastLength.Short)?.Show();return;}
        lastSyncedClipboardImageHash=hash;
        Toast.MakeText(this,$"已同步宿主图片剪贴板（{Math.Max(1,png.Length/1024)} KB）",ToastLength.Short)?.Show();
    }
    private void SyncLocalClipboardToHost()
    {
        if(smallWindow?.Active==true||!allowFeedback||!auxClipboardSupported||!clipSyncSwitch.Checked||
            !auxPluginReady||auxPlugin?.Ready!=true)return;
        var item=ClipboardImageProvider.ReadLocal(this,true,auxClipboardImageSupported);
        if(item.Image is {} png){
            string hash=ClipboardImageProvider.HashBytes(png);
            if(hash==lastSyncedClipboardImageHash)return;
            lastSyncedClipboardImageHash=hash;_ = SendAuxBinaryAsync(4,png);return;
        }
        string? text=item.Text;
        if(string.IsNullOrEmpty(text)||text==lastSyncedClipboard||ClipboardImageTransfer.PrivateInvite(text))return;
        lastSyncedClipboard=text;
        _ = SendAuxAsync(new {type="clipboard.set",id=Guid.NewGuid().ToString("N"),data=text});
    }
    private void PushLocalClipboard()
    {
        if(!auxClipboardSupported||smallWindow?.Active==true||!allowFeedback||!auxPluginReady||auxPlugin?.Ready!=true)return;
        var item=ClipboardImageProvider.ReadLocal(this,false,false);
        if(string.IsNullOrEmpty(item.Text)){Toast.MakeText(this,item.Error??"本机剪贴板为空",ToastLength.Short)?.Show();return;}
        lastSyncedClipboard=item.Text;
        _ = SendAuxAsync(new {type="clipboard.set",id=Guid.NewGuid().ToString("N"),data=item.Text});
    }
    private void PushLocalClipboardImage()
    {
        if(!auxClipboardImageSupported||smallWindow?.Active==true||!allowFeedback||!auxPluginReady||auxPlugin?.Ready!=true)return;
        var item=ClipboardImageProvider.ReadLocal(this,false,true);
        if(item.Image is not {} png){Toast.MakeText(this,item.Error??"本机剪贴板没有图片",ToastLength.Short)?.Show();return;}
        lastSyncedClipboardImageHash=ClipboardImageProvider.HashBytes(png);
        _ = SendAuxBinaryAsync(4,png);
    }
    public override bool DispatchKeyEvent(KeyEvent? e)
    {
#if VD_TEST_PROFILE
        if(checkingForm){checkingForm=false;FormLog("failed form key");return true;}
#endif
        if(videoPointer?.Key(e)==true)return true;
        if (CanSend && (CurrentFocus is not EditText || ReferenceEquals(CurrentFocus,ime)) && e != null && e.Action is KeyEventActions.Down or KeyEventActions.Up)
        {
            var down = e.Action == KeyEventActions.Down;
            if(gamepad?.Key(e)==true)return true;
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
        if(connected&&e!=null&&gamepad?.Motion(e)==true)return true;
        return base.DispatchGenericMotionEvent(e);
    }
    public override void OnConfigurationChanged(global::Android.Content.Res.Configuration next)
    {
        ReleaseControls();
        base.OnConfigurationChanged(next);
        zoom=1;surface.ScaleX=surface.ScaleY=1;surface.TranslationX=surface.TranslationY=0;
        if(smallWindow?.Active!=true)pane.Layout(next);
    }
    public override void OnWindowFocusChanged(bool hasFocus)
    {
        base.OnWindowFocusChanged(hasFocus);
        if(!hasFocus)handle?.CancelDrag();
#if VD_TEST_PROFILE
        if(lanFocused&&!hasFocus){lanTest?.Cancel();StopSession();return;}
#endif
        if(hasFocus)SyncLocalClipboardToHost();else if(connected)ReleaseControls();
    }
    public override void OnPictureInPictureModeChanged(bool small,global::Android.Content.Res.Configuration? configuration)
    {
        base.OnPictureInPictureModeChanged(small,configuration!);smallWindow?.Mode(small);
    }
    protected override void OnStop()
    {
        if(smallWindow?.Active==true&&!IsChangingConfigurations){smallWindow.Exit();StopSession();Finish();}
        base.OnStop();
    }
    protected override void OnResume(){base.OnResume();if(!IsInPictureInPictureMode)smallWindow?.Exit();networkNotice?.Start();allowFeedback=true;keyMapping?.Reload();handle?.Reload();handle?.SetActive(connected);}
    protected override void OnPause()
    {
        networkNotice?.Stop();ClearTunnelPassword();
        tunnelPreparation?.Cancel();
#if VD_TEST_PROFILE
        VerifyFormPause();
        if(lanTest!=null){lanTest.Cancel();StopSession();}
#endif
        allowFeedback=false;handle?.SetActive(false);ReleaseControls();
        base.OnPause();
    }
    private void ApplyVibration(float left,float right)=>gamepad?.Vibrate(left,right);
    protected override void OnDestroy(){StopSession();gamepad?.Close();gamepad=null;base.OnDestroy();}
}
