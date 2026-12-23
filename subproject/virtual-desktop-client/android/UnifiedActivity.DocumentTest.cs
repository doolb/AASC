#if VD_TEST_PROFILE
using Android.App;
using Android.Content;
using Android.Views;
using Android.Widget;
using VirtualDesktopClient.Shared;
using DocUri=Android.Net.Uri;
using Path=System.IO.Path;

namespace VirtualDesktopClient.Android;

// 通过系统 ContentResolver 和插件真实分块传输，只有选择器回执由测试产生。
// 不拉起系统文件列表，不接触剪贴板、用户目录或其他应用。所有数据限本轮私有临时目录。
public sealed partial class UnifiedActivity
{
    private Action<Intent,int>? probeFileSelection;
    private async Task ProbeDocumentsAsync(FileTransferClient files,byte[] payload,int localPort,string challenge)
    {
        CheckIdle();
        RequireTest(PackageName=="com.aasc.virtualdesktopclient.validation"&&fileClient==files&&files.Jobs.Length==0);
        long start=Environment.TickCount64;
        string id=Guid.NewGuid().ToString("N");
        string root=Path.Combine(CacheDir!.AbsolutePath,"vd-transfer-"+id);
        string Local(string name)=>Path.Combine(root,name);
        DocUri Link(string name)=>DocUri.Parse($"content://{TransferDocumentProvider.Authority}/{id}/{name}")!;
        void Check(bool ok,[System.Runtime.CompilerServices.CallerLineNumber] int line=0){
            if(ok)return;
            Record("workflow document "+line);
            throw new InvalidDataException("真机文件联验未通过");
        }
        void Press(Button button){
            CheckIdle();
            Check(fileClient==files&&button.Enabled&&button.IsShown&&button.PerformClick());
        }
        void ActionFor(string name,string label){
            int index=Enumerable.Range(0,transferLog.ChildCount)
                .Single(i=>transferLog.GetChildAt(i) is TextView t&&t.Text!.StartsWith(name+"  ",StringComparison.Ordinal));
            CardPress((ViewGroup)transferLog.GetChildAt(index+1)!,label);
        }
        async Task Tab(FileTab tab,int count){
            fileFilter.SetSelection((int)tab);
            await WaitForTest(()=>fileFilter.SelectedItemPosition==(int)tab&&
                CardViews<TextView>(transferLog).Count(t=>t is not Button&&t.Text!.Contains(" / "))==count);
            var names=files.Jobs.Where(j=>tab==FileTab.All||Classify(j.Phase)==tab).Select(j=>j.Summary).Order().ToArray();
            var rows=CardViews<TextView>(transferLog).Where(t=>t is not Button&&t.Text!.Contains(" / ")).Select(t=>t.Text).Order();
            Check(names.SequenceEqual(rows));
        }
        // 只生成本轮请求所需的返回对象。ClipData 在这里仅是 Intent 内的多选附件。
        void Select(params string[] names){
            probeFileSelection=(request,code)=>{
                Check(request.Action==Intent.ActionOpenDocument&&request.GetBooleanExtra(Intent.ExtraAllowMultiple,false));
                if(names.Length==0){FinishFileSelection(code,Result.Canceled,null);return;}
                var result=new Intent();
                if(names.Length==1)result.SetData(Link(names[0]));
                else{
                    var items=ClipData.NewRawUri("本轮联验",Link(names[0]))!;
                    foreach(var name in names.Skip(1))items.AddItem(new ClipData.Item(Link(name)));
                    result.ClipData=items;
                }
                Check(FinishFileSelection(code,Result.Ok,result));
            };
            Press(uploadFiles);
        }
        async Task Receive(string name,bool cancel=false){
            probeFileSelection=(request,code)=>{
                Check(request.Action==Intent.ActionCreateDocument&&request.GetStringExtra(Intent.ExtraTitle)==name);
                var response=new Intent();response.SetData(Link(name));
                Check(FinishFileSelection(code,cancel?Result.Canceled:Result.Ok,response));
            };
            int before=files.Jobs.Length;
            var button=CardViews<Button>(outbox).Single(b=>b.Text!.StartsWith("接收 "+name+" ·",StringComparison.Ordinal));
            Press(button);
            await WaitForTest(()=>files.Jobs.Length==before+1&&files.Jobs.Last().Completion.IsCompleted,24000);
            var completed=files.Jobs.Last();
            Check(completed.Phase==(cancel?TransferPhase.Cancelled:TransferPhase.Received));
            Check(completed.Offset==completed.Item.Size);
            if(!cancel)Check(new FileInfo(Local(name)).Length==completed.Item.Size&&completed.Hash.Length==64);
        }

        var created=new List<string>();
        Directory.CreateDirectory(root);
        try{
            foreach(string name in TransferDocumentProvider.Names){
                string file=Local(name);
                using var output=File.Open(file,FileMode.CreateNew,FileAccess.Write);
                created.Add(file);
                if(name is "cancel.bin" or "recovery.bin")output.Write(payload);
                else output.SetLength(payload.Length+31);
            }
            Record("workflow picking");
            int old=0,active=0;
            probeFileSelection=(_,code)=>old=code;
            var previous=ChooseDocuments(null);
            BindFiles(null);Check(previous.IsCanceled&&fileNotice.Text==""&&!fileHome.IsShown);
            BindFiles(files);
            probeFileSelection=(_,code)=>active=code;
            var next=ChooseDocuments(null);
            var late=new Intent();late.SetData(Link("cancel.bin"));
            Check(old!=active&&FinishFileSelection(old,Result.Ok,late)&&!next.IsCompleted);
            Check(FinishFileSelection(active,Result.Canceled,null)&&await next==null);
            Check(FinishFileSelection(active,Result.Ok,late)&&picker==null);
            Select();await WaitForTest(()=>fileHint.Text!.StartsWith("已取消授权",StringComparison.Ordinal));
            Check(files.Jobs.Length==0);
            Record("workflow selection");
            Press(refreshFiles);
            await WaitForTest(()=>outbox.ChildCount==4&&refreshFiles.Enabled);
            await Receive("loopback.bin",true);
            Check(new FileInfo(Local("loopback.bin")).Length==payload.Length+31);
            string[] downloaded=["loopback.bin","photo.png","clip.mp4","empty.txt"];
            foreach(string name in downloaded)await Receive(name);
            Check(File.ReadAllBytes(Local("loopback.bin")).SequenceEqual(payload));
            var originals=downloaded.Select(name=>File.ReadAllBytes(Local(name))).ToArray();
            Check(originals[1].Length>8&&originals[2].Length>12&&originals[3].Length==0);
            await Tab(FileTab.Received,4);await Tab(FileTab.Other,1);await Tab(FileTab.All,5);
            Record("workflow received");
            CardPress(panels["device"],"清除已结束记录");
            Check(files.Jobs.Length==0);
            Select("loopback.bin","cancel.bin","photo.png","clip.mp4","empty.txt");
            await WaitForTest(()=>files.Jobs.Length==5&&files.Jobs.Any(j=>j.Item.Name=="loopback.bin"&&j.Offset>0));
            var keep=files.Jobs.Single(j=>j.Item.Name=="loopback.bin");
            var cancelJob=files.Jobs.Single(j=>j.Item.Name=="cancel.bin");
            ActionFor("loopback.bin","暂停");
            await WaitForTest(()=>keep.Phase==TransferPhase.Paused&&cancelJob.Offset>0);
            ActionFor("cancel.bin","暂停");
            await WaitForTest(()=>cancelJob.Phase==TransferPhase.Paused&&files.Jobs.Count(j=>j.Phase==TransferPhase.Sent)==3);
            await Tab(FileTab.Active,2);
            Check(keep.Offset>0&&keep.Offset<keep.Item.Size&&cancelJob.Offset>0&&cancelJob.Offset<cancelJob.Item.Size);
            long held=keep.Offset;
            ActionFor("cancel.bin","取消此项");
            await WaitForTest(()=>cancelJob.Completion.IsCompleted&&cancelJob.Phase==TransferPhase.Cancelled);
            await Tab(FileTab.Sent,3);await Tab(FileTab.Other,1);
            await WaitForTest(()=>fileNotice.Text!.Contains("已发送 3")&&fileNotice.Text.Contains("失败或取消 1"));
            CardPress(panels["device"],"清除已结束记录");
            Check(files.Jobs.Single()==keep&&keep.Offset==held);
            await Tab(FileTab.Active,1);
            ActionFor("loopback.bin","继续");
            await WaitForTest(()=>keep.Completion.IsCompleted,24000);
            Check(keep.Phase==TransferPhase.Sent&&keep.Offset==payload.Length&&keep.Hash.Length==64);
            await Tab(FileTab.Sent,1);Record("workflow multi");

            // 重名请求由插件拒绝。撤权文档有可读元数据，但打开内容时已失效。
            Select("photo.png");await WaitForTest(()=>files.Jobs.Length==2&&files.Jobs.Last().Completion.IsCompleted);
            Check(files.Jobs.Last().Phase==TransferPhase.Failed&&files.Jobs.Last().Error.Contains("同名"));
            Select("revoked.bin");await WaitForTest(()=>files.Jobs.Length==3&&files.Jobs.Last().Completion.IsCompleted);
            Check(files.Jobs.Last().Phase==TransferPhase.Failed&&files.Jobs.Last().Offset==0);
            await Tab(FileTab.Other,2);await Tab(FileTab.Sent,1);
            CardPress(panels["device"],"清除已结束记录");
            Check(files.Jobs.Length==0&&transferLog.ChildCount==0);
            for(int i=0;i<downloaded.Length;i++)Check(File.ReadAllBytes(Local(downloaded[i])).SequenceEqual(originals[i]));
            Check(File.ReadAllBytes(Local("cancel.bin")).SequenceEqual(payload));
            Record($"workflow verified {Environment.TickCount64-start} {originals.Sum(x=>x.Length)}");
            // 权限撤回后，显示名过长应在建立任务前被拒绝，不能在失败时误用上一个文件名。
            Select("long.bin");await WaitForTest(()=>fileHint.Text!.Contains("文件名过长"));
            Check(files.Jobs.Length==0);
            Record("workflow limits");
            async Task<TransferJob> BeginRecovery(){
                Check(files.Jobs.Length==0);
                Select("recovery.bin");
                await WaitForTest(()=>files.Jobs.Length==1&&files.Jobs[0].Offset>0);
                return files.Jobs[0];
            }
            async Task Failed(TransferJob job,string reason){
                await WaitForTest(()=>job.Completion.IsCompleted);
                Check(job.Phase==TransferPhase.Failed&&job.Error.Contains(reason)&&job.Hash=="");
                await Tab(FileTab.Other,1);
                Check(File.ReadAllBytes(Local("recovery.bin")).SequenceEqual(payload));
                CardPress(panels["device"],"清除已结束记录");
            }
            var full=await BeginRecovery();await Failed(full,"空间不足");
            Check(full.Offset==65536);
            Record("workflow space");
            await Tab(FileTab.All,0);
            var lost=await BeginRecovery();
            ActionFor("recovery.bin","暂停");
            await WaitForTest(()=>lost.Phase==TransferPhase.Paused);
            long beforeResume=lost.Offset;
            ActionFor("recovery.bin","继续");
            await Failed(lost,"任务失效");Check(lost.Offset==beforeResume);
            Record("workflow expired");

            // 只断开本轮模拟服务的这一条连接。旧文件会话即使仍有对象引用，也不能再发送。
            var interruptedJob=await BeginRecovery();
            await WaitForTest(()=>session==null&&!disconnecting&&interruptedJob.Completion.IsCompleted,16000);
            Check(interruptedJob.Phase==TransferPhase.Failed&&interruptedJob.Offset==65536&&interruptedJob.Hash=="");
            Check(fileClient==null&&!fileHome.IsShown&&transferLog.ChildCount==0&&outbox.ChildCount==0&&fileNotice.Text=="");
            bool denied=false;
            try{files.Upload(interruptedJob.Item,()=>new MemoryStream(payload,false));}
            catch(IOException){denied=true;}
            Check(denied&&File.ReadAllBytes(Local("recovery.bin")).SequenceEqual(payload));
            Record("workflow offline");

            CheckIdle();
            Check(address.Text=="127.0.0.1"&&port.Text==localPort.ToString()&&connect.Enabled);
            token.Text=challenge;connect.PerformClick();
            await WaitForTest(()=>!connecting&&fileClient is {Write:true,Read:true}&&session?.Ready==true,14000);
            Check(fileClient!=files&&fileClient!.Jobs.Length==0&&fileFilter.SelectedItemPosition==0);
            files=fileClient!;
            if(!tools.IsShown)CardPress(workspace,"控制中心");
            CardPress(tools,"返回设备");CardPress(home,"当前设备的文件");
            await WaitForTest(()=>workspace.IsShown&&panels["device"].IsShown&&uploadFiles.IsShown);
            var recovered=await BeginRecovery();
            await WaitForTest(()=>recovered.Completion.IsCompleted,24000);
            Check(recovered.Phase==TransferPhase.Sent&&recovered.Offset==payload.Length&&recovered.Hash.Length==64);
            Check(File.ReadAllBytes(Local("recovery.bin")).SequenceEqual(payload));
            CardPress(panels["device"],"清除已结束记录");
            Record($"workflow retried {Environment.TickCount64-start}");
        }
        finally{
            probeFileSelection=null;
            if(files.Jobs.Any(job=>!job.Completion.IsCompleted)){
                files.Stop();
                await Task.WhenAll(files.Jobs.Select(job=>job.Completion)).WaitAsync(TimeSpan.FromSeconds(8));
            }
            foreach(string file in created)File.Delete(file);
            Directory.Delete(root);
        }
    }
}
#endif
