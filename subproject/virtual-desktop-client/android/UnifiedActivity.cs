using Android.App;
using Android.OS;
using Android.Views;
using Android.Content;
using Android.Graphics;
using Android.Media;
using Android.Views.InputMethods;
using Android.Widget;
using System.Text.Json;
using System.Net;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

[Activity(SupportsPictureInPicture=true,ResizeableActivity=true,ConfigurationChanges=SessionHandle.LayoutChanges, MainLauncher=true,Exported=true)]
public sealed partial class UnifiedActivity : Activity
{
    private NativeUi ui=null!;
    private EditText address=null!,port=null!,token=null!,account=null!,mac=null!,textInput=null!;
    private TextView controllerStatus=null!,assistanceStatus=null!;
    private TextView status=null!,badge=null!,hostMetrics=null!,clipboardPreview=null!;
    private LinearLayout home=null!,workspace=null!,tools=null!,navigation=null!;
    private Button connect=null!,disconnect=null!,snapshot=null!,telemetry=null!,sleep=null!,sendText=null!,clipboardPull=null!,clipboardPush=null!,clipboardImagePull=null!,clipboardImagePush=null!,pointerModeButton=null!;
    private Switch audio=null!,autoSleep=null!,clipboardSync=null!;
    private ImeEditText ime=null!;
    private readonly ClipboardImageTransfer clipboardImages=new();
    private bool textInputSupported,clipboardSupported,clipboardImageSupported,pointerTouchMode;
    private string? lastSyncedClipboard,lastSyncedClipboardImageHash,pendingClipboardPullId;
    private ImageView snapshotImage=null!,clipboardImageView=null!;
    private Bitmap? bitmap,clipboardBitmap;
    private VirtualPadView? virtualPad;
    private KeyMappingController? keyMapping;
    private KeyInputArbiter? keyArbiter,mouseArbiter;
    private readonly Dictionary<string,LinearLayout> panels=new();
    private PluginSessionClient? session;
    private AudioTrack? output;
    private bool connecting,updating,foreground,openingVideo;
    private SessionWindow? smallWindow;
    private readonly List<Action> stopHolding=[];
    private ComputerKeyboard? computer;
    private GamepadPanel? gamepadPanel;
    private readonly HashSet<int> physicalKeys=new();
    private float lastX,lastY;
    protected override void OnCreate(Bundle? state)
    {
        base.OnCreate(state);
        RestorePickerSequence(state);
        mouseArbiter=new KeyInputArbiter((code,down)=>Send(new{type="input.send",kind=down?"MouseDown":"MouseUp",code}));
        keyArbiter=new KeyInputArbiter((code,down)=>Send(new{type="input.send",kind=down?"KeyDown":"KeyUp",code}),virtualKeys:true);ActionBar?.Hide();ui=new NativeUi(this);
        LinearLayout root=ui.Column();
        root.SetBackgroundColor(Color.ParseColor(ClientUi.Background));
        shell=ui.Column();
        shell.SetPadding(ui.Dp(14),ui.Dp(8),ui.Dp(14),ui.Dp(4));
        root.AddView(shell,new LinearLayout.LayoutParams(-1,-1));
        LinearLayout header=ui.Row();
        header.SetGravity(GravityFlags.CenterVertical);
        header.AddView(ui.Text("Virtual Desktop",21,ClientUi.Brand),new LinearLayout.LayoutParams(0,-2,1));
        badge=ui.Text("未连接",12,"#66758C");
        header.AddView(badge);
        resumeSession=ui.Button("返回远控",ShowWorkspace,true);
        header.AddView(resumeSession,new LinearLayout.LayoutParams(-2,-2){LeftMargin=ui.Dp(8)});
        shell.AddView(header);
        status=ui.Text("",12,"#66758C");
        shell.AddView(status);
        noticeSlot=ui.Column();
        shell.AddView(noticeSlot);
        networkNotice=new MeteredNetworkNotice(this,ui,noticeSlot);
        home=ui.Column();
        AddPage(ClientPage.Devices,home);
        BuildPublicRelayPage();
        #if !VD_TEST_PROFILE
        _ = CheckAndroidUpdateAsync(false);
        #endif
        forwardPage=new PortForwardPage(this,ui,ShowPublicRelay,ForwardEnded,UpdatePageHint);
        AddPage(ClientPage.Forward,forwardPage.View);

        ISharedPreferences preferences=GetSharedPreferences("devices",FileCreationMode.Private)!;
        LinearLayout devices=ui.Column();
        home.AddView(devices);
        LinearLayout form=ui.Card(home);
        form.AddView(ui.Text("手动连接",19));
        address=ui.Field(form,"宿主地址",preferences.GetString("address","192.168.1.101")!);
        port=ui.Field(form,"插件端口",preferences.GetString("port","38960")!);
        port.InputType=global::Android.Text.InputTypes.ClassNumber;
        token=ui.Field(form,"连接令牌（不保存）",secret:true);
        connect=ui.Button("连接音频与控制",()=>_ = ConnectAsync(),true);
        form.AddView(connect);
        form.AddView(ui.Button("本地办公连接",StartManualOffice));
        InitializeDevices(form,devices);
        LinearLayout advanced=ui.Card(home);
        advanced.AddView(ui.Text("原生视频",18));
        account=ui.Field(advanced,"原厂账号",preferences.GetString("account","")!);
        advanced.AddView(ui.Text("反向 Relay 可以留空宿主地址，在聚合设置中选择电脑。",12,"#66758C"));
        ui.Actions(advanced,ui.Button("开始原生视频",()=>_ = OpenVideoAsync()),ui.Button("UDP 聚合视频",()=>_ = OpenVideoAsync(true)));
        LinearLayout wake=ui.Section(advanced,"局域网唤醒");
        mac=ui.Field(wake,"网卡 MAC",preferences.GetString("mac","")!);
        wake.AddView(ui.Button("发送局域网唤醒包",()=>_ = WakeAsync()));
        advanced.AddView(ui.Button("共享本机",()=>{
            if(session!=null||!connect.Enabled){status.Text="请先断开当前远程电脑，再发起手机共享";return;}
            var intent=new Intent(this,typeof(MobileShareActivity));
            intent.PutExtra("address",address.Text?.Trim());intent.PutExtra("port",port.Text);
            StartActivity(intent);
        }));
        pluginPane=new SessionPane(this,ui);
        workspace=pluginPane.Root;
        workspace.Visibility=ViewStates.Gone;
        root.AddView(workspace,new LinearLayout.LayoutParams(-1,-1));
        status.TextChanged+=(_,_)=>{
            pluginPane.Summary.Text=status.Text;
            status.Visibility=string.IsNullOrEmpty(status.Text)?ViewStates.Gone:ViewStates.Visible;
        };
        tools=ui.Card(pluginPane.Body);
        pluginPane.Toggle.Click+=(_,_)=>{Release();ShowPluginTools(!pluginPane.Expanded);};
        BuildPluginVideo(tools);
        backToList=ui.Button("返回设备",()=>SelectPage(pages.SessionOrigin));
        nativeVideoButton=ui.Button("原生视频",()=>_ = OpenVideoAsync());
        ui.Actions(tools,backToList,nativeVideoButton);
        disconnect=ui.Button("断开插件连接",()=>_ = DisconnectAsync());
        disconnect.Enabled=false;
        tools.AddView(disconnect);
        tools.AddView(ui.Text("控制中心",18));
        foreach((string label,string name)[] row in new[]{
            new[]{("画面 / 声音","media"),("键盘 / 鼠标","input")},
            new[]{("手柄","gamepad"),("设备","device")}})
            ui.Actions(tools,row.Select(item=>ui.Button(item.label,()=>ShowTool(item.name))).ToArray());
        foreach(string name in new[]{"media","input","gamepad","device"}){var panel=ui.Column();panels[name]=panel;tools.AddView(panel);panel.Visibility=name=="media"?ViewStates.Visible:ViewStates.Gone;}
        BuildTools();BuildSessionSecurity(panels["device"]);BuildSessionDisplay(panels["device"]);BuildAnnotations(panels["media"]);
        smallWindow=new SessionWindow(this,root,pluginSurface,Release,small=>{
            if(small){annotations?.Leave();}
            else pluginPane.Layout(Resources!.Configuration!);
            pendingClipboardPullId=null;clipboardImages.Reset();
            handle?.SetActive(!small&&foreground&&HasPlayback);
        },text=>status.Text=text);
        panels["media"].AddView(ui.Button("小窗观看",()=>smallWindow.Enter(PictureReady&&keyMapping?.IsEditing!=true)));
        BuildNavigation();
        SetContentView(root);Window?.SetSoftInputMode(SoftInput.AdjustResize);SetCapabilities(default);
#if VD_TEST_PROFILE
        if(!OpenNativeProbe()&&!OpenOfficeProbe()&&!OpenShareProbe())BeginIdleTest();
#else
        // 先显示本地设备，目录证书或网络异常不能阻止用户连接本地。
        root.Post(()=>{try{if(!IsDestroyed&&!IsFinishing&&RenderPublicRelayState()!=null)_=RefreshPublicHostsAsync();}
            catch(Exception){relayStatusView.Text="公网身份暂不可用，仍可连接本地设备";}});
#endif
    }
    private SessionHandle? handle;
    private MeteredNetworkNotice? networkNotice;
    private VideoPointerController? videoPointer;
    private Switch viewOnly=null!;
    private bool hostInput;
    private bool CanControl=>annotations?.Drawing!=true&&smallWindow?.Active!=true&&foreground&&hostInput&&!viewOnly.Checked&&keyMapping?.IsEditing!=true;
    private void BuildTools()
    {
        var media=panels["media"];
        BuildRemoteDisplaySwitcher(media);
        viewOnly=new Switch(this){Text="仅观看（停用键鼠、文字和手柄）"};
        viewOnly.SetTextColor(Color.ParseColor(ClientUi.Ink));media.AddView(viewOnly);
        viewOnly.CheckedChange+=(_,e)=>{
            if(updating)return;
            Release();status.Text=e.IsChecked?"仅观看，已释放全部输入":"已允许远端输入";
        };
        videoSettings=ui.Column();media.AddView(videoSettings);
        videoOptions=new VideoOptionsPanel(this,ui,videoSettings,message=>session?.SendAsync(message)??Task.FromException(new IOException("连接已断开")),RestartPluginVideoAsync);audio=new Switch(this){Text="播放系统声音",Checked=false};audio.SetTextColor(Color.ParseColor(ClientUi.Ink));media.AddView(audio);
        audio.CheckedChange+=(_,e)=>{
            if(updating)return;
            if(e.IsChecked)StartAudio();
            else{StopAudio();if(pluginPlayback==null)Send(new{type="audio.stop"});}
        };
        snapshot=ui.Button("获取宿主截图",()=>Send(new{type="desktop.snapshot",id=Guid.NewGuid().ToString("N")}));media.AddView(snapshot);snapshotImage=new ImageView(this);snapshotImage.SetAdjustViewBounds(true);media.AddView(snapshotImage,new LinearLayout.LayoutParams(-1,-2));
        var input=panels["input"];
        input.AddView(ui.Text("快捷键支持按住；切换工具释放输入。",12,"#66758C"));var keys=ui.Grid(input);
        keyMapping=new KeyMappingController(this,ui,pluginVideoArea,input,MappingInput,()=>CanControl&&session!=null&&HasPlayback,Release,text=>status.Text=text,
            (x,y)=>Send(new{type="input.send",kind="MouseRelative",x,y}),MappingAction);
        videoPointer=new VideoPointerController(this,ui,pluginSurface,pluginVideoArea,input,keyMapping,
            ()=>HasPlayback&&workspace.Visibility==ViewStates.Visible,()=>CanControl&&session!=null,
            Release,text=>status.Text=text,
            (x,y,flags)=>{
                Send(new{type="input.send",kind="MouseMove",x,y});VideoButtons(flags);
            },(x,y,flags,wheel)=>{
                if(x!=0||y!=0)Send(new{type="input.send",kind="MouseRelative",x,y});
                VideoButtons(flags);
                if(wheel!=0)Send(new{type="input.send",kind="Scroll",y=wheel});
            },scale=>pluginSurface.ScaleX=pluginSurface.ScaleY=scale);
        BuildTablet(input);
        foreach(var key in ClientUi.Keys){var button=ui.Button(key.Label,()=>{});bool isModifier=key.VirtualKey is 16 or 17 or 18 or 20 or 91 or 92 or 160 or 161 or 162 or 163 or 164 or 165;stopHolding.Add(NativeUi.Hold(button,()=>Input("KeyDown",key.VirtualKey),()=>Input("KeyUp",key.VirtualKey),repeat:!isModifier));ui.Cell(keys,button);}
        var pad=ui.Text("相对鼠标触控区",16,ClientUi.Brand);pad.Gravity=GravityFlags.Center;pad.SetBackgroundColor(Color.ParseColor("#E8F2FF"));input.AddView(pad,new LinearLayout.LayoutParams(-1,ui.Dp(135)));
        pad.Touch+=(_,args)=>{var e=args.Event;if(e==null)return;switch(e.ActionMasked){case MotionEventActions.Down:lastX=e.GetX();lastY=e.GetY();pad.Parent?.RequestDisallowInterceptTouchEvent(true);break;case MotionEventActions.Move:videoPointer.Pad(e.GetX()-lastX,e.GetY()-lastY);lastX=e.GetX();lastY=e.GetY();break;case MotionEventActions.Up:case MotionEventActions.Cancel:pad.Parent?.RequestDisallowInterceptTouchEvent(false);break;}args.Handled=true;};
        var mouse=ui.Grid(input);foreach(var item in new[]{("左键",1),("右键",2),("中键",3)}){var button=ui.Button(item.Item1,()=>{});stopHolding.Add(NativeUi.Hold(button,()=>Input("MouseDown",item.Item2),()=>Input("MouseUp",item.Item2)));ui.Cell(mouse,button);}input.AddView(ui.Button("释放输入",Release));
        pointerModeButton=ui.Button("绝对指针：普通鼠标",()=>{if(session==null)return;string next=pointerTouchMode?"mouse":"touch";Send(new{type="config.set",scope="input.pointerMode",id="pointer-mode-"+Guid.NewGuid().ToString("N"),absolutePointerMode=next});});pointerModeButton.Enabled=false;input.AddView(pointerModeButton);
        ime=new ImeEditText(this){Alpha=.05f,FocusableInTouchMode=true};
        ime.TextCommitted=SendTextInput;ime.DeleteRequested=()=>_ = TapVirtualKey(8);ime.EnterRequested=()=>_ = TapVirtualKey(13);
        input.AddView(ime,new LinearLayout.LayoutParams(ui.Dp(2),ui.Dp(2)));
        input.AddView(ui.Button("系统键盘（中文实时转发）",()=>{Release();ime.RequestFocus();((InputMethodManager?)GetSystemService(InputMethodService))?.ShowSoftInput(ime,ShowFlags.Implicit);}));
        textInput=ui.Field(input,"中文 / 文本输入");
        sendText=ui.Button("发送文本到光标",()=>{string value=textInput.Text??"";if(CanControl&&textInputSupported&&!string.IsNullOrEmpty(value)){SendTextInput(value);textInput.Text="";}});input.AddView(sendText);
        clipboardPull=ui.Button("读取宿主剪贴板并复制",()=>{pendingClipboardPullId=Guid.NewGuid().ToString("N");Send(new{type="clipboard.get",id=pendingClipboardPullId});});input.AddView(clipboardPull);
        clipboardPush=ui.Button("发送本机剪贴板到宿主",PushLocalClipboard);input.AddView(clipboardPush);
        clipboardImagePull=ui.Button("读取宿主图片并复制",()=>{if(!clipboardImageSupported)return;Send(new{type="clipboard.image.get",id=clipboardImages.Begin()});});input.AddView(clipboardImagePull);
        clipboardImagePush=ui.Button("发送本机图片到宿主",PushLocalClipboardImage);input.AddView(clipboardImagePush);
        clipboardSync=new Switch(this){Text="自动双向同步剪贴板",Checked=true};clipboardSync.SetTextColor(Color.ParseColor(ClientUi.Ink));input.AddView(clipboardSync);
#if VD_TEST_PROFILE
        clipboardSync.Checked=false;
#endif
        clipboardSync.CheckedChange+=(_,e)=>{if(updating)return;clipboardImages.Reset();pendingClipboardPullId=null;Send(new{type="clipboard.subscribe",enabled=e.IsChecked});if(e.IsChecked)SyncLocalClipboardToHost();};
        clipboardPreview=ui.Text("宿主剪贴板预览：暂无",12,"#66758C");input.AddView(clipboardPreview);
        clipboardImageView=new ImageView(this){Visibility=ViewStates.Gone};clipboardImageView.SetAdjustViewBounds(true);input.AddView(clipboardImageView,new LinearLayout.LayoutParams(-1,-2));
        bool Active()=>CanControl&&foreground&&session!=null;
        computer=new ComputerKeyboard(this,ui,input,Release,Active,(source,key,down)=>keyArbiter?.Set(source,key.VirtualKey,down));
        var gamepad=panels["gamepad"];gamepad.AddView(ui.Text("虚拟手柄与实体手柄",17));
        virtualPad=new VirtualPadView(this);virtualPad.SetBackgroundColor(Color.ParseColor("#101620"));
        gamepad.AddView(virtualPad,new LinearLayout.LayoutParams(-1,ui.Dp(260)));
        gamepadPanel=new GamepadPanel(this,ui,gamepad,virtualPad,Active,Release,ReleasePhysical,
            p=>Send(p.Message()),(key,down)=>{
                if(key.MouseButton!=0)mouseArbiter?.Set("pad",key.MouseButton,down);
                else keyArbiter?.Set("pad",key.VirtualKey,down);
            },(x,y,z)=>{
                if(x!=0||y!=0)Send(new{type="input.send",kind="MouseRelative",x,y});
                if(z!=0)Send(new{type="input.send",kind="Scroll",y=z});
            });
        handle=new SessionHandle(this,ui,pluginVideoArea,media,keyMapping,()=>{
            Release();ShowPluginTools(true);
            tools.Post(()=>{tools.RequestRectangleOnScreen(new Rect(0,0,tools.Width,ui.Dp(160)),false);});
        },Release);
        var device=panels["device"];
        controllerStatus=ui.Text("");assistanceStatus=ui.Text("");
        device.AddView(controllerStatus);device.AddView(assistanceStatus);BuildShortcuts(device);BuildFiles(device);
        telemetry=ui.Button("查看宿主性能",()=>Send(new{type="telemetry.start"}));device.AddView(telemetry);hostMetrics=ui.Text("性能尚未加载",12,"#66758C");device.AddView(hostMetrics);autoSleep=new Switch(this){Text="最后一个客户端断开 60 秒后睡眠"};autoSleep.SetTextColor(Color.ParseColor(ClientUi.Ink));device.AddView(autoSleep);autoSleep.CheckedChange+=(_,e)=>{if(updating)return;bool requested=e.IsChecked;updating=true;autoSleep.Checked=!requested;updating=false;Send(new{type="config.set",autoSleep=requested});};sleep=ui.Button("宿主睡眠…",ConfirmSleep);device.AddView(sleep);
    }
    private void ConfirmSleep()
    {
        Release();using var dialog=new AlertDialog.Builder(this);dialog.SetTitle("宿主睡眠");dialog.SetMessage("让宿主电脑进入睡眠？");dialog.SetNegativeButton("取消",(_,_)=>{});dialog.SetPositiveButton("睡眠",(_,_)=>Send(new{type="power.sleep"}));dialog.Show();
    }
    private void ShowTool(string name){Release();foreach(var pair in panels)pair.Value.Visibility=pair.Key==name?ViewStates.Visible:ViewStates.Gone;}
    private void SaveDevice()=>GetSharedPreferences("devices",FileCreationMode.Private)!.Edit()!.PutString("address",address.Text!.Trim())!.PutString("port",port.Text)!.PutString("account",account.Text!.Trim())!.PutString("mac",mac.Text!.Trim())!.Apply();
    private async Task ConnectAsync()
    {
        if(connecting||disconnecting||session!=null||checkingLocal)return;
        if(!IPAddress.TryParse(address.Text,out IPAddress? ip)||!int.TryParse(port.Text,out int number)||number<1||number>65535||(!IPAddress.IsLoopback(ip)&&string.IsNullOrEmpty(token.Text))){status.Text="请填写有效地址、端口和令牌";return;}
        await ConnectSessionAsync(ip.ToString(),number,token.Text??"",null);
    }

    // 目录办公与插件直连共用一次会话的输入、音频和断开流程，只有直连才能写入本地设备历史。
    private async Task ConnectSessionAsync(string target,int number,string credential,PublicOfficeOptions? office,bool localOffice=false,bool fromCard=false)
    {
        int startedAt=pages.BeginSession();
        if(office==null)token.Text="";
        SetOfficeUi(office!=null||localOffice,localOffice);
        connecting=true;var current=new PluginSessionClient();session=current;
        deviceList?.StopCheck();LockConnection(true);
        current.Message=message=>RunOnUiThread(()=>{if(ReferenceEquals(session,current))OnMessage(message);});
        current.Status=text=>RunOnUiThread(()=>{
            if(!ReferenceEquals(session,current))return;
            status.Text=text;
            if(office!=null)relayStatusView.Text=text;
        });
        current.ExtraBinary=(kind,payload)=>
            ReferenceEquals(session,current)&&officeActive&&kind==OfficeWire.Kind&&officePlayback is {} player
                ?player.FeedAsync(payload):Task.CompletedTask;
        current.Failed=error=>RunOnUiThread(()=>{
            if(ReferenceEquals(session,current))
                _=DisconnectAsync(office!=null?OfficeDisconnectReason(error):"连接结束："+error.Message);
        });
        current.Snapshot=data=>{var copy=data.ToArray();RunOnUiThread(()=>{if(!ReferenceEquals(session,current))return;var image=BitmapFactory.DecodeByteArray(copy,0,copy.Length);if(image==null)return;snapshotImage.SetImageBitmap(image);bitmap?.Dispose();bitmap=image;});};
        current.ClipboardImage=data=>{var copy=data.ToArray();RunOnUiThread(()=>{if(ReferenceEquals(session,current))HandleRemoteClipboardImage(copy);});};
        current.Video=data=>{if(ReferenceEquals(session,current))pluginPlayback?.Feed(data);};
        current.Audio=data=>{
            if(!ReferenceEquals(session,current)||output is not {} target)return;
            try {
                var bytes=data.ToArray();
                int count=target.Write(bytes,0,bytes.Length,WriteMode.NonBlocking);
#if VD_TEST_PROFILE
                if(count>0&&!reportedPcm){reportedPcm=true;global::Android.Util.Log.Info("VDValidation","plugin-pcm-first="+count);}
#endif
            } catch(ObjectDisposedException){}catch(Java.Lang.IllegalStateException){}
        };current.Feedback=(left,right)=>RunOnUiThread(()=>{if(ReferenceEquals(session,current))gamepadPanel?.Vibrate(left,right);});
        try{
            if(office!=null)await current.ConnectPublicOfficeAsync(office,CancellationToken.None);
            else await current.ConnectAsync(target,number,credential,false);
            if(!ReferenceEquals(session,current))return;
            if(office==null){
#if VD_TEST_PROFILE
                // 设备卡片验收只写该轮的临时设备库，不改本机初始地址和账户。
                if(idleTest&&cardProbe!=null)RememberTarget(target,number);
                if(!idleTest)
#endif
                {SaveDevice();RememberTarget(target,number);}
            }
            if(office!=null && publicOfficeTarget is {} targetHost)
            {
                returnOfficeCard=targetHost;
                RememberPublicHint(targetHost.Scope,targetHost.Id,LocalEndpoint.Hint(current.Capabilities));
            }
            SetCapabilities(current.Capabilities);
            disconnect.Enabled=true;
            ShowPluginTools(true);
            if(pages.EnterWorkspace(startedAt))RenderPage();
            else {
                resumeSession.Visibility=ViewStates.Visible;
                UpdatePageHint();
            }
            if(officeActive || fromCard && pluginStart.Enabled)await StartVisibleMediaAsync(current);
            else if(fromCard)status.Text="本地插件已连接，可打开控制中心";
            else status.Text=hostInput?"已连接，可使用控制中心或原生视频":"已连接，当前授权不含输入";
        }catch(Exception error){
            if(ReferenceEquals(session,current))await DisconnectAsync("连接失败："+error.Message);
        }finally{
            connecting=false;
            if(!IsDestroyed)LockConnection(session!=null||disconnecting);
        }
    }
    private void SetCapabilities(JsonElement message)
    {
        bool Flag(string key)=>message.ValueKind==JsonValueKind.Object&&ClientUi.Capability(message,key);
        securityClient?.Bind(message);displayClient?.Bind(Flag("sessionDisplay"));annotations?.Bind(Flag("annotations"));
        BindRemoteDisplaySwitcher(message);
        BindFiles(session?.Files);
        controllerStatus.Text=session==null?"":ClientUi.Controllers(message);
        assistanceStatus.Text=Flag("assisted")?"宿主已同意本次协助，结束时请断开":"";
        hostInput=ClientUi.CanInput(message);
        updating=true;
        viewOnly.Enabled=hostInput;
        if(!hostInput)viewOnly.Checked=message.ValueKind==JsonValueKind.Object;
        viewOnly.Text=!hostInput&&session!=null?"当前授权不含输入":"仅观看（停用键鼠、文字和手柄）";
        updating=false;
        pluginStart.Enabled=Flag(officeActive?"office":"video")&&!HasPlayback;
        snapshot.Enabled=Flag("video");telemetry.Enabled=Flag("telemetry");sleep.Enabled=autoSleep.Enabled=Flag("power");audio.Enabled=Flag("audio");
        bool hadClipboard=clipboardSupported;
        textInputSupported=Flag("textInput");clipboardSupported=Flag("clipboard");clipboardImageSupported=Flag("clipboardImage");
        sendText.Enabled=textInputSupported;clipboardPull.Enabled=clipboardPush.Enabled=clipboardSync.Enabled=clipboardSupported;clipboardImagePull.Enabled=clipboardImagePush.Enabled=clipboardImageSupported;
        pointerModeButton.Enabled=hostInput&&ClientUi.Permitted(message,"settings");
        if(clipboardSupported&&!hadClipboard&&clipboardSync.Checked&&session!=null)Send(new{type="clipboard.subscribe",enabled=true});
    }
    private void OnMessage(JsonElement message)
    {
        try{
            if(securityClient?.Receive(message)==true||displayClient?.Receive(message)==true||annotations?.Receive(message)==true||quick.Receive(message)||videoOptions.Receive(message)||HandleRemoteDisplayMessage(message))return;
            switch(message.GetProperty("type").GetString()){
            // session.ready 已交给目录等组件。界面由 ConnectAsync 在握手完成后统一绑定，避免就绪前订阅或重复初始化。
            case "session.ready":break;
            case "session.pong":controllerStatus.Text=ClientUi.Controllers(message);break;
            case "video.ready":
                if(pluginPlayback!=null&&message.TryGetProperty("id",out var startId)&&startId.ValueKind==JsonValueKind.String&&startId.GetString()==pluginVideoId)BindTablet(message);
                break;
            case "office.failed":
                if(officeActive&&message.TryGetProperty("id",out var officeId)&&officeId.GetString()==pluginVideoId)
                    _=DisconnectAsync("办公桌面启动失败，请检查宿主桌面、插件版本和权限");
                break;
            case "operation.error":
                if(tablet?.Failed(message)==true){ResetTablet(true);status.Text="平板触控已停止，请检查宿主画面和权限";break;}
                if(HasPlayback&&message.TryGetProperty("id",out var videoId)&&videoId.ValueKind==JsonValueKind.String&&videoId.GetString()==pluginVideoId)_=StopPluginVideoAsync();
                break;
            case "config.current":using(var data=JsonDocument.Parse(message.GetProperty("data").GetString()??"{}")){if(data.RootElement.TryGetProperty("autoSleep",out var value)){updating=true;autoSleep.Checked=value.GetBoolean();updating=false;}if(data.RootElement.TryGetProperty("absolutePointerMode",out var pm)&&pm.ValueKind==JsonValueKind.String){pointerTouchMode=pm.GetString()=="touch";pointerModeButton.Text=pointerTouchMode?"绝对指针：Windows 触屏":"绝对指针：普通鼠标";}}break;
            case "telemetry.sample":hostMetrics.Text=ClientUi.Telemetry(message);break;
            case "desktop.ready":status.Text="已收到宿主截图";break;
            case "power.accepted":status.Text="宿主已接受睡眠请求";break;
            case "clipboard.text":
            {
                string value=message.TryGetProperty("data",out var item)?item.GetString()??"":"";
                string? id=message.TryGetProperty("id",out var replyId)?replyId.GetString():null;
                bool manual=id!=null&&id==pendingClipboardPullId;
                if(smallWindow?.Active==true||!foreground||!clipboardSupported||(!manual&&(!clipboardSync.Checked||!string.IsNullOrEmpty(id)))||value.Length>262144)break;
                if(manual)pendingClipboardPullId=null;
                if(!manual&&lastSyncedClipboard==value)break;
                if(value.Length>0&&ClipboardImageProvider.CopyText(this,value) is {} warning){status.Text=warning;break;}
                lastSyncedClipboard=value;
                clipboardPreview.Text=string.IsNullOrEmpty(value)?"宿主剪贴板为空":"宿主剪贴板："+(value.Length>120?value[..120]+"…":value);
                status.Text=string.IsNullOrEmpty(value)?"宿主剪贴板为空":$"已同步宿主剪贴板（{value.Length} 字）";
                break;
            }
            case "clipboard.accepted":status.Text="已同步到宿主剪贴板";break;
            case "clipboard.image":if(smallWindow?.Active!=true&&foreground&&clipboardImageSupported&&clipboardImages.Announce(message,clipboardSync.Checked)==0){status.Text="宿主剪贴板暂无图片";}break;
            case "clipboard.image.accepted":status.Text="图片已同步到宿主剪贴板";break;
        }}catch(Exception){updating=false;status.Text="无法读取宿主状态";}
    }
    // 建连时 session 已有值，但现场同意可能尚未返回。取消时仅重置本地控件，不向握手通道抢发释放或业务数据。
    private async void Send(object message)
    {
        var current=session;
        if(current?.Ready!=true||(!CanControl&&ClientUi.IsInput(message)))return;
        try{await current.SendAsync(message);}
        catch(Exception error){if(ReferenceEquals(session,current))status.Text=error.Message;}
    }
    private async void SendBinary(byte kind,ReadOnlyMemory<byte> payload)
    {
        var current=session;
        if(current?.Ready!=true)return;
        try{await current.SendBinaryAsync(kind,payload);}
        catch(Exception error){if(ReferenceEquals(session,current))status.Text="图片发送失败："+error.Message;}
    }
    private void MappingInput(MappingKey key,bool down)
    {
#if VD_TEST_PROFILE
        // 仅独立版合成宏运行的短窗口记录相邻事件时间，不记录用户输入或键值。
        probeMacroTimes?.Add(global::System.Environment.TickCount64);
#endif
        if(key.MouseButton!=0){mouseArbiter?.Set("mapping",key.MouseButton,down);return;}
        if(key.Wheel!=0){if(down)Send(new{type="input.send",kind="Scroll",x=0,y=120*key.Wheel});return;}
        keyArbiter?.Set("mapping",key.VirtualKey,down);
    }
    private float priorPluginZoom=1;
    private void MappingAction(string type,bool down)
    {
        if(type=="keyboard"){
            ime.RequestFocus();((InputMethodManager?)GetSystemService(InputMethodService))?.ShowSoftInput(ime,ShowFlags.Implicit);return;
        }
        if(down)priorPluginZoom=pluginSurface.ScaleX;
        pluginSurface.ScaleX=pluginSurface.ScaleY=down?Math.Min(4,priorPluginZoom*2):priorPluginZoom;
    }
    protected override void OnActivityResult(int requestCode,Result resultCode,Intent? data)
    {
        base.OnActivityResult(requestCode,resultCode,data);
        if(requestCode==VideoRequest){
            HandleVideoResult(resultCode,data);
            return;
        }
        if(HandleRelayActivityResult(requestCode,resultCode,data))return;
        if(!FinishFileSelection(requestCode,resultCode,data))keyMapping?.OnFile(requestCode,resultCode,data);
    }
    public override void OnRequestPermissionsResult(int requestCode,string[] permissions,global::Android.Content.PM.Permission[] grantResults)
    {
        base.OnRequestPermissionsResult(requestCode,permissions,grantResults);
        HandleRelayPermissionResult(requestCode,grantResults);
    }
    private void Input(string kind,int code)
    {
        if(!CanControl)return;
        if(kind is "MouseDown" or "MouseUp"){if(session!=null)mouseArbiter?.Set("shortcut",code,kind=="MouseDown");return;}
        if(kind is "KeyDown" or "KeyUp"){if(session!=null)keyArbiter?.Set("shortcut",code,kind=="KeyDown",kind=="KeyDown");return;}
        Send(new{type="input.send",kind,code});
    }
    private async Task TapVirtualKey(int code)
    {
        if(!CanControl||session==null)return;
        string source="ime-"+Guid.NewGuid().ToString("N");
        keyArbiter?.Set(source,code,true);await Task.Delay(50);keyArbiter?.Set(source,code,false);
    }
    private void SendTextInput(string text){if(session==null||!textInputSupported||string.IsNullOrEmpty(text))return;Send(new{type="input.send",kind="TextInput",data=text});}
    private void HandleRemoteClipboardImage(byte[] png)
    {
        if(smallWindow?.Active==true||!foreground||!clipboardImageSupported||
            !clipboardImages.Take(png,clipboardSync.Checked,out bool manual))return;
        string hash=ClipboardImageProvider.HashBytes(png);
        if(!manual&&hash==lastSyncedClipboardImageHash)return;
        var decoded=ClipboardImageProvider.CopyImage(this,png,out string error);
        if(decoded==null){status.Text=error;return;}
        lastSyncedClipboardImageHash=hash;
        clipboardImageView.SetImageBitmap(decoded);clipboardImageView.Visibility=ViewStates.Visible;
        clipboardBitmap?.Dispose();clipboardBitmap=decoded;
        status.Text=$"已同步宿主图片剪贴板（{Math.Max(1,png.Length/1024)} KB）";
    }
    private void SyncLocalClipboardToHost()
    {
        if(smallWindow?.Active==true||!foreground||!clipboardSupported||!clipboardSync.Checked||session?.Ready!=true)return;
        var item=ClipboardImageProvider.ReadLocal(this,true,clipboardImageSupported);
        if(item.Image is {} png){
            string hash=ClipboardImageProvider.HashBytes(png);
            if(hash==lastSyncedClipboardImageHash)return;
            lastSyncedClipboardImageHash=hash;SendBinary(4,png);return;
        }
        string? text=item.Text;
        if(string.IsNullOrEmpty(text)||text==lastSyncedClipboard||ClipboardImageTransfer.PrivateInvite(text))return;
        lastSyncedClipboard=text;
        Send(new{type="clipboard.set",id=Guid.NewGuid().ToString("N"),data=text});
    }
    private void PushLocalClipboard()
    {
        if(!clipboardSupported||smallWindow?.Active==true||!foreground||session?.Ready!=true)return;
        var item=ClipboardImageProvider.ReadLocal(this,false,false);
        if(item.Error!=null){status.Text=item.Error;return;}
        string? text=string.IsNullOrEmpty(item.Text)?textInput.Text:item.Text;
        if(string.IsNullOrEmpty(text)){status.Text="本机剪贴板和输入框均为空";return;}
        if(text.Length>262144){status.Text="文字超过长度限制";return;}
        lastSyncedClipboard=text;
        Send(new{type="clipboard.set",id=Guid.NewGuid().ToString("N"),data=text});
    }
    private void PushLocalClipboardImage()
    {
        if(!clipboardImageSupported||smallWindow?.Active==true||!foreground||session?.Ready!=true)return;
        var item=ClipboardImageProvider.ReadLocal(this,false,true);
        if(item.Image is not {} png){status.Text=item.Error??"本机剪贴板没有图片";return;}
        lastSyncedClipboardImageHash=ClipboardImageProvider.HashBytes(png);SendBinary(4,png);
    }
    private void Release()
    {
        ime?.CancelInput();
        foreach(var stop in stopHolding)stop();
        ResetTablet();videoPointer?.Reset();computer?.Cancel();keyMapping?.ReleaseAll();gamepadPanel?.Reset();virtualPad?.Reset();physicalKeys.Clear();
        keyArbiter?.Clear();mouseArbiter?.Clear();Send(new{type="input.release"});
    }
    private async Task DisconnectAsync(string reason="已断开")
    {
        if(disconnecting||session==null)return;
        disconnecting=true;
        try{
            reason=securityClient?.FinalNotice??reason;securityClient?.Bind(default);
            displayClient?.Bind(false);annotations?.Bind(false);Release();var current=session;session=null;BindFiles(null);quick.Reset(false);deviceList?.Disconnect();renderDevices?.Invoke();
            cancelConnect.Visibility=ViewStates.Gone;handle?.RestoreOrientation();videoOptions.Reset();
            await StopPluginVideoAsync(false);StopAudio();
            lastSyncedClipboard=lastSyncedClipboardImageHash=pendingClipboardPullId=null;clipboardImages.Reset();
            clipboardImageView.Visibility=ViewStates.Gone;clipboardImageView.SetImageBitmap(null);
            clipboardBitmap?.Dispose();clipboardBitmap=null;
            snapshotImage.SetImageBitmap(null);bitmap?.Dispose();bitmap=null;
            clipboardPreview.Text="宿主剪贴板预览：暂无";hostMetrics.Text="性能尚未加载";
            textInput.Text=token.Text="";
            updating=true;audio.Checked=false;updating=false;
            if(current!=null)await current.DisposeAsync();
            if(IsDestroyed||session!=null)return;
            if(officeActive){if(!localOfficeActive)relayStatusView.Text=reason;SetOfficeUi(false);}
            badge.Text="未连接";status.Text=reason;pluginVideoStatus.Text="连接插件后开始视频";disconnect.Enabled=false;SetCapabilities(default);
            ReturnFromPluginWorkspace();
        }finally{
            disconnecting=false;
            if(!IsDestroyed)LockConnection(session!=null);
        }
    }
    private void ReturnFromPluginWorkspace()
    {
        bool inWorkspace=pages.Current==ClientPage.Workspace;
        pages.EndSession();
        var restore=returnOfficeCard;
        returnOfficeCard=null;
        if(inWorkspace)
        {
            RenderPage();
            if(restore is {} card && card.Scope==linkScope)showDeviceCard?.Invoke(card.Id);
        }
        else resumeSession.Visibility=ViewStates.Gone;
        UpdatePageHint();
    }
#if VD_TEST_PROFILE
    private bool reportedPcm;
#endif
    private void StartAudio()
    {
        if(session==null||output!=null)return;
        try{
            output=new AudioTrack(global::Android.Media.Stream.Music,48000,ChannelOut.Stereo,global::Android.Media.Encoding.Pcm16bit,38400,AudioTrackMode.Stream);
            output.Play();
            if(pluginPlayback==null)Send(new{type="audio.start"});
        }catch(Exception error){
            StopAudio();updating=true;audio.Checked=false;updating=false;status.Text=error.Message;
        }
    }
    private void StopAudio(){var current=output;output=null;try{current?.Stop();current?.Release();current?.Dispose();}catch(Exception){}}
    private async Task OpenVideoAsync(bool tunnel=false,DeviceRow? selected=null)
    {
        if(openingVideo||disconnecting||checkingLocal)return;
        if(connecting){status.Text="请等待插件认证完成";return;}
        bool validAddress=TunnelSettings.TryAddress(address.Text,false,out _,tunnel);
        if((!tunnel&&!validAddress)||string.IsNullOrWhiteSpace(account.Text)){status.Text=tunnel?"请先填写原厂账号":"请在设备页填写 IPv4 地址与原厂账号";SelectPage(ClientPage.Devices);account.RequestFocus();return;}
        openingVideo=true;
        try {
            // 反向入口不需要可直连地址，留空时保留上次直连设备记录。
            if(validAddress)SaveDevice();
            if(session!=null)await session.StopMediaAsync();
            await DisconnectAsync();
            if(IsFinishing||IsDestroyed)return;
            var intent=new Intent(this,typeof(MainActivity));intent.PutExtra("address",address.Text!.Trim());intent.PutExtra("port",int.TryParse(port.Text,out int pluginPort)&&pluginPort is >=1024 and <=65535?pluginPort:38960);intent.PutExtra("account",account.Text!.Trim());intent.PutExtra("tunnel",tunnel);intent.PutExtra("automatic",!tunnel);
            DeviceRow? row=selected;
            if(!tunnel && row==null && int.TryParse(port.Text,out int number))
            {
                var local=new SavedDevice(address.Text!.Trim(),number,savedName.Text??"",mac.Text??"",partner.Checked).Validated();
                row=new(null,local,null,true,DeviceState.Unknown);
            }
            OpenPlayer(intent,row);
        }catch(Exception error){status.Text="切换失败："+error.Message;}
        finally{openingVideo=false;}
    }
    private async Task WakeAsync(){try{await WakeOnLan.SendAsync(mac.Text!);SaveDevice();status.Text="唤醒包已发送，设备启动后再连接";}catch(Exception error){status.Text=error.Message;}}
    private void ReleasePhysical()
    {
        foreach(int key in physicalKeys)keyArbiter?.Set("physical",key,false);
        physicalKeys.Clear();
        for(int button=1;button<=5;button++)mouseArbiter?.Set("physical",button,false);
    }
    public override bool DispatchKeyEvent(KeyEvent? e)
    {
#if VD_TEST_PROFILE
        if(idleTest){interrupted=true;return true;}
#endif
        if(videoPointer?.Key(e)==true)return true;
        if(e==null||session==null||!CanControl||workspace.Visibility!=ViewStates.Visible||e.Action is not (KeyEventActions.Down or KeyEventActions.Up))
            return base.DispatchKeyEvent(e);
        if(gamepadPanel?.Key(e)==true)return true;
        int code=AndroidKeyMap.Virtual(e.KeyCode);
        bool down=e.Action==KeyEventActions.Down;
        if(code==0||CurrentFocus is EditText&&(down||!physicalKeys.Contains(code)))return base.DispatchKeyEvent(e);
        if(down)physicalKeys.Add(code);else physicalKeys.Remove(code);
        keyArbiter?.Set("physical",code,down,code is not (16 or 17 or 18 or 20 or 91 or 92 or 160 or 161 or 162 or 163 or 164 or 165));
        return true;
    }
    public override bool DispatchGenericMotionEvent(MotionEvent? e)
    {
        if(e!=null&&session!=null&&CanControl&&workspace.Visibility==ViewStates.Visible){
            if(gamepadPanel?.Motion(e)==true)return true;
        }
        return base.DispatchGenericMotionEvent(e);
    }
    private void VideoButtons(int flags)
    {
        for(int i=1;i<=5;i++)mouseArbiter?.Set("physical",i,(flags&(1<<(i-1)))!=0);
    }
    public override void OnConfigurationChanged(global::Android.Content.Res.Configuration next)
    {
        Release();
        base.OnConfigurationChanged(next);
        pluginSurface.ScaleX=pluginSurface.ScaleY=1;pluginSurface.TranslationX=pluginSurface.TranslationY=0;
        if(smallWindow?.Active!=true)pluginPane.Layout(next);
    }
    public override void OnWindowFocusChanged(bool hasFocus){
        base.OnWindowFocusChanged(hasFocus);
        if(!hasFocus)handle?.CancelDrag();
#if VD_TEST_PROFILE
        if(!hasFocus&&idleTest&&!waitingFocus&&smallWindow?.Active!=true)interrupted=true;
#endif
        if(hasFocus)SyncLocalClipboardToHost();else if(session!=null){annotations?.SetDrawing(false,true);Release();}
    }
    public override void OnPictureInPictureModeChanged(bool small,global::Android.Content.Res.Configuration? configuration)
    {
        base.OnPictureInPictureModeChanged(small,configuration!);smallWindow?.Mode(small);
    }
    protected override void OnStop()
    {
        if(smallWindow?.Active==true&&!IsChangingConfigurations){smallWindow.Exit();_=DisconnectAsync();Finish();}
        base.OnStop();
    }
    protected override void OnResume(){base.OnResume();if(!IsInPictureInPictureMode)smallWindow?.Exit();networkNotice?.Start();foreground=true;keyMapping?.Reload();handle?.Reload();handle?.SetActive(HasPlayback);if(publicRelayPage?.IsShown==true)RefreshLocalTotpUi(GetRelayStore().LoadProfile());}
    protected override void OnPause(){
        StopLocalCheck();StopLocalTotpTimer();networkNotice?.Stop();foreground=false;token.Text="";annotations?.Leave();handle?.SetActive(false);
        // 显式画中画和系统文档选择器仅释放输入。其余后台切换保留原来的断开策略。
        if(smallWindow?.Active==true||picker!=null)Release();else _=DisconnectAsync();
        base.OnPause();
    }
    public override void OnBackPressed()
    {
        if(videoPointer?.Capturing==true){Release();return;}
        if(pages.Current==ClientPage.Workspace)
        {
            Release();
            if(keyMapping?.IsEditing==true){keyMapping.CancelEdit();return;}
            if(HasPlayback&&pluginPane.Expanded){ShowPluginTools(false);return;}
            if(pluginPlayback!=null){_=StopPluginVideoAsync();return;}
            SelectPage(pages.SessionOrigin);
            return;
        }
        if(pages.Current!=ClientPage.Devices){SelectPage(ClientPage.Devices);return;}
        base.OnBackPressed();
    }
    protected override void OnDestroy(){updateCancel?.Cancel();forwardPage?.Close();StopLocalTotpTimer();foreground=false;_ = DisconnectAsync();gamepadPanel?.Close();gamepadPanel=null;deviceList?.Dispose();base.OnDestroy();}
}
