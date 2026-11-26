using Android.App;
using Android.OS;
using Android.Views;
using Android.Webkit;
using Android.Content;
using System.Text.Json;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

[Activity(Label="Virtual Desktop 统一客户端",MainLauncher=true,Exported=true)]
public sealed class UnifiedActivity : Activity
{
    private WebView web=null!;
    private PlatformBridge? bridge;
    private int buttons;
    protected override void OnCreate(Bundle? state)
    {
        base.OnCreate(state);WebView.SetWebContentsDebuggingEnabled((ApplicationInfo!.Flags & global::Android.Content.PM.ApplicationInfoFlags.Debuggable)!=0);web=new WebView(this);web.Settings.JavaScriptEnabled=true;web.Settings.DomStorageEnabled=true;
        web.Settings.AllowFileAccess=true;web.Settings.AllowFileAccessFromFileURLs=false;web.Settings.AllowUniversalAccessFromFileURLs=false;
        web.SetWebViewClient(new LocalOnly());bridge=new PlatformBridge(this);web.AddJavascriptInterface(bridge,"AascPlatform");
        SetContentView(web);web.LoadUrl("file:///android_asset/unified.html");
    }
    private sealed class LocalOnly : WebViewClient
    {
        public override bool ShouldOverrideUrlLoading(WebView? view,IWebResourceRequest? request)=>request?.Url?.ToString()!="file:///android_asset/unified.html";
    }
    private void Post(object value)=>RunOnUiThread(()=>web.EvaluateJavascript("window.aascPlatformReceive?.("+JsonSerializer.Serialize(value)+")",null));
    private void Vibrate(float left,float right)
    {
        if(!float.IsFinite(left)||!float.IsFinite(right)||left<0||left>1||right<0||right>1)throw new ArgumentException("振动幅度无效");
        int amplitude=(int)(Math.Max(left,right)*255);
        foreach(int id in InputDevice.GetDeviceIds()??Array.Empty<int>()) {
            using var device=InputDevice.GetDevice(id);var motor=device?.Vibrator;
            if(motor?.HasVibrator!=true)continue;
            if(amplitude==0)motor.Cancel();else motor.Vibrate(VibrationEffect.CreateOneShot(120,amplitude));
        }
    }
    private sealed class PlatformBridge : Java.Lang.Object
    {
        private readonly UnifiedActivity activity;
        public PlatformBridge(UnifiedActivity activity)=>this.activity=activity;
        [JavascriptInterface,Java.Interop.Export("postMessage")]
        public void PostMessage(string json)
        {
            activity.RunOnUiThread(async()=>{
                try {
                    if(activity.web.Url!="file:///android_asset/unified.html"||json.Length>4096)return;
                    using var doc=JsonDocument.Parse(json);var value=doc.RootElement;
                    switch(value.GetProperty("type").GetString()) {
                        case "wake":await WakeOnLan.SendAsync(value.GetProperty("mac").GetString()!);activity.Post(new{type="status",text="唤醒包已发送"});break;
                        case "native.video":var intent=new Intent(activity,typeof(MainActivity));intent.PutExtra("address",value.GetProperty("address").GetString());intent.PutExtra("account",value.GetProperty("account").GetString());activity.StartActivity(intent);break;
                        case "rumble":activity.Vibrate(value.GetProperty("left").GetSingle(),value.GetProperty("right").GetSingle());break;
                        default:throw new ArgumentException("未知平台消息");
                    }
                }catch(Exception ex){activity.Post(new{type="status",text=ex.Message});}
            });
        }
    }
    private static int Button(Keycode code)=>code switch {
        Keycode.ButtonA=>4096,Keycode.ButtonB=>8192,Keycode.ButtonX=>16384,Keycode.ButtonY=>32768,
        Keycode.ButtonL1=>256,Keycode.ButtonR1=>512,Keycode.ButtonStart=>16,Keycode.ButtonSelect=>32,
        Keycode.ButtonThumbl=>64,Keycode.ButtonThumbr=>128,Keycode.DpadUp=>1,Keycode.DpadDown=>2,Keycode.DpadLeft=>4,Keycode.DpadRight=>8,_=>0};
    public override bool DispatchKeyEvent(KeyEvent? e)
    {
        int bit=e==null?0:Button(e.KeyCode);
        if(bit==0||e==null)return base.DispatchKeyEvent(e);
        if(e.Action==KeyEventActions.Down)buttons|=bit;else buttons&=~bit;
        SendPad();return true;
    }
    private float lx,ly,rx,ry;private byte lt,rt;
    public override bool DispatchGenericMotionEvent(MotionEvent? e)
    {
        if(e==null||(e.Source&InputSourceType.Joystick)!=InputSourceType.Joystick)return base.DispatchGenericMotionEvent(e);
        lx=e.GetAxisValue(Axis.X);ly=-e.GetAxisValue(Axis.Y);rx=e.GetAxisValue(Axis.Z);ry=-e.GetAxisValue(Axis.Rz);
        lt=(byte)(Math.Clamp(e.GetAxisValue(Axis.Ltrigger),0,1)*255);rt=(byte)(Math.Clamp(e.GetAxisValue(Axis.Rtrigger),0,1)*255);SendPad();return true;
    }
    private void SendPad()=>Post(new{type="gamepad",state=new{buttons,leftTrigger=lt,rightTrigger=rt,leftX=(int)(lx*32767),leftY=(int)(ly*32767),rightX=(int)(rx*32767),rightY=(int)(ry*32767)}});
    protected override void OnPause(){Vibrate(0,0);buttons=0;web.EvaluateJavascript("window.aascPause?.()",null);base.OnPause();}
    protected override void OnDestroy(){web.RemoveJavascriptInterface("AascPlatform");web.Destroy();bridge?.Dispose();base.OnDestroy();}
}
