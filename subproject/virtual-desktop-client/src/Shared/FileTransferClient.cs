using System.IO;
using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text;

namespace VirtualDesktopClient.Shared;

internal record TransferItem(string Name,long Size,long Stamp=0);
internal enum TransferPhase { Waiting, Sending, Receiving, Paused, Saving, Sent, Received, Cancelled, Failed }

/// <summary>只表示本次会话的一项文件。展示以经过确认的字节为准，取消和清记录不会删除源文件。</summary>
internal sealed class TransferJob
{
    internal readonly TransferItem Item;
    internal readonly bool Upload;
    internal readonly CancellationTokenSource Stop=new();
    private readonly object sync=new();
    private TaskCompletionSource? pause;
    private long offset;
    internal long Offset {get=>Interlocked.Read(ref offset);set=>Interlocked.Exchange(ref offset,value);}
    internal volatile TransferPhase Phase;
    internal string Error="",Hash="";
    internal Task Completion=Task.CompletedTask;
    internal TransferJob(TransferItem item,bool upload){Item=item;Upload=upload;}
    internal bool Done=>Phase>=TransferPhase.Sent;
    internal bool CanChange=>!Done&&Phase!=TransferPhase.Saving;
    internal bool Pausing { get{lock(sync)return pause!=null;} }
    internal Task? PauseSignal { get{lock(sync)return pause?.Task;} }
    internal void Pause(){lock(sync)if(CanChange)pause??=new(TaskCreationOptions.RunContinuationsAsynchronously);}
    internal void Resume(){lock(sync){pause?.TrySetResult();pause=null;}}
    internal void Cancel(){if(CanChange){Stop.Cancel();Resume();}}
    internal string Summary{
        get{
            string state=Phase switch{
                TransferPhase.Waiting=>"等待中",TransferPhase.Sending=>"发送中",TransferPhase.Receiving=>"接收中",
                TransferPhase.Paused=>"已暂停",TransferPhase.Saving=>"正在核对并保存",TransferPhase.Sent=>"已发送",
                TransferPhase.Received=>"已接收",TransferPhase.Cancelled=>"已取消",_=>"失败 · "+Error
            };
            return $"{Item.Name}  {state}  {Offset:N0} / {Item.Size:N0} B"+(Done&&Hash!=""?"\nSHA-256 "+Hash:"");
        }
    }
}

/// <summary>每个 WebSocket 独立的传输队列。每次请求只发一块，收到确认后才推进，不将大文件全部装入内存。</summary>
internal sealed class FileTransferClient
{
    private const int Chunk=65536;
    private readonly Func<object,Task> send;
    private readonly ConcurrentDictionary<string,TaskCompletionSource<JsonElement>> pending=new();
    private readonly SemaphoreSlim active=new(1,1);
    private readonly CancellationTokenSource lifetime=new();
    private readonly List<TransferJob> history=new();
    internal Action? Changed {get;set;}
    internal async Task<bool> PauseAllAsync()
    {
        foreach(var job in Jobs)job.Pause();
        for(int i=0;i<200&&Busy&&!lifetime.IsCancellationRequested;i++)await Task.Delay(50);
        return !Busy&&!lifetime.IsCancellationRequested;
    }
    internal readonly bool Read,Write;
    internal readonly long Limit;
    internal FileTransferClient(JsonElement capabilities,Func<object,Task> send)
    {
        this.send=send;
        if(capabilities.TryGetProperty("fileLimit",out var value)&&value.TryGetInt64(out long bytes)&&bytes>0){
            Limit=Math.Min(256L*1024*1024,bytes);
            Read=ClientUi.Capability(capabilities,"fileRead");Write=ClientUi.Capability(capabilities,"fileWrite");
        }
    }
    internal bool Enabled=>Read||Write;
    internal TransferJob[] Jobs {get{lock(history)return history.ToArray();}}
    internal bool Busy=>Jobs.Any(job=>!job.Done&&job.Phase!=TransferPhase.Paused);
    internal void Clear(){lock(history)history.RemoveAll(x=>x.Done);Changed?.Invoke();}
    internal void Stop(){lifetime.Cancel();foreach(var job in Jobs)job.Cancel();}
    internal bool Receive(JsonElement message)
    {
        if(!message.TryGetProperty("id",out var key)||key.ValueKind!=JsonValueKind.String||
            key.GetString() is not {} id||!id.StartsWith("file-",StringComparison.Ordinal))return false;
        if(message.GetProperty("type").GetString() is not ("file.result" or "file.error" or "operation.error"))return false;
        if(pending.TryRemove(id,out var result))result.TrySetResult(message.Clone());
        return true;
    }
    private sealed class Report:IOException { internal Report(string reason):base(reason){} }
    private static string Explain(string? code)=>code switch{
        "access_denied"=>"文件权限已失效，请重新授权","file_permission"=>"宿主文件权限不足",
        "file_name"=>"文件名过长或含不允许的字符","file_size"=>"文件超过大小限制",
        "file_exists"=>"宿主已有同名文件，请改名重试","file_space"=>"宿主剩余空间不足","file_quota"=>"宿主接收目录已达限额",
        "file_missing" or "file_changed"=>"文件已更改或任务失效，请刷新后重新选择","file_slots"=>"暂停的任务过多，请先处理现有任务",
        "transfer_busy"=>"请先暂停当前传输","media_busy"=>"请先停止视频或副屏操作","file_hash"=>"内容摘要校验失败",
        _=>"文件传输未成功，请检查目录与存储权限"
    };
    private async Task<JsonElement> Request(string type,TransferItem? item=null,string? transfer=null,long? fileOffset=null,string? data=null,string? fileHash=null)
    {
        string id="file-"+Guid.NewGuid().ToString("N");
        var source=new TaskCompletionSource<JsonElement>(TaskCreationOptions.RunContinuationsAsynchronously);
        pending[id]=source;
        using var timeout=CancellationTokenSource.CreateLinkedTokenSource(lifetime.Token);
        timeout.CancelAfter(TimeSpan.FromSeconds(20));
        try{
            timeout.Token.ThrowIfCancellationRequested();
            await send(new{type,id,transfer,fileOffset,fileName=item?.Name,fileSize=item?.Size,fileStamp=item?.Stamp,data,fileHash})
                .WaitAsync(timeout.Token).ConfigureAwait(false);
            var result=await source.Task.WaitAsync(timeout.Token).ConfigureAwait(false);
            if(result.GetProperty("type").GetString()!="file.result")
                throw new Report(Explain(result.TryGetProperty("error",out var error)?error.GetString():null));
            return result;
        }catch(OperationCanceledException)when(!lifetime.IsCancellationRequested){throw new Report("等待文件确认超时，请断开后核对目标并重试");}
        finally{pending.TryRemove(id,out _);}
    }
    private void Validate(TransferItem item)
    {
        string name=item.Name;
        if(string.IsNullOrWhiteSpace(name)||name.Length>128||name.Trim()!=name||name.StartsWith('.')||name.EndsWith('.')||
            name.Any(c=>char.IsControl(c)||"<>:\"/\\|?*".Contains(c)||char.GetUnicodeCategory(c)==System.Globalization.UnicodeCategory.Format)||
            Encoding.UTF8.GetByteCount(name)>220||!name.IsNormalized())throw new Report(Explain("file_name"));
        if(item.Size<0||item.Size>Limit)throw new Report(Explain("file_size"));
    }
    internal async Task<TransferItem[]> ListAsync()
    {
        if(!Read)throw new Report(Explain("access_denied"));
        var reply=await Request("file.list").ConfigureAwait(false);
        var items=reply.GetProperty("fileEntries");
        if(items.GetArrayLength()>128)throw new InvalidDataException();
        return items.EnumerateArray().Select(element=>{
            var item=new TransferItem(element.GetProperty("name").GetString()!,element.GetProperty("size").GetInt64(),element.GetProperty("stamp").GetInt64());
            Validate(item);return item;
        }).ToArray();
    }
    internal TransferJob Upload(TransferItem item,Func<Stream> source)=>Add(item,source,null,null);
    internal TransferJob Download(TransferItem item,string tempFolder,Func<string,CancellationToken,Task> commit)=>Add(item,null,tempFolder,commit);
    private TransferJob Add(TransferItem item,Func<Stream>? source,string? tempFolder,Func<string,CancellationToken,Task>? commit)
    {
        if(lifetime.IsCancellationRequested||!(source==null?Read:Write))throw new Report(Explain("access_denied"));
        Validate(item);
        var job=new TransferJob(item,source!=null);
        lock(history){
            if(history.Count(x=>!x.Done)>=8)throw new Report("最多保留 8 项未完成任务");
            if(history.Count>=100)throw new Report("请先清除已结束的任务记录");
            history.Add(job);
        }
        job.Completion=Task.Run(()=>Run(job,source,tempFolder,commit));
        Changed?.Invoke();
        return job;
    }
    private static JsonElement Entry(JsonElement reply,string? transfer,long offset,TransferItem item)
    {
        var entry=reply.GetProperty("file");
        if(entry.GetProperty("offset").GetInt64()!=offset||entry.GetProperty("size").GetInt64()!=item.Size||
            entry.GetProperty("name").GetString()!=item.Name||entry.GetProperty("transfer").GetString() is not {} key||
            !Guid.TryParseExact(key,"N",out _)||transfer!=null&&transfer!=key)throw new InvalidDataException();
        return entry;
    }

    private async Task Run(TransferJob job,Func<Stream>? source,string? tempFolder,Func<string,CancellationToken,Task>? commit)
    {
        using var linked=CancellationTokenSource.CreateLinkedTokenSource(lifetime.Token,job.Stop.Token);
        CancellationToken token=linked.Token;
        string? id=null,temp=null;
        bool acquired=false;
        Stream? stream=null;
        long last=0;
        async Task WaitTurn()
        {
            while(true){
                if(job.PauseSignal is {} waiting){
                    if(id!=null)Entry(await Request("file.pause",transfer:id,fileOffset:job.Offset),id,job.Offset,job.Item);
                    if(acquired){active.Release();acquired=false;}
                    job.Phase=TransferPhase.Paused;Changed?.Invoke();
                    await waiting.WaitAsync(token);
                }
                if(acquired)return;
                job.Phase=TransferPhase.Waiting;Changed?.Invoke();
                await active.WaitAsync(token);acquired=true;
                if(job.PauseSignal!=null){active.Release();acquired=false;continue;}
                if(id!=null)Entry(await Request("file.resume",transfer:id,fileOffset:job.Offset),id,job.Offset,job.Item);
                job.Phase=job.Upload?TransferPhase.Sending:TransferPhase.Receiving;Changed?.Invoke();
                return;
            }
        }
        try{
            await WaitTurn();
            token.ThrowIfCancellationRequested();
            if(source!=null)stream=source();
            else{
                string path=Path.Combine(tempFolder!,".vd-"+Guid.NewGuid().ToString("N")+".part");
                stream=new FileStream(path,FileMode.CreateNew,FileAccess.Write,FileShare.None,Chunk,true);
                temp=path;
            }
            if(job.Upload&&stream.CanSeek&&stream.Length!=job.Item.Size)throw new Report("本机文件已改变，请重新选择");
            var response=await Request(job.Upload?"file.put":"file.get",job.Item);
            id=Entry(response,null,0,job.Item).GetProperty("transfer").GetString()!;
            using var hash=IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            byte[] buffer=new byte[Chunk];
            while(job.Offset<job.Item.Size){
                token.ThrowIfCancellationRequested();
                await WaitTurn();
                int count=(int)Math.Min(Chunk,job.Item.Size-job.Offset);
                if(job.Upload){
                    int n=await stream.ReadAsync(buffer.AsMemory(0,count),token);
                    if(n<=0)throw new Report("本机文件长度已改变");
                    response=await Request("file.write",transfer:id,fileOffset:job.Offset,data:Convert.ToBase64String(buffer,0,n));
                    Entry(response,id,job.Offset+n,job.Item);
                    hash.AppendData(buffer,0,n);job.Offset+=n;
                }else{
                    response=await Request("file.read",transfer:id,fileOffset:job.Offset);
                    string value=response.GetProperty("data").GetString()!;
                    if(value.Length>4*((Chunk+2)/3)||!Convert.TryFromBase64String(value,buffer,out int n)||n<=0||n>count)
                        throw new InvalidDataException();
                    Entry(response,id,job.Offset+n,job.Item);
                    await stream.WriteAsync(buffer.AsMemory(0,n),token);
                    hash.AppendData(buffer,0,n);job.Offset+=n;
                }
                if(Environment.TickCount64-last>=250){Changed?.Invoke();last=Environment.TickCount64;}
            }
            if(job.Upload&&await stream.ReadAsync(buffer.AsMemory(0,1),token)!=0)throw new Report("本机文件长度已改变");
            if(!job.Upload)await stream.FlushAsync(token);
            await stream.DisposeAsync();stream=null;
            await WaitTurn();token.ThrowIfCancellationRequested();
            job.Phase=TransferPhase.Saving;Changed?.Invoke();
            string digest=Convert.ToHexString(hash.GetHashAndReset()).ToLowerInvariant();
            response=await Request("file.finish",transfer:id,fileOffset:job.Offset,fileHash:digest);
            if(Entry(response,id,job.Offset,job.Item).GetProperty("sha256").GetString()!=digest)throw new Report(Explain("file_hash"));
            id=null;
            if(commit!=null){token.ThrowIfCancellationRequested();await commit(temp!,token);}
            job.Hash=digest;
            job.Phase=job.Upload?TransferPhase.Sent:TransferPhase.Received;
        }catch(Exception ex){
            job.Error=ex switch{
                Report=>ex.Message,UnauthorizedAccessException=>"存储权限不足，请重新选择",
                OperationCanceledException when lifetime.IsCancellationRequested=>"连接中断，请核对目标后重新选择",
                OperationCanceledException=>"已取消",IOException=>"读写失败，请检查同名文件、权限与可用空间",
                _=>"无法继续，请重新选择文件"
            };
            job.Phase=ex is OperationCanceledException&&!lifetime.IsCancellationRequested?TransferPhase.Cancelled:TransferPhase.Failed;
        }finally{
            if(id!=null&&!lifetime.IsCancellationRequested)try{await Request("file.cancel",transfer:id);}catch(Exception){}
            try{stream?.Dispose();}catch(Exception){}
            if(temp!=null)try{File.Delete(temp);}catch(Exception){}
            if(acquired)active.Release();
            Changed?.Invoke();
        }
    }
}
