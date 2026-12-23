using Android.App;
using Android.Content;
using Android.Widget;
using Android.Views;
using Android.Views.Accessibility;
using VirtualDesktopClient.Shared;
using DocumentUri=Android.Net.Uri;

namespace VirtualDesktopClient.Android;

public sealed partial class UnifiedActivity
{
    // 文件专用请求号不与方案导入导出共用。一次选择占用一个号，同一活动中不循环复用。
    private const int FirstPickerCode=0x2100,LastPickerCode=0x7eff;
    private const string PickerKey="vd.next.document";
    private int nextPickerCode=FirstPickerCode,pickerCode;
    private FileTransferClient? fileClient;
    private TaskCompletionSource<Intent?>? picker;
    private Button fileHome=null!,uploadFiles=null!,refreshFiles=null!;
    private TextView fileHint=null!,fileNotice=null!;
    private Spinner fileFilter=null!;
    private enum FileTab { All, Active, Received, Sent, Other }
    private LinearLayout outbox=null!,transferLog=null!;

    // 重建页面时保留序号即可。旧选择丢弃，不在状态包中保存目标地址、文档 URI 或权限。
    private void RestorePickerSequence(Bundle? state)
    {
        nextPickerCode=Math.Clamp(state?.GetInt(PickerKey,FirstPickerCode)??FirstPickerCode,FirstPickerCode,LastPickerCode+1);
    }
    protected override void OnSaveInstanceState(Bundle state)
    {
        state.PutInt(PickerKey,nextPickerCode);
        base.OnSaveInstanceState(state);
    }

    private void BuildFiles(LinearLayout panel)
    {
        // 仅定位当前会话的文件工具。浏览、选择文件与暂停音画仍由各自按钮单独确认。
        var heading=ui.Text("收发文件",17);
        fileHome=ui.Button("当前设备的文件",()=>{
            if(fileClient?.Enabled!=true||session?.Ready!=true)return;
            ShowWorkspace();tools.Visibility=ViewStates.Visible;ShowTool("device");
            heading.Post(()=>heading.RequestRectangleOnScreen(new global::Android.Graphics.Rect(0,0,heading.Width,ui.Dp(160)),false));
        });
        fileHome.Visibility=ViewStates.Gone;home.AddView(fileHome);
        panel.AddView(heading);
        panel.AddView(ui.Text("仅本次访问系统选择器中选中的文件，不申请全部存储权限。断开后须重新选择。",13));
        fileHint=ui.Text("");panel.AddView(fileHint);
        uploadFiles=ui.Button("选择文件发送",()=>_=SelectUploads());
        refreshFiles=ui.Button("刷新可下载文件",()=>_=ListDownloads());
        panel.AddView(uploadFiles);panel.AddView(refreshFiles);
        outbox=ui.Column();transferLog=ui.Column();
        panel.AddView(outbox);
        fileFilter=new Spinner(this){ContentDescription="按文件任务状态筛选"};
        string[] tabs=["全部任务","传输中","已接收","已发送","失败或取消"];
        fileFilter.Adapter=new ArrayAdapter<string>(this,global::Android.Resource.Layout.SimpleSpinnerDropDownItem,tabs);
        fileFilter.ItemSelected+=(_,_)=>{if(fileClient!=null)RenderFiles(fileClient);};
        panel.AddView(fileFilter);
        fileNotice=ui.Text("",13);fileNotice.AccessibilityLiveRegion=AccessibilityLiveRegion.Polite;
        panel.AddView(fileNotice);panel.AddView(transferLog);
        panel.AddView(ui.Button("清除已结束记录",()=>fileClient?.Clear()));
    }
    private void BindFiles(FileTransferClient? client)
    {
        if(client!=fileClient){
            pickerCode=0;picker?.TrySetCanceled();picker=null;
            if(fileClient!=null)fileClient.Changed=null;
            fileClient=client;
            outbox.RemoveAllViews();transferLog.RemoveAllViews();
            fileFilter.SetSelection(0);fileNotice.Text="";
        }
        fileHome.Visibility=client?.Enabled==true?ViewStates.Visible:ViewStates.Gone;
        uploadFiles.Enabled=client?.Write==true;refreshFiles.Enabled=client?.Read==true;
        fileHint.Text=client?.Enabled==true?$"每项最多 {client.Limit/1048576} MiB，最多 8 个任务。":
            "需要宿主为插件委派单独授权文件读取或发送。";
        fileFilter.Enabled=client?.Enabled==true;
        if(client!=null)client.Changed=()=>{
            if(!IsDestroyed)RunOnUiThread(()=>{if(!IsDestroyed&&fileClient==client)RenderFiles(client);});
        };
    }
    private static FileTab Classify(TransferPhase phase)=>phase switch{
        TransferPhase.Sent=>FileTab.Sent,
        TransferPhase.Received=>FileTab.Received,
        TransferPhase.Failed or TransferPhase.Cancelled=>FileTab.Other,
        _=>FileTab.Active
    };
    private void RenderFiles(FileTransferClient client)
    {
        if(client!=fileClient)return;
        var tab=(FileTab)Math.Max(0,fileFilter.SelectedItemPosition);
        var jobs=client.Jobs.Select(job=>(Job:job,Phase:job.Phase)).ToArray();
        int Count(FileTab type)=>jobs.Count(x=>Classify(x.Phase)==type);
        // 进度变化不反复播报汇总，失败和取消均不得增加成功数。切换筛选不改动原任务。
        string notice=jobs.Length==0?"暂无任务":
            $"传输中 {Count(FileTab.Active)} · 已接收 {Count(FileTab.Received)} · 已发送 {Count(FileTab.Sent)} · 失败或取消 {Count(FileTab.Other)}";
        if(fileNotice.Text!=notice)fileNotice.Text=notice;
        transferLog.RemoveAllViews();
        var shown=jobs.Where(x=>tab==FileTab.All||Classify(x.Phase)==tab).OrderBy(x=>x.Phase);
        foreach(var (job,_) in shown){
            transferLog.AddView(ui.Text(job.Summary,13));
            if(!job.CanChange)continue;
            var row=ui.Row();transferLog.AddView(row);
            row.AddView(ui.Button(job.Pausing?"继续":"暂停",async()=>{
                if(!job.Pausing)job.Pause();
                else if(await PrepareFiles(client))job.Resume();
                if(client==fileClient)RenderFiles(client);
            }),new LinearLayout.LayoutParams(0,-2,1));
            row.AddView(ui.Button("取消此项",job.Cancel),new LinearLayout.LayoutParams(0,-2,1));
        }
        if(transferLog.ChildCount==0&&jobs.Length>0)transferLog.AddView(ui.Text("此分类暂无任务",13));
    }
    private Task<bool> ConfirmFileAction(string text,string title="收发文件")
    {
        var answer=new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        using var dialog=new AlertDialog.Builder(this);
        dialog.SetTitle(title);dialog.SetMessage(text);
        dialog.SetNegativeButton("取消",(_,_)=>answer.TrySetResult(false));
        dialog.SetPositiveButton("继续",(_,_)=>answer.TrySetResult(true));
        var alert=dialog.Create()!;alert.CancelEvent+=(_,_)=>answer.TrySetResult(false);alert.Show();
        return answer.Task;
    }
    private async Task<bool> PrepareFiles(FileTransferClient client)
    {
        if(fileClient!=client||!foreground||picker!=null||session is not {} current)return false;
        if(displayClient?.Blocked==true){fileHint.Text="副屏状态未确认，请先刷新显示器";return false;}
        var target=displayClient?.Target;bool stop=pluginPlayback!=null||audio.Checked||pluginVideoBusy;
        var effects=new List<string>();
        if(stop)effects.Add("停止本次音画");
        if(target!=null)effects.Add("结束并回收本次临时副屏");
        if(client.Busy)effects.Add("加入等待队列");
        if(effects.Count!=0&&!await ConfirmFileAction("收发文件将"+string.Join("、",effects)+"。继续吗？"))return false;
        bool Same()=>current==session&&client==fileClient&&foreground&&!IsDestroyed;
        if(!Same()||displayClient?.Target!=target||displayClient?.Blocked==true)return false;
        if(stop&&!await StopForToolsAsync()){if(Same())fileHint.Text="未确认停止音画，文件任务没有启动";return false;}
        if(!Same()||pluginPlayback!=null||audio.Checked||pluginVideoBusy||displayClient?.Target!=target)return false;
        if(target!=null&&!await displayClient!.ExecuteAsync("end")){if(Same())fileHint.Text="未确认回收副屏，文件任务没有启动";return false;}
        return Same()&&displayClient?.Blocked!=true&&displayClient?.Active!=true;
    }
    private async Task<bool> PauseTransfersForVideoAsync()
    {
        if(displayClient?.Busy==true)return false;
        if(fileClient is not {Busy:true} client)return true;
        if(!await ConfirmFileAction("开始视频会暂停文件传输，继续吗？"))return false;
        if(client==fileClient&&await client.PauseAllAsync()&&client==fileClient)return true;
        fileHint.Text="未确认文件暂停，未开始视频";return false;
    }

    // 只接受本机系统选择器返回的 content URI，不从文件名拼接本机路径或申请持久读写权。
    private Task<Intent?> ChooseDocuments(string? name)
    {
        if(picker!=null||!foreground||IsDestroyed)throw new InvalidOperationException();
        var request=new Intent(name==null?Intent.ActionOpenDocument:Intent.ActionCreateDocument);
        request.SetType("*/*");request.AddCategory(Intent.CategoryOpenable);
        if(name==null)request.PutExtra(Intent.ExtraAllowMultiple,true);
        else{request.SetType("application/octet-stream");request.PutExtra(Intent.ExtraTitle,name);}
        Release();
        if(nextPickerCode>LastPickerCode)throw new IOException("请重新打开客户端再选择文件");
        int code=pickerCode=nextPickerCode++;
        var selected=picker=new TaskCompletionSource<Intent?>(TaskCreationOptions.RunContinuationsAsynchronously);
        try{
#if VD_TEST_PROFILE
            // 仅独立包的回环工作流提供模拟选择结果。未启动自测时走系统选择器。
            if(probeFileSelection!=null)probeFileSelection(request,code);
            else
#endif
            StartActivityForResult(request,code);
        }
        catch{pickerCode=0;picker=null;throw;}
        return selected.Task;
    }
    private bool FinishFileSelection(int code,Result result,Intent? data)
    {
        if(code is <FirstPickerCode or >LastPickerCode)return false;
        // 迟到、重复、已取消的回执不能清除另一个仍在等待的选择。
        if(code!=pickerCode||picker==null)return true;
        var selected=picker;pickerCode=0;picker=null;
        selected.TrySetResult(result==Result.Ok?data:null);
        return true;
    }
    private TransferItem Identify(DocumentUri uri)
    {
        if(uri.Scheme!="content")throw new UnauthorizedAccessException();
        using var cursor=ContentResolver!.Query(uri,new[]{"_display_name","_size"},null,null,null);
        if(cursor==null||!cursor.MoveToFirst()||cursor.IsNull(0)||cursor.IsNull(1))throw new InvalidDataException();
        return new TransferItem(cursor.GetString(0)!,cursor.GetLong(1));
    }
    private async Task SelectUploads()
    {
        if(fileClient is not {Write:true} client||!await PrepareFiles(client))return;
        try{
            var response=await ChooseDocuments(null);
            if(fileClient!=client)return;
            if(response==null){fileHint.Text="已取消授权，可重新选择";return;}
            var files=new List<DocumentUri>();
            if(response.ClipData is {} clips){
                if(clips.ItemCount>8){fileHint.Text="每次最多选择 8 项";return;}
                for(int index=0;index<clips.ItemCount;index++)if(clips.GetItemAt(index)?.Uri is {} item)files.Add(item);
            }else if(response.Data!=null)files.Add(response.Data);
            if(files.Count==0)throw new InvalidDataException();
            foreach(var uri in files){
                var item=await Task.Run(()=>Identify(uri));
                if(fileClient!=client)return;
                client.Upload(item,()=>ContentResolver!.OpenInputStream(uri)??throw new UnauthorizedAccessException());
            }
        }catch(Exception error){
            if(fileClient==client)fileHint.Text=error is IOException?error.Message:"无法读取，检查文件权限和长度后重新选择";
        }
    }
    private async Task ListDownloads()
    {
        if(fileClient is not {Read:true} client)return;
        refreshFiles.Enabled=false;outbox.RemoveAllViews();
        try{
            var items=await client.ListAsync();
            if(client!=fileClient)return;
            fileHint.Text=items.Length==0?"宿主没有待发送的文件":"完成校验后将打开系统选择器，请新建文档保存。";
            foreach(var item in items)outbox.AddView(ui.Button($"接收 {item.Name} · {item.Size:N0} B",async()=>{
                if(!await PrepareFiles(client))return;
                try{client.Download(item,CacheDir!.AbsolutePath,(path,token)=>SaveDocument(client,item.Name,path,token));}
                catch(Exception){fileHint.Text="无法接收，请检查可用空间与任务数量";}
            }));
        }catch(Exception){if(fileClient==client)fileHint.Text="未能读取宿主列表，请确认授权仍有效";}
        finally{if(fileClient==client)refreshFiles.Enabled=true;}
    }
    private async Task SaveDocument(FileTransferClient client,string name,string temp,CancellationToken token)
    {
        var selected=new TaskCompletionSource<Intent?>(TaskCreationOptions.RunContinuationsAsynchronously);
        RunOnUiThread(async()=>{
            if(fileClient!=client||token.IsCancellationRequested){selected.TrySetCanceled();return;}
            try{selected.TrySetResult(await ChooseDocuments(name));}
            catch(Exception error){selected.TrySetException(error);}
        });
        var response=await selected.Task.WaitAsync(token);
        if(response?.Data is not {Scheme:"content"} uri)throw new OperationCanceledException();
        token.ThrowIfCancellationRequested();
        using var output=ContentResolver!.OpenOutputStream(uri,"wt")??throw new UnauthorizedAccessException();
        using var input=File.OpenRead(temp);
        await input.CopyToAsync(output,65536,token);
        await output.FlushAsync(token);
    }
}
