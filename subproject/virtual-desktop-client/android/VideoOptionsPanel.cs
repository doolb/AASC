using Android.App;
using Android.Views;
using Android.Widget;
using System.Text.Json;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

/// <summary>原生设置面板与其他端遵循相同回执状态，不把控件草稿当作宿主已生效配置。</summary>
internal sealed class VideoOptionsPanel
{
    private readonly Spinner source,resolution,bandwidth;
    private readonly EditText width,height;
    private readonly Button save,restart;
    private readonly TextView notice,stats,sourceLabel,resolutionLabel;
    private readonly VideoOptionsState state=new();
    private readonly Func<object,Task> send;
    private readonly LinearLayout custom;
    public VideoOptionsPanel(Activity owner,NativeUi ui,LinearLayout parent,Func<object,Task> send,Func<Task> restartVideo)
    {
        this.send=send;parent.AddView(ui.Text("宿主编码设置",17));
        Spinner Select(TextView label,string[] values){parent.AddView(label);var select=new Spinner(owner);select.Adapter=new ArrayAdapter<string>(owner,global::Android.Resource.Layout.SimpleSpinnerDropDownItem,values);parent.AddView(select);return select;}
        sourceLabel=ui.Text("来源：auto 自动 / compute 自研 GPU / native 原厂",12);
        source=Select(sourceLabel,VideoOptions.Sources);
        resolutionLabel=ui.Text("分辨率（仅 Compute，保持比例）",12);
        resolution=Select(resolutionLabel,VideoOptions.Resolutions);
        custom=ui.Column();parent.AddView(custom);width=ui.Field(custom,"最大宽","1280");height=ui.Field(custom,"最大高","720");width.InputType=height.InputType=global::Android.Text.InputTypes.ClassNumber;
        resolution.ItemSelected+=(_,_)=>custom.Visibility=resolution.SelectedItemPosition==6?ViewStates.Visible:ViewStates.Gone;
        bandwidth=Select(ui.Text("带宽：low300 低带宽 / standard 标准，非硬上限",12),VideoOptions.Bandwidths);
        save=ui.Button("保存编码设置",()=>_=SaveAsync());parent.AddView(save);
        notice=ui.Text("等待宿主配置；旧宿主需升级才能设置",12);parent.AddView(notice);
        restart=ui.Button("按已保存设置重新开始视频",async()=>{try{await restartVideo();notice.Text="已按宿主保存的配置重新开始";}catch(Exception error){notice.Text="重开失败："+error.Message;}});parent.AddView(restart);
        stats=ui.Text("尚未收到当前编码统计",12);parent.AddView(stats);Render();
    }
    public bool Receive(JsonElement message){bool consumed=state.Receive(message);if(message.GetProperty("type").GetString()=="video.stats")stats.Text=VideoOptionsState.Statistics(message);if(message.GetProperty("type").GetString()=="config.current"&&!state.Busy)Render();return consumed;}
    public void Reset(){state.Reset();Render();notice.Text="等待宿主配置；旧宿主需升级才能设置";stats.Text="尚未收到当前编码统计";}
    private bool standalone;
    internal bool Standalone
    {
        set
        {
            standalone=value;
            sourceLabel.Visibility=source.Visibility=value?ViewStates.Gone:ViewStates.Visible;
            resolutionLabel.Text=value?"分辨率（保持比例）":"分辨率（仅 Compute，保持比例）";
            Render();
        }
    }
    private void Enable(bool value){source.Enabled=value&&!standalone;resolution.Enabled=bandwidth.Enabled=width.Enabled=height.Enabled=save.Enabled=restart.Enabled=value;}
    private void Render(){var c=state.Current;source.SetSelection(Array.IndexOf(VideoOptions.Sources,c.MediaSource));resolution.SetSelection(Array.IndexOf(VideoOptions.Resolutions,c.Resolution));bandwidth.SetSelection(Array.IndexOf(VideoOptions.Bandwidths,c.Bandwidth));width.Text=(c.Width==0?1280:c.Width).ToString();height.Text=(c.Height==0?720:c.Height).ToString();Enable(state.Supported&&!state.Busy);}
    private async Task SaveAsync()
    {
        try {int.TryParse(width.Text,out int w);int.TryParse(height.Text,out int h);var draft=new VideoOptions(VideoOptions.Sources[source.SelectedItemPosition],VideoOptions.Resolutions[resolution.SelectedItemPosition],w,h,VideoOptions.Bandwidths[bandwidth.SelectedItemPosition]);Enable(false);await state.SaveAsync(draft,send);notice.Text="已保存，下次开始视频生效（宿主共享设置）";}
        catch(Exception error){notice.Text="保存未全部完成，已回填宿主值："+error.Message;}
        finally{Render();}
    }
}
