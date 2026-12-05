using System;
using System.ComponentModel;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Threading.Tasks;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    /// <summary>仅向已验证为 SYSTEM 身份的本地服务发送受限截图请求。</summary>
    internal static class SecureCaptureClient
    {
        internal static CapturedFrame Capture(string mode, int quality)
        {
            using (NamedPipeClientStream pipe = new NamedPipeClientStream(".", SecureCaptureWire.PipeName, PipeDirection.InOut, PipeOptions.Asynchronous))
            {
                try { pipe.Connect(1500); }
                catch (TimeoutException ex) { throw new InvalidOperationException("安全桌面截图助手未运行或无权连接", ex); }
                VerifySystemServer(pipe);
                Task<CapturedFrame> request = Task.Run(() => { SecureCaptureWire.WriteRequest(pipe, mode, quality); return SecureCaptureWire.ReadFrame(pipe); });
                if (Task.WhenAny(request, Task.Delay(10000)).GetAwaiter().GetResult() != request)
                {
                    pipe.Dispose();
                    throw new TimeoutException("安全桌面截图助手响应超时");
                }
                return request.GetAwaiter().GetResult();
            }
        }

        private static void VerifySystemServer(NamedPipeClientStream pipe)
        {
            if (!GetNamedPipeServerProcessId(pipe.SafePipeHandle.DangerousGetHandle(), out uint pid) || pid == 0)
                throw new Win32Exception(Marshal.GetLastWin32Error(), "无法验证安全截图助手");
            // 标准用户通常无权打开 SYSTEM 进程令牌；SCM 的服务状态和配置受管理员权限保护。
            IntPtr manager = OpenSCManager(null, null, 1);
            if (manager == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error(), "无法查询服务管理器");
            IntPtr service = IntPtr.Zero, configBuffer = IntPtr.Zero;
            try
            {
                service = OpenService(manager, "AascSecureCapture", 0x0001 | 0x0004);
                if (service == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error(), "无法查询安全截图服务");
                if (!QueryServiceStatusEx(service, 0, out ServiceStatus status, Marshal.SizeOf(typeof(ServiceStatus)), out _))
                    throw new Win32Exception(Marshal.GetLastWin32Error(), "无法查询安全截图服务状态");
                if (status.CurrentState != 4 || status.ProcessId != pid || status.ServiceType != 0x10)
                    throw new InvalidOperationException("安全截图管道不属于受信任的独立服务进程");
                QueryServiceConfig(service, IntPtr.Zero, 0, out uint needed);
                if (needed == 0 || needed > 65536) throw new InvalidOperationException("安全截图服务配置无效");
                configBuffer = Marshal.AllocHGlobal((int)needed);
                if (!QueryServiceConfig(service, configBuffer, needed, out _))
                    throw new Win32Exception(Marshal.GetLastWin32Error(), "无法查询安全截图服务配置");
                ServiceConfig config = (ServiceConfig)Marshal.PtrToStructure(configBuffer, typeof(ServiceConfig))!;
                string account = Marshal.PtrToStringUni(config.StartName) ?? "";
                string path = (Marshal.PtrToStringUni(config.BinaryPath) ?? "").Trim().Trim('"');
                string programFiles = Environment.GetEnvironmentVariable("ProgramW6432") ?? Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
                string expected = Path.Combine(programFiles, "AASCSecureCapture", "Aasc.SecureCapture.exe");
                if (config.ServiceType != 0x10 || !string.Equals(account, "LocalSystem", StringComparison.OrdinalIgnoreCase) ||
                    !string.Equals(path, expected, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidOperationException("安全截图服务账户或程序路径不可信");
            }
            finally { if (configBuffer != IntPtr.Zero) Marshal.FreeHGlobal(configBuffer); if (service != IntPtr.Zero) CloseServiceHandle(service); CloseServiceHandle(manager); }
        }

        [StructLayout(LayoutKind.Sequential)] private struct ServiceStatus
        { public uint ServiceType, CurrentState, ControlsAccepted, Win32ExitCode, ServiceSpecificExitCode, CheckPoint, WaitHint, ProcessId, ServiceFlags; }
        [StructLayout(LayoutKind.Sequential)] private struct ServiceConfig
        { public uint ServiceType, StartType, ErrorControl; public IntPtr BinaryPath, LoadOrderGroup; public uint TagId; public IntPtr Dependencies, StartName, DisplayName; }
        [DllImport("kernel32.dll", SetLastError = true)] private static extern bool GetNamedPipeServerProcessId(IntPtr pipe, out uint processId);
        [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern IntPtr OpenSCManager(string? machine, string? database, uint access);
        [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern IntPtr OpenService(IntPtr manager, string name, uint access);
        [DllImport("advapi32.dll", SetLastError = true)] private static extern bool QueryServiceStatusEx(IntPtr service, int level, out ServiceStatus status, int size, out uint needed);
        [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern bool QueryServiceConfig(IntPtr service, IntPtr config, uint size, out uint needed);
        [DllImport("advapi32.dll")] private static extern bool CloseServiceHandle(IntPtr handle);
    }
}
