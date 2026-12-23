using System.IO;
using System.Windows;
using System.Windows.Controls;
using VirtualDesktopClient.Sessions;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient;

public partial class NativeVideoWindow
{
    private SessionDisplayClient? displayClient;

    private async Task<bool> StopForToolsAsync(RemoteSession current)
    {
        if(current!=session||!sessionReady||closing||current.Direct)return false;
        try{
            ReleaseInput();await current.StopMediaAsync();
            if(current!=session||closing)return false;
            await StopPlaybackAsync();
            return current==session&&sessionReady&&!closing;
        }
        catch(Exception){if(current==session)Status.Text="宿主未确认停止音画，未继续操作";return false;}
    }

    private void InitializeSessionDisplay()
    {
        var box=new StackPanel();
        var panel=new Expander{Header="会话虚拟副屏",Content=box,Visibility=Visibility.Collapsed,Margin=new Thickness(0,6,0,10)};
        PluginDeviceTools.Children.Insert(0,panel);
        TextBlock Label(string text="")
        {
            var label=new TextBlock{Text=text,TextWrapping=TextWrapping.Wrap,Margin=new Thickness(0,4,0,4)};
            box.Children.Add(label);return label;
        }
        Button AddButton(string text,string command)
        {
            var b=new Button{Content=text};box.Children.Add(b);
            b.Click+=async(_,_)=>await Apply(command);return b;
        }
        Label("需宿主已有显示驱动，断开时尝试回收。添加副屏不会自动切换采集源。");
        var note=Label();var outputs=Label();
        Label("宽度");var width=new TextBox{Text="1920",MaxLength=4};box.Children.Add(width);
        Label("高度");var height=new TextBox{Text="1080",MaxLength=4};box.Children.Add(height);
        var refresh=AddButton("刷新实际显示器","status");
        var swap=new Button{Content="交换宽高"};box.Children.Add(swap);
        swap.Click+=(_,_)=>{(width.Text,height.Text)=(height.Text,width.Text);};
        var add=AddButton("创建临时副屏","add");
        var mode=AddButton("应用到本次副屏","mode");
        var end=AddButton("结束并回收","end");
        displayClient=new SessionDisplayClient(o=>session?.SendAsync(o)??Task.FromException(new IOException()),Render);

        void Render()
        {
            if(closing||displayClient is not {} display)return;
            panel.Visibility=display.Supported?Visibility.Visible:Visibility.Collapsed;
            if(!display.Supported){panel.IsExpanded=false;width.Text="1920";height.Text="1080";}
            note.Text=display.Note;outputs.Text=display.Outputs;
            refresh.IsEnabled=width.IsEnabled=height.IsEnabled=swap.IsEnabled=!display.Busy;
            add.IsEnabled=!display.Busy&&display.CanAdd;
            mode.IsEnabled=end.IsEnabled=!display.Busy&&display.Known&&display.Active;
        }
        async Task Apply(string operation)
        {
            if(session is not PluginRemoteSession current||closing||!sessionReady||displayClient is not {} display)return;
            int.TryParse(width.Text,out int w);int.TryParse(height.Text,out int h);
            var files=fileClient;bool pause=files?.Busy==true,stop=playback!=null||mediaPending;
            async Task<bool> Prepare()
            {
                string verb=operation=="end"?"结束并回收本次副屏":(operation=="mode"?"调整本次副屏至 ":"创建临时副屏 ")+w+"×"+h;
                string prompt=verb+(stop?"，停止本次音画":"")+(pause?"，暂停文件传输":"")+"。继续吗？";
                if(MessageBox.Show(this,prompt,"会话虚拟副屏",MessageBoxButton.OKCancel,MessageBoxImage.Question,MessageBoxResult.Cancel)!=MessageBoxResult.OK)return false;
                if(current!=session||files!=fileClient||!sessionReady||closing)return false;
                ReleaseInput();
                if(pause&&!await files!.PauseAllAsync()){Status.Text="文件暂停未确认";return false;}
                if(files?.Busy==true||current!=session||!sessionReady||closing)return false;
                if(stop&&!await StopForToolsAsync(current))return false;
                return current==session&&sessionReady&&!closing&&!mediaPending&&playback==null&&files?.Busy!=true;
            }
            await display.ExecuteAsync(operation,w,h,operation=="status"?null:Prepare);
        }
    }
}
