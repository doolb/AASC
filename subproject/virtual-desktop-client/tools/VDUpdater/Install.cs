using System.Security.Cryptography;
using System.Text.Json;

namespace VirtualDesktopClient.Shared;

internal record NativeFile(string Path, long Bytes, string Sha256);
internal record NativeIndex(string Version, long Serial, NativeFile[] Files)
{
    internal const string Name="native-manifest.json";
    internal static NativeIndex Read(string root) =>
        JsonSerializer.Deserialize<NativeIndex>(File.ReadAllText(Path.Combine(root,Name)),JsonSerializerOptions.Web)
            ?? throw new InvalidDataException("找不到安装清单");

    // 旧清单也必须验证，不能经目录联接或相对路径操作安装目录外的文件。
    internal static string Local(string root,string relative)
    {
        string path=root;
        foreach (string part in relative.Split('/'))
        {
            if (part.Length==0 || part.EndsWith('.') || part.EndsWith(' ') ||
                part.IndexOfAny(['\\',':','\0'])>=0) throw new InvalidDataException("安装路径异常");
            path=Path.Combine(path,part);
            if (new FileInfo(path).LinkTarget!=null || ((Directory.Exists(path)||File.Exists(path)) &&
                File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint))) throw new InvalidDataException("不支持链接文件");
        }
        return path;
    }

    internal static bool Same(string path,NativeFile file)
    {
        if (!File.Exists(path) || new FileInfo(path).Length!=file.Bytes) return false;
        using FileStream stream=File.OpenRead(path);
        return Convert.ToHexStringLower(SHA256.HashData(stream))==file.Sha256;
    }

    internal static void Apply(string stage,string root,Func<bool> start)
    {
        NativeIndex old=Read(root), next=Read(stage);
        if (next.Serial<=old.Serial) throw new InvalidDataException("安装版本已变更");
        Dictionary<string,NativeFile> files=next.Files.ToDictionary(f=>f.Path,StringComparer.OrdinalIgnoreCase);
        string backup=Path.Combine(root,".rollback-"+Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(backup);
        Stack<(string Target,string? Saved)> undo=new();
        try
        {
            foreach (NativeFile file in files.Values)
            {
                string source=Local(stage,file.Path);
                if (!Same(source,file)) throw new InvalidDataException(file.Path);
                if (!Same(Local(root,file.Path),file)) Replace(file.Path,source);
            }
            foreach (NativeFile file in old.Files)
                if (!files.ContainsKey(file.Path) && Same(Local(root,file.Path),file)) Replace(file.Path,null);
            Replace(Name,Local(stage,Name));
            if (!start()) throw new IOException("新版启动失败");
        }
        catch
        {
            List<Exception> errors=[];
            foreach ((string target,string? saved) in undo)
            {
                try
                {
                    File.Delete(target);
                    if (saved!=null) File.Move(saved,target);
                }
                catch(Exception error) { errors.Add(error); }
            }
            if (errors.Count>0) throw new AggregateException("无法完全恢复，请保留 "+backup,errors);
            Directory.Delete(backup,true);
            throw;
        }
        try { Directory.Delete(backup,true); } catch(IOException) { }

        void Replace(string relative,string? source)
        {
            string target=Local(root,relative);
            string? saved=null;
            if (File.Exists(target))
            {
                saved=Path.Combine(backup,relative);
                Directory.CreateDirectory(Path.GetDirectoryName(saved)!);
                File.Move(target,saved);
            }
            undo.Push((target,saved));
            if (source==null) return;
            Directory.CreateDirectory(Path.GetDirectoryName(target)!);
            File.Copy(source,target);
        }
    }
}
