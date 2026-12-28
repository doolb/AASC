using System.Diagnostics;
using VirtualDesktopClient.Shared;

// 更新器从已校验的临时副本运行，不能锁住安装目录中的运行时。
if (args.Length!=2 || !int.TryParse(args[0],out int pid)) return 1;
string root=Path.GetFullPath(args[1]);
string exe=Path.Combine(root,"Client.Wpf.exe");
string stage=AppContext.BaseDirectory;
try
{
    using Process parent=Process.GetProcessById(pid);
    if (!string.Equals(parent.MainModule?.FileName,exe,StringComparison.OrdinalIgnoreCase) || !parent.WaitForExit(60000)) return 2;
}
catch(ArgumentException) { /* 客户端已经退出 */ }
try
{
    NativeIndex.Apply(stage,root,()=>{
        string signal="VDClient-"+Guid.NewGuid().ToString("N");
        using EventWaitHandle ready=new(false,EventResetMode.ManualReset,signal);
        using Process child=Process.Start(new ProcessStartInfo(exe){WorkingDirectory=root,ArgumentList={"--updated",signal}})!;
        for(int i=0;i<120 && !child.HasExited;i++)
            if(ready.WaitOne(500)) return true;
        if (!child.HasExited) { child.Kill(); child.WaitForExit(); }
        return false;
    });
    return 0;
}
catch(Exception error)
{
    File.WriteAllText(Path.Combine(stage,"failure.txt"),error.ToString());
    Process.Start(new ProcessStartInfo(exe){WorkingDirectory=root,ArgumentList={"--update-failed"}});
    return 3;
}
