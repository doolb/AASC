using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient;

public partial class NativeVideoWindow
{
    private readonly VideoOptionsState videoOptions=new();
    private void InitializeVideoOptions()
    {
        DirectRate.ItemsSource=StreamTarget.Rates;
        DirectFps.ItemsSource=StreamTarget.Frames;
        OfficeChoice.ItemsSource=VideoTransport.Tiers;
        OfficeChoice.SelectedIndex=VideoTransport.TierIndex(requestedOfficeTier);
        TransportChoice.ItemsSource=VideoTransport.Choices;
        TransportChoice.SelectedIndex=requestedTransport switch{"webrtc"=>1,"fmp4"=>2,"office"=>3,_=>0};
        EncodingSource.ItemsSource=VideoOptions.Sources;EncodingResolution.ItemsSource=VideoOptions.Resolutions;EncodingBandwidth.ItemsSource=VideoOptions.Bandwidths;
        RenderVideoOptions();
    }
    private void BindDirectQuality(DirectQuality? quality)
    {
        DirectQualityPanel.Visibility=quality==null?Visibility.Collapsed:Visibility.Visible;
        if (quality==null) return;
        DirectRate.SelectedItem=quality.Target.Mbps;
        DirectFps.SelectedItem=quality.Target.Fps;
        DirectQualityStatus.Text=$"{quality.Route}目标 · {quality.Target}";
    }

    private void ApplyDirectQualityClick(object sender,RoutedEventArgs e)
    {
        if (session is not Sessions.DirectRemoteSession current || disconnecting ||
            DirectRate.SelectedItem is not int rate || DirectFps.SelectedItem is not int fps) return;
        try { DirectQualityStatus.Text=current.SetStreamQuality(new(rate,fps)); }
        catch(Exception error) { DirectQualityStatus.Text="应用失败 · "+error.GetBaseException().Message; }
    }

    private void RenderVideoOptions()
    {
        NativeCompute.IsChecked=videoOptions.NativeEnabled;
        NativeEncoderFields.IsEnabled=videoOptions.NativeSupported&&!videoOptions.Busy&&session?.Direct!=true;
        NativeEncoderStatus.Text=videoOptions.NativeStatus;
        var value=videoOptions.Current;
        EncodingSource.SelectedItem=value.MediaSource;EncodingResolution.SelectedItem=value.Resolution;EncodingBandwidth.SelectedItem=value.Bandwidth;
        EncodingWidth.Text=(value.Width==0?1280:value.Width).ToString();EncodingHeight.Text=(value.Height==0?720:value.Height).ToString();
        EncodingFields.IsEnabled=videoOptions.Supported&&!videoOptions.Busy&&EncodingPanel.Visibility==Visibility.Visible;
        RestartEncoding.IsEnabled=session!=null&&!videoOptions.Busy;
    }
    private async void SaveNativeEncoderClick(object sender,RoutedEventArgs e)
    {
        var current=session;if(current==null||current.Direct)return;
        try {
            var save=videoOptions.SaveNativeAsync(NativeCompute.IsChecked==true,current.SendAsync);NativeEncoderFields.IsEnabled=EncodingFields.IsEnabled=false;
            await save;if(ReferenceEquals(session,current))EncodingNotice.Text="原协议编码器开关已保存，下次原协议重连生效（宿主共享设置）";
        }catch(Exception error){if(ReferenceEquals(session,current))EncodingNotice.Text="开关保存失败，已回填宿主值："+error.Message;}
        finally{RenderVideoOptions();}
    }
    private void RefreshNativeEncoderClick(object sender,RoutedEventArgs e)=>Send(new{type="native.encoder.status"});
    private void TransportChanged(object sender,SelectionChangedEventArgs e)
    {
        if(TransportChoice.SelectedIndex<0)return;
        requestedTransport=TransportChoice.SelectedIndex switch{1=>"webrtc",2=>"fmp4",3=>"office",_=>"auto"};
        bool office=requestedTransport=="office";
        OfficeSettings.Visibility=office?Visibility.Visible:Visibility.Collapsed;
        HostVideoSettings.Visibility=EncodingStats.Visibility=office?Visibility.Collapsed:Visibility.Visible;
        if(IsLoaded&&SaveDevice())EncodingNotice.Text="连接方式已保存，下次开始视频生效";
        UpdateOfficeHint();
    }
    private void OfficeChanged(object sender,SelectionChangedEventArgs e)
    {
        if(OfficeChoice.SelectedIndex<0)return;
        requestedOfficeTier=VideoTransport.Tier(OfficeChoice.SelectedIndex);
        UpdateOfficeHint();
        if(IsLoaded&&SaveDevice())EncodingNotice.Text="办公画质已保存，下次开始视频生效";
    }
    private void UpdateOfficeHint()
    {
        if(requestedTransport!="office")return;
        bool missing=session is Sessions.PluginRemoteSession current && current.Capabilities.ValueKind==JsonValueKind.Object &&
            !ClientUi.Capability(current.Capabilities,"office");
        OfficeHint.Text=missing ? "当前连接不支持办公模式。请先更新 Windows 宿主插件并检查权限。" :
            requestedOfficeTier switch {
                "economy"=>"优先节省流量。滚动时降低刷新率和图片质量，停下后补清。",
                "lossless"=>"只传无损变化块，适合审图和小字。滚动或播放视频时流量较高。",
                _=>"默认档。文字和小范围修改无损传输，复杂画面先压缩，静止后补清。"
            };
    }
    private void EncodingResolutionChanged(object sender,SelectionChangedEventArgs e)
    {if(EncodingCustom!=null)EncodingCustom.Visibility=EncodingResolution.SelectedItem as string=="custom"?Visibility.Visible:Visibility.Collapsed;}
    private async void SaveEncodingClick(object sender,RoutedEventArgs e)
    {
        var current=session;if(current==null||EncodingPanel.Visibility!=Visibility.Visible)return;
        try {
            int.TryParse(EncodingWidth.Text,out int width);int.TryParse(EncodingHeight.Text,out int height);
            var draft=new VideoOptions(EncodingSource.SelectedItem as string??"auto",EncodingResolution.SelectedItem as string??"720p",width,height,EncodingBandwidth.SelectedItem as string??"low300");
            var save=videoOptions.SaveAsync(draft,current.SendAsync);EncodingFields.IsEnabled=RestartEncoding.IsEnabled=false;
            await save;if(!ReferenceEquals(session,current))return;
            EncodingNotice.Text="已保存，下次开始视频生效（宿主共享设置）";
        }catch(Exception error){if(ReferenceEquals(session,current))EncodingNotice.Text="保存未全部完成，已回填宿主值："+error.Message;}
        finally{RenderVideoOptions();}
    }
    private async void RestartEncodingClick(object sender,RoutedEventArgs e)
    {
        var current=session;if(current==null||EncodingPanel.Visibility!=Visibility.Visible||videoOptions.Busy)return;
        RestartEncoding.IsEnabled=false;
        try {ReleaseInput();await current.StopMediaAsync();if(!ReferenceEquals(session,current))return;await StopPlaybackAsync();await StartVideoAsync();if(playback!=null)EncodingNotice.Text="已按保存的设置重新开始";}
        catch(Exception error){if(ReferenceEquals(session,current))EncodingNotice.Text="重开失败："+error.Message;}
        finally{RenderVideoOptions();}
    }
}
