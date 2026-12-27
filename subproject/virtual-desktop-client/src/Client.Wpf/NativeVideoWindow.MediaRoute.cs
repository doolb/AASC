using System.Text.Json;
using System.Windows;
using VirtualDesktopClient.Sessions;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient;

public partial class NativeVideoWindow
{
    private long? lastRouteChange,lastTunnelChange;
    private async void SwitchTunnelClick(object sender,RoutedEventArgs e)
    {
        if (session is PluginRemoteSession { DesktopSwitch: { } plan } desktop)
        {
            await SwitchDesktopRouteAsync(desktop, plan);
            return;
        }
        if(session is not DirectRemoteSession current||!current.Switchable||connecting||disconnecting||closing)return;
        if(lastTunnelChange is {} stamp&&Environment.TickCount64-stamp<10000){TunnelRouteNote.Text="请至少间隔 10 秒后再切换";return;}
        string target=current.ViaTurn?"直达，不再自动回退":"授权 TURN 中转，可能产生额外流量";
        if(MessageBox.Show(this,"将释放输入并重连同一宿主。本次使用"+target+"。继续吗？",
            "切换原协议路径",MessageBoxButton.OKCancel,MessageBoxImage.Question,MessageBoxResult.Cancel)!=MessageBoxResult.OK||
            session!=current||!current.Switchable)return;
        SwitchTunnel.IsEnabled=false;
        try{
            using var transfer=current.Reconnect();
            lastTunnelChange=Environment.TickCount64;
            await DisconnectAsync("已停止原连接，正在切换路径…",switchingRoute:true);
            if(!closing&&!closed&&IsActive&&session==null)await ConnectAsync(transfer);
        }catch(Exception error){Status.Text="无法切换路径。"+error.Message;}
        finally{
            if(session==null&&!closing&&!closed)ReturnFromSession();
            SwitchTunnel.IsEnabled=true;
        }
    }
    private async Task SwitchDesktopRouteAsync(PluginRemoteSession current, DesktopRoutePlan plan)
    {
        if (connecting || disconnecting || mediaPending || closing || !sessionReady) return;
        if (lastTunnelChange is { } stamp && Environment.TickCount64 - stamp < 10000)
        {
            TunnelRouteNote.Text = "请至少间隔 10 秒后再切换";
            return;
        }
        if (securityClient is { ArmOn: true } or { Busy: true } or { FinalNotice: not null })
        {
            TunnelRouteNote.Text = "请先完成工作站操作并取消断开锁屏";
            return;
        }
        ReleaseInput();
        if (MessageBox.Show(this, plan.Confirmation, "切换独立桌面路径", MessageBoxButton.OKCancel,
            MessageBoxImage.Question, MessageBoxResult.Cancel) != MessageBoxResult.OK || session != current ||
            current.DesktopSwitch != plan || securityClient is { ArmOn: true } or { Busy: true } or { FinalNotice: not null }) return;
        SwitchTunnel.IsEnabled = false;
        try
        {
            lastTunnelChange = Environment.TickCount64;
            await DisconnectAsync("正在切换独立桌面路径…", switchingRoute: true);
            if (!closing && !closed && IsActive && session == null && pages.Current == ClientPage.Workspace)
                await ConnectAsync(desktop: plan);
        }
        catch (Exception error) { Status.Text = "无法切换路径。" + error.Message; }
        finally
        {
            if (session == null && !closing && !closed) ReturnFromSession();
            SwitchTunnel.IsEnabled = true;
        }
    }
    // 普通直达也有接收统计，不能跟随仅获 TURN 权限时才出现的选路面板一起隐藏。
    private void UpdateReceiverQuality(PluginRemoteSession? current)
    {
        var reading=current?.ReadVideoQuality();
        ReceiverQuality.Text=reading?.Label()??"";
        ReceiverQuality.Visibility=reading.HasValue?Visibility.Visible:Visibility.Collapsed;
    }
    private string SelectedRoute()=>SessionRoute.Visibility!=Visibility.Visible?"direct":
        RouteChoice.SelectedIndex switch{1=>"auto",2=>"udp",3=>"tcp",_=>"direct"};
    private void BindMediaRoute(JsonElement caps)
    {
        bool enabled=caps.ValueKind==JsonValueKind.Object&&session is PluginRemoteSession&&
            ClientUi.Capability(caps,"webrtc")&&ClientUi.Capability(caps,"mediaTurn");
        RouteChoice.SelectedIndex=0;lastRouteChange=null;ApplyRoute.IsEnabled=false;
        RouteTcp.IsEnabled=enabled&&ClientUi.Capability(caps,"mediaTurnTcp");
        SessionRoute.Visibility=enabled?Visibility.Visible:Visibility.Collapsed;
        RouteNote.Text="只影响本次 WebRTC 视频，重新连接设备默认直达。";
    }
    private async void ApplyRouteClick(object sender,RoutedEventArgs e)
    {
        if(session is not PluginRemoteSession current||current.ActualTransport!="webrtc"||mediaPending||playback==null)return;
        if(requestedTransport=="fmp4"){RouteNote.Text="请先将连接方式设为 WebRTC 或自动。";return;}
        if(lastRouteChange is {} stamp&&Environment.TickCount64-stamp<10000){RouteNote.Text="两次切换请至少间隔 10 秒";return;}
        if(MessageBox.Show(this,"将释放输入并重新连接本次视频，继续吗？","切换 WebRTC 路径",
            MessageBoxButton.OKCancel,MessageBoxImage.Question,MessageBoxResult.Cancel)!=MessageBoxResult.OK||current!=session)return;
        lastRouteChange=Environment.TickCount64;
        ApplyRoute.IsEnabled=VideoStopButton.IsEnabled=RestartEncoding.IsEnabled=false;
        try{
            ReleaseInput();await current.StopMediaAsync();
            if(current!=session)return;
            await StopPlaybackAsync();
            if(current==session)await StartVideoAsync();
        }catch(Exception error){
            if(current!=session)return;
            await StopPlaybackAsync();
            if(current==session)RouteNote.Text="切换失败，请重新选择路径。"+error.Message;
        }finally{if(current==session)RenderVideoOptions();}
    }
}
