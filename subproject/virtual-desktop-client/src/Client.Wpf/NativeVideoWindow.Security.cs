using System.IO;
using System.Windows;
using System.Windows.Controls;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient;

public partial class NativeVideoWindow
{
    private SessionSecurityClient? securityClient;
    private void InitializeSessionSecurity()
    {
        var box=new StackPanel();
        var panel=new Expander{Header="宿主锁屏和静音",Content=box,Visibility=Visibility.Collapsed,Margin=new Thickness(0,6,0,10)};
        PluginDeviceTools.Children.Insert(0,panel);
        var lockTip=new TextBlock{Text="锁屏会结束连接，需要宿主本人在 Windows 登录。这里不接收密码。",TextWrapping=TextWrapping.Wrap};
        var muteTip=new TextBlock{Text="临时静音可能影响远程声音。断开时尝试恢复原设备。",TextWrapping=TextWrapping.Wrap};
        var note=new TextBlock{TextWrapping=TextWrapping.Wrap,Margin=new Thickness(0,6,0,6)};
        box.Children.Add(lockTip);box.Children.Add(muteTip);box.Children.Add(note);
        Button Add(string title,string action)
        {
            var button=new Button{Content=title};box.Children.Add(button);
            button.Click+=async(_,_)=>{
                if(session is not {} current||closing||!sessionReady||securityClient==null)return;
                await securityClient.RunAsync(action,prompt=>{
                    bool accepted=MessageBox.Show(this,prompt,"宿主锁屏和静音",MessageBoxButton.OKCancel,MessageBoxImage.Question,MessageBoxResult.Cancel)==MessageBoxResult.OK;
                    accepted=accepted&&sessionReady&&!closing&&session==current;
                    if(accepted&&action=="lock")ReleaseInput();
                    return Task.FromResult(accepted);
                });
            };
            return button;
        }
        var refresh=Add("刷新宿主状态","status");var now=Add("立即锁屏并断开","lock");
        var arm=Add("本次断开时锁屏","arm");var mute=Add("临时静音","mute");
        securityClient=new SessionSecurityClient(o=>session?.SendAsync(o)??Task.FromException(new IOException()),Render);
        void Render()
        {
            if(closing||securityClient is not {} state)return;
            panel.Visibility=state.Enabled?Visibility.Visible:Visibility.Collapsed;
            if(!state.Enabled)panel.IsExpanded=false;
            now.Visibility=arm.Visibility=lockTip.Visibility=state.LockAllowed?Visibility.Visible:Visibility.Collapsed;
            mute.Visibility=muteTip.Visibility=state.MuteAllowed?Visibility.Visible:Visibility.Collapsed;
            now.IsEnabled=state.AllowLock;arm.IsEnabled=state.AllowArm;mute.IsEnabled=state.AllowMute;
            refresh.IsEnabled=!state.Busy&&state.FinalNotice==null;
            note.Text=state.Note;arm.Content=state.ArmLabel;mute.Content=state.MuteLabel;
        }
    }
}
