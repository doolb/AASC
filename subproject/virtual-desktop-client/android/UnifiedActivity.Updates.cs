using Android.Content;
using Android.Content.PM;
using Android.Views;
using Android.Widget;
using VirtualDesktopClient.Shared;
using Path = System.IO.Path;

namespace VirtualDesktopClient.Android;

public sealed partial class UnifiedActivity
{
    private CancellationTokenSource? updateCancel;
    private TextView updateState = null!;
    private EditText updateLan = null!;
    private CheckBox updateAuto = null!;
    private Button updateAction = null!, installApk = null!;
    private (ReleaseInfo Info, string Path)? readyApk;
    private string UpdateOptions => Path.Combine(FilesDir!.AbsolutePath,"updates.json");

    private void BuildUpdateControls(LinearLayout card)
    {
#if !VD_TEST_PROFILE
        UpdateSettings options = UpdateSettings.Read(UpdateOptions,"AndroidClient");
        updateState = ui.Text("",13,"#66758C");
        card.AddView(updateState);
        updateAction = ui.Button("检查并下载更新", () => {
            if (updateCancel != null) updateCancel.Cancel();
            else _ = CheckAndroidUpdateAsync(true);
        });
        card.AddView(updateAction);
        installApk = ui.Button("安装新版",InstallAndroidUpdate,true);
        installApk.Visibility = ViewStates.Gone;
        card.AddView(installApk);
        LinearLayout settings = ui.Column();
        settings.Visibility = ViewStates.Gone;
        card.AddView(ui.Button("更新设置",()=>settings.Visibility =
            settings.Visibility==ViewStates.Visible ? ViewStates.Gone : ViewStates.Visible));
        card.AddView(settings);
        updateAuto = new CheckBox(this){Text="自动下载更新",Checked=options.Automatic};
        settings.AddView(updateAuto);
        updateLan = ui.Field(settings,"局域网更新目录",options.Lan);
        settings.AddView(ui.Button("保存设置",()=> {
            try { SaveUpdateOptions(); updateState.Text="设置已保存"; }
            catch(Exception error) { updateState.Text=error.Message; }
        }));
#endif
    }

    private void SaveUpdateOptions() => new UpdateSettings(updateLan.Text??"",updateAuto.Checked).Save(UpdateOptions);

    private async Task CheckAndroidUpdateAsync(bool manual)
    {
        using CancellationTokenSource cancel = new();
        updateCancel=cancel;
        updateAction.Text="取消更新";
        updateState.Text="正在检查更新";
        try
        {
            if (manual) SaveUpdateOptions();
            long current=PackageManager!.GetPackageInfo(PackageName!, (PackageInfoFlags)0)!.LongVersionCode;
            string folder=Path.Combine(CacheDir!.AbsolutePath,"updates");
            string lan=updateLan.Text??"";
            SignedUpdates updates=new(folder,new Progress<string>(s=>{
                if (!IsDestroyed && updateCancel==cancel) updateState.Text=s;
            }));
            UpdatePlan? plan=await Task.Run(()=>updates.Check("android",lan,current,cancel.Token));
            if (plan==null) { updateState.Text="已是最新版本"; return; }
            ReleaseInfo info=plan.Release;
            updateState.Text="发现新版 "+info.Version;
            if (!manual && !updateAuto.Checked) return;
            string apk=await Task.Run(()=>updates.Fetch(plan,".apk",info.Bytes,info.Sha256,cancel.Token));
            cancel.Token.ThrowIfCancellationRequested();
            readyApk=(info,apk);
            installApk.Visibility=ViewStates.Visible;
            updateState.Text=$"新版 {info.Version} 已下载，可稍后安装";
            if (foreground && !AndroidUpdateBusy && !IsFinishing)
                new global::Android.App.AlertDialog.Builder(this).SetMessage(updateState.Text)!
                    .SetPositiveButton("立即安装",(_,_)=>InstallAndroidUpdate())!.SetNegativeButton("稍后",(_,_)=>{})!.Show();
        }
        catch(OperationCanceledException) { if (!IsDestroyed) updateState.Text="已取消，可继续下载"; }
        catch(Exception error) { if (!IsDestroyed) updateState.Text=error.Message; }
        finally { updateCancel=null; if (!IsDestroyed) updateAction.Text="检查并下载更新"; }
    }

    private bool AndroidUpdateBusy => session!=null || connecting || disconnecting || relayBusy || forwardPage?.Active==true;

    private async void InstallAndroidUpdate()
    {
        if (readyApk is not {} ready || updateCancel!=null) return;
        installApk.Enabled=false;
        try
        {
            if (AndroidUpdateBusy) throw new InvalidOperationException("请先结束当前连接");
            if (!PackageManager!.CanRequestPackageInstalls())
            {
                updateState.Text="请允许安装此来源的应用，返回后再点安装";
                StartActivity(new Intent(global::Android.Provider.Settings.ActionManageUnknownAppSources,
                    global::Android.Net.Uri.Parse("package:"+PackageName)));
                return;
            }
            if (!await Task.Run(()=>SignedUpdates.Matches(ready.Path,ready.Info.Bytes,ready.Info.Sha256)))
                throw new InvalidDataException("安装文件已失效，请重新下载");
            PackageInfo? package=PackageManager.GetPackageArchiveInfo(ready.Path,(PackageInfoFlags)0);
            if (package?.PackageName!=PackageName || package?.LongVersionCode!=ready.Info.Serial)
                throw new InvalidDataException("安装包不匹配");
            if (AndroidUpdateBusy || !foreground || IsDestroyed) return;
            Intent intent=new(Intent.ActionView);
            intent.SetDataAndType(global::Android.Net.Uri.Parse($"content://{UpdateProvider.Authority}/{ready.Info.Sha256}.apk"),UpdateProvider.Mime);
            intent.AddFlags(ActivityFlags.GrantReadUriPermission);
            StartActivity(intent);
        }
        catch(Exception error) { if (!IsDestroyed) updateState.Text=error.Message; }
        finally { if (!IsDestroyed) installApk.Enabled=true; }
    }
}
