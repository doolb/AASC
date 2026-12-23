using Android.Views;
using Android.Widget;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

public sealed partial class UnifiedActivity
{
    private SessionDisplayClient? displayClient;

    // 先等同一连接确认停止音画。播放器的普通停止逻辑会显示错误，这里还需把失败传播给后续操作。
    private async Task<bool> StopForToolsAsync()
    {
        var current=session;
        if(current==null)return false;
        await pluginMediaGate.WaitAsync();
        try{
            if(current!=session||!foreground||IsDestroyed)return false;
            Release();audio.Checked=false;
            await current.StopMediaAsync();
            if(current!=session||IsDestroyed)return false;
            await StopPluginVideoCoreAsync(false);
            return current==session&&foreground;
        }
        catch(Exception){if(!IsDestroyed)pluginVideoStatus.Text="宿主未确认停止音画，未继续操作";return false;}
        finally{pluginMediaGate.Release();}
    }

    private void BuildSessionDisplay(LinearLayout root)
    {
        var panel=ui.Column();root.AddView(panel);panel.Visibility=ViewStates.Gone;
        panel.AddView(ui.Text("会话虚拟副屏",17));
        panel.AddView(ui.Text("需宿主已有显示驱动，断开时尝试回收。添加副屏不会自动切换采集源。",13));
        var note=ui.Text("");var outputs=ui.Text("");
        panel.AddView(note);panel.AddView(outputs);
        var width=ui.Field(panel,"宽度","1920");var height=ui.Field(panel,"高度","1080");
        width.InputType=height.InputType=global::Android.Text.InputTypes.ClassNumber;
        width.SaveEnabled=height.SaveEnabled=false;
        var refresh=ui.Button("刷新实际显示器",()=>_=Apply("status"));panel.AddView(refresh);
        var swap=ui.Button("交换宽高",()=>{(width.Text,height.Text)=(height.Text,width.Text);});
        var add=ui.Button("创建临时副屏",()=>_=Apply("add"));
        var mode=ui.Button("应用到本次副屏",()=>_=Apply("mode"));
        var end=ui.Button("结束并回收",()=>_=Apply("end"));
        foreach(var button in new[]{swap,add,mode,end})panel.AddView(button);
        displayClient=new SessionDisplayClient(o=>session?.SendAsync(o)??Task.FromException(new IOException()),Render);
        void Render()
        {
            if(IsDestroyed||displayClient is not {} display)return;
            panel.Visibility=display.Supported?ViewStates.Visible:ViewStates.Gone;
            if(!display.Supported){width.Text="1920";height.Text="1080";}
            note.Text=display.Note;outputs.Text=display.Outputs;
            refresh.Enabled=width.Enabled=height.Enabled=swap.Enabled=!display.Busy;
            add.Enabled=!display.Busy&&display.CanAdd;
            mode.Enabled=end.Enabled=!display.Busy&&display.Known&&display.Active;
        }
        async Task Apply(string operation)
        {
            if(session is not {} current||!foreground||picker!=null||displayClient is not {} display)return;
            int.TryParse(width.Text,out int w);int.TryParse(height.Text,out int h);
            var files=fileClient;bool pause=files?.Busy==true,stop=pluginPlayback!=null||audio.Checked||pluginVideoBusy;
            async Task<bool> Prepare()
            {
                string verb=operation=="end"?"结束并回收本次副屏":(operation=="mode"?"调整本次副屏至 ":"创建临时副屏 ")+w+"×"+h;
                if(!await ConfirmFileAction(verb+(stop?"，停止本次音画":"")+(pause?"，暂停文件传输":"")+"。继续吗？","会话虚拟副屏"))return false;
                if(current!=session||files!=fileClient||!foreground||IsDestroyed)return false;
                Release();
                if(pause&&!await files!.PauseAllAsync()){note.Text="文件暂停未确认";return false;}
                if(current!=session||!foreground||files?.Busy==true)return false;
                if(stop&&!await StopForToolsAsync())return false;
                return current==session&&foreground&&pluginPlayback==null&&!audio.Checked&&!pluginVideoBusy&&files?.Busy!=true;
            }
            await display.ExecuteAsync(operation,w,h,operation=="status"?null:Prepare);
        }
    }
}
