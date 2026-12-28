using System.Diagnostics;
using System.Windows;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient;

public partial class NativeVideoWindow
{
    private readonly string updateCache=Path.Combine(Environment.GetFolderPath(
        Environment.SpecialFolder.LocalApplicationData),"AASC","VDClient","updates");
    private string UpdateOptions=>Path.Combine(updateCache,"settings.json");
    private CancellationTokenSource? updateCancel;
    private (ReleaseInfo Info,string Stage)? prepared;
    private bool UpdateBusy=>connecting || disconnecting || session!=null || publicRelayBusy ||
        wakeWait!=null || forwardAttempt!=null || stoppingForward || closing;

    private void InitializeUpdates()
    {
        string[] args=Environment.GetCommandLineArgs();
        if (args.Length==3 && args[1]=="--updated")
        {
            if (EventWaitHandle.TryOpenExisting(args[2],out EventWaitHandle? signal))
                using (signal) signal.Set();
        }
        UpdateSettings options=UpdateSettings.Read(UpdateOptions,"NativeWpf");
        AutoUpdate.IsChecked=options.Automatic;
        UpdateLan.Text=options.Lan;
        if (args.Length==2 && args[1]=="--update-failed")
        {
            MessageBox.Show(this,"更新失败，请检查磁盘空间、目录权限和文件占用。","客户端更新");
            return;
        }
        if (!automatic && (args.Length==1 || args[1]=="--native")) _=CheckWindowsUpdateAsync(false);
        _=Task.Run(CleanUpdateCache);
    }

    private void CleanUpdateCache()
    {
        // 仅回收本模块生成的旧暂存目录与按哈希命名的缓存，不跟随链接。
        try
        {
            if (!Directory.Exists(updateCache)) return;
            DateTime cutoff=DateTime.UtcNow.AddDays(-2);
            foreach (DirectoryInfo dir in new DirectoryInfo(updateCache).EnumerateDirectories("stage-*"))
                if (dir.LastWriteTimeUtc<cutoff && Guid.TryParseExact(dir.Name[6..],"N",out _) &&
                    !dir.Attributes.HasFlag(FileAttributes.ReparsePoint)) dir.Delete(true);
            foreach (FileInfo file in new DirectoryInfo(updateCache).EnumerateFiles())
                if (file.LastWriteTimeUtc<cutoff && file.LinkTarget==null &&
                    System.Text.RegularExpressions.Regex.IsMatch(file.Name,@"^[0-9a-f]{64}(\.zip)?(\.part)?$")) file.Delete();
        }
        catch (Exception error) { Debug.WriteLine(error.Message); }
    }

    private void SaveUpdateOptions()=>new UpdateSettings(UpdateLan.Text,AutoUpdate.IsChecked==true).Save(UpdateOptions);

    private void SaveUpdatesClick(object sender,RoutedEventArgs e)
    {
        try { SaveUpdateOptions(); UpdateState.Text="更新设置已保存"; }
        catch(Exception error) { UpdateState.Text=error.Message; }
    }

    private void PublicUpdateClick(object sender,RoutedEventArgs e)
    {
        if (updateCancel!=null) updateCancel.Cancel();
        else _=CheckWindowsUpdateAsync(true);
    }

    private async Task CheckWindowsUpdateAsync(bool manual)
    {
        using CancellationTokenSource cancel=new();
        updateCancel=cancel;
        PublicUpdate.Content="取消更新";
        UpdateState.Text="正在检查更新";
        bool prompt=false;
        try
        {
            if (manual) SaveUpdateOptions();
            string lan=UpdateLan.Text,root=AppContext.BaseDirectory;
            Progress<string> progress=new(s=>{ if (updateCancel==cancel && !closing) UpdateState.Text=s; });
            SignedUpdates updates=new(updateCache,progress);
            UpdatePlan? plan=await Task.Run(()=>updates.Check("windows",lan,NativeIndex.Read(root).Serial,cancel.Token));
            if (plan==null) { UpdateState.Text="已是最新版本"; return; }
            UpdateState.Text="发现新版 "+plan.Release.Version;
            if (!manual && AutoUpdate.IsChecked!=true) return;
            UpdateState.Text="正在比对本地文件";
            string stage=await Task.Run(()=>WindowsPackage.Prepare(updates,plan,root,updateCache,progress,cancel.Token));
            cancel.Token.ThrowIfCancellationRequested();
            if (prepared is {} previous) Directory.Delete(previous.Stage,true);
            prepared=(plan.Release,stage);
            InstallUpdate.Visibility=Visibility.Visible;
            UpdateState.Text="新版 "+plan.Release.Version+" 已就绪，可稍后安装";
            prompt=IsActive && !UpdateBusy;
        }
        catch(OperationCanceledException) { UpdateState.Text="已取消，可继续下载"; }
        catch(Exception error) { UpdateState.Text=error.Message; }
        finally { updateCancel=null; PublicUpdate.Content="检查并下载更新"; }
        if (prompt && MessageBox.Show(this,"立即安装并重启客户端？选择“否”可稍后在公网页安装。",
            "新版已就绪",MessageBoxButton.YesNo,MessageBoxImage.Question,MessageBoxResult.No)==MessageBoxResult.Yes)
            await InstallWindowsUpdate();
    }

    private async void InstallUpdateClick(object sender,RoutedEventArgs e)=>await InstallWindowsUpdate();

    private async Task InstallWindowsUpdate()
    {
        if (prepared is not {} ready || updateCancel!=null) return;
        if (UpdateBusy) { UpdateState.Text="请先结束当前连接或操作"; return; }
        IsEnabled=false;
        try
        {
            await Task.Run(()=>WindowsPackage.Verify(ready.Info,ready.Stage,CancellationToken.None));
            if (UpdateBusy) return;
            string exe=Path.Combine(ready.Stage,"VDUpdater.exe");
            using Process updater=Process.Start(new ProcessStartInfo(exe){WorkingDirectory=ready.Stage,
                ArgumentList={Environment.ProcessId.ToString(),Path.TrimEndingDirectorySeparator(AppContext.BaseDirectory)}})
                ?? throw new IOException("更新器启动失败");
            Close();
        }
        catch(Exception error) { UpdateState.Text=error.Message; }
        finally { if (!closing) IsEnabled=true; }
    }
}
