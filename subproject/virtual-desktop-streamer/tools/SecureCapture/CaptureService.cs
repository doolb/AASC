using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO.Pipes;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.ServiceProcess;
using System.Threading;
using System.Threading.Tasks;
using System.Text;
using TimeoutException = System.TimeoutException;
using Aasc.Streamer.Plugin.RemoteGamepad;
using Microsoft.Win32;

namespace Aasc.SecureCapture
{
    internal sealed class CaptureService : ServiceBase
    {
        private Thread? thread;
        private volatile bool stopping;
        private NamedPipeServerStream? listener;
        private SecurityIdentifier? allowedUser;

        internal CaptureService() { ServiceName = "AascSecureCapture"; CanStop = true; }

        protected override void OnStart(string[] args)
        {
            using (RegistryKey? key = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\AASC\SecureCapture"))
            {
                string sid = key?.GetValue("AllowedSid") as string ?? throw new InvalidOperationException("未配置授权用户 SID");
                allowedUser = new SecurityIdentifier(sid);
            }
            stopping = false;
            thread = new Thread(Serve) { IsBackground = true, Name = "安全截图监听" };
            thread.Start();
        }

        protected override void OnStop()
        {
            stopping = true;
            try { listener?.Dispose(); } catch { }
            thread?.Join(10000);
        }

        private static PipeSecurity Access(SecurityIdentifier? user)
        {
            PipeSecurity security = new PipeSecurity();
            security.SetAccessRuleProtection(true, false);
            security.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.NetworkSid, null), PipeAccessRights.FullControl, AccessControlType.Deny));
            security.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null), PipeAccessRights.FullControl, AccessControlType.Allow));
            if (user != null) security.AddAccessRule(new PipeAccessRule(user, PipeAccessRights.ReadWrite, AccessControlType.Allow));
            return security;
        }

        private void Serve()
        {
            while (!stopping)
            {
                try
                {
                    using (NamedPipeServerStream pipe = NewPipe(SecureCaptureWire.PipeName, Access(allowedUser)))
                    {
                        listener = pipe;
                        pipe.WaitForConnection();
                        listener = null;
                        try { HandleWithTimeout(pipe); }
                        catch (Exception ex) { try { if (pipe.IsConnected) SecureCaptureWire.WriteError(pipe, ex.Message); } catch { } }
                    }
                }
                catch (Exception) { if (!stopping) Thread.Sleep(250); }
                finally { listener = null; }
            }
        }

        private static NamedPipeServerStream NewPipe(string name, PipeSecurity security)
            => new NamedPipeServerStream(name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous, 4096, 4096, security);

        private static void HandleWithTimeout(NamedPipeServerStream client)
        {
            // 任何一方中断都受时限约束，避免连接占用服务或留下 SYSTEM 子进程。
            Task task = Task.Run(() => Handle(client));
            if (Task.WhenAny(task, Task.Delay(9000)).GetAwaiter().GetResult() != task)
            { client.Dispose(); throw new TimeoutException("安全截图处理超时"); }
            task.GetAwaiter().GetResult();
        }

        private static void Handle(NamedPipeServerStream client)
        {
            var request = SecureCaptureWire.ReadRequest(client);
            if (!GetNamedPipeClientProcessId(client.SafePipeHandle.DangerousGetHandle(), out uint pid) || pid == 0 ||
                !ProcessIdToSessionId(pid, out uint session) || session == 0 || session != WTSGetActiveConsoleSessionId())
                throw new InvalidOperationException("安全截图仅允许活动控制台会话请求");
            string workerName = "aasc-secure-worker-" + Guid.NewGuid().ToString("N");
            using (NamedPipeServerStream worker = NewPipe(workerName, Access(null)))
            using (Process process = StartWorker(session, workerName))
            {
                try
                {
                    Task wait = worker.WaitForConnectionAsync();
                    if (Task.WhenAny(wait, Task.Delay(4000)).GetAwaiter().GetResult() != wait) throw new TimeoutException("安全截图工作进程连接超时");
                    wait.GetAwaiter().GetResult();
                    if (!GetNamedPipeClientProcessId(worker.SafePipeHandle.DangerousGetHandle(), out uint workerPid) || workerPid != process.Id)
                        throw new InvalidOperationException("安全截图工作进程身份不匹配");
                    SecureCaptureWire.WriteRequest(worker, request.mode, request.quality);
                    Task<CapturedFrame> read = Task.Run(() => SecureCaptureWire.ReadFrame(worker));
                    if (Task.WhenAny(read, Task.Delay(5000)).GetAwaiter().GetResult() != read) throw new TimeoutException("安全截图采集超时");
                    SecureCaptureWire.WriteFrame(client, read.GetAwaiter().GetResult());
                }
                finally
                {
                    if (!process.HasExited) { try { process.Kill(); } catch { } }
                    try { process.WaitForExit(1000); } catch { }
                }
            }
        }

        private static Process StartWorker(uint session, string pipe)
        {
            IntPtr currentToken = IntPtr.Zero, primary = IntPtr.Zero;
            ProcessInformation process = new ProcessInformation();
            try
            {
                if (!OpenProcessToken(GetCurrentProcess(), 0x000F01FF, out currentToken)) Throw("打开 SYSTEM 令牌");
                if (!DuplicateTokenEx(currentToken, 0x000F01FF, IntPtr.Zero, 2, 1, out primary)) Throw("复制 SYSTEM 令牌");
                if (!SetTokenInformation(primary, 12, ref session, sizeof(uint))) Throw("设置交互会话");
                string executable = Assembly.GetExecutingAssembly().Location;
                StartupInfo startup = new StartupInfo { Size = Marshal.SizeOf(typeof(StartupInfo)), Desktop = @"winsta0\default" };
                StringBuilder command = new StringBuilder("\"" + executable + "\" --worker " + pipe);
                if (!CreateProcessAsUser(primary, executable, command, IntPtr.Zero, IntPtr.Zero, false, 0x08000000, IntPtr.Zero, null, ref startup, out process)) Throw("启动交互会话截图工作进程");
                return Process.GetProcessById((int)process.ProcessId);
            }
            finally
            {
                if (process.Thread != IntPtr.Zero) CloseHandle(process.Thread);
                if (process.Process != IntPtr.Zero) CloseHandle(process.Process);
                if (primary != IntPtr.Zero) CloseHandle(primary);
                if (currentToken != IntPtr.Zero) CloseHandle(currentToken);
            }
        }

        private static void Throw(string message) { throw new Win32Exception(Marshal.GetLastWin32Error(), message); }
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] private struct StartupInfo
        { public int Size; public string? Reserved; public string? Desktop; public string? Title; public int X, Y, XSize, YSize, XCount, YCount, FillAttribute, Flags; public short ShowWindow, Reserved2; public IntPtr ReservedPointer, StdInput, StdOutput, StdError; }
        [StructLayout(LayoutKind.Sequential)] private struct ProcessInformation { public IntPtr Process, Thread; public uint ProcessId, ThreadId; }
        [DllImport("kernel32.dll", SetLastError = true)] private static extern bool GetNamedPipeClientProcessId(IntPtr pipe, out uint processId);
        [DllImport("kernel32.dll", SetLastError = true)] private static extern bool ProcessIdToSessionId(uint processId, out uint sessionId);
        [DllImport("kernel32.dll")] private static extern uint WTSGetActiveConsoleSessionId();
        [DllImport("kernel32.dll")] private static extern IntPtr GetCurrentProcess();
        [DllImport("advapi32.dll", SetLastError = true)] private static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
        [DllImport("advapi32.dll", SetLastError = true)] private static extern bool DuplicateTokenEx(IntPtr token, uint access, IntPtr attributes, int impersonation, int type, out IntPtr result);
        [DllImport("advapi32.dll", SetLastError = true)] private static extern bool SetTokenInformation(IntPtr token, int informationClass, ref uint information, int length);
        [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern bool CreateProcessAsUser(IntPtr token, string app, StringBuilder command, IntPtr processAttributes, IntPtr threadAttributes, bool inherit, uint flags, IntPtr environment, string? directory, ref StartupInfo startup, out ProcessInformation information);
        [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
    }
}
