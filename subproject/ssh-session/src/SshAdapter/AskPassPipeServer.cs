using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Threading;
using SshSession.Shared.Security;

namespace SshSession.SshAdapter
{
    /// <summary>
    /// 一次性本机命名管道 SSH_ASKPASS 服务端与子进程客户端。
    /// 安全逻辑：
    /// 1. 仅允许当前用户 SID 访问命名管道；
    /// 2. 客户端必须先提交通过受限环境变量下发的一次性随机 nonce，校验通过后仅下发一次口令；
    /// 3. 口令绝不写入命令行参数、临时文件或任何日志，传输完成后立即清零内存并销毁管道。
    /// </summary>
    public sealed class AskPassPipeServer : IDisposable
    {
        public const string AskPassPipeEnv = "SSHLD_ASKPASS_PIPE";
        public const string AskPassNonceEnv = "SSHLD_ASKPASS_NONCE";

        private readonly string _pipeName;
        private readonly string _nonce;
        private byte[] _secretBytes;
        private readonly CancellationTokenSource _cts;
        private readonly Thread _workerThread;
        private NamedPipeServerStream _pipeServer;
        private bool _disposed;

        public AskPassPipeServer(char[] secretChars)
        {
            if (secretChars == null || secretChars.Length == 0)
            {
                throw new ArgumentException("口令内容不能为空", "secretChars");
            }

            _pipeName = "sshld-askpass-" + Guid.NewGuid().ToString("N");
            _nonce = GenerateRandomHex(32);
            _secretBytes = Encoding.UTF8.GetBytes(secretChars);
            _cts = new CancellationTokenSource();

            PipeSecurity security = new PipeSecurity();
            WindowsIdentity current = WindowsIdentity.GetCurrent();
            if (current != null && current.User != null)
            {
                security.AddAccessRule(new PipeAccessRule(
                    current.User,
                    PipeAccessRights.ReadWrite,
                    AccessControlType.Allow));
            }

            _pipeServer = new NamedPipeServerStream(
                _pipeName,
                PipeDirection.InOut,
                1,
                PipeTransmissionMode.Byte,
                PipeOptions.Asynchronous,
                256,
                4096,
                security);

            _workerThread = new Thread(ServeOnce);
            _workerThread.IsBackground = true;
            _workerThread.Name = "sshld-askpass-pipe";
            _workerThread.Start();
        }

        /// <summary>构造提供给 OpenSSH 子进程的 SSH_ASKPASS 环境变量字典。</summary>
        public Dictionary<string, string> BuildChildEnvironment(string helperExecutablePath)
        {
            Dictionary<string, string> env = new Dictionary<string, string>(StringComparer.Ordinal);
            env["SSH_ASKPASS"] = helperExecutablePath;
            env["SSH_ASKPASS_REQUIRE"] = "force";
            env["DISPLAY"] = "sshld:0";
            env[AskPassPipeEnv] = _pipeName;
            env[AskPassNonceEnv] = _nonce;
            return env;
        }

        /// <summary>供 sshld 自身以 SSH_ASKPASS 子进程模式调用：向管道提交 nonce 并仅将口令输出到 stdout。</summary>
        public static int RunAskPassClient()
        {
            string pipeName = Environment.GetEnvironmentVariable(AskPassPipeEnv);
            string nonce = Environment.GetEnvironmentVariable(AskPassNonceEnv);
            if (string.IsNullOrWhiteSpace(pipeName) || string.IsNullOrWhiteSpace(nonce))
            {
                return 2;
            }

            byte[] buffer = null;
            try
            {
                using (NamedPipeClientStream client = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut))
                {
                    client.Connect(5000);

                    byte[] nonceBytes = Encoding.UTF8.GetBytes(nonce + "\n");
                    client.Write(nonceBytes, 0, nonceBytes.Length);
                    client.Flush();

                    using (MemoryStream ms = new MemoryStream())
                    {
                        byte[] chunk = new byte[512];
                        int read;
                        while ((read = client.Read(chunk, 0, chunk.Length)) > 0)
                        {
                            ms.Write(chunk, 0, read);
                            if (ms.Length > 8192)
                            {
                                return 3;
                            }
                        }

                        buffer = ms.ToArray();
                        string secret = Encoding.UTF8.GetString(buffer);
                        Console.Out.Write(secret);
                        Console.Out.Flush();
                    }
                }
                return 0;
            }
            catch
            {
                return 1;
            }
            finally
            {
                CryptoHelper.Zeroize(buffer);
            }
        }

        private void ServeOnce()
        {
            try
            {
                IAsyncResult waitResult = _pipeServer.BeginWaitForConnection(null, null);
                WaitHandle[] handles = new WaitHandle[] { waitResult.AsyncWaitHandle, _cts.Token.WaitHandle };
                int signaled = WaitHandle.WaitAny(handles, 30000);
                if (signaled != 0 || _cts.IsCancellationRequested)
                {
                    return;
                }

                _pipeServer.EndWaitForConnection(waitResult);

                byte[] reqBuf = new byte[256];
                int total = 0;
                while (total < reqBuf.Length)
                {
                    int r = _pipeServer.Read(reqBuf, total, 1);
                    if (r <= 0)
                    {
                        break;
                    }
                    if (reqBuf[total] == (byte)'\n')
                    {
                        break;
                    }
                    total++;
                }

                string suppliedNonce = Encoding.UTF8.GetString(reqBuf, 0, total).Trim();
                if (!CryptoHelper.FixedTimeEquals(suppliedNonce, _nonce))
                {
                    return;
                }

                if (_secretBytes != null)
                {
                    _pipeServer.Write(_secretBytes, 0, _secretBytes.Length);
                    _pipeServer.Flush();
                    _pipeServer.WaitForPipeDrain();
                }
            }
            catch
            {
                // 客户端关闭或超时时静默退出并清理凭据
            }
            finally
            {
                CryptoHelper.Zeroize(_secretBytes);
                _secretBytes = null;
                ClosePipeQuietly();
            }
        }

        private void ClosePipeQuietly()
        {
            NamedPipeServerStream pipe = Interlocked.Exchange(ref _pipeServer, null);
            if (pipe != null)
            {
                try { pipe.Dispose(); } catch { }
            }
        }

        private static string GenerateRandomHex(int byteCount)
        {
            byte[] bytes = new byte[byteCount];
            using (RNGCryptoServiceProvider rng = new RNGCryptoServiceProvider())
            {
                rng.GetBytes(bytes);
            }

            StringBuilder sb = new StringBuilder(byteCount * 2);
            for (int i = 0; i < bytes.Length; i++)
            {
                sb.Append(bytes[i].ToString("x2"));
            }
            return sb.ToString();
        }

        public void Dispose()
        {
            if (_disposed)
            {
                return;
            }
            _disposed = true;
            try { _cts.Cancel(); } catch { }
            ClosePipeQuietly();
            CryptoHelper.Zeroize(_secretBytes);
            _secretBytes = null;
            try { _cts.Dispose(); } catch { }
        }
    }
}
