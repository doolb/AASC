using System.Diagnostics;
using System.Text.Json;

namespace Aasc.Streamer.BrowserMedia;

// 机主在本机查看、停止某一轮共享。只记录随机会话 ID 和公开别名，无目标地址、序列号、输入或凭据。
internal sealed class NativeShare : IDisposable
{
    private sealed record Record(int Pid,long Started,string Session,string Alias,string Protocol,string Controller,DateTime Utc);
    private readonly string marker;
    private readonly CancellationTokenSource stop;
    private static string DirectoryName(string file)=>file+".sessions";
    internal CancellationToken Token=>stop.Token;
    internal NativeShare(string file,NativeEndpoint target,string controller,CancellationToken cancellation)
    {
        string folder=DirectoryName(file);
        NativeAdmin.PrivateFolder(folder);
        string id=Guid.NewGuid().ToString("N");
        marker=Path.Combine(folder,id+".json");
        using var process=Process.GetCurrentProcess();
        var state=new Record(process.Id,process.StartTime.ToUniversalTime().Ticks,id,target.Name,
            target.Protocol,controller[..12],DateTime.UtcNow);
        NativeAdmin.Create(marker,JsonSerializer.SerializeToUtf8Bytes(state));
        stop=CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        _=Monitor(stop.Token);
    }
    private async Task Monitor(CancellationToken token)
    {
        try
        {
            while(!token.IsCancellationRequested)
            {
                await Task.Delay(300,token);
                if(!File.Exists(marker)){stop.Cancel();return;}
            }
        }
        catch(OperationCanceledException){}
        catch(ObjectDisposedException){}
    }
    private static bool Valid(string path,out Record? state)
    {
        state=null;
        try
        {
            if(new FileInfo(path) is not {Exists:true,Length:>0 and <4096,LinkTarget:null})return false;
            state=JsonSerializer.Deserialize<Record>(File.ReadAllBytes(path));
            if(state==null || state.Session!=Path.GetFileNameWithoutExtension(path))return false;
            using var owner=Process.GetProcessById(state.Pid);
            return !owner.HasExited && Math.Abs(owner.StartTime.ToUniversalTime().Ticks-state.Started)<TimeSpan.TicksPerSecond;
        }
        catch(Exception){return false;}
    }
    internal static void List(string file)
    {
        string folder=DirectoryName(file);
        if(!Directory.Exists(folder))return;
        NativeAdmin.PrivateFolder(folder);
        foreach(string path in Directory.EnumerateFiles(folder,"*.json").Take(1024))
        {
            if(!Guid.TryParseExact(Path.GetFileNameWithoutExtension(path),"N",out _))continue;
            if(Valid(path,out var s))
                Console.WriteLine($"共享 {s!.Session}  {s.Protocol}  {s.Alias}  控制端 {s.Controller}…  {s.Utc:O}");
        }
    }
    internal static void End(string file,string id)
    {
        if(!Guid.TryParseExact(id,"N",out var key))throw new ArgumentException("会话编号无效");
        var folder=DirectoryName(file);
        NativeAdmin.PrivateFolder(folder);
        var path=Path.Combine(folder,key.ToString("N")+".json");
        if(!Valid(path,out _))throw new ArgumentException("会话未运行");
        File.Delete(path);
    }
    public void Dispose()
    {
        stop.Cancel();
        try{File.Delete(marker);}catch(IOException){}catch(UnauthorizedAccessException){}
        stop.Dispose();
    }
}
