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
    private bool syncingTransport;
    private bool OfficeConnectionActive => localOfficeActive || session is Sessions.PluginRemoteSession { IsPublicOffice:true };

    private bool AutoOfficeOnly => requestedTransport == "auto" && session is Sessions.PluginRemoteSession plugin &&
        plugin.Capabilities is { ValueKind: JsonValueKind.Object } caps && ClientUi.Capability(caps, "office") &&
        !ClientUi.Capability(caps, "webrtc") && !ClientUi.Capability(caps, "video");

    private void RenderTransportSelection()
    {
        if(TransportChoice?.ItemsSource==null)return;
        // 办公按钮锁定本次连接的方式，断开后还原局域网偏好，不改设备表单。
        syncingTransport=true;
        try
        {
            TransportChoice.IsEnabled=!OfficeConnectionActive;
            TransportChoice.SelectedIndex=OfficeConnectionActive||AutoOfficeOnly?3:requestedTransport switch{"webrtc"=>1,"fmp4"=>2,"office"=>3,_=>0};
            bool office=TransportChoice.SelectedIndex==3;
            OfficeSettings.Visibility=office?Visibility.Visible:Visibility.Collapsed;
            HostVideoSettings.Visibility=EncodingStats.Visibility=office?Visibility.Collapsed:Visibility.Visible;
            UpdateOfficeHint();
        }
        finally { syncingTransport=false; }
    }
    private void TransportChanged(object sender,SelectionChangedEventArgs e)
    {
        if(syncingTransport||OfficeConnectionActive||TransportChoice.SelectedIndex<0)return;
        requestedTransport=TransportChoice.SelectedIndex switch{1=>"webrtc",2=>"fmp4",3=>"office",_=>"auto"};
        RenderTransportSelection();
        if(IsLoaded&&SaveDevice())EncodingNotice.Text="连接方式已保存，下次开始视频生效";
        UpdateOfficeHint();
    }
    private void OfficeChanged(object sender,SelectionChangedEventArgs e)
    {
        if(OfficeChoice.SelectedIndex<0)return;
        requestedOfficeTier=VideoTransport.Tier(OfficeChoice.SelectedIndex);
        UpdateOfficeHint();
        if(!IsLoaded)return;
        if(OfficeConnectionActive)
        {
            // 保留上次已保存的设备地址和局域网传输方式，只更新这一个本机画质选项。
            try
            {
                // 首次直接使用公网连接时可能还没有本地设备记录。保留空地址，避免记住未提交的局域网表单。
                WpfDevice? prior=System.IO.File.Exists(preferences)
                    ? JsonSerializer.Deserialize<WpfDevice>(System.IO.File.ReadAllText(preferences)) : null;
                prior ??= new WpfDevice("",38960,"");
                System.IO.Directory.CreateDirectory(System.IO.Path.GetDirectoryName(preferences)!);
                System.IO.File.WriteAllText(preferences,JsonSerializer.Serialize(prior with {OfficeTier=requestedOfficeTier}));
                EncodingNotice.Text="办公画质已保存，重新开始视频生效";
            }
            catch(Exception){EncodingNotice.Text="已在本次会话选择画质，但未能保存偏好";}
            return;
        }
        if(SaveDevice())EncodingNotice.Text="办公画质已保存，下次开始视频生效";
    }
    private void UpdateOfficeHint()
    {
        if(!OfficeConnectionActive&&!AutoOfficeOnly&&requestedTransport!="office")return;
        bool missing=session is Sessions.PluginRemoteSession current && current.Capabilities.ValueKind==JsonValueKind.Object &&
            !ClientUi.Capability(current.Capabilities,"office");
        var connected = session as Sessions.PluginRemoteSession;
        bool hasCaps = connected != null && connected.Capabilities.ValueKind == JsonValueKind.Object;
        string format = hasCaps && connected!.SupportsOfficeRfx
            ? (requestedOfficeTier == "lossless" ? "Clear+RFX 无损" : "Clear+RFX")
            : hasCaps && !connected!.SupportsOfficeYuv
                ? "兼容格式"
                : OfficeYuv.Sampling(OfficeYuv.ForTier(requestedOfficeTier));
        OfficeHint.Text = missing ? "当前连接不支持办公模式。请更新宿主插件，并检查桌面会话和权限。" :
            format + " · " + (requestedOfficeTier switch {
                "balanced" => "适合文档和表格，保留每行的色彩细节，滚动停止后补清。",
                "lossless" => "适合审图和彩色小字。逐像素无损，画面大幅变化时流量较高。",
                _ => "默认档。优先节省流量，滚动停止后补清。"
            });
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
