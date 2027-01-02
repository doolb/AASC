using Android.Graphics;
using Android.Views;
using Android.Widget;
using VirtualDesktopClient.Native;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

public sealed partial class MobileLanActivity
{
    private Button gateway=null!;
    private EditText adbPort=null!;
    private CheckBox phone=null!,dex=null!,external=null!,control=null!,preview=null!,audio=null!;
    private void GatewayPanel(LinearLayout parent)
    {
        var panel=ui.Section(parent,"手机自带网关 · 不用电脑",true);
        panel.AddView(ui.Text("接收端选「手机自带网关」，连接上面显示的 VD 端口。手机只在本次授权后运行原版 scrcpy 4.1。",13));
        adbPort=ui.Field(panel,"本机 ADB 端口 · 仅连接 127.0.0.1","5555");
        adbPort.InputType=global::Android.Text.InputTypes.ClassNumber;
        adbPort.SaveEnabled=false;
        panel.AddView(ui.Text("请填已开启的传统 TCP 调试端口，不能填无线配对码。VD 不会开启调试或使用电脑密钥。连接 DeX 时，系统授权弹窗可能在外屏。只看手机时，请从内屏发起，并先关闭上次的调试弹窗。",13));
        CheckBox Item(string text,bool enabled=false)
        {
            var value=new CheckBox(this){Text=text,TextSize=15,Checked=enabled,SaveEnabled=false};
            value.SetTextColor(Color.ParseColor(ClientUi.Ink));
            panel.AddView(value);
            return value;
        }
        panel.AddView(ui.Text("允许共享的屏幕",15,ClientUi.Brand));
        phone=Item("手机内屏",true);
        dex=Item("DeX 桌面 · 对应 HDMI 输出");
        external=Item("其他独立外接屏");
        panel.AddView(ui.Text("本次额外权限",15,ClientUi.Brand));
        preview=Item("允许同时预览另一块授权屏幕");
        audio=Item("允许系统声音 · Android 11 及以上");
        control=Item("允许控制主屏 · 触摸、鼠标和键盘");
        panel.AddView(ui.Text("系统鼠标可能跨屏，输入跟随焦点。屏幕可能包含通知和隐私。请仅向信任的设备授权，停止后本次共享权限失效。",13));
        gateway=ui.Button("开启手机自带网关",PrepareGateway,true);
        panel.AddView(gateway);
    }
    private void EnableGateway(bool enabled)
    {
        gateway.Enabled=enabled;
        phone.Enabled=dex.Enabled=external.Enabled=control.Enabled=preview.Enabled=enabled;
        audio.Enabled=enabled && OperatingSystem.IsAndroidVersionAtLeast(30);
        adbPort.Enabled=enabled;
    }
    private bool readingKey;
    private async void PrepareGateway()
    {
        try
        {
            var grant=new PhoneGrant(NativeProfile.ParsePort(adbPort.Text??""),
                phone.Checked,dex.Checked,external.Checked,control.Checked,preview.Checked,audio.Enabled && audio.Checked);
            grant.Check();
            if(grant.AdbPort==NativeProfile.ParsePort(port.Text??""))
                throw new ArgumentException("本机 ADB 和 VD 共享需要不同的端口");
            if(readingKey)return;
            readingKey=true;
            Refresh();
            string fingerprint;
            try{fingerprint=await System.Threading.Tasks.Task.Run(()=>PhoneLocalGateway.AdbFingerprint(this));}
            finally{readingKey=false;if(!destroyed)Refresh();}
            if(!destroyed && !IsFinishing && HasWindowFocus)Prepare(true,grant,fingerprint);
        }
        catch(Exception error){if(!destroyed)status.Text=error is ArgumentException or PhoneGatewayProblem?
            error.Message:"无法准备本机授权";}
    }
    private static string Describe(PhoneGrant grant)
    {
        string screens=string.Join("、",grant.Roles.Select(r=>r switch{"phone"=>"手机内屏","dex"=>"DeX 桌面",_=>"其他外接屏"}));
        return "本机 ADB 将以 Shell 身份启动本轮助手。\n允许共享 "+screens+
            "，包括可能出现的通知。"+(grant.Preview?"允许双屏预览。":"只允许单屏。")+
            (grant.Audio?"共享系统声音。":"不共享声音。")+
            (grant.Control?"\n\n允许对方点击和输入。系统鼠标可能移到其他屏幕，键盘可能跟随焦点。":"\n仅允许观看。");
    }
}
