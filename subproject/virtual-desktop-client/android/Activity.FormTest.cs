#if VD_TEST_PROFILE
using Android.Views;
using Android.Widget;

namespace VirtualDesktopClient.Android;

// 专用验收包从私有标记开始操作，所有字段均为无效测试数据，不会请求系统证书或实际连接。
public sealed partial class UnifiedActivity
{
    private async Task OpenValidationFormAsync()
    {
        idleTest=waitingFocus=true;
        await WaitForTest(()=>foreground&&HasWindowFocus);
        waitingFocus=false;
        address.Text="";account.Text="lab";
        await OpenVideoAsync();
        CheckIdle();
        RequireTest(status.Text?.Contains("IPv4")==true&&!openingVideo);
        string marker=System.IO.Path.Combine(FilesDir!.AbsolutePath,"vd-form-active");
        await using(var destination=new FileStream(marker,FileMode.CreateNew,FileAccess.Write))
            await destination.WriteAsync("form"u8.ToArray());
        CheckIdle();
        Record("form opening");
        waitingFocus=true;
        await OpenVideoAsync(true);
    }
}

public sealed partial class MainActivity
{
    private bool checkingForm,formLeaving;
    private static void FormLog(string text)=>global::Android.Util.Log.Info("VDIdle",text);
    private void TryFormTest(Button connect,Button disconnect)
    {
        if(!tunnelMode||PackageName!="com.aasc.virtualdesktopclient.validation")return;
        string file=System.IO.Path.Combine(FilesDir!.AbsolutePath,"vd-form-active");
        if(!File.Exists(file)||File.ReadAllText(file)!="form")return;
        File.Delete(file);checkingForm=true;
        _=ProbeFormAsync(connect,disconnect);
    }
    public override bool DispatchTouchEvent(MotionEvent? ev)
    {
        if(!checkingForm)return base.DispatchTouchEvent(ev);
        checkingForm=false;FormLog("failed form touch");
        return true;
    }
    private async Task ProbeFormAsync(Button connect,Button disconnect)
    {
        string step="initial";
        void Check(bool condition)
        {
            if(!checkingForm||!condition||IsFinishing||IsDestroyed||!HasWindowFocus||session!=null||tunnelPreparation!=null)
                throw new InvalidOperationException();
        }
        try{
            for(int n=0;n<90&&(!HasWindowFocus||surface.Holder?.Surface?.IsValid!=true);n++)await Task.Delay(100);
            Check(surface.Holder?.Surface?.IsValid==true&&account.Text=="lab"&&string.IsNullOrEmpty(address.Text));
            Check(!reverseRelay!.Checked&&!allowTurn!.Checked&&!forceTurn!.Checked&&!forceTurn.Enabled&&address.Enabled);
            Check(!tunnelPassword!.SaveEnabled&&tunnelCertificateUri==null);
            step="address";
            tunnelPassword.Text="test";connect.PerformClick();
            Check(status.Text?.Contains("IPv4")==true&&string.IsNullOrEmpty(tunnelPassword.Text));
            step="toggle";
            reverseRelay.PerformClick();Check(!address.Enabled);
            allowTurn!.PerformClick();forceTurn!.PerformClick();
            Check(forceTurn.Checked&&allowTurn.Checked&&forceTurn.Enabled);
            reverseRelay.PerformClick();Check(address.Enabled&&!forceTurn.Checked&&!allowTurn.Checked&&!forceTurn.Enabled);
            reverseRelay.PerformClick();
            step="invalid";
            gatewayName!.Text="gateway.invalid";tunnelFingerprint!.Text="bad";
            tunnelPassword.Text="test";connect.PerformClick();
            Check(status.Text?.Contains("指纹")==true&&string.IsNullOrEmpty(tunnelPassword.Text));
            step="certificate";
            tunnelFingerprint.Text=new string('0',64);tunnelRelayUrl!.Text="wss://relay.invalid:38970/devices";
            tunnelRelayFingerprint!.Text=new string('1',64);tunnelHostId!.Text=new string('2',64);
            tunnelPassword.Text="test";allowTurn.PerformClick();forceTurn.PerformClick();connect.PerformClick();
            Check(status.Text?.Contains("PFX")==true&&connect.Enabled&&string.IsNullOrEmpty(tunnelPassword.Text)&&
                !allowTurn.Checked&&!forceTurn.Checked);
            // 统一入口的断开会关闭播放器并返回原列表。Finish 后不再使用要求活动未结束的 Check。
            step="disconnect";
            formLeaving=true;
            tunnelPassword.Text="test";
            if(!fromUnified||!disconnect.PerformClick()||!IsFinishing||!string.IsNullOrEmpty(tunnelPassword.Text))
                throw new InvalidOperationException();
            step="pause";
            tunnelPassword.Text="test";
            FormLog("form passed");
        }catch(Exception){checkingForm=false;FormLog("failed form "+step);}
    }
    private void VerifyFormPause()
    {
        if(!checkingForm)return;
        checkingForm=false;
        FormLog(formLeaving&&string.IsNullOrEmpty(tunnelPassword?.Text)?"form paused":"failed form pause");
    }
}
#endif
