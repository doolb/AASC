using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading;
using SshSession.Shared.Protocol;
using SshSession.Shared.Security;

namespace SshSession.SshAdapter
{
    /// <summary>
    /// 基于系统 OpenSSH 命令行程序（ssh.exe）的受控 SSH 适配器。
    /// 仅允许 Sshld.Server 引用与实例化；不使用 SSH.NET，全部子进程纳入 Windows Job Object 托管。
    /// </summary>
    public sealed class CliSshAdapter : ISshAdapter
    {
        private readonly string _sshExecutablePath;
        private readonly string _askPassHelperPath;
        private readonly ChildProcessJobObject _jobObject;
        private bool _disposed;

        public CliSshAdapter(string sshExecutablePath, string askPassHelperPath)
        {
            _sshExecutablePath = ResolveSshExecutablePath(sshExecutablePath);
            _askPassHelperPath = askPassHelperPath;
            _jobObject = new ChildProcessJobObject();
        }

        public string SshExecutablePath
        {
            get { return _sshExecutablePath; }
        }

        /// <summary>解析并校验系统 ssh 可执行文件路径，默认锁定 System32\OpenSSH\ssh.exe。</summary>
        public static string ResolveSshExecutablePath(string configuredPath)
        {
            if (!string.IsNullOrWhiteSpace(configuredPath))
            {
                if (!File.Exists(configuredPath))
                {
                    throw new FileNotFoundException("指定的 ssh 可执行文件不存在: " + configuredPath, configuredPath);
                }
                return configuredPath;
            }

            string systemOpenSsh = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.System),
                @"OpenSSH\ssh.exe");

            if (File.Exists(systemOpenSsh))
            {
                return systemOpenSsh;
            }

            throw new FileNotFoundException("未在本机找到系统 OpenSSH 客户端 (System32\\OpenSSH\\ssh.exe)，请在服务端配置 sshExecutablePath");
        }

        /// <summary>
        /// 校验目标主机指纹与 known_hosts 后创建受管会话句柄。
        /// 未知主机或指纹不匹配将立即抛出 HostKeyMismatchException 且不会启动任何 ssh 进程。
        /// </summary>
        public ISshSessionHandle Connect(SshConnectRequest request)
        {
            if (_disposed)
            {
                throw new ObjectDisposedException("CliSshAdapter");
            }
            if (request == null)
            {
                throw new ArgumentNullException("request");
            }

            PinnedKnownHostsFile pinnedKnownHosts = HostKeyVerifier.VerifyAndCreatePinnedKnownHosts(
                request.Host,
                request.Port,
                request.KnownHostsPath,
                request.ExpectedHostKeySha256);

            SshCredentialMaterial clonedCredential = request.Credential != null ? request.Credential.Clone() : null;
            string ephemeralKeyPath = null;

            try
            {
                string effectiveKeyPath = null;
                if (clonedCredential != null)
                {
                    if (string.Equals(clonedCredential.AuthType, SshAuthTypes.PublicKeyContent, StringComparison.Ordinal) &&
                        clonedCredential.PrivateKeyBytes != null &&
                        clonedCredential.PrivateKeyBytes.Length > 0)
                    {
                        ephemeralKeyPath = Path.Combine(
                            HostKeyVerifier.ResolveTempDirectory(null),
                            "sshld-key-" + Guid.NewGuid().ToString("N") + ".tmp");
                        File.WriteAllBytes(ephemeralKeyPath, clonedCredential.PrivateKeyBytes);
                        NativeProcessSupport.SetCurrentUserOnlyFileAcl(ephemeralKeyPath);
                        effectiveKeyPath = ephemeralKeyPath;
                    }
                    else if (string.Equals(clonedCredential.AuthType, SshAuthTypes.PublicKeyFile, StringComparison.Ordinal))
                    {
                        effectiveKeyPath = clonedCredential.PrivateKeyPath;
                    }
                }

                return new CliSshSessionHandle(
                    _sshExecutablePath,
                    _askPassHelperPath,
                    _jobObject,
                    request,
                    pinnedKnownHosts,
                    clonedCredential,
                    effectiveKeyPath,
                    ephemeralKeyPath);
            }
            catch
            {
                pinnedKnownHosts.Dispose();
                if (clonedCredential != null)
                {
                    clonedCredential.ZeroizeAndDispose();
                }
                NativeProcessSupport.SecureDeleteFile(ephemeralKeyPath);
                throw;
            }
        }

        public void Dispose()
        {
            if (_disposed)
            {
                return;
            }
            _disposed = true;
            _jobObject.Dispose();
        }
    }

    /// <summary>
    /// 单个基于系统 ssh.exe 的远程会话句柄实现。
    /// 支持 ConPTY 交互式 Shell（支持 ResizePseudoConsole）、管道回退及结构化 exec。
    /// </summary>
    internal sealed class CliSshSessionHandle : ISshSessionHandle
    {
        private readonly string _sshExecutablePath;
        private readonly string _askPassHelperPath;
        private readonly ChildProcessJobObject _jobObject;
        private readonly SshConnectRequest _request;
        private readonly PinnedKnownHostsFile _pinnedKnownHosts;
        private readonly SshCredentialMaterial _credential;
        private readonly string _identityFilePath;
        private readonly string _ephemeralKeyPath;
        private readonly object _sync = new object();

        private ConPtyProcess _conPtyProcess;
        private Process _pipeShellProcess;
        private AskPassPipeServer _shellAskPass;
        private bool _supportsPtyResize;
        private bool _disposed;

        public CliSshSessionHandle(
            string sshExecutablePath,
            string askPassHelperPath,
            ChildProcessJobObject jobObject,
            SshConnectRequest request,
            PinnedKnownHostsFile pinnedKnownHosts,
            SshCredentialMaterial credential,
            string identityFilePath,
            string ephemeralKeyPath)
        {
            _sshExecutablePath = sshExecutablePath;
            _askPassHelperPath = askPassHelperPath;
            _jobObject = jobObject;
            _request = request;
            _pinnedKnownHosts = pinnedKnownHosts;
            _credential = credential;
            _identityFilePath = identityFilePath;
            _ephemeralKeyPath = ephemeralKeyPath;
        }

        public string VerifiedHostFingerprint
        {
            get { return _pinnedKnownHosts.VerifiedFingerprint; }
        }

        public bool IsShellRunning
        {
            get
            {
                lock (_sync)
                {
                    if (_disposed)
                    {
                        return false;
                    }
                    if (_conPtyProcess != null)
                    {
                        return _conPtyProcess.IsRunning;
                    }
                    if (_pipeShellProcess != null)
                    {
                        try { return !_pipeShellProcess.HasExited; } catch { return false; }
                    }
                    return false;
                }
            }
        }

        public bool SupportsPtyResize
        {
            get { return _supportsPtyResize; }
        }

        public void StartShell(int columns, int rows)
        {
            lock (_sync)
            {
                EnsureNotDisposed();
                if (_conPtyProcess != null || _pipeShellProcess != null)
                {
                    throw new InvalidOperationException("当前会话的交互式 Shell 已经启动");
                }

                Dictionary<string, string> extraEnv;
                bool useAskPass = TryCreateAskPass(out _shellAskPass, out extraEnv);

                bool useConPty = _request.UseConPtyIfAvailable && NativeProcessSupport.IsConPtySupported();
                List<string> args = Win32ArgvFormatter.BuildSshArguments(
                    _request,
                    _pinnedKnownHosts.FilePath,
                    _identityFilePath,
                    useAskPass,
                    true,
                    useConPty,
                    null);
                string joinedArgs = Win32ArgvFormatter.Join(args);

                if (useConPty)
                {
                    _conPtyProcess = ConPtyProcess.Start(_sshExecutablePath, joinedArgs, extraEnv, columns, rows, _jobObject);
                    _supportsPtyResize = true;
                }
                else
                {
                    ProcessStartInfo psi = CreateBaseStartInfo(joinedArgs, extraEnv);
                    Process process = Process.Start(psi);
                    if (process == null)
                    {
                        throw new InvalidOperationException("启动 ssh 进程失败");
                    }
                    _jobObject.AssignProcess(process);
                    _pipeShellProcess = process;
                    _supportsPtyResize = false;
                }
            }
        }

        public void WriteShell(byte[] buffer, int offset, int count)
        {
            Stream targetStream;
            lock (_sync)
            {
                EnsureNotDisposed();
                if (_conPtyProcess != null)
                {
                    targetStream = _conPtyProcess.InputStream;
                }
                else if (_pipeShellProcess != null)
                {
                    targetStream = _pipeShellProcess.StandardInput.BaseStream;
                }
                else
                {
                    throw new InvalidOperationException("交互式 Shell 尚未启动");
                }
            }

            targetStream.Write(buffer, offset, count);
            targetStream.Flush();
        }

        public int ReadShell(byte[] buffer, int offset, int count, CancellationToken cancellationToken)
        {
            Stream sourceStream;
            lock (_sync)
            {
                if (_disposed)
                {
                    return 0;
                }
                if (_conPtyProcess != null)
                {
                    sourceStream = _conPtyProcess.OutputStream;
                }
                else if (_pipeShellProcess != null)
                {
                    sourceStream = _pipeShellProcess.StandardOutput.BaseStream;
                }
                else
                {
                    return 0;
                }
            }

            cancellationToken.ThrowIfCancellationRequested();
            try
            {
                return sourceStream.Read(buffer, offset, count);
            }
            catch (ObjectDisposedException)
            {
                return 0;
            }
            catch (IOException)
            {
                if (_disposed || cancellationToken.IsCancellationRequested)
                {
                    return 0;
                }
                return 0;
            }
        }

        public bool ResizeShell(int columns, int rows)
        {
            lock (_sync)
            {
                EnsureNotDisposed();
                if (_conPtyProcess != null)
                {
                    return _conPtyProcess.Resize(columns, rows);
                }
                return false;
            }
        }

        public SshExecResult ExecuteStructured(
            string remoteCommand,
            int maxOutputBytes,
            int maxChunkBytes,
            SshOutputChunkCallback onChunk,
            CancellationToken cancellationToken)
        {
            EnsureNotDisposed();
            Stopwatch sw = Stopwatch.StartNew();

            AskPassPipeServer askPass = null;
            Process process = null;
            CancellationTokenRegistration cancelReg = default(CancellationTokenRegistration);

            long sequenceCounter = 0;
            long totalBytes = 0;
            int truncatedFlag = 0;
            object emitLock = new object();

            try
            {
                Dictionary<string, string> extraEnv;
                bool useAskPass = TryCreateAskPass(out askPass, out extraEnv);

                List<string> args = Win32ArgvFormatter.BuildSshArguments(
                    _request,
                    _pinnedKnownHosts.FilePath,
                    _identityFilePath,
                    useAskPass,
                    false,
                    false,
                    remoteCommand);

                ProcessStartInfo psi = CreateBaseStartInfo(Win32ArgvFormatter.Join(args), extraEnv);
                process = Process.Start(psi);
                if (process == null)
                {
                    throw new InvalidOperationException("启动 ssh exec 子进程失败");
                }

                _jobObject.AssignProcess(process);

                try { process.StandardInput.Close(); } catch { }

                // 取消或超时时立即终止 ssh.exe 子进程，释放管道阻塞
                Process capturedProcess = process;
                cancelReg = cancellationToken.Register(delegate
                {
                    KillProcessQuietly(capturedProcess);
                });

                Exception readError = null;
                Thread stdoutThread = new Thread(new ThreadStart(delegate
                {
                    try
                    {
                        PumpStreamToChunks(
                            capturedProcess.StandardOutput.BaseStream,
                            StreamChannels.Stdout,
                            maxOutputBytes,
                            maxChunkBytes,
                            emitLock,
                            ref totalBytes,
                            ref sequenceCounter,
                            ref truncatedFlag,
                            onChunk,
                            cancellationToken);
                    }
                    catch (Exception ex)
                    {
                        readError = ex;
                    }
                }));

                Thread stderrThread = new Thread(new ThreadStart(delegate
                {
                    try
                    {
                        PumpStreamToChunks(
                            capturedProcess.StandardError.BaseStream,
                            StreamChannels.Stderr,
                            maxOutputBytes,
                            maxChunkBytes,
                            emitLock,
                            ref totalBytes,
                            ref sequenceCounter,
                            ref truncatedFlag,
                            onChunk,
                            cancellationToken);
                    }
                    catch (Exception ex)
                    {
                        readError = ex;
                    }
                }));

                stdoutThread.IsBackground = true;
                stderrThread.IsBackground = true;
                stdoutThread.Start();
                stderrThread.Start();

                while (!process.WaitForExit(100))
                {
                    if (cancellationToken.IsCancellationRequested)
                    {
                        KillProcessQuietly(process);
                        break;
                    }
                }

                stdoutThread.Join(3000);
                stderrThread.Join(3000);
                sw.Stop();

                SshExecResult result = new SshExecResult();
                result.DurationMs = sw.ElapsedMilliseconds;
                result.LastSequence = Interlocked.Read(ref sequenceCounter);
                result.Truncated = Interlocked.CompareExchange(ref truncatedFlag, 0, 0) != 0;
                result.Cancelled = cancellationToken.IsCancellationRequested;
                result.TimedOut = false;

                try
                {
                    result.ExitCode = process.HasExited ? process.ExitCode : -1;
                }
                catch
                {
                    result.ExitCode = -1;
                }

                if (readError != null && !cancellationToken.IsCancellationRequested)
                {
                    throw new IOException("读取 ssh exec 输出流失败", readError);
                }

                return result;
            }
            finally
            {
                try { cancelReg.Dispose(); } catch { }
                if (process != null)
                {
                    KillProcessQuietly(process);
                    try { process.Dispose(); } catch { }
                }
                if (askPass != null)
                {
                    askPass.Dispose();
                }
            }
        }

        private static void PumpStreamToChunks(
            Stream stream,
            string channel,
            int maxOutputBytes,
            int maxChunkBytes,
            object emitLock,
            ref long totalBytes,
            ref long sequenceCounter,
            ref int truncatedFlag,
            SshOutputChunkCallback onChunk,
            CancellationToken cancellationToken)
        {
            int chunkLimit = Math.Max(16, maxChunkBytes);
            byte[] readBuf = new byte[Math.Min(4096, chunkLimit)];
            Decoder decoder = Encoding.UTF8.GetDecoder();
            char[] charBuf = new char[Encoding.UTF8.GetMaxCharCount(readBuf.Length)];

            while (!cancellationToken.IsCancellationRequested)
            {
                int read;
                try
                {
                    read = stream.Read(readBuf, 0, readBuf.Length);
                }
                catch (IOException)
                {
                    break;
                }
                catch (ObjectDisposedException)
                {
                    break;
                }

                if (read <= 0)
                {
                    break;
                }

                long afterTotal = Interlocked.Add(ref totalBytes, read);
                int usableBytes = read;
                if (maxOutputBytes > 0 && afterTotal > maxOutputBytes)
                {
                    Interlocked.Exchange(ref truncatedFlag, 1);
                    long overflow = afterTotal - maxOutputBytes;
                    usableBytes = (int)Math.Max(0, read - overflow);
                }

                if (usableBytes <= 0)
                {
                    continue;
                }

                int charCount = decoder.GetChars(readBuf, 0, usableBytes, charBuf, 0, false);
                if (charCount <= 0)
                {
                    continue;
                }

                string text = new string(charBuf, 0, charCount);
                List<string> pieces = FrameCodec.SplitUtf8SafeChunks(text, chunkLimit);
                for (int i = 0; i < pieces.Count; i++)
                {
                    lock (emitLock)
                    {
                        long seq = Interlocked.Increment(ref sequenceCounter);
                        if (onChunk != null)
                        {
                            onChunk(channel, pieces[i], seq);
                        }
                    }
                }
            }
        }

        private ProcessStartInfo CreateBaseStartInfo(string arguments, Dictionary<string, string> extraEnv)
        {
            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = _sshExecutablePath;
            psi.Arguments = arguments;
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.RedirectStandardInput = true;
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;

            if (extraEnv != null)
            {
                foreach (KeyValuePair<string, string> kv in extraEnv)
                {
                    psi.EnvironmentVariables[kv.Key] = kv.Value;
                }
            }

            return psi;
        }

        private bool TryCreateAskPass(out AskPassPipeServer server, out Dictionary<string, string> env)
        {
            server = null;
            env = null;

            if (_credential == null)
            {
                return false;
            }

            char[] secret = null;
            if (string.Equals(_credential.AuthType, SshAuthTypes.Password, StringComparison.Ordinal))
            {
                secret = _credential.PasswordChars;
            }
            else if (_credential.PassphraseChars != null && _credential.PassphraseChars.Length > 0)
            {
                secret = _credential.PassphraseChars;
            }

            if (secret == null || secret.Length == 0)
            {
                return false;
            }

            if (string.IsNullOrWhiteSpace(_askPassHelperPath) || !File.Exists(_askPassHelperPath))
            {
                throw new InvalidOperationException("口令或加密私钥认证需要可用的 sshld 辅助程序路径以支持一次性命名管道 SSH_ASKPASS");
            }

            server = new AskPassPipeServer(secret);
            env = server.BuildChildEnvironment(_askPassHelperPath);
            return true;
        }

        private static void KillProcessQuietly(Process process)
        {
            if (process == null)
            {
                return;
            }
            try
            {
                if (!process.HasExited)
                {
                    process.Kill();
                }
            }
            catch
            {
                // 进程可能已退出
            }
        }

        private void EnsureNotDisposed()
        {
            if (_disposed)
            {
                throw new ObjectDisposedException("CliSshSessionHandle");
            }
        }

        public void Dispose()
        {
            ConPtyProcess conPty;
            Process pipeProc;
            AskPassPipeServer askPass;

            lock (_sync)
            {
                if (_disposed)
                {
                    return;
                }
                _disposed = true;
                conPty = _conPtyProcess;
                _conPtyProcess = null;
                pipeProc = _pipeShellProcess;
                _pipeShellProcess = null;
                askPass = _shellAskPass;
                _shellAskPass = null;
            }

            if (conPty != null)
            {
                conPty.Dispose();
            }

            if (pipeProc != null)
            {
                KillProcessQuietly(pipeProc);
                try { pipeProc.Dispose(); } catch { }
            }

            if (askPass != null)
            {
                askPass.Dispose();
            }

            _pinnedKnownHosts.Dispose();
            NativeProcessSupport.SecureDeleteFile(_ephemeralKeyPath);

            if (_credential != null)
            {
                _credential.ZeroizeAndDispose();
            }
        }
    }
}
