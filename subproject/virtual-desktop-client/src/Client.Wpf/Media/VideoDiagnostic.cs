using System.Text.Json;

namespace VirtualDesktopClient.Media;

// 快照只包含固定类型的计数和路径分类，避免把账号、认证消息或原始异常写入文件。
internal readonly record struct VideoDiagnostic(long? TunnelBytes,bool Turn,long? Rtt,int Width,int Height,
    long Frames,long Slices,long Idr,long Decoded,long Presented)
{
    // 回退原因可能包含厂商异常和路径。只允许固定类型，不能把远端自由文本带入日志。
    internal static string EncoderSummary(JsonElement state)
    {
        string? last=state.TryGetProperty("lastEncoder",out var kind)&&kind.ValueKind==JsonValueKind.String
            ?kind.GetString():null;
        string encoder=last is "native" or "compute"?last:"unknown";
        bool fallback=state.TryGetProperty("fallbackReason",out var reason)&&reason.ValueKind==JsonValueKind.String
            &&!string.IsNullOrWhiteSpace(reason.GetString());
        return $"lastEncoder={encoder} fallback={fallback}";
    }

    internal string Summary =>
        (TunnelBytes.HasValue?$"{(Turn?"TURN":"UDP")} 视频 {TunnelBytes} B · RTT {Rtt?.ToString()??"--"} ms · ":"")+
        $"格式 {Width}×{Height} · 整帧 {Frames} · 切片 {Slices} · IDR {Idr} · 解码输出 {Decoded} · 呈现 {Presented}";

    // 整帧可能只是预测帧，只有实际呈现过画面才能结束启动补帧。
    internal static bool Retry(bool started,long presented,int tick)=>started&&presented==0&&tick>0&&tick%(tick<=40?2:10)==0;
}

internal enum VideoEvent { Waiting, Presented, NoData, NoOutput, Failed, Disconnected }

internal static class VideoDiagnosticLog
{
    private static readonly SemaphoreSlim gate=new(1,1);
    internal static readonly string FilePath=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "AASC","VDClient","logs","video.log");

    // 只接受固定阶段和类型摘要；不写入异常正文、地址、令牌或视频内容。
    internal static void Note(string stage)
    {
        if(string.IsNullOrWhiteSpace(stage))return;
        _=WriteNoteAsync(stage.Length>240?stage[..240]:stage);
    }

    private static async Task WriteNoteAsync(string stage)
    {
        await gate.WaitAsync().ConfigureAwait(false);
        try
        {
            await Task.Run(()=>{
                Directory.CreateDirectory(Path.GetDirectoryName(FilePath)!);
                if(new FileInfo(FilePath) is {Exists:true,Length:>=1048576})File.Move(FilePath,FilePath+".1",true);
                File.AppendAllText(FilePath,$"{DateTimeOffset.Now:O} 阶段 {stage}{Environment.NewLine}");
            }).ConfigureAwait(false);
        }
        catch(Exception){ }
        finally{gate.Release();}
    }

    // 每秒最多一次启动采样，串行轮换，文件被占用或磁盘不可写时不影响会话清理。
    internal static async Task<bool> WriteAsync(VideoEvent kind,VideoDiagnostic snapshot,string? path=null,string target="")
    {
        path??=FilePath;
        var line=$"{DateTimeOffset.Now:O} {kind} {target}{snapshot.Summary}{Environment.NewLine}";
        await gate.WaitAsync().ConfigureAwait(false);
        try
        {
            await Task.Run(()=>{
                Directory.CreateDirectory(Path.GetDirectoryName(path)!);
                if(new FileInfo(path) is {Exists:true,Length:>=1048576})File.Move(path,path+".1",true);
                File.AppendAllText(path,line);
            }).ConfigureAwait(false);
            return true;
        }
        catch(Exception){return false;}
        finally{gate.Release();}
    }
}
