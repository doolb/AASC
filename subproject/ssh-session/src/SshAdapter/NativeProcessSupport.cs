using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace SshSession.SshAdapter
{
    /// <summary>
    /// Windows 原生进程与安全支撑：
    /// 1. 文件 ACL 限制（仅当前用户 SID 可访问）与安全覆写删除；
    /// 2. Windows Job Object（JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE），防止 ssh.exe 子进程泄漏；
    /// 3. Windows 10 1809+ ConPTY 伪控制台封装，实现真正的交互式 Shell 与 ResizePseudoConsole。
    /// 全部使用 .NET Framework 4.0 原生 P/Invoke，不依赖任何第三方库。
    /// </summary>
    public static class NativeProcessSupport
    {
        private static readonly object ConPtyCheckLock = new object();
        private static bool? _conPtySupported;

        /// <summary>
        /// 构造 ConPTY CreateProcessW 的创建标志：
        /// 仅包含 EXTENDED_STARTUPINFO_PRESENT（及按需 CREATE_UNICODE_ENVIRONMENT），
        /// 严禁传入 CREATE_NO_WINDOW，否则子进程无法连接伪控制台导致 0 字节输出。
        /// </summary>
        public static uint BuildConPtyCreationFlags(bool hasExtraEnvironment)
        {
            const uint ExtendedStartupInfoPresent = 0x00080000;
            const uint CreateUnicodeEnvironment = 0x00000400;
            return hasExtraEnvironment
                ? (ExtendedStartupInfoPresent | CreateUnicodeEnvironment)
                : ExtendedStartupInfoPresent;
        }

        /// <summary>检测当前 Windows 内核是否支持 ConPTY（CreatePseudoConsole / ResizePseudoConsole）。</summary>
        public static bool IsConPtySupported()
        {
            lock (ConPtyCheckLock)
            {
                if (_conPtySupported.HasValue)
                {
                    return _conPtySupported.Value;
                }

                IntPtr kernel32 = GetModuleHandle("kernel32.dll");
                if (kernel32 == IntPtr.Zero)
                {
                    _conPtySupported = false;
                    return false;
                }

                IntPtr createPtr = GetProcAddress(kernel32, "CreatePseudoConsole");
                IntPtr resizePtr = GetProcAddress(kernel32, "ResizePseudoConsole");
                IntPtr closePtr = GetProcAddress(kernel32, "ClosePseudoConsole");
                _conPtySupported = createPtr != IntPtr.Zero && resizePtr != IntPtr.Zero && closePtr != IntPtr.Zero;
                return _conPtySupported.Value;
            }
        }

        /// <summary>
        /// 将临时文件（隔离 known_hosts 或临时私钥文件）ACL 限制为仅当前用户完全控制，移除继承权限。
        /// </summary>
        public static void SetCurrentUserOnlyFileAcl(string filePath)
        {
            if (string.IsNullOrWhiteSpace(filePath) || !File.Exists(filePath))
            {
                return;
            }

            try
            {
                WindowsIdentity current = WindowsIdentity.GetCurrent();
                if (current == null || current.User == null)
                {
                    return;
                }

                FileSecurity security = new FileSecurity();
                security.SetAccessRuleProtection(true, false);
                security.AddAccessRule(new FileSystemAccessRule(
                    current.User,
                    FileSystemRights.FullControl,
                    AccessControlType.Allow));
                File.SetAccessControl(filePath, security);
            }
            catch
            {
                // 某些非 NTFS 卷可能不支持 ACL，不阻断但尽量保持收紧
            }
        }

        /// <summary>以零字节覆写后删除临时敏感文件（如临时私钥或 known_hosts）。</summary>
        public static void SecureDeleteFile(string filePath)
        {
            if (string.IsNullOrWhiteSpace(filePath))
            {
                return;
            }

            try
            {
                if (!File.Exists(filePath))
                {
                    return;
                }

                FileInfo info = new FileInfo(filePath);
                long length = info.Length;
                if (length > 0 && length <= 1024 * 1024)
                {
                    byte[] zeros = new byte[Math.Min(4096, (int)length)];
                    using (FileStream fs = new FileStream(filePath, FileMode.Open, FileAccess.Write, FileShare.None))
                    {
                        long remaining = length;
                        while (remaining > 0)
                        {
                            int toWrite = (int)Math.Min(zeros.Length, remaining);
                            fs.Write(zeros, 0, toWrite);
                            remaining -= toWrite;
                        }
                        fs.Flush();
                    }
                }
            }
            catch
            {
                // 忽略覆写阶段异常，确保继续执行删除
            }

            try
            {
                if (File.Exists(filePath))
                {
                    File.Delete(filePath);
                }
            }
            catch
            {
                // 清理失败不抛出二次异常
            }
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr GetModuleHandle(string lpModuleName);

        [DllImport("kernel32.dll", CharSet = CharSet.Ansi, SetLastError = true)]
        private static extern IntPtr GetProcAddress(IntPtr hModule, string procName);
    }

    /// <summary>
    /// Windows Job Object 封装，启用 JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE，
    /// 当 sshld 退出或异常崩溃时由操作系统内核自动清理所有受管 ssh.exe 子进程。
    /// </summary>
    public sealed class ChildProcessJobObject : IDisposable
    {
        private const int JobObjectExtendedLimitInformationClass = 9;
        private const uint JobObjectLimitKillOnJobClose = 0x00002000;

        private IntPtr _jobHandle;
        private bool _disposed;

        public ChildProcessJobObject()
        {
            _jobHandle = CreateJobObject(IntPtr.Zero, null);
            if (_jobHandle == IntPtr.Zero)
            {
                return;
            }

            JOBOBJECT_EXTENDED_LIMIT_INFORMATION info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            info.BasicLimitInformation.LimitFlags = JobObjectLimitKillOnJobClose;

            int length = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
            IntPtr ptr = Marshal.AllocHGlobal(length);
            try
            {
                Marshal.StructureToPtr(info, ptr, false);
                SetInformationJobObject(_jobHandle, JobObjectExtendedLimitInformationClass, ptr, (uint)length);
            }
            finally
            {
                Marshal.FreeHGlobal(ptr);
            }
        }

        /// <summary>将托管 Process 绑定到当前 Job Object。</summary>
        public void AssignProcess(Process process)
        {
            if (process == null)
            {
                return;
            }
            try
            {
                AssignProcessHandle(process.Handle);
            }
            catch
            {
                // 若进程已退出或嵌套 Job 策略限制则忽略，仍有显式 Dispose Kill 兜底
            }
        }

        /// <summary>将原生进程句柄绑定到当前 Job Object。</summary>
        public void AssignProcessHandle(IntPtr processHandle)
        {
            if (_disposed || _jobHandle == IntPtr.Zero || processHandle == IntPtr.Zero)
            {
                return;
            }
            AssignProcessToJobObject(_jobHandle, processHandle);
        }

        public void Dispose()
        {
            if (_disposed)
            {
                return;
            }
            _disposed = true;
            if (_jobHandle != IntPtr.Zero)
            {
                CloseHandle(_jobHandle);
                _jobHandle = IntPtr.Zero;
            }
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct IO_COUNTERS
        {
            public ulong ReadOperationCount;
            public ulong WriteOperationCount;
            public ulong OtherOperationCount;
            public ulong ReadTransferCount;
            public ulong WriteTransferCount;
            public ulong OtherTransferCount;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
        {
            public long PerProcessUserTimeLimit;
            public long PerJobUserTimeLimit;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize;
            public UIntPtr MaximumWorkingSetSize;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass;
            public uint SchedulingClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
        {
            public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
            public IO_COUNTERS IoInfo;
            public UIntPtr ProcessMemoryLimit;
            public UIntPtr JobMemoryLimit;
            public UIntPtr PeakProcessMemoryUsed;
            public UIntPtr PeakJobMemoryUsed;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool SetInformationJobObject(IntPtr hJob, int infoType, IntPtr lpJobObjectInfo, uint cbJobObjectInfoLength);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CloseHandle(IntPtr hObject);
    }

    /// <summary>
    /// Windows ConPTY 伪控制台进程宿主，供交互式 ssh.exe 使用，支持原生 ResizePseudoConsole。
    /// </summary>
    internal sealed class ConPtyProcess : IDisposable
    {
        private static readonly IntPtr ProcThreadAttributePseudoConsole = new IntPtr(0x00020016);

        private IntPtr _pseudoConsoleHandle = IntPtr.Zero;
        private IntPtr _processHandle = IntPtr.Zero;
        private IntPtr _threadHandle = IntPtr.Zero;
        private FileStream _inputStream;
        private FileStream _outputStream;
        private bool _disposed;

        public Stream InputStream
        {
            get { return _inputStream; }
        }

        public Stream OutputStream
        {
            get { return _outputStream; }
        }

        public bool IsRunning
        {
            get
            {
                if (_disposed || _processHandle == IntPtr.Zero)
                {
                    return false;
                }
                uint code;
                if (!GetExitCodeProcess(_processHandle, out code))
                {
                    return false;
                }
                return code == 259; // STILL_ACTIVE
            }
        }

        /// <summary>创建 ConPTY 并以不经过 cmd.exe 的 CreateProcessW 直接启动目标可执行程序。</summary>
        public static ConPtyProcess Start(
            string executablePath,
            string arguments,
            IDictionary<string, string> extraEnv,
            int columns,
            int rows,
            ChildProcessJobObject jobObject)
        {
            ConPtyProcess instance = new ConPtyProcess();
            SafeFileHandle ptyInputRead = null;
            SafeFileHandle ptyInputWrite = null;
            SafeFileHandle ptyOutputRead = null;
            SafeFileHandle ptyOutputWrite = null;
            IntPtr attributeList = IntPtr.Zero;
            IntPtr envBlock = IntPtr.Zero;

            try
            {
                if (!CreatePipe(out ptyInputRead, out ptyInputWrite, IntPtr.Zero, 0))
                {
                    throw new Win32Exception(Marshal.GetLastWin32Error(), "创建 ConPTY 输入管道失败");
                }

                if (!CreatePipe(out ptyOutputRead, out ptyOutputWrite, IntPtr.Zero, 0))
                {
                    throw new Win32Exception(Marshal.GetLastWin32Error(), "创建 ConPTY 输出管道失败");
                }

                COORD size = new COORD();
                size.X = (short)Math.Max(20, Math.Min(500, columns));
                size.Y = (short)Math.Max(5, Math.Min(200, rows));

                int hr = CreatePseudoConsole(size, ptyInputRead, ptyOutputWrite, 0, out instance._pseudoConsoleHandle);
                if (hr != 0)
                {
                    throw new Win32Exception(hr, "CreatePseudoConsole 调用失败");
                }

                // 伪控制台已持有两端句柄副本，关闭父进程侧不再需要的端点
                ptyInputRead.Dispose();
                ptyInputRead = null;
                ptyOutputWrite.Dispose();
                ptyOutputWrite = null;

                IntPtr attrSize = IntPtr.Zero;
                InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref attrSize);
                attributeList = Marshal.AllocHGlobal(attrSize);
                if (!InitializeProcThreadAttributeList(attributeList, 1, 0, ref attrSize))
                {
                    throw new Win32Exception(Marshal.GetLastWin32Error(), "InitializeProcThreadAttributeList 失败");
                }

                if (!UpdateProcThreadAttribute(
                    attributeList,
                    0,
                    ProcThreadAttributePseudoConsole,
                    instance._pseudoConsoleHandle,
                    (IntPtr)IntPtr.Size,
                    IntPtr.Zero,
                    IntPtr.Zero))
                {
                    throw new Win32Exception(Marshal.GetLastWin32Error(), "UpdateProcThreadAttribute 绑定 ConPTY 失败");
                }

                STARTUPINFOEX startupInfo = new STARTUPINFOEX();
                startupInfo.StartupInfo.cb = Marshal.SizeOf(typeof(STARTUPINFOEX));
                startupInfo.lpAttributeList = attributeList;

                string fullCommandLine = Win32ArgvFormatter.QuoteArgument(executablePath) +
                                         (string.IsNullOrEmpty(arguments) ? string.Empty : (" " + arguments));

                bool hasExtraEnv = extraEnv != null && extraEnv.Count > 0;
                uint creationFlags = NativeProcessSupport.BuildConPtyCreationFlags(hasExtraEnv);
                if (hasExtraEnv)
                {
                    envBlock = BuildUnicodeEnvironmentBlock(extraEnv);
                }

                PROCESS_INFORMATION procInfo;
                bool created = CreateProcessW(
                    executablePath,
                    new StringBuilder(fullCommandLine),
                    IntPtr.Zero,
                    IntPtr.Zero,
                    false,
                    creationFlags,
                    envBlock,
                    null,
                    ref startupInfo,
                    out procInfo);

                if (!created)
                {
                    throw new Win32Exception(Marshal.GetLastWin32Error(), "通过 ConPTY 启动 ssh 进程失败");
                }

                instance._processHandle = procInfo.hProcess;
                instance._threadHandle = procInfo.hThread;

                if (jobObject != null)
                {
                    jobObject.AssignProcessHandle(instance._processHandle);
                }

                instance._inputStream = new FileStream(ptyInputWrite, FileAccess.Write, 4096, false);
                ptyInputWrite = null;
                instance._outputStream = new FileStream(ptyOutputRead, FileAccess.Read, 4096, false);
                ptyOutputRead = null;

                return instance;
            }
            catch
            {
                instance.Dispose();
                throw;
            }
            finally
            {
                if (envBlock != IntPtr.Zero)
                {
                    Marshal.FreeHGlobal(envBlock);
                }
                if (attributeList != IntPtr.Zero)
                {
                    DeleteProcThreadAttributeList(attributeList);
                    Marshal.FreeHGlobal(attributeList);
                }
                if (ptyInputRead != null) ptyInputRead.Dispose();
                if (ptyInputWrite != null) ptyInputWrite.Dispose();
                if (ptyOutputRead != null) ptyOutputRead.Dispose();
                if (ptyOutputWrite != null) ptyOutputWrite.Dispose();
            }
        }

        /// <summary>实时调整 ConPTY 窗口尺寸，OpenSSH 会据此发送 SSH-2 window-change。</summary>
        public bool Resize(int columns, int rows)
        {
            if (_disposed || _pseudoConsoleHandle == IntPtr.Zero)
            {
                return false;
            }

            COORD size = new COORD();
            size.X = (short)Math.Max(20, Math.Min(500, columns));
            size.Y = (short)Math.Max(5, Math.Min(200, rows));
            return ResizePseudoConsole(_pseudoConsoleHandle, size) == 0;
        }

        public void Dispose()
        {
            if (_disposed)
            {
                return;
            }
            _disposed = true;

            // 先关闭伪控制台以触发子进程及输出流解除阻塞
            if (_pseudoConsoleHandle != IntPtr.Zero)
            {
                try { ClosePseudoConsole(_pseudoConsoleHandle); } catch { }
                _pseudoConsoleHandle = IntPtr.Zero;
            }

            if (_processHandle != IntPtr.Zero)
            {
                try
                {
                    if (WaitForSingleObject(_processHandle, 300) != 0)
                    {
                        TerminateProcess(_processHandle, 1);
                    }
                }
                catch { }
            }

            if (_inputStream != null)
            {
                try { _inputStream.Dispose(); } catch { }
                _inputStream = null;
            }

            if (_outputStream != null)
            {
                try { _outputStream.Dispose(); } catch { }
                _outputStream = null;
            }

            if (_threadHandle != IntPtr.Zero)
            {
                CloseHandle(_threadHandle);
                _threadHandle = IntPtr.Zero;
            }

            if (_processHandle != IntPtr.Zero)
            {
                CloseHandle(_processHandle);
                _processHandle = IntPtr.Zero;
            }
        }

        private static IntPtr BuildUnicodeEnvironmentBlock(IDictionary<string, string> overrides)
        {
            SortedDictionary<string, string> env = new SortedDictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            System.Collections.IDictionary existing = Environment.GetEnvironmentVariables();
            foreach (System.Collections.DictionaryEntry entry in existing)
            {
                string key = entry.Key as string;
                string val = entry.Value as string;
                if (!string.IsNullOrEmpty(key) && val != null)
                {
                    env[key] = val;
                }
            }

            foreach (KeyValuePair<string, string> kv in overrides)
            {
                if (kv.Value == null)
                {
                    env.Remove(kv.Key);
                }
                else
                {
                    env[kv.Key] = kv.Value;
                }
            }

            StringBuilder sb = new StringBuilder();
            foreach (KeyValuePair<string, string> kv in env)
            {
                sb.Append(kv.Key);
                sb.Append('=');
                sb.Append(kv.Value);
                sb.Append('\0');
            }
            sb.Append('\0');

            byte[] bytes = Encoding.Unicode.GetBytes(sb.ToString());
            IntPtr block = Marshal.AllocHGlobal(bytes.Length);
            Marshal.Copy(bytes, 0, block, bytes.Length);
            return block;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct COORD
        {
            public short X;
            public short Y;
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct STARTUPINFO
        {
            public int cb;
            public string lpReserved;
            public string lpDesktop;
            public string lpTitle;
            public int dwX;
            public int dwY;
            public int dwXSize;
            public int dwYSize;
            public int dwXCountChars;
            public int dwYCountChars;
            public int dwFillAttribute;
            public int dwFlags;
            public short wShowWindow;
            public short cbReserved2;
            public IntPtr lpReserved2;
            public IntPtr hStdInput;
            public IntPtr hStdOutput;
            public IntPtr hStdError;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct STARTUPINFOEX
        {
            public STARTUPINFO StartupInfo;
            public IntPtr lpAttributeList;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct PROCESS_INFORMATION
        {
            public IntPtr hProcess;
            public IntPtr hThread;
            public int dwProcessId;
            public int dwThreadId;
        }

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CreatePipe(out SafeFileHandle hReadPipe, out SafeFileHandle hWritePipe, IntPtr lpPipeAttributes, int nSize);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern int CreatePseudoConsole(COORD size, SafeFileHandle hInput, SafeFileHandle hOutput, uint dwFlags, out IntPtr phPC);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern int ResizePseudoConsole(IntPtr hPC, COORD size);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern void ClosePseudoConsole(IntPtr hPC);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool InitializeProcThreadAttributeList(IntPtr lpAttributeList, int dwAttributeCount, int dwFlags, ref IntPtr lpSize);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool UpdateProcThreadAttribute(
            IntPtr lpAttributeList,
            uint dwFlags,
            IntPtr attribute,
            IntPtr lpValue,
            IntPtr cbSize,
            IntPtr lpPreviousValue,
            IntPtr lpReturnSize);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern void DeleteProcThreadAttributeList(IntPtr lpAttributeList);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool CreateProcessW(
            string lpApplicationName,
            StringBuilder lpCommandLine,
            IntPtr lpProcessAttributes,
            IntPtr lpThreadAttributes,
            bool bInheritHandles,
            uint dwCreationFlags,
            IntPtr lpEnvironment,
            string lpCurrentDirectory,
            ref STARTUPINFOEX lpStartupInfo,
            out PROCESS_INFORMATION lpProcessInformation);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool TerminateProcess(IntPtr hProcess, uint uExitCode);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CloseHandle(IntPtr hObject);
    }
}
