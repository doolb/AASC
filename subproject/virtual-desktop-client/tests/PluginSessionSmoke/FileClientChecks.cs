using System.Security.Cryptography;
using System.Text.Json;
using VirtualDesktopClient.Shared;

internal static class FileClientChecks
{
    internal static async Task Run()
    {
        // 从父进程的匿名管道取一次性回环参数，不接收外部 IP、工作区路径或真实文件。
        if(!Console.IsInputRedirected)throw new InvalidOperationException();
        using var doc=JsonDocument.Parse((await Console.In.ReadLineAsync())!);
        int port=doc.RootElement.GetProperty("port").GetInt32();
        string token=doc.RootElement.GetProperty("ticket").GetString()!;
        static void Check(bool ok,string title){if(!ok)throw new Exception(title);}
        static async Task Until(Func<bool> test){
            for(int i=0;i<300&&!test();i++)await Task.Delay(50);
            Check(test(),"文件任务状态未推进");
        }
        await using var session=new PluginSessionClient();
        await session.ConnectAsync("127.0.0.1",port,token,false);
        var client=session.Files!;
        Check(client.Enabled&&client.Read&&client.Write,"文件能力丢失");
        var list=await client.ListAsync();
        var item=list.Single(x=>x.Name=="sample.bin");
        byte[] sample=new byte[item.Size];
        RandomNumberGenerator.Fill(sample);
        var entry=new TransferItem("native.bin",sample.Length);
        var job=client.Upload(entry,()=>new MemoryStream(sample,false));
        job.Pause();
        await Until(()=>job.Phase==TransferPhase.Paused);
        var zero=client.Upload(new TransferItem("zero.bin",0),()=>new MemoryStream());
        await zero.Completion.WaitAsync(TimeSpan.FromSeconds(5));
        Check(zero.Phase==TransferPhase.Sent,"空文件或暂停任务阻塞了发送");
        job.Resume();
        await job.Completion.WaitAsync(TimeSpan.FromSeconds(40));
        Check(job.Phase==TransferPhase.Sent&&job.Offset==sample.Length&&job.Hash==Convert.ToHexStringLower(SHA256.HashData(sample)),"发送摘要错误 "+job.Error);
        var duplicate=client.Upload(entry,()=>new MemoryStream(sample));
        await duplicate.Completion;
        Check(duplicate.Phase==TransferPhase.Failed&&duplicate.Offset==0,"重名上传未拒绝");
        var folder=Directory.CreateTempSubdirectory("vd-native-transfer-");
        try{
            string actual="";
            var download=client.Download(item,folder.FullName,(path,cancel)=>{
                actual=Convert.ToHexStringLower(SHA256.HashData(File.ReadAllBytes(path)));return Task.CompletedTask;
            });
            await download.Completion.WaitAsync(TimeSpan.FromSeconds(40));
            Check(download.Phase==TransferPhase.Received&&download.Hash==actual&&actual==doc.RootElement.GetProperty("hash").GetString(),"接收内容错误 "+download.Error);
            Check(!folder.EnumerateFiles().Any(),"暂存文件没有清理");
            var failed=client.Download(item,folder.FullName,(_,_)=>throw new UnauthorizedAccessException());
            await failed.Completion;
            Check(failed.Phase==TransferPhase.Failed&&!folder.EnumerateFiles().Any(),"本机保存授权失败误报成功");
            var cancelled=client.Upload(entry with{Name="cancelled.bin"},()=>new MemoryStream(sample));
            cancelled.Pause();await Until(()=>cancelled.Phase==TransferPhase.Paused);
            cancelled.Cancel();await cancelled.Completion;
            Check(cancelled.Phase==TransferPhase.Cancelled,"取消后状态不对");
            client.Clear();Check(client.Jobs.Length==0,"未清理已结束任务");
        }finally{folder.Delete();}
        Console.WriteLine("VD_NATIVE_FILES "+job.Hash);
    }
}
