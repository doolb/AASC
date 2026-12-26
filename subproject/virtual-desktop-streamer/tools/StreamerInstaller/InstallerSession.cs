using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Threading;
using Microsoft.Win32.SafeHandles;

namespace Aasc.Streamer.Installer
{
    /// <summary>界面保留原用户令牌。安装进程只处理经过核对的参数、内嵌资源和本次 UAC 会话。</summary>
    internal sealed class InstallerSession
    {
        private static readonly Encoding Utf8 = new UTF8Encoding(false);
        private readonly InstallerPaths paths;
        private readonly Action<int, string> progress;
        internal bool RequiresRestart { get; private set; }
        internal bool ManagementDisabled { get; private set; }
        internal string? ReportDirectory { get; private set; }
        private static SecurityIdentifier CurrentSid => WindowsIdentity.GetCurrent().User!;

        internal InstallerSession(InstallerPaths selected, Action<int, string> onProgress)
        {
            paths = selected;
            progress = onProgress;
        }

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool GetNamedPipeClientProcessId(SafePipeHandle pipe, out uint id);

        internal void Run()
        {
            paths.CheckTargets();
            string job = Guid.NewGuid().ToString("N");
            PipeSecurity acl = new PipeSecurity();
            acl.SetAccessRuleProtection(true, false);
            acl.AddAccessRule(new PipeAccessRule(CurrentSid, PipeAccessRights.FullControl, AccessControlType.Allow));
            using (NamedPipeServerStream pipe = new NamedPipeServerStream("Aasc.Streamer." + job,
                PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous, 4096, 4096, acl))
            {
                progress(1, "请在 Windows 提示中允许安装");
                ProcessStartInfo info = new ProcessStartInfo
                {
                    FileName = Assembly.GetExecutingAssembly().Location,
                    UseShellExecute = true,
                    Verb = "runas",
                    Arguments = InstallerPaths.Arguments("--worker", job, CurrentSid.Value, paths.Install, paths.Home, paths.Lan ? "1" : "0")
                };
                using (Process worker = Process.Start(info) ?? throw new IOException("无法启动安装进程。"))
                {
                    IAsyncResult connecting = pipe.BeginWaitForConnection(null, null);
                    while (!connecting.AsyncWaitHandle.WaitOne(150))
                        if (worker.HasExited) throw new IOException("无法为当前用户安装。请使用同一 Windows 账号批准管理员权限。");
                    pipe.EndWaitForConnection(connecting);
                    if (!GetNamedPipeClientProcessId(pipe.SafePipeHandle, out uint id) || id != worker.Id)
                        throw new IOException("无法确认安装进程身份。");
                    string? error = null;
                    using (StreamReader reader = new StreamReader(pipe, Utf8, false, 4096, true))
                    {
                        string? line;
                        while ((line = reader.ReadLine()) != null)
                        {
                            string[] parts = line.Split('|');
                            if (parts.Length < 2 || parts[0] != "VD") continue;
                            switch (parts[1])
                            {
                                case "progress" when parts.Length == 4 && int.TryParse(parts[2], out int percent):
                                    progress(percent, parts[3]);
                                    break;
                                case "report" when parts.Length == 3:
                                    ReportDirectory = parts[2];
                                    break;
                                case "error" when parts.Length == 3:
                                    error = parts[2];
                                    break;
                                case "reboot":
                                    RequiresRestart = true;
                                    break;
                                case "disabled":
                                    ManagementDisabled = true;
                                    break;
                                case "start":
                                case "restore":
                                    // 管道协议不接受任意可执行路径，始终启动界面已确认的那个 Streamer。
                                    int pid = 0;
                                    try { pid = Launch(parts[1] == "restore"); }
                                    catch (Exception ex) { error = ex.Message; }
                                    byte[] reply = Utf8.GetBytes(pid + "\n");
                                    pipe.Write(reply, 0, reply.Length);
                                    break;
                            }
                        }
                    }
                    worker.WaitForExit();
                    if (worker.ExitCode != 0 || error != null)
                        throw new IOException(error ?? "安装未通过校验，请查看安装报告。");
                }
            }
        }

        private int Launch(bool restore)
        {
            ProcessStartInfo info = new ProcessStartInfo(paths.Executable)
            {
                WorkingDirectory = paths.Install, UseShellExecute = false
            };
            // 回滚时从已经恢复的用户环境读取，不沿用刚才失败的 Data 选择。
            string? home = restore ? Environment.GetEnvironmentVariable("VD_PLUGIN_HOME", EnvironmentVariableTarget.User)
                ?? Environment.GetEnvironmentVariable("VD_PLUGIN_HOME") : paths.Home;
            if (string.IsNullOrEmpty(home)) info.EnvironmentVariables.Remove("VD_PLUGIN_HOME");
            else info.EnvironmentVariables["VD_PLUGIN_HOME"] = home;
            using (Process process = Process.Start(info) ?? throw new IOException("无法启动 Streamer。"))
                return process.Id;
        }

        internal static int Work(string[] args)
        {
            if (args.Length != 6 || !Guid.TryParseExact(args[1], "N", out Guid job) ||
                args[2] != CurrentSid.Value || (args[5] != "1" && args[5] != "0") ||
                !new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator))
                return 2;
            // 管道对端是启动向导。只允许识别当前身份，不授予其模拟管理员的权限。
            using (NamedPipeClientStream pipe = new NamedPipeClientStream(".", "Aasc.Streamer." + job.ToString("N"),
                PipeDirection.InOut, PipeOptions.None, TokenImpersonationLevel.Identification))
            {
                pipe.Connect(15000);
                using (StreamWriter writer = new StreamWriter(pipe, Utf8, 4096, true) { AutoFlush = true })
                using (StreamReader reader = new StreamReader(pipe, Utf8, false, 4096, true))
                using (Mutex mutex = new Mutex(false, @"Global\Aasc.Streamer.Install.1.34.19"))
                {
                    bool locked = false;
                    string? stage = null;
                    try
                    {
                        try { locked = mutex.WaitOne(0); } catch (AbandonedMutexException) { locked = true; }
                        if (!locked) throw new IOException("另一个安装任务正在运行，请稍后重试。");
                        InstallerPaths selected = new InstallerPaths(args[3], args[4], args[5] == "1");
                        selected.CheckTargets();
                        writer.WriteLine("VD|progress|2|正在校验内置安装包");
                        string programFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
                        stage = PrivateDirectory(programFiles, ".aasc-streamer-" + Guid.NewGuid().ToString("N"), false);
                        int last = -1;
                        InstallBundle.Open(stage, n =>
                        {
                            int percent = 3 + n * 23 / 100;
                            if (last != percent) writer.WriteLine("VD|progress|" + (last = percent) + "|正在解包并核对组件");
                        });
                        string root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "AASC", "StreamerSetup");
                        string report = PrivateDirectory(root, DateTime.Now.ToString("yyyyMMdd-HHmmss") + "-" + job.ToString("N").Substring(0, 8), true);
                        writer.WriteLine("VD|report|" + report);
                        return RunDeployment(selected, stage, report, writer, reader);
                    }
                    catch (Exception ex)
                    {
                        writer.WriteLine("VD|error|" + ex.Message.Replace('|', ' ').Replace('\n', ' ').Replace('\r', ' '));
                        return 1;
                    }
                    finally
                    {
                        // 仅清理本进程在 Program Files 下新建的临时目录，用户目录与备份不在该树下。
                        if (stage != null)
                        {
                            try { Directory.Delete(stage, true); }
                            catch (Exception ex) { Trace.TraceWarning("安装暂存目录清理失败：{0}", ex.Message); }
                        }
                        if (locked) mutex.ReleaseMutex();
                    }
                }
            }
        }

        private static string PrivateDirectory(string parent, string name, bool userRead)
        {
            InstallerPaths.RejectLinks(parent);
            Directory.CreateDirectory(parent);
            string directory = Path.Combine(parent, name);
            if (Directory.Exists(directory) || File.Exists(directory)) throw new IOException("临时目录已被占用，请重试。");
            DirectorySecurity acl = new DirectorySecurity();
            acl.SetAccessRuleProtection(true, false);
            void Grant(SecurityIdentifier sid, FileSystemRights rights) =>
                acl.AddAccessRule(new FileSystemAccessRule(sid, rights,
                    InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
            Grant(new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null), FileSystemRights.FullControl);
            Grant(new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null), FileSystemRights.FullControl);
            if (userRead) Grant(CurrentSid, FileSystemRights.ReadAndExecute);
            Directory.CreateDirectory(directory, acl);
            InstallerPaths.RejectLinks(directory);
            return directory;
        }

        private static int RunDeployment(InstallerPaths selected, string stage, string report, StreamWriter writer, StreamReader reader)
        {
            string system = Environment.GetFolderPath(Environment.SpecialFolder.System);
            List<string> args = new List<string>
            {
                "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                "-File", Path.Combine(stage, "install-windows.ps1"), "-Mode", "setup",
                "-InstallDirectory", selected.Install, "-PluginHome", selected.Home,
                "-BackupRoot", report, "-ReportPath", Path.Combine(report, "install.json"), "-LaunchViaUi"
            };
            if (selected.Lan) args.Add("-AllowLan");
            ProcessStartInfo start = new ProcessStartInfo
            {
                FileName = Path.Combine(system, @"WindowsPowerShell\v1.0\powershell.exe"),
                Arguments = InstallerPaths.Arguments(args.ToArray()),
                WorkingDirectory = stage, UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardOutput = true, RedirectStandardInput = true, RedirectStandardError = true,
                StandardOutputEncoding = Utf8
            };
            // 只让脚本加载系统模块。临时工作目录受到 ACL 保护，路径经 -File 参数绑定。
            start.EnvironmentVariables["PSModulePath"] = Path.Combine(system, @"WindowsPowerShell\v1.0\Modules");
            start.EnvironmentVariables["PATH"] = system + ";" + Environment.GetFolderPath(Environment.SpecialFolder.Windows);
            using (Process process = Process.Start(start) ?? throw new IOException("无法启动 Windows PowerShell 5.1。"))
            {
                // 忽略不属于进度协议的诊断文本，避免把 PowerShell 对象或业务配置写入安装日志。
                process.ErrorDataReceived += (_, __) => { };
                process.BeginErrorReadLine();
                string? line;
                bool disconnected = false;
                bool completed = false;
                while ((line = process.StandardOutput.ReadLine()) != null)
                {
                    if (!line.StartsWith("VD|", StringComparison.Ordinal)) continue;
                    if (line == "VD|done" || line == "VD|reboot") completed = true;
                    bool launch = line == "VD|start" || line == "VD|restore";
                    string reply = "0";
                    if (!disconnected)
                    {
                        try
                        {
                            writer.WriteLine(line);
                            if (launch) reply = reader.ReadLine() ?? "0";
                        }
                        catch (IOException) { disconnected = true; }
                    }
                    if (launch) process.StandardInput.WriteLine(reply);
                }
                process.WaitForExit();
                if (process.ExitCode != 0) return process.ExitCode;
                if (!completed || !File.Exists(Path.Combine(report, "install.json")))
                    throw new IOException("未收到完整的安装结果，请查看报告并重试。");
                return 0;
            }
        }
    }
}
