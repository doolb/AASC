using System;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Collections.Generic;
using Aasc.Streamer.Plugin.Sdk;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Threading;
using System.Threading.Tasks;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
#if !VD_SERVER
    [DataContract]
    public sealed class RemoteOptions
    {
        [DataMember(Name="nativeComputeEnabled")] public bool NativeComputeEnabled { get; set; } = false;
        // DataContract 反序列化不会运行字段初始化器；旧文件缺字段默认使用原厂；显式保存的 true/false 随后由反序列化赋值。
        [OnDeserializing] private void Defaults(StreamingContext context) { NativeComputeEnabled=false; }
        [DataMember(Name="mediaSource")] public string MediaSource { get; set; } = "auto";
        [DataMember(Name="encodingResolution")] public string EncodingResolution { get; set; } = "720p";
        [DataMember(Name="maxWidth")] public int MaxWidth { get; set; }
        [DataMember(Name="maxHeight")] public int MaxHeight { get; set; }
        [DataMember(Name="autoSleep")] public bool AutoSleep { get; set; }
        [DataMember(Name="virtualMonitor")] public VirtualMonitorOptions? VirtualMonitor { get; set; } = new VirtualMonitorOptions();
        [DataMember(Name="browserBandwidth")] public string BrowserBandwidth { get; set; } = VirtualDesktopClient.Shared.BrowserBandwidth.Low;
        [DataMember(Name="stunServer")] public string StunServer { get; set; } = "";
        [DataMember(Name="mediaUdpPort")] public int MediaUdpPort { get; set; }
        [DataMember(Name="absolutePointerMode")] public string AbsolutePointerMode { get; set; } = "mouse";
    }

    /// <summary>配置只经已认证 WebSocket 修改；写盘成功才替换内存权威状态。</summary>
    public sealed class OptionStore
    {
        private readonly string path;
        private readonly object gate = new object();
        public OptionStore(string directory) { path = Path.Combine(directory, "remote-options.json"); }
        public RemoteOptions Read()
        {
            lock (gate) {
                if (!File.Exists(path)) return new RemoteOptions();
                using(var reader=new StreamReader(path,System.Text.Encoding.UTF8,true)) using(var stream=new MemoryStream(System.Text.Encoding.UTF8.GetBytes(reader.ReadToEnd()))) {
                    var value=(RemoteOptions)new DataContractJsonSerializer(typeof(RemoteOptions)).ReadObject(stream)!;
                    value.MediaSource=NormalizeSource(value.MediaSource??"auto");
                    value.EncodingResolution=value.EncodingResolution??"720p";
                    Resolution(value.EncodingResolution,value.MaxWidth,value.MaxHeight);
                    if(value.EncodingResolution!="custom") { value.MaxWidth=0;value.MaxHeight=0; }
                    value.VirtualMonitor = value.VirtualMonitor == null ? new VirtualMonitorOptions() : VirtualMonitorOptions.Normalize(value.VirtualMonitor.Mode, value.VirtualMonitor.Width, value.VirtualMonitor.Height);
                    value.BrowserBandwidth=VirtualDesktopClient.Shared.BrowserBandwidth.Parse(value.BrowserBandwidth??VirtualDesktopClient.Shared.BrowserBandwidth.Low).Name;
                    value.StunServer=NormalizeStun(value.StunServer??"");
                    // 兼容旧版本已保存但实际上无法绑定的奇数端口，允许读取以便用户修正。
                    ValidateMediaUdpPortRange(value.MediaUdpPort);
                    value.AbsolutePointerMode=NormalizePointerMode(value.AbsolutePointerMode??"mouse");
                    return value;
                }
            }
        }
        public static string NormalizeSource(string source)
        {
            switch(source) {case "auto":case "compute":case "native":return source;default:throw new ArgumentException("invalid_media_source");}
        }
        public static string NormalizePointerMode(string mode)
        {
            switch(mode) { case "mouse": case "touch": return mode; default: throw new ArgumentException("invalid_pointer_mode"); }
        }
        // 第一阶段只允许明确的内网 IPv4，避免配置消息引导宿主访问任意公网服务。
        public static string NormalizeStun(string value)
        {
            value=(value??"").Trim();
            if(value.Length==0)return "";
            if(!value.StartsWith("stun:",StringComparison.OrdinalIgnoreCase))throw new ArgumentException("invalid_stun_server");
            string[] fields=value.Substring(5).Split(':');
            if(fields.Length!=2 || !IPAddress.TryParse(fields[0],out IPAddress? ip) || ip.AddressFamily!=AddressFamily.InterNetwork || !int.TryParse(fields[1],out int port) || port<1 || port>65535)throw new ArgumentException("invalid_stun_server");
            byte[] bytes=ip.GetAddressBytes();
            bool local=bytes[0]==127 || bytes[0]==10 || (bytes[0]==172&&bytes[1]>=16&&bytes[1]<=31) || (bytes[0]==192&&bytes[1]==168) || (bytes[0]==169&&bytes[1]==254);
            if(!local)throw new ArgumentException("invalid_stun_server");
            return "stun:"+ip+":"+port;
        }
        // 预设集中映射；0边界保留旧SDK原尺寸语义，不使用多层分支选择档位。
        private static readonly Dictionary<string,int[]> Resolutions=new Dictionary<string,int[]> {
            {"source",new[]{0,0}}, {"1080p",new[]{1920,1080}}, {"900p",new[]{1600,900}},
            {"720p",new[]{1280,720}}, {"540p",new[]{960,540}}, {"360p",new[]{640,360}}
        };
        public static DesktopVideoConfiguration Resolution(string name,int width=0,int height=0)
        {
            if(name=="custom") {
                if(width<16 || height<16 || width>4096 || height>4096 || (width&1)!=0 || (height&1)!=0 || (long)width*height>4194304)
                    throw new ArgumentException("invalid_encoding_resolution");
                return new DesktopVideoConfiguration {MaxWidth=width,MaxHeight=height};
            }
            if(!Resolutions.TryGetValue(name,out int[]? bounds))throw new ArgumentException("invalid_encoding_resolution");
            return new DesktopVideoConfiguration {MaxWidth=bounds[0],MaxHeight=bounds[1],OrientBounds=true};
        }
        public RemoteOptions SetResolution(string name,int width,int height)
        {
            Resolution(name,width,height);
            lock(gate) {
                RemoteOptions value=Read();value.EncodingResolution=name;
                value.MaxWidth=name=="custom"?width:0;value.MaxHeight=name=="custom"?height:0;
                return Save(value);
            }
        }
        public RemoteOptions SetNativeCompute(bool enabled)
        { lock(gate) {var value=Read();value.NativeComputeEnabled=enabled;return Save(value);} }
        public RemoteOptions SetMediaSource(string source)
        { lock(gate) { RemoteOptions options=Read();options.MediaSource=NormalizeSource(source);return Save(options); } }
        public RemoteOptions Set(bool autoSleep)
        {
            lock (gate) {
                var options = Read();options.AutoSleep=autoSleep;return Save(options);
            }
        }
        public RemoteOptions SetBrowserBandwidth(string name)
        {
            lock(gate) { var options=Read();options.BrowserBandwidth=VirtualDesktopClient.Shared.BrowserBandwidth.Parse(name).Name;return Save(options); }
        }
        public RemoteOptions SetAbsolutePointerMode(string mode)
        {
            string normalized=NormalizePointerMode(mode);
            lock(gate) { var options=Read();options.AbsolutePointerMode=normalized;return Save(options); }
        }
        private static void ValidateMediaUdpPortRange(int value)
        { if(value!=0 && (value<1024 || value>65535))throw new ArgumentException("invalid_media_udp_port"); }
        public static int NormalizeMediaUdpPort(int value)
        { ValidateMediaUdpPortRange(value);if((value&1)!=0)throw new ArgumentException("invalid_media_udp_port");return value; }
        public RemoteOptions SetIce(string value,int? mediaUdpPort)
        {
            string stun=NormalizeStun(value);
            if(mediaUdpPort.HasValue)NormalizeMediaUdpPort(mediaUdpPort.Value);
            lock(gate) { var options=Read();options.StunServer=stun;if(mediaUdpPort.HasValue)options.MediaUdpPort=mediaUdpPort.Value;return Save(options); }
        }
        public VirtualMonitorOptions SetVirtualMonitor(string mode, int width, int height)
        {
            var normalized = VirtualMonitorOptions.Normalize(mode, width, height);
            lock (gate) { var options = Read(); options.VirtualMonitor = normalized; Save(options); return normalized; }
        }
        private RemoteOptions Save(RemoteOptions options)
        {
                var temporary = path + ".tmp";
                try {
                    using (var stream = File.Create(temporary)) new DataContractJsonSerializer(typeof(RemoteOptions)).WriteObject(stream, options);
                    if (File.Exists(path)) File.Replace(temporary, path, null); else File.Move(temporary, path);
                }
                finally { if (File.Exists(temporary)) File.Delete(temporary); }
                return options;
        }
    }

#endif
    /// <summary>重连、配置关闭和卸载都取消倒计时；睡眠执行器可替换用于测试。</summary>
    public sealed class SleepCoordinator : IDisposable
    {
        private readonly object gate = new object();
        private readonly Func<Task> suspend;
        private readonly int delay;
        private CancellationTokenSource? countdown;
        private int clients;
        private bool enabled, disposed;
        public SleepCoordinator(Func<Task> suspend, int delayMilliseconds = 60000) { this.suspend = suspend; delay = delayMilliseconds; }
        public void Configure(bool value) { lock (gate) { enabled = value; Cancel(); } }
        public void Connect() { lock (gate) { if (disposed) return; clients++; Cancel(); } }
        public void Disconnect()
        {
            lock (gate) {
                clients = Math.Max(0, clients - 1);
                if (clients != 0 || !enabled || disposed) return;
                Cancel(); var current = countdown = new CancellationTokenSource();
                _ = Task.Run(async () => {
                    try {
                        await Task.Delay(delay, current.Token).ConfigureAwait(false);
                        lock (gate) { if (disposed || clients != 0 || !enabled || current != countdown) return; countdown = null; }
                        await suspend().ConfigureAwait(false);
                    } catch (OperationCanceledException) { }
                    finally { current.Dispose(); }
                });
            }
        }
        private void Cancel() { countdown?.Cancel(); countdown = null; }
        public void Dispose() { lock (gate) { disposed = true; Cancel(); } }
    }

    internal static class PowerControl
    {
        public static Task SleepAsync() => Task.Run(() => {
            if (!OpenProcessToken(GetCurrentProcess(), 0x28, out var token)) throw new System.ComponentModel.Win32Exception();
            try {
                if (!LookupPrivilegeValue(null, "SeShutdownPrivilege", out var luid)) throw new System.ComponentModel.Win32Exception();
                var privileges = new Privileges { Count = 1, Luid = luid, Attributes = 2 };
                SetLastError(0);
                if (!AdjustTokenPrivileges(token, false, ref privileges, 0, IntPtr.Zero, IntPtr.Zero) || Marshal.GetLastWin32Error()!=0) throw new System.ComponentModel.Win32Exception();
            } finally { CloseHandle(token); }
            if (!SetSuspendState(false, false, false)) throw new System.ComponentModel.Win32Exception();
        });
        [StructLayout(LayoutKind.Sequential)] private struct Luid { public uint Low; public int High; }
        [StructLayout(LayoutKind.Sequential)] private struct Privileges { public uint Count; public Luid Luid; public uint Attributes; }
        [DllImport("kernel32.dll")] private static extern IntPtr GetCurrentProcess();
        [DllImport("kernel32.dll")] private static extern void SetLastError(uint error);
        [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
        [DllImport("advapi32.dll", SetLastError=true)] private static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
        [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)] private static extern bool LookupPrivilegeValue(string? system, string name, out Luid luid);
        [DllImport("advapi32.dll", SetLastError=true)] private static extern bool AdjustTokenPrivileges(IntPtr token, bool disable, ref Privileges state, uint length, IntPtr previous, IntPtr returned);
        [DllImport("powrprof.dll", SetLastError=true)] [return:MarshalAs(UnmanagedType.U1)] private static extern bool SetSuspendState([MarshalAs(UnmanagedType.U1)] bool hibernate, [MarshalAs(UnmanagedType.U1)] bool force, [MarshalAs(UnmanagedType.U1)] bool disableWake);
    }

#if !VD_SERVER
    /// <summary>受管子进程包装：Windows 下通过 PROC_THREAD_ATTRIBUTE_HANDLE_LIST 仅继承标准流管道，杜绝继承宿主 38850 等 Socket 句柄。</summary>
    internal sealed class WorkerProcess : IDisposable
    {
        private readonly Process? managed;
        private IntPtr processHandle;
        private IntPtr jobHandle;
        private int disposed;

        public int Id { get; }
        public StreamWriter StandardInput { get; }
        public StreamReader StandardOutput { get; }
        public StreamReader StandardError { get; }

        internal WorkerProcess(Process managed)
        {
            this.managed = managed;
            Id = managed.Id;
            StandardInput = managed.StandardInput;
            StandardOutput = managed.StandardOutput;
            StandardError = managed.StandardError;
        }

        internal WorkerProcess(int id, IntPtr processHandle, IntPtr jobHandle, StreamWriter standardInput, StreamReader standardOutput, StreamReader standardError)
        {
            Id = id;
            this.processHandle = processHandle;
            this.jobHandle = jobHandle;
            StandardInput = standardInput;
            StandardOutput = standardOutput;
            StandardError = standardError;
        }

        public bool HasExited
        {
            get
            {
                if (managed != null) return managed.HasExited;
                IntPtr h = processHandle;
                if (h == IntPtr.Zero) return true;
                return LocalWorker.WaitForSingleObject(h, 0) == 0;
            }
        }

        public bool WaitForExit(int milliseconds)
        {
            if (managed != null) return managed.WaitForExit(milliseconds);
            IntPtr h = processHandle;
            if (h == IntPtr.Zero) return true;
            return LocalWorker.WaitForSingleObject(h, (uint)Math.Max(0, milliseconds)) == 0;
        }

        public void Kill()
        {
            if (managed != null) { managed.Kill(); return; }
            IntPtr h = processHandle;
            if (h != IntPtr.Zero) LocalWorker.TerminateProcess(h, 1);
        }

        public void Dispose()
        {
            if (Interlocked.Exchange(ref disposed, 1) != 0) return;
            if (managed != null) { managed.Dispose(); return; }
            try { StandardInput.Dispose(); } catch (Exception) { }
            try { StandardOutput.Dispose(); } catch (Exception) { }
            try { StandardError.Dispose(); } catch (Exception) { }
            IntPtr j = Interlocked.Exchange(ref jobHandle, IntPtr.Zero);
            if (j != IntPtr.Zero) LocalWorker.CloseHandle(j);
            IntPtr h = Interlocked.Exchange(ref processHandle, IntPtr.Zero);
            if (h != IntPtr.Zero) LocalWorker.CloseHandle(h);
        }
    }

    internal static class LocalWorker
    {
        private const uint HANDLE_FLAG_INHERIT = 0x00000001;
        private const int STARTF_USESTDHANDLES = 0x00000100;
        private const uint CREATE_SUSPENDED = 0x00000004;
        private const uint CREATE_UNICODE_ENVIRONMENT = 0x00000400;
        private const uint EXTENDED_STARTUPINFO_PRESENT = 0x00080000;
        private const uint CREATE_NO_WINDOW = 0x08000000;
        private static readonly IntPtr PROC_THREAD_ATTRIBUTE_HANDLE_LIST = (IntPtr)0x00020002;

        [StructLayout(LayoutKind.Sequential)] private struct BasicLimits { public long ProcessTime,JobTime;public uint Flags;public UIntPtr MinWorking,MaxWorking;public uint ActiveProcesses;public UIntPtr Affinity;public uint Priority,Scheduling; }
        [StructLayout(LayoutKind.Sequential)] private struct IoCounters { public ulong ReadOperations,WriteOperations,OtherOperations,ReadBytes,WriteBytes,OtherBytes; }
        [StructLayout(LayoutKind.Sequential)] private struct JobLimits { public BasicLimits Basic;public IoCounters Io;public UIntPtr ProcessMemory,JobMemory,PeakProcess,PeakJob; }
        [StructLayout(LayoutKind.Sequential)] private struct SecurityAttributes { public int Length; public IntPtr SecurityDescriptor; [MarshalAs(UnmanagedType.Bool)] public bool InheritHandle; }
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] private struct StartupInfo { public int cb; public IntPtr lpReserved, lpDesktop, lpTitle; public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags; public short wShowWindow, cbReserved2; public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError; }
        [StructLayout(LayoutKind.Sequential)] private struct StartupInfoEx { public StartupInfo StartupInfo; public IntPtr lpAttributeList; }
        [StructLayout(LayoutKind.Sequential)] private struct ProcessInformation { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }

        [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] private static extern IntPtr CreateJobObject(IntPtr attributes,string? name);
        [DllImport("kernel32.dll",SetLastError=true)] private static extern bool SetInformationJobObject(IntPtr job,int kind,ref JobLimits limits,uint size);
        [DllImport("kernel32.dll",SetLastError=true)] private static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
        [DllImport("kernel32.dll",SetLastError=true)] private static extern bool CreatePipe(out IntPtr readPipe,out IntPtr writePipe,ref SecurityAttributes securityAttributes,int size);
        [DllImport("kernel32.dll",SetLastError=true)] private static extern bool SetHandleInformation(IntPtr obj,uint mask,uint flags);
        [DllImport("kernel32.dll",SetLastError=true)] private static extern bool InitializeProcThreadAttributeList(IntPtr list,int count,int flags,ref IntPtr size);
        [DllImport("kernel32.dll",SetLastError=true)] private static extern bool UpdateProcThreadAttribute(IntPtr list,uint flags,IntPtr attribute,IntPtr value,IntPtr size,IntPtr previousValue,IntPtr returnSize);
        [DllImport("kernel32.dll",SetLastError=true)] private static extern void DeleteProcThreadAttributeList(IntPtr list);
        [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] private static extern bool CreateProcessW(string? applicationName,System.Text.StringBuilder commandLine,IntPtr processAttributes,IntPtr threadAttributes,[MarshalAs(UnmanagedType.Bool)] bool inheritHandles,uint creationFlags,IntPtr environment,string? currentDirectory,ref StartupInfoEx startupInfo,out ProcessInformation processInformation);
        [DllImport("kernel32.dll",SetLastError=true)] private static extern uint ResumeThread(IntPtr thread);
        [DllImport("kernel32.dll",SetLastError=true)] internal static extern uint WaitForSingleObject(IntPtr handle,uint milliseconds);
        [DllImport("kernel32.dll",SetLastError=true)] internal static extern bool TerminateProcess(IntPtr process,uint exitCode);
        [DllImport("kernel32.dll")] internal static extern bool CloseHandle(IntPtr handle);

        // 参数来自本地受管配置，不能通过网络更换可执行文件或追加命令行。
        public static string Quote(string value)
        {
            var result = new System.Text.StringBuilder("\""); int slashes = 0;
            foreach (char c in value) {
                if (c == '\\') { slashes++; continue; }
                result.Append('\\', c == '\"' ? slashes*2+1 : slashes); result.Append(c); slashes = 0;
            }
            return result.Append('\\', slashes*2).Append('\"').ToString();
        }
        public static WorkerProcess Start(string executable, string arguments, string? assemblies = null, Action<string>? error = null, string? browserBandwidth = null)
        {
            if (!Path.IsPathRooted(executable) || !File.Exists(executable)) throw new InvalidOperationException("需要安装本地插件工作组件");
            string? normalizedBandwidth = browserBandwidth != null ? VirtualDesktopClient.Shared.BrowserBandwidth.Parse(browserBandwidth).Name : null;
            WorkerProcess worker = Environment.OSVersion.Platform == PlatformID.Win32NT
                ? StartWindowsIsolated(executable, arguments, assemblies, normalizedBandwidth)
                : StartManaged(executable, arguments, assemblies, normalizedBandwidth);
            _ = Task.Run(async () => { try { string? line; while ((line=await worker.StandardError.ReadLineAsync().ConfigureAwait(false)) != null) { error?.Invoke(line); } } catch (Exception) { } });
            return worker;
        }
        private static WorkerProcess StartManaged(string executable, string arguments, string? assemblies, string? normalizedBandwidth)
        {
            var info = new ProcessStartInfo(executable, arguments) { UseShellExecute=false, CreateNoWindow=true, RedirectStandardInput=true, RedirectStandardOutput=true, RedirectStandardError=true };
            if (assemblies != null) info.EnvironmentVariables["VD_LAN_ASSEMBLIES"] = assemblies;
            // 环境只写入新工作进程，不能修改宿主进程的全局默认或其他客户端。
            info.EnvironmentVariables.Remove("VD_BROWSER_BANDWIDTH");
            if (normalizedBandwidth != null) info.EnvironmentVariables["VD_BROWSER_BANDWIDTH"] = normalizedBandwidth;
            return new WorkerProcess(Process.Start(info)!);
        }
        private static WorkerProcess StartWindowsIsolated(string executable, string arguments, string? assemblies, string? normalizedBandwidth)
        {
            IntPtr childIn = IntPtr.Zero, parentIn = IntPtr.Zero;
            IntPtr parentOut = IntPtr.Zero, childOut = IntPtr.Zero;
            IntPtr parentErr = IntPtr.Zero, childErr = IntPtr.Zero;
            IntPtr attrList = IntPtr.Zero, envBlock = IntPtr.Zero;
            IntPtr procHandle = IntPtr.Zero, threadHandle = IntPtr.Zero, job = IntPtr.Zero;
            GCHandle handlesPin = default;
            bool attrInitialized = false;
            try
            {
                var sa = new SecurityAttributes { Length = Marshal.SizeOf(typeof(SecurityAttributes)), InheritHandle = true };
                if (!CreatePipe(out childIn, out parentIn, ref sa, 0) || !SetHandleInformation(parentIn, HANDLE_FLAG_INHERIT, 0))
                    throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
                if (!CreatePipe(out parentOut, out childOut, ref sa, 0) || !SetHandleInformation(parentOut, HANDLE_FLAG_INHERIT, 0))
                    throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
                if (!CreatePipe(out parentErr, out childErr, ref sa, 0) || !SetHandleInformation(parentErr, HANDLE_FLAG_INHERIT, 0))
                    throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());

                // 仅将三个标准流管道子端放入继承白名单，杜绝继承宿主 [::]:38850 等 Winsock 句柄。
                IntPtr[] allowList = new[] { childIn, childOut, childErr };
                handlesPin = GCHandle.Alloc(allowList, GCHandleType.Pinned);
                IntPtr attrSize = IntPtr.Zero;
                InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref attrSize);
                attrList = Marshal.AllocHGlobal(attrSize);
                if (!InitializeProcThreadAttributeList(attrList, 1, 0, ref attrSize))
                    throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
                attrInitialized = true;
                if (!UpdateProcThreadAttribute(attrList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, handlesPin.AddrOfPinnedObject(), (IntPtr)(allowList.Length * IntPtr.Size), IntPtr.Zero, IntPtr.Zero))
                    throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());

                envBlock = BuildUnicodeEnvironment(assemblies, normalizedBandwidth);
                var si = new StartupInfoEx
                {
                    StartupInfo = new StartupInfo
                    {
                        cb = Marshal.SizeOf(typeof(StartupInfoEx)),
                        dwFlags = STARTF_USESTDHANDLES,
                        hStdInput = childIn,
                        hStdOutput = childOut,
                        hStdError = childErr
                    },
                    lpAttributeList = attrList
                };
                var cmdLine = new System.Text.StringBuilder(Quote(executable));
                if (!string.IsNullOrEmpty(arguments)) cmdLine.Append(' ').Append(arguments);

                uint flags = CREATE_NO_WINDOW | EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT | CREATE_SUSPENDED;
                if (!CreateProcessW(executable, cmdLine, IntPtr.Zero, IntPtr.Zero, true, flags, envBlock, null, ref si, out var pi))
                    throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
                procHandle = pi.hProcess;
                threadHandle = pi.hThread;

                // 父进程立即释放子端管道句柄，保证子进程退出时读端正常收到 EOF。
                CloseHandle(childIn); childIn = IntPtr.Zero;
                CloseHandle(childOut); childOut = IntPtr.Zero;
                CloseHandle(childErr); childErr = IntPtr.Zero;

                job = CreateJobObject(IntPtr.Zero, null);
                var limits = new JobLimits { Basic = new BasicLimits { Flags = 0x2000 } };
                if (job == IntPtr.Zero || !SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(typeof(JobLimits))) || !AssignProcessToJobObject(job, procHandle))
                    throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());

                if (ResumeThread(threadHandle) == uint.MaxValue)
                    throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
                CloseHandle(threadHandle); threadHandle = IntPtr.Zero;

                var stdin = new StreamWriter(new FileStream(new Microsoft.Win32.SafeHandles.SafeFileHandle(parentIn, true), FileAccess.Write, 4096, false), new System.Text.UTF8Encoding(false));
                parentIn = IntPtr.Zero;
                var stdout = new StreamReader(new FileStream(new Microsoft.Win32.SafeHandles.SafeFileHandle(parentOut, true), FileAccess.Read, 4096, false), System.Text.Encoding.UTF8);
                parentOut = IntPtr.Zero;
                var stderr = new StreamReader(new FileStream(new Microsoft.Win32.SafeHandles.SafeFileHandle(parentErr, true), FileAccess.Read, 4096, false), System.Text.Encoding.UTF8);
                parentErr = IntPtr.Zero;

                IntPtr ownedProc = procHandle; procHandle = IntPtr.Zero;
                IntPtr ownedJob = job; job = IntPtr.Zero;
                return new WorkerProcess(pi.dwProcessId, ownedProc, ownedJob, stdin, stdout, stderr);
            }
            catch
            {
                if (procHandle != IntPtr.Zero) { try { TerminateProcess(procHandle, 1); } catch (Exception) { } CloseHandle(procHandle); }
                if (threadHandle != IntPtr.Zero) CloseHandle(threadHandle);
                if (job != IntPtr.Zero) CloseHandle(job);
                if (parentIn != IntPtr.Zero) CloseHandle(parentIn);
                if (parentOut != IntPtr.Zero) CloseHandle(parentOut);
                if (parentErr != IntPtr.Zero) CloseHandle(parentErr);
                throw;
            }
            finally
            {
                if (childIn != IntPtr.Zero) CloseHandle(childIn);
                if (childOut != IntPtr.Zero) CloseHandle(childOut);
                if (childErr != IntPtr.Zero) CloseHandle(childErr);
                if (attrInitialized) DeleteProcThreadAttributeList(attrList);
                if (attrList != IntPtr.Zero) Marshal.FreeHGlobal(attrList);
                if (handlesPin.IsAllocated) handlesPin.Free();
                if (envBlock != IntPtr.Zero) Marshal.FreeHGlobal(envBlock);
            }
        }
        private static IntPtr BuildUnicodeEnvironment(string? assemblies, string? normalizedBandwidth)
        {
            var env = new System.Collections.Generic.SortedDictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (System.Collections.DictionaryEntry entry in Environment.GetEnvironmentVariables())
            {
                if (entry.Key is string key && entry.Value is string val && key.Length > 0) env[key] = val;
            }
            if (assemblies != null) env["VD_LAN_ASSEMBLIES"] = assemblies;
            env.Remove("VD_BROWSER_BANDWIDTH");
            if (normalizedBandwidth != null) env["VD_BROWSER_BANDWIDTH"] = normalizedBandwidth;
            var sb = new System.Text.StringBuilder();
            foreach (var pair in env) sb.Append(pair.Key).Append('=').Append(pair.Value).Append('\0');
            sb.Append('\0');
            byte[] bytes = System.Text.Encoding.Unicode.GetBytes(sb.ToString());
            IntPtr block = Marshal.AllocHGlobal(bytes.Length);
            Marshal.Copy(bytes, 0, block, bytes.Length);
            return block;
        }
        public static void Stop(WorkerProcess? process)
        {
            if (process == null) return;
            lock(process) {
                try { try { process.StandardInput.Close(); if (!process.WaitForExit(5000)) process.Kill(); } catch (InvalidOperationException) { } catch (IOException) { } }
                finally { process.Dispose(); }
            }
        }
    }
#endif
}
