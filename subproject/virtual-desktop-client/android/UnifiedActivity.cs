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

[Activity(Label="Virtual Desktop 统一客户端",MainLauncher=true,Exported=true)]
public sealed partial class UnifiedActivity : Activity
{
    private NativeUi ui=null!;
    private EditText address=null!,port=null!,token=null!,account=null!,mac=null!,textInput=null!;
    private TextView status=null!,badge=null!,hostMetrics=null!,clipboardPreview=null!;
    private LinearLayout home=null!,workspace=null!,tools=null!,navigation=null!;
    private Button connect=null!,disconnect=null!,snapshot=null!,telemetry=null!,sleep=null!,sendText=null!,clipboardPull=null!,clipboardPush=null!,clipboardImagePull=null!,clipboardImagePush=null!,pointerModeButton=null!;
    private Switch audio=null!,autoSleep=null!,clipboardSync=null!;
    private ImeEditText ime=null!;
    private bool textInputSupported,clipboardSupported,clipboardImageSupported,pendingClipboardImagePull,pointerTouchMode;
    private string? lastSyncedClipboard,lastSyncedClipboardImageHash,pendingClipboardPullId;
    private ImageView snapshotImage=null!,clipboardImageView=null!;
    private Bitmap? bitmap,clipboardBitmap;
    private VirtualPadView? virtualPad;
    private KeyMappingController? keyMapping;
    private KeyInputArbiter? keyArbiter;
    private readonly Dictionary<string,LinearLayout> panels=new();
    private PluginSessionClient? session;
    private AudioTrack? output;
    private bool connecting,updating,foreground,openingVideo;
    private int buttons;private float lx,ly,rx,ry;private byte lt,rt;
    private float lastX,lastY;
    protected override void OnCreate(Bundle? state)
    {
        base.OnCreate(state);keyArbiter=new KeyInputArbiter((code,down)=>Send(new{type="input.send",kind=down?"KeyDown":"KeyUp",code}));ActionBar?.Hide();ui=new NativeUi(this);
        var root=ui.Column();root.SetBackgroundColor(Color.ParseColor(ClientUi.Background));root.SetPadding(ui.Dp(16),ui.Dp(12),ui.Dp(16),ui.Dp(8));
        var header=ui.Row();header.AddView(ui.Text("VD  统一客户端",23,ClientUi.Brand),new LinearLayout.LayoutParams(0,-2,1));badge=ui.Text("未连接",12,"#66758C");header.AddView(badge);root.AddView(header);
        status=ui.Text("选择设备，开始远控或仅使用音频与控制",12,"#66758C");root.AddView(status);
        var scroll=new ScrollView(this){FillViewport=true};var pages=ui.Column();scroll.AddView(pages);root.AddView(scroll,new LinearLayout.LayoutParams(-1,0,1));
        home=ui.Column();workspace=ui.Column();workspace.Visibility=ViewStates.Gone;pages.AddView(home);pages.AddView(workspace);
        var preferences=GetSharedPreferences("devices",FileCreationMode.Private)!;
        var device=ui.Card(home);device.AddView(ui.Text("我的设备",22));device.AddView(ui.Text("▣  远程电脑",26,ClientUi.Brand));device.AddView(ui.Text(preferences.GetString("address","192.168.1.101")??"192.168.1.101",16));device.AddView(ui.Text("画面优先 · 按需工具 · 原生操作",12,"#66758C"));device.AddView(ui.Button("进入远控工作台",ShowWorkspace,true));
        var form=ui.Card(home);form.AddView(ui.Text("连接设备",20));
        address=ui.Field(form,"宿主地址",preferences.GetString("address","192.168.1.101")!);port=ui.Field(form,"插件端口",preferences.GetString("port","38960")!);port.InputType=global::Android.Text.InputTypes.ClassNumber;
        token=ui.Field(form,"连接令牌",secret:true);form.AddView(ui.Text("令牌仅用于插件连接，不保存到设备记录。",12,"#66758C"));
        connect=ui.Button("连接音频与控制",()=>_ = ConnectAsync(),true);form.AddView(connect);
        var advanced=ui.Card(home);advanced.AddView(ui.Text("原生视频与唤醒",20));account=ui.Field(advanced,"原厂账号（原协议视频）",preferences.GetString("account","")!);advanced.AddView(ui.Text("账号用于原协议视频，与插件令牌分别使用。",12,"#66758C"));advanced.AddView(ui.Button("开始原生视频",()=>_ = OpenVideoAsync()));advanced.AddView(ui.Button("开始 UDP 聚合视频",()=>_ = OpenVideoAsync(true)));mac=ui.Field(advanced,"网卡 MAC",preferences.GetString("mac","")!);advanced.AddView(ui.Button("发送局域网唤醒包",()=>_ = WakeAsync()));
        var picture=ui.Card(workspace);picture.SetBackgroundColor(Color.ParseColor("#101620"));BuildPluginVideo(picture);
        var bar=ui.Row();var show=ui.Button("控制中心",()=>{Release();tools.Visibility=tools.Visibility==ViewStates.Visible?ViewStates.Gone:ViewStates.Visible;});var video=ui.Button("原生视频",()=>_ = OpenVideoAsync());bar.AddView(video,new LinearLayout.LayoutParams(0,-2,1){RightMargin=ui.Dp(6)});bar.AddView(show,new LinearLayout.LayoutParams(0,-2,1));workspace.AddView(bar);
        tools=ui.Card(workspace);tools.Visibility=ViewStates.Gone;tools.AddView(ui.Text("控制中心",20));var tabs=ui.Grid(tools,2);
        foreach(var item in new[]{("画面 / 声音","media"),("键盘 / 鼠标","input"),("手柄","gamepad"),("设备","device")})ui.Cell(tabs,ui.Button(item.Item1,()=>ShowTool(item.Item2)),140);
        foreach(string name in new[]{"media","input","gamepad","device"}){var panel=ui.Column();panels[name]=panel;tools.AddView(panel);panel.Visibility=name=="media"?ViewStates.Visible:ViewStates.Gone;}
        BuildTools();
        disconnect=ui.Button("断开插件连接",()=>_ = DisconnectAsync());disconnect.Enabled=false;workspace.AddView(disconnect);
        navigation=ui.Row();navigation.AddView(ui.Button("设备",()=>{Release();home.Visibility=ViewStates.Visible;workspace.Visibility=ViewStates.Gone;}),new LinearLayout.LayoutParams(0,-2,1));navigation.AddView(ui.Button("远控",ShowWorkspace),new LinearLayout.LayoutParams(0,-2,1));root.AddView(navigation);
        tools.AddView(ui.Button("返回设备",()=>{Release();tools.Visibility=ViewStates.Gone;home.Visibility=navigation.Visibility=ViewStates.Visible;workspace.Visibility=ViewStates.Gone;}));

        SetContentView(root);Window?.SetSoftInputMode(SoftInput.AdjustResize);SetCapabilities(default);
    }
    private void BuildTools()
    {
        var media=panels["media"];videoOptions=new VideoOptionsPanel(this,ui,media,message=>session?.SendAsync(message)??Task.FromException(new IOException("连接已断开")),RestartPluginVideoAsync);audio=new Switch(this){Text="播放系统声音",Checked=false};audio.SetTextColor(Color.ParseColor(ClientUi.Ink));media.AddView(audio);audio.CheckedChange+=(_,e)=>{if(updating)return;if(e.IsChecked)StartAudio();else{StopAudio();Send(new{type="audio.stop"});}};
        snapshot=ui.Button("获取宿主截图",()=>Send(new{type="desktop.snapshot",id=Guid.NewGuid().ToString("N")}));media.AddView(snapshot);snapshotImage=new ImageView(this);snapshotImage.SetAdjustViewBounds(true);media.AddView(snapshotImage,new LinearLayout.LayoutParams(-1,-2));
        var input=panels["input"];input.AddView(ui.Text("快捷键支持按住；切换工具释放输入。",12,"#66758C"));var keys=ui.Grid(input);
        keyMapping=new KeyMappingController(this,ui,pluginVideoArea,input,(key,down)=>keyArbiter?.Set("mapping",key.VirtualKey,down),()=>session!=null&&pluginPlayback!=null,Release,text=>status.Text=text);
        foreach(var key in ClientUi.Keys){var button=ui.Button(key.Label,()=>{});bool isModifier=key.VirtualKey is 16 or 17 or 18 or 20 or 91 or 92 or 160 or 161 or 162 or 163 or 164 or 165;NativeUi.Hold(button,()=>Input("KeyDown",key.VirtualKey),()=>Input("KeyUp",key.VirtualKey),repeat:!isModifier);ui.Cell(keys,button);}
        var pad=ui.Text("相对鼠标触控区",16,ClientUi.Brand);pad.Gravity=GravityFlags.Center;pad.SetBackgroundColor(Color.ParseColor("#E8F2FF"));input.AddView(pad,new LinearLayout.LayoutParams(-1,ui.Dp(135)));
        pad.Touch+=(_,args)=>{var e=args.Event;if(e==null)return;switch(e.ActionMasked){case MotionEventActions.Down:lastX=e.GetX();lastY=e.GetY();pad.Parent?.RequestDisallowInterceptTouchEvent(true);break;case MotionEventActions.Move:Send(new{type="input.send",kind="MouseRelative",x=e.GetX()-lastX,y=e.GetY()-lastY});lastX=e.GetX();lastY=e.GetY();break;case MotionEventActions.Up:case MotionEventActions.Cancel:pad.Parent?.RequestDisallowInterceptTouchEvent(false);break;}args.Handled=true;};
        var mouse=ui.Grid(input);foreach(var item in new[]{("左键",1),("右键",2),("中键",3)}){var button=ui.Button(item.Item1,()=>{});NativeUi.Hold(button,()=>Input("MouseDown",item.Item2),()=>Input("MouseUp",item.Item2));ui.Cell(mouse,button);}input.AddView(ui.Button("释放输入",Release));
        pointerModeButton=ui.Button("绝对指针：普通鼠标",()=>{if(session==null)return;string next=pointerTouchMode?"mouse":"touch";Send(new{type="config.set",scope="input.pointerMode",id="pointer-mode-"+Guid.NewGuid().ToString("N"),absolutePointerMode=next});});pointerModeButton.Enabled=false;input.AddView(pointerModeButton);
        ime=new ImeEditText(this){Alpha=.05f,FocusableInTouchMode=true};
        ime.TextCommitted=SendTextInput;ime.DeleteRequested=()=>_ = TapVirtualKey(8);ime.EnterRequested=()=>_ = TapVirtualKey(13);
        input.AddView(ime,new LinearLayout.LayoutParams(ui.Dp(2),ui.Dp(2)));
        input.AddView(ui.Button("系统键盘（中文实时转发）",()=>{Release();ime.RequestFocus();((InputMethodManager?)GetSystemService(InputMethodService))?.ShowSoftInput(ime,ShowFlags.Implicit);}));
        textInput=ui.Field(input,"中文 / 文本输入");
        sendText=ui.Button("发送文本到光标",()=>{string value=textInput.Text??"";if(!string.IsNullOrEmpty(value)){SendTextInput(value);textInput.Text="";}});input.AddView(sendText);
        clipboardPull=ui.Button("读取宿主剪贴板并复制",()=>{pendingClipboardPullId=Guid.NewGuid().ToString("N");Send(new{type="clipboard.get",id=pendingClipboardPullId});});input.AddView(clipboardPull);
        clipboardPush=ui.Button("发送本机剪贴板到宿主",PushLocalClipboard);input.AddView(clipboardPush);
        clipboardImagePull=ui.Button("读取宿主图片并复制",()=>{if(!clipboardImageSupported)return;pendingClipboardImagePull=true;Send(new{type="clipboard.image.get",id=Guid.NewGuid().ToString("N")});});input.AddView(clipboardImagePull);
        clipboardImagePush=ui.Button("发送本机图片到宿主",PushLocalClipboardImage);input.AddView(clipboardImagePush);
        clipboardSync=new Switch(this){Text="自动双向同步剪贴板",Checked=true};clipboardSync.SetTextColor(Color.ParseColor(ClientUi.Ink));input.AddView(clipboardSync);
        clipboardSync.CheckedChange+=(_,e)=>{if(updating)return;Send(new{type="clipboard.subscribe",enabled=e.IsChecked});if(e.IsChecked)SyncLocalClipboardToHost();};
        clipboardPreview=ui.Text("宿主剪贴板预览：暂无",12,"#66758C");input.AddView(clipboardPreview);
        clipboardImageView=new ImageView(this){Visibility=ViewStates.Gone};clipboardImageView.SetAdjustViewBounds(true);input.AddView(clipboardImageView,new LinearLayout.LayoutParams(-1,-2));
        var gamepad=panels["gamepad"];gamepad.AddView(ui.Text("虚拟手柄与实体手柄",17));var padView=virtualPad=new VirtualPadView(this);padView.SetBackgroundColor(Color.ParseColor("#101620"));padView.Changed=(b,x,y,z,w,l,r)=>{buttons=(ushort)b;lx=x/32767f;ly=y/32767f;rx=z/32767f;ry=w/32767f;lt=l;rt=r;SendPad();};gamepad.AddView(padView,new LinearLayout.LayoutParams(-1,ui.Dp(260)));
        var device=panels["device"];telemetry=ui.Button("查看宿主性能",()=>Send(new{type="telemetry.start"}));device.AddView(telemetry);hostMetrics=ui.Text("性能尚未加载",12,"#66758C");device.AddView(hostMetrics);autoSleep=new Switch(this){Text="最后一个客户端断开 60 秒后睡眠"};autoSleep.SetTextColor(Color.ParseColor(ClientUi.Ink));device.AddView(autoSleep);autoSleep.CheckedChange+=(_,e)=>{if(updating)return;bool requested=e.IsChecked;updating=true;autoSleep.Checked=!requested;updating=false;Send(new{type="config.set",autoSleep=requested});};sleep=ui.Button("宿主睡眠…",ConfirmSleep);device.AddView(sleep);
    }
    private void ConfirmSleep()
    {
        Release();using var dialog=new AlertDialog.Builder(this);dialog.SetTitle("宿主睡眠");dialog.SetMessage("让宿主电脑进入睡眠？");dialog.SetNegativeButton("取消",(_,_)=>{});dialog.SetPositiveButton("睡眠",(_,_)=>Send(new{type="power.sleep"}));dialog.Show();
    }
    private void ShowWorkspace(){home.Visibility=navigation.Visibility=ViewStates.Gone;workspace.Visibility=ViewStates.Visible;}
    private void ShowTool(string name){Release();foreach(var pair in panels)pair.Value.Visibility=pair.Key==name?ViewStates.Visible:ViewStates.Gone;}
    private void SaveDevice()=>GetSharedPreferences("devices",FileCreationMode.Private)!.Edit()!.PutString("address",address.Text!.Trim())!.PutString("port",port.Text)!.PutString("account",account.Text!.Trim())!.PutString("mac",mac.Text!.Trim())!.Apply();
    private async Task ConnectAsync()
    {
        if(connecting||session!=null)return;
        if(!IPAddress.TryParse(address.Text,out var ip)||!int.TryParse(port.Text,out int number)||number<1||number>65535||(!IPAddress.IsLoopback(ip)&&string.IsNullOrEmpty(token.Text))){status.Text="请填写有效地址、端口和令牌";return;}
        connecting=true;connect.Enabled=false;var current=new PluginSessionClient();session=current;
        current.Message=message=>RunOnUiThread(()=>{if(ReferenceEquals(session,current))OnMessage(message);});current.Status=text=>RunOnUiThread(()=>{if(ReferenceEquals(session,current))status.Text=text;});
        current.Failed=error=>RunOnUiThread(()=>{if(ReferenceEquals(session,current)){status.Text="连接结束："+error.Message;_ = DisconnectAsync();}});
        current.Snapshot=data=>{var copy=data.ToArray();RunOnUiThread(()=>{if(!ReferenceEquals(session,current))return;var image=BitmapFactory.DecodeByteArray(copy,0,copy.Length);if(image==null)return;snapshotImage.SetImageBitmap(image);bitmap?.Dispose();bitmap=image;});};
        current.ClipboardImage=data=>{var copy=data.ToArray();RunOnUiThread(()=>{if(ReferenceEquals(session,current))HandleRemoteClipboardImage(copy);});};
        current.Video=data=>pluginPlayback?.Feed(data);
        current.Audio=data=>{var target=output;if(target!=null){var bytes=data.ToArray();try{target.Write(bytes,0,bytes.Length);}catch(Exception){}}};current.Feedback=(left,right)=>RunOnUiThread(()=>Vibrate(left,right));
        try{status.Text="正在认证插件…";await current.ConnectAsync(address.Text!,number,token.Text!,false);if(!ReferenceEquals(session,current))return;token.Text="";SaveDevice();SetCapabilities(current.Capabilities);badge.Text="已连接";disconnect.Enabled=true;address.Enabled=port.Enabled=false;ShowWorkspace();status.Text="已连接，可使用控制中心或原生视频";}
        catch(Exception error){status.Text="连接失败："+error.Message;await DisconnectAsync();}
        finally{connecting=false;connect.Enabled=session==null;}
    }
    private void SetCapabilities(JsonElement message)
    {
        bool Flag(string key)=>message.ValueKind==JsonValueKind.Object&&ClientUi.Capability(message,key);
        pluginStart.Enabled=Flag("video")&&pluginPlayback==null;
        snapshot.Enabled=Flag("video");telemetry.Enabled=Flag("telemetry");sleep.Enabled=autoSleep.Enabled=Flag("power");audio.Enabled=Flag("audio");
        bool hadClipboard=clipboardSupported;
        textInputSupported=Flag("textInput");clipboardSupported=Flag("clipboard");clipboardImageSupported=Flag("clipboardImage");
        sendText.Enabled=textInputSupported;clipboardPull.Enabled=clipboardPush.Enabled=clipboardSync.Enabled=clipboardSupported;clipboardImagePull.Enabled=clipboardImagePush.Enabled=clipboardImageSupported;pointerModeButton.Enabled=session!=null;
        if(clipboardSupported&&!hadClipboard&&clipboardSync.Checked&&session!=null)Send(new{type="clipboard.subscribe",enabled=true});
    }
    private void OnMessage(JsonElement message)
    {
        try{if(videoOptions.Receive(message))return;switch(message.GetProperty("type").GetString()){
            case "session.ready":SetCapabilities(message);break;
            case "operation.error":if(pluginPlayback!=null)_=StopPluginVideoAsync();break;
            case "config.current":using(var data=JsonDocument.Parse(message.GetProperty("data").GetString()??"{}")){if(data.RootElement.TryGetProperty("autoSleep",out var value)){updating=true;autoSleep.Checked=value.GetBoolean();updating=false;}if(data.RootElement.TryGetProperty("absolutePointerMode",out var pm)&&pm.ValueKind==JsonValueKind.String){pointerTouchMode=pm.GetString()=="touch";pointerModeButton.Text=pointerTouchMode?"绝对指针：Windows 触屏":"绝对指针：普通鼠标";}}break;
            case "telemetry.sample":hostMetrics.Text=ClientUi.Telemetry(message);break;
            case "desktop.ready":status.Text="已收到宿主截图";break;
            case "power.accepted":status.Text="宿主已接受睡眠请求";break;
            case "clipboard.text":
            {
                string value=message.TryGetProperty("data",out var item)?item.GetString()??"":"";
                string? id=message.TryGetProperty("id",out var replyId)?replyId.GetString():null;
                bool manual=id!=null&&id==pendingClipboardPullId;
                if(manual)pendingClipboardPullId=null;
                lastSyncedClipboard=value;
                clipboardPreview.Text=string.IsNullOrEmpty(value)?"宿主剪贴板为空":"宿主剪贴板："+(value.Length>120?value[..120]+"…":value);
                if(!string.IsNullOrEmpty(value)&&(manual||clipboardSync.Checked))SetAndroidClipboard(value);
                status.Text=string.IsNullOrEmpty(value)?"宿主剪贴板为空":$"已同步宿主剪贴板（{value.Length} 字）";
                break;
            }
            case "clipboard.accepted":status.Text="已同步到宿主剪贴板";break;
            case "clipboard.image":if(!message.TryGetProperty("size",out var imgSize)||imgSize.GetInt32()<=0){pendingClipboardImagePull=false;status.Text="宿主剪贴板暂无图片";}break;
            case "clipboard.image.accepted":status.Text="图片已同步到宿主剪贴板";break;
        }}catch(Exception){updating=false;status.Text="无法读取宿主状态";}
    }
    private async void Send(object message){var current=session;if(current==null)return;try{await current.SendAsync(message);}catch(Exception error){if(ReferenceEquals(session,current))status.Text=error.Message;}}
    private async void SendBinary(byte kind,ReadOnlyMemory<byte> payload){var current=session;if(current==null)return;try{await current.SendBinaryAsync(kind,payload);}catch(Exception error){if(ReferenceEquals(session,current))status.Text="图片发送失败："+error.Message;}}
    private void Input(string kind,int code)
    {
        if(kind is "KeyDown" or "KeyUp"){if(session!=null)keyArbiter?.Set("shortcut",code,kind=="KeyDown",kind=="KeyDown");return;}
        Send(new{type="input.send",kind,code});
    }
    private async Task TapVirtualKey(int code){Input("KeyDown",code);await Task.Delay(50);Input("KeyUp",code);}
    private void SendTextInput(string text){if(session==null||!textInputSupported||string.IsNullOrEmpty(text))return;Send(new{type="input.send",kind="TextInput",data=text});}
    private void SetAndroidClipboard(string text){try{var manager=GetSystemService(ClipboardService) as ClipboardManager;if(manager!=null)manager.PrimaryClip=ClipData.NewPlainText("VirtualDesktop",text);}catch(Exception){}}
    private string? ReadAndroidClipboard(){try{var manager=GetSystemService(ClipboardService) as ClipboardManager;var item=manager?.PrimaryClip?.ItemCount>0?manager.PrimaryClip.GetItemAt(0):null;return item?.CoerceToText(this)?.ToString();}catch(Exception){return null;}}
    private void HandleRemoteClipboardImage(byte[] png)
    {
        bool manual=pendingClipboardImagePull;pendingClipboardImagePull=false;
        if(png.Length<33||png.Length>8*1024*1024)return;
        string hash=ClipboardImageProvider.HashBytes(png);
        if(!manual&&hash==lastSyncedClipboardImageHash)return;
        lastSyncedClipboardImageHash=hash;
        var decoded=BitmapFactory.DecodeByteArray(png,0,png.Length);
        if(decoded!=null){clipboardImageView.SetImageBitmap(decoded);clipboardImageView.Visibility=ViewStates.Visible;clipboardBitmap?.Dispose();clipboardBitmap=decoded;}
        if(manual||clipboardSync.Checked)
        {
            try
            {
                ClipboardImageProvider.WriteLatestPng(this,png);
                var manager=GetSystemService(ClipboardService) as ClipboardManager;
                if(manager!=null)manager.PrimaryClip=ClipData.NewUri(ContentResolver,"VirtualDesktop Image",ClipboardImageProvider.LatestUri);
                status.Text=$"已同步宿主图片剪贴板（{Math.Max(1,png.Length/1024)} KB）";
            }
            catch(Exception){status.Text="写入本机图片剪贴板失败";}
        }
    }
    private void SyncLocalClipboardToHost(){if(!clipboardSupported||!clipboardSync.Checked||session==null)return;if(clipboardImageSupported){byte[]? png=ClipboardImageProvider.ReadClipboardImagePng(this,out _);if(png!=null){string hash=ClipboardImageProvider.HashBytes(png);if(hash!=lastSyncedClipboardImageHash){lastSyncedClipboardImageHash=hash;SendBinary(4,png);}return;}}string? text=ReadAndroidClipboard();if(string.IsNullOrEmpty(text)||text==lastSyncedClipboard||text.Length>262144)return;lastSyncedClipboard=text;Send(new{type="clipboard.set",id=Guid.NewGuid().ToString("N"),data=text});}
    private void PushLocalClipboard(){if(!clipboardSupported)return;string? text=ReadAndroidClipboard();if(string.IsNullOrEmpty(text))text=textInput.Text;if(string.IsNullOrEmpty(text)){status.Text="本机剪贴板和输入框均为空";return;}lastSyncedClipboard=text;Send(new{type="clipboard.set",id=Guid.NewGuid().ToString("N"),data=text});}
    private void PushLocalClipboardImage(){if(!clipboardImageSupported)return;byte[]? png=ClipboardImageProvider.ReadClipboardImagePng(this,out string? error);if(png==null){status.Text=error??"本机剪贴板没有图片";return;}lastSyncedClipboardImageHash=ClipboardImageProvider.HashBytes(png);SendBinary(4,png);}
    private void Release(){keyMapping?.ReleaseAll();keyArbiter?.Clear();virtualPad?.Reset();buttons=0;lx=ly=rx=ry=0;lt=rt=0;Send(new{type="input.release"});Vibrate(0,0);}
    private async Task DisconnectAsync(){Release();var current=session;session=null;videoOptions.Reset();await StopPluginVideoAsync(false);StopAudio();lastSyncedClipboard=lastSyncedClipboardImageHash=pendingClipboardPullId=null;pendingClipboardImagePull=false;clipboardImageView.Visibility=ViewStates.Gone;clipboardImageView.SetImageBitmap(null);clipboardBitmap?.Dispose();clipboardBitmap=null;updating=true;audio.Checked=false;updating=false;if(current!=null)await current.DisposeAsync();if(IsDestroyed)return;badge.Text="未连接";disconnect.Enabled=false;connect.Enabled=true;address.Enabled=port.Enabled=true;SetCapabilities(default);}
    private void StartAudio(){if(session==null)return;try{output=new AudioTrack(global::Android.Media.Stream.Music,48000,ChannelOut.Stereo,global::Android.Media.Encoding.Pcm16bit,38400,AudioTrackMode.Stream);output.Play();Send(new{type="audio.start"});}catch(Exception error){StopAudio();status.Text=error.Message;}}
    private void StopAudio(){var current=output;output=null;try{current?.Stop();current?.Release();current?.Dispose();}catch(Exception){}}
    private async Task OpenVideoAsync(bool tunnel=false)
    {
        if(openingVideo)return;
        if(connecting){status.Text="请等待插件认证完成";return;}
        if(!IPAddress.TryParse(address.Text,out _)||string.IsNullOrWhiteSpace(account.Text)){status.Text="请在设备页填写地址与原厂账号";home.Visibility=ViewStates.Visible;workspace.Visibility=ViewStates.Gone;return;}
        openingVideo=true;
        try {
            SaveDevice();if(session!=null)await session.StopMediaAsync();await DisconnectAsync();
            if(IsFinishing||IsDestroyed)return;
            var intent=new Intent(this,typeof(MainActivity));intent.PutExtra("address",address.Text!.Trim());intent.PutExtra("port",int.TryParse(port.Text,out int pluginPort)&&pluginPort is >=1024 and <=65535?pluginPort:38960);intent.PutExtra("account",account.Text!.Trim());intent.PutExtra("tunnel",tunnel);intent.PutExtra("automatic",!tunnel);StartActivity(intent);
        }catch(Exception error){status.Text="切换失败："+error.Message;}
        finally{openingVideo=false;}
    }
    private async Task WakeAsync(){try{await WakeOnLan.SendAsync(mac.Text!);SaveDevice();status.Text="唤醒包已发送，设备启动后再连接";}catch(Exception error){status.Text=error.Message;}}
    private void Vibrate(float left,float right){if(!foreground&&(left>0||right>0))return;int amplitude=(int)(Math.Clamp(Math.Max(left,right),0,1)*255);foreach(int id in InputDevice.GetDeviceIds()??Array.Empty<int>()){using var device=InputDevice.GetDevice(id);var motor=device?.Vibrator;if(motor?.HasVibrator!=true)continue;if(amplitude==0)motor.Cancel();else motor.Vibrate(VibrationEffect.CreateOneShot(120,amplitude));}}
    private static int PadBit(Keycode code)=>code switch {Keycode.ButtonA=>4096,Keycode.ButtonB=>8192,Keycode.ButtonX=>16384,Keycode.ButtonY=>32768,Keycode.ButtonL1=>256,Keycode.ButtonR1=>512,Keycode.ButtonStart=>16,Keycode.ButtonSelect=>32,Keycode.ButtonThumbl=>64,Keycode.ButtonThumbr=>128,Keycode.DpadUp=>1,Keycode.DpadDown=>2,Keycode.DpadLeft=>4,Keycode.DpadRight=>8,_=>0};
    public override bool DispatchKeyEvent(KeyEvent? e){int bit=e==null?0:PadBit(e.KeyCode);if(bit==0||session==null||e==null||CurrentFocus is EditText)return base.DispatchKeyEvent(e);if(e.Action==KeyEventActions.Down)buttons|=bit;else buttons&=~bit;SendPad();return true;}
    public override bool DispatchGenericMotionEvent(MotionEvent? e){if(session==null||e==null||(e.Source&InputSourceType.Joystick)!=InputSourceType.Joystick)return base.DispatchGenericMotionEvent(e);lx=e.GetAxisValue(Axis.X);ly=-e.GetAxisValue(Axis.Y);rx=e.GetAxisValue(Axis.Z);ry=-e.GetAxisValue(Axis.Rz);lt=(byte)(Math.Clamp(e.GetAxisValue(Axis.Ltrigger),0,1)*255);rt=(byte)(Math.Clamp(e.GetAxisValue(Axis.Rtrigger),0,1)*255);SendPad();return true;}
    private void SendPad()=>Send(new{type="input.send",kind="Gamepad",buttons,leftTrigger=lt,rightTrigger=rt,leftX=(int)(lx*32767),leftY=(int)(ly*32767),rightX=(int)(rx*32767),rightY=(int)(ry*32767)});
    public override void OnWindowFocusChanged(bool hasFocus){base.OnWindowFocusChanged(hasFocus);if(hasFocus)SyncLocalClipboardToHost();}
    protected override void OnResume(){base.OnResume();foreground=true;keyMapping?.Reload();}
    protected override void OnPause(){foreground=false;_ = DisconnectAsync();base.OnPause();}
    public override void OnBackPressed(){if(workspace.Visibility==ViewStates.Visible){Release();if(keyMapping?.IsEditing==true){keyMapping.CancelEdit();return;}if(pluginPlayback!=null){_=StopPluginVideoAsync();return;}if(tools.Visibility==ViewStates.Visible){tools.Visibility=ViewStates.Gone;return;}home.Visibility=navigation.Visibility=ViewStates.Visible;workspace.Visibility=ViewStates.Gone;return;}base.OnBackPressed();}
    protected override void OnDestroy(){foreground=false;_ = DisconnectAsync();bitmap?.Dispose();base.OnDestroy();}
}
