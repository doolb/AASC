using System.Windows;
using System.Windows.Controls;
using Microsoft.Win32;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient;

public partial class NativeVideoWindow
{
    private readonly StackPanel remoteFiles=new(),transferLog=new();
    private readonly TextBlock transferNote=new(){TextWrapping=TextWrapping.Wrap};
    private readonly Button fileHome=new(){Content="当前设备的文件",Visibility=Visibility.Collapsed};
    private readonly Button uploadFiles=new(){Content="选择文件发送"},refreshFiles=new(){Content="刷新可下载文件"};
    private Expander? fileExpander;
    private FileTransferClient? fileClient;

    private void InitializeFiles()
    {
        var box=new StackPanel();
        var fold=new Expander{Header="收发文件",Content=box,Margin=new Thickness(0,6,0,12)};
        fileExpander=fold;
        // 挂载在 DeviceTools 顶层而非 PluginDeviceTools 内，使原协议公网辅助插件会话获得 files 权限时也能直接使用。
        DeviceTools.Children.Insert(1,fold);
        ((StackPanel)ConnectButton.Parent).Children.Add(fileHome);
        fileHome.Click+=(_,_)=>{
            // 不触发目录请求，也不因打开面板改变当前视频和副屏。
            if(fileClient?.Enabled!=true)return;
            ShowWorkspace();SetDrawer(true);ShowTool("device");fold.IsExpanded=true;fold.BringIntoView();
        };
        box.Children.Add(transferNote);box.Children.Add(uploadFiles);box.Children.Add(refreshFiles);
        box.Children.Add(remoteFiles);box.Children.Add(transferLog);
        var clear=new Button{Content="清除已结束记录"};box.Children.Add(clear);
        clear.Click+=(_,_)=>fileClient?.Clear();
        uploadFiles.Click+=async(_,_)=>{
            if(fileClient is not {Write:true} client)return;
            var dialog=new OpenFileDialog{Title="选择发送到当前宿主的文件",Multiselect=true,CheckFileExists=true};
            if(dialog.ShowDialog(this)!=true)return;
            if(dialog.FileNames.Length>8){transferNote.Text="每次最多选择 8 项";return;}
            if(!await PrepareFiles(client))return;
            foreach(string path in dialog.FileNames){
                try{
                    var info=new FileInfo(path);
                    client.Upload(new TransferItem(info.Name,info.Length),()=>new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read));
                }catch(Exception error){transferNote.Text="未能加入发送队列，"+error.Message;break;}
            }
        };
        refreshFiles.Click+=async(_,_)=>{
            if(fileClient is not {Read:true} client)return;
            refreshFiles.IsEnabled=false;
            remoteFiles.Children.Clear();
            try{
                var items=await client.ListAsync();
                if(client!=fileClient)return;
                transferNote.Text=items.Length==0?"宿主没有待发送的文件":"选择文件，然后指定本机新文件名。不会覆盖已有文件。";
                foreach(var item in items){
                    var save=new Button{Content=new TextBlock{Text=$"接收 {item.Name} · {item.Size:N0} B",TextWrapping=TextWrapping.Wrap}};
                    remoteFiles.Children.Add(save);
                    save.Click+=async(_,_)=>{
                        var dialog=new SaveFileDialog{Title="另存为新文件",FileName=item.Name,AddExtension=false,CheckPathExists=true,OverwritePrompt=false};
                        if(dialog.ShowDialog(this)!=true)return;
                        string path=dialog.FileName;
                        if(File.Exists(path)||Directory.Exists(path)){transferNote.Text="已存在同名文件，请更换名称";return;}
                        if(!await PrepareFiles(client))return;
                        try{
                            client.Download(item,Path.GetDirectoryName(path)!,(temp,token)=>{
                                token.ThrowIfCancellationRequested();File.Move(temp,path,false);return Task.CompletedTask;
                            });
                        }catch(Exception error){transferNote.Text=error.Message;}
                    };
                }
            }catch(Exception error){if(client==fileClient)transferNote.Text="获取列表失败，"+error.Message;}
            finally{if(client==fileClient)refreshFiles.IsEnabled=client.Read;}
        };
        BindFiles(null);
    }

    private void BindFiles(FileTransferClient? client)
    {
        if(fileClient!=null)fileClient.Changed=null;
        fileClient=client;
        remoteFiles.Children.Clear();transferLog.Children.Clear();
        fileHome.Visibility=client?.Enabled==true?Visibility.Visible:Visibility.Collapsed;
        if(fileExpander!=null)fileExpander.Visibility=(client?.Enabled==true||!(session?.Direct??IsDirectMode))?Visibility.Visible:Visibility.Collapsed;
        uploadFiles.IsEnabled=client?.Write==true;refreshFiles.IsEnabled=client?.Read==true;
        transferNote.Text=client?.Enabled==true?
            $"仅访问选中文件与已授权目录。每项最多 {client.Limit/1048576} MiB。断开后未完成任务须重新选择。":
            "需要插件的独立文件授权。请向宿主管理员申请读取或发送权限。";
        if(client!=null)client.Changed=()=>{
            if(!Dispatcher.HasShutdownStarted)Dispatcher.InvokeAsync(()=>{if(client==fileClient)ShowTransfers(client);});
        };
    }
    private void ShowTransfers(FileTransferClient client)
    {
        transferLog.Children.Clear();
        foreach(var job in client.Jobs.OrderBy(x=>x.Done).ThenBy(x=>x.Phase)){
            transferLog.Children.Add(new TextBlock{Text=job.Summary,TextWrapping=TextWrapping.Wrap,Margin=new Thickness(0,8,0,0)});
            if(!job.CanChange)continue;
            var actions=new WrapPanel();
            var toggle=new Button{Content=job.Pausing?"继续":"暂停"};
            var stop=new Button{Content="取消此项"};
            actions.Children.Add(toggle);actions.Children.Add(stop);transferLog.Children.Add(actions);
            toggle.Click+=async(_,_)=>{
                if(!job.Pausing)job.Pause();
                else if(await PrepareFiles(client))job.Resume();
                if(client==fileClient)ShowTransfers(client);
            };
            stop.Click+=(_,_)=>job.Cancel();
        }
    }
    private async Task<bool> PrepareFiles(FileTransferClient client)
    {
        if(client!=fileClient||session is not {} current||closing)return false;
        // 原协议公网辅助插件会话与音视频隧道互相独立，无需（也不能）停止原协议视频连接。
        if(current.Direct){
            if(client.Busy&&MessageBox.Show(this,"收发文件将加入等待队列。继续吗？","收发文件",
                MessageBoxButton.OKCancel,MessageBoxImage.Question,MessageBoxResult.Cancel)!=MessageBoxResult.OK)return false;
            return client==fileClient&&session==current&&sessionReady&&auxPluginReady&&!closing;
        }
        if(displayClient?.Blocked==true){transferNote.Text="副屏状态未确认，请先刷新显示器";return false;}
        var target=displayClient?.Target;bool stop=playback!=null||mediaPending;
        var effects=new List<string>();
        if(stop)effects.Add("停止本次音画");
        if(target!=null)effects.Add("结束并回收本次临时副屏");
        if(client.Busy)effects.Add("加入等待队列");
        if(effects.Count!=0&&MessageBox.Show(this,"收发文件将"+string.Join("、",effects)+"。继续吗？","收发文件",
            MessageBoxButton.OKCancel,MessageBoxImage.Question,MessageBoxResult.Cancel)!=MessageBoxResult.OK)return false;
        bool Same()=>client==fileClient&&session==current&&sessionReady&&!closing;
        if(!Same()||displayClient?.Target!=target||displayClient?.Blocked==true)return false;
        if(stop&&!await StopForToolsAsync(current)){if(Same())transferNote.Text="视频未确认停止，文件任务没有启动";return false;}
        if(!Same()||playback!=null||mediaPending||displayClient?.Target!=target)return false;
        if(target!=null&&!await displayClient!.ExecuteAsync("end")){if(Same())transferNote.Text="副屏未确认回收，文件任务没有启动";return false;}
        return Same()&&displayClient?.Blocked!=true&&displayClient?.Active!=true;
    }
    private async Task<bool> PauseTransfersForVideoAsync()
    {
        if(session?.Direct==true)return true;
        if(displayClient?.Busy==true)return false;
        if(fileClient is not {Busy:true} client)return true;
        if(MessageBox.Show(this,"开始视频会暂停传输中的文件，继续吗？","文件正在传输",MessageBoxButton.OKCancel,MessageBoxImage.Question,MessageBoxResult.Cancel)!=MessageBoxResult.OK)return false;
        if(client==fileClient&&await client.PauseAllAsync()&&client==fileClient)return true;
        Status.Text="未确认文件暂停，视频没有启动";return false;
    }
}
