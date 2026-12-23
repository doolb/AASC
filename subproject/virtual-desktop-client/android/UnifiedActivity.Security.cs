using Android.Views;
using Android.Widget;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

public sealed partial class UnifiedActivity
{
    private SessionSecurityClient? securityClient;

    private void BuildSessionSecurity(LinearLayout parent)
    {
        var panel=ui.Column();parent.AddView(panel);panel.Visibility=ViewStates.Gone;
        panel.AddView(ui.Text("宿主锁屏和静音",17));
        var lockTip=ui.Text("锁屏会结束连接，需要宿主本人在 Windows 登录。这里不接收密码。",13);
        var muteTip=ui.Text("临时静音可能影响远程声音。断开时尝试恢复原设备。",13);
        var note=ui.Text("");panel.AddView(lockTip);panel.AddView(muteTip);panel.AddView(note);
        var refresh=ui.Button("刷新宿主状态",()=>_=Run("status"));
        var now=ui.Button("立即锁屏并断开",()=>_=Run("lock"));
        var arm=ui.Button("本次断开时锁屏",()=>_=Run("arm"));
        var mute=ui.Button("临时静音",()=>_=Run("mute"));
        foreach(var button in new[]{refresh,now,arm,mute})panel.AddView(button);
        securityClient=new SessionSecurityClient(o=>session?.SendAsync(o)??Task.FromException(new IOException()),Render);
        void Render()
        {
            if(IsDestroyed||securityClient is not {} state)return;
            panel.Visibility=state.Enabled?ViewStates.Visible:ViewStates.Gone;
            now.Visibility=arm.Visibility=lockTip.Visibility=state.LockAllowed?ViewStates.Visible:ViewStates.Gone;
            mute.Visibility=muteTip.Visibility=state.MuteAllowed?ViewStates.Visible:ViewStates.Gone;
            now.Enabled=state.AllowLock;arm.Enabled=state.AllowArm;mute.Enabled=state.AllowMute;
            refresh.Enabled=!state.Busy&&state.FinalNotice==null;
            note.Text=state.Note;arm.Text=state.ArmLabel;mute.Text=state.MuteLabel;
        }
        async Task Run(string action)
        {
            if(session is not {} current||securityClient==null||!foreground||picker!=null||IsDestroyed)return;
            await securityClient.RunAsync(action,async prompt=>{
                if(!await ConfirmFileAction(prompt,"宿主锁屏和静音")||!foreground||IsDestroyed||current!=session)return false;
                if(action=="lock")Release();return true;
            });
        }
    }
}
