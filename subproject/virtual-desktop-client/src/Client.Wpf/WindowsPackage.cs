using System.IO.Compression;
using System.Text.Json;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient;

internal static class WindowsPackage
{
    internal static async Task<string> Prepare(SignedUpdates updates,UpdatePlan plan,string root,string cache,
                                               IProgress<string> progress,CancellationToken token)
    {
        ReleaseInfo release=plan.Release;
        string stage=Path.Combine(cache,"stage-"+Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(stage);
        try
        {
            List<UpdateFile> changed=[];
            foreach (UpdateFile file in release.Files)
            {
                token.ThrowIfCancellationRequested();
                string target=NativeIndex.Local(stage,file.Path);
                Directory.CreateDirectory(Path.GetDirectoryName(target)!);
                string local=NativeIndex.Local(root,file.Path);
                if (SignedUpdates.Matches(local,file.Bytes,file.Sha256)) File.Copy(local,target);
                else changed.Add(file);
            }
            long total=changed.Sum(f=>f.Bytes), completed=0;
            progress.Report($"增量更新 {changed.Count} 个文件，共 {total/1048576.0:F1} MB");
            try
            {
                foreach (UpdateFile file in changed)
                {
                    string source=await updates.Fetch(plan,"",file.Bytes,file.Sha256,token,completed,total);
                    File.Copy(source,NativeIndex.Local(stage,file.Path));
                    completed+=file.Bytes;
                }
            }
            catch(IOException) when (!token.IsCancellationRequested)
            {
                progress.Report("增量下载失败，正在下载完整 ZIP");
                string archive=await updates.Fetch(plan,".zip",release.Bytes,release.Sha256,token);
                using ZipArchive zip=ZipFile.OpenRead(archive);
                // 只按已签名清单取文件，忽略 ZIP 中其他路径及元数据。
                foreach(UpdateFile file in changed)
                {
                    token.ThrowIfCancellationRequested();
                    ZipArchiveEntry entry=zip.GetEntry(file.Path)??throw new InvalidDataException(file.Path);
                    if (entry.Length!=file.Bytes) throw new InvalidDataException(file.Path);
                    entry.ExtractToFile(NativeIndex.Local(stage,file.Path),true);
                }
            }
            File.WriteAllText(Path.Combine(stage,NativeIndex.Name),Index(release));
            Verify(release,stage,token);
            return stage;
        }
        catch { Directory.Delete(stage,true); throw; }
    }

    private static string Index(ReleaseInfo info)=>JsonSerializer.Serialize(new {info.Version,info.Serial,info.Files},JsonSerializerOptions.Web);

    internal static void Verify(ReleaseInfo release,string stage,CancellationToken token)
    {
        foreach(UpdateFile file in release.Files)
        {
            token.ThrowIfCancellationRequested();
            if (!SignedUpdates.Matches(NativeIndex.Local(stage,file.Path),file.Bytes,file.Sha256))
                throw new InvalidDataException("更新文件校验失败 "+file.Path);
        }
        string manifest=Path.Combine(stage,NativeIndex.Name);
        if (File.ReadAllText(manifest)!=Index(release))
            throw new InvalidDataException("暂存清单发生变化");
    }
}
