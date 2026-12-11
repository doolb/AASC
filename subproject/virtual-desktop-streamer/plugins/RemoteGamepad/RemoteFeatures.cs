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

    internal static class LocalWorker
    {
        private static readonly System.Collections.Generic.Dictionary<int,IntPtr> jobs = new System.Collections.Generic.Dictionary<int,IntPtr>();
        [StructLayout(LayoutKind.Sequential)] private struct BasicLimits { public long ProcessTime,JobTime;public uint Flags;public UIntPtr MinWorking,MaxWorking;public uint ActiveProcesses;public UIntPtr Affinity;public uint Priority,Scheduling; }
        [StructLayout(LayoutKind.Sequential)] private struct IoCounters { public ulong ReadOperations,WriteOperations,OtherOperations,ReadBytes,WriteBytes,OtherBytes; }
        [StructLayout(LayoutKind.Sequential)] private struct JobLimits { public BasicLimits Basic;public IoCounters Io;public UIntPtr ProcessMemory,JobMemory,PeakProcess,PeakJob; }
        [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] private static extern IntPtr CreateJobObject(IntPtr attributes,string? name);
        [DllImport("kernel32.dll",SetLastError=true)] private static extern bool SetInformationJobObject(IntPtr job,int kind,ref JobLimits limits,uint size);
        [DllImport("kernel32.dll",SetLastError=true)] private static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
        [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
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
        public static Process Start(string executable, string arguments, string? assemblies = null, Action<string>? error = null, string? browserBandwidth = null)
        {
            if (!Path.IsPathRooted(executable) || !File.Exists(executable)) throw new InvalidOperationException("需要安装本地插件工作组件");
            var info = new ProcessStartInfo(executable, arguments) { UseShellExecute=false, CreateNoWindow=true, RedirectStandardInput=true, RedirectStandardOutput=true, RedirectStandardError=true };
            if (assemblies != null) info.EnvironmentVariables["VD_LAN_ASSEMBLIES"] = assemblies;
            // 环境只写入新工作进程，不能修改宿主进程的全局默认或其他客户端。
            info.EnvironmentVariables.Remove("VD_BROWSER_BANDWIDTH");
            if(browserBandwidth!=null) info.EnvironmentVariables["VD_BROWSER_BANDWIDTH"]=VirtualDesktopClient.Shared.BrowserBandwidth.Parse(browserBandwidth).Name;
            var worker = Process.Start(info)!;
            if(Environment.OSVersion.Platform==PlatformID.Win32NT) {
                var job=CreateJobObject(IntPtr.Zero,null);
                var limits=new JobLimits { Basic=new BasicLimits { Flags=0x2000 } };
                if(job==IntPtr.Zero||!SetInformationJobObject(job,9,ref limits,(uint)Marshal.SizeOf(typeof(JobLimits)))||!AssignProcessToJobObject(job,worker.Handle)) {
                    int errorCode=Marshal.GetLastWin32Error();if(job!=IntPtr.Zero)CloseHandle(job);try{worker.Kill();}catch(Exception){}worker.Dispose();throw new System.ComponentModel.Win32Exception(errorCode);
                }
                lock(jobs) jobs.Add(worker.Id,job);
            }
            _ = Task.Run(async () => { try { string? line; while ((line=await worker.StandardError.ReadLineAsync().ConfigureAwait(false)) != null) { error?.Invoke(line); } } catch (Exception) { } });
            return worker;
        }
        public static void Stop(Process? process)
        {
            if (process == null) return;
            lock(process) {
                int id;try{id=process.Id;}catch(InvalidOperationException){return;}
                try { try { process.StandardInput.Close(); if (!process.WaitForExit(5000)) process.Kill(); } catch (InvalidOperationException) { } catch (IOException) { } }
                finally { lock(jobs) { if(jobs.TryGetValue(id,out var job)) { jobs.Remove(id);CloseHandle(job); } } process.Dispose(); }
            }
        }
    }
}
