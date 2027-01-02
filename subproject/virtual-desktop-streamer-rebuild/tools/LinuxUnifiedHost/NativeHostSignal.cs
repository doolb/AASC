using System.Runtime.InteropServices;

namespace Aasc.LinuxUnifiedHost;

internal static class NativeHostSignal
{
    // 只向本次直接创建的 BrowserMedia 子进程转发退出请求，给它留出回收手机资源的机会。
    [DllImport("libc",EntryPoint="kill",SetLastError=true)]
    private static extern int Kill(int pid,int signal);
    internal static void Terminate(int pid)=>Kill(pid,15);
}
