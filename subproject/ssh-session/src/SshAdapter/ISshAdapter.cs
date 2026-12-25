using System;
using System.Threading;
using SshSession.Shared.Security;

namespace SshSession.SshAdapter
{
    /// <summary>
    /// 远程 SSH 认证材料类型。
    /// </summary>
    public static class SshAuthTypes
    {
        public const string PublicKeyFile = "publickey_file";
        public const string PublicKeyContent = "publickey_content";
        public const string Password = "password";
    }

    /// <summary>
    /// 解析后的临时 SSH 凭据材料，使用完毕必须在 finally 中调用 ZeroizeAndDispose 清理敏感内存。
    /// </summary>
    public sealed class SshCredentialMaterial : IDisposable
    {
        private bool _disposed;

        public string AuthType { get; set; }
        public string SourceScheme { get; set; }
        public string PrivateKeyPath { get; set; }
        public byte[] PrivateKeyBytes { get; set; }
        public char[] PassphraseChars { get; set; }
        public char[] PasswordChars { get; set; }

        /// <summary>安全拷贝一份凭据副本，供会话生命周期独立持有并在结束时清零。</summary>
        public SshCredentialMaterial Clone()
        {
            SshCredentialMaterial copy = new SshCredentialMaterial();
            copy.AuthType = AuthType;
            copy.SourceScheme = SourceScheme;
            copy.PrivateKeyPath = PrivateKeyPath;
            if (PrivateKeyBytes != null)
            {
                copy.PrivateKeyBytes = new byte[PrivateKeyBytes.Length];
                Buffer.BlockCopy(PrivateKeyBytes, 0, copy.PrivateKeyBytes, 0, PrivateKeyBytes.Length);
            }
            if (PassphraseChars != null)
            {
                copy.PassphraseChars = new char[PassphraseChars.Length];
                Array.Copy(PassphraseChars, copy.PassphraseChars, PassphraseChars.Length);
            }
            if (PasswordChars != null)
            {
                copy.PasswordChars = new char[PasswordChars.Length];
                Array.Copy(PasswordChars, copy.PasswordChars, PasswordChars.Length);
            }
            return copy;
        }

        public void ZeroizeAndDispose()
        {
            Dispose();
        }

        public void Dispose()
        {
            if (_disposed)
            {
                return;
            }

            _disposed = true;
            CryptoHelper.Zeroize(PrivateKeyBytes);
            CryptoHelper.Zeroize(PassphraseChars);
            CryptoHelper.Zeroize(PasswordChars);
            PrivateKeyBytes = null;
            PassphraseChars = null;
            PasswordChars = null;
            PrivateKeyPath = null;
        }
    }

    /// <summary>
    /// 远程 SSH 连接请求参数（仅由 Sshld.Server 构造，客户端无权指定主机或凭据）。
    /// </summary>
    public sealed class SshConnectRequest
    {
        public string TargetId { get; set; }
        public string Host { get; set; }
        public int Port { get; set; }
        public string Username { get; set; }
        public SshCredentialMaterial Credential { get; set; }
        public string ExpectedHostKeySha256 { get; set; }
        public string KnownHostsPath { get; set; }
        public int ConnectTimeoutMs { get; set; }
        public int ServerAliveIntervalSeconds { get; set; }
        public int ServerAliveCountMax { get; set; }
        public bool UseConPtyIfAvailable { get; set; }

        public SshConnectRequest()
        {
            Port = 22;
            ConnectTimeoutMs = 15000;
            ServerAliveIntervalSeconds = 30;
            ServerAliveCountMax = 3;
            UseConPtyIfAvailable = true;
        }
    }

    /// <summary>
    /// 结构化命令执行结果摘要。
    /// </summary>
    public sealed class SshExecResult
    {
        public int ExitCode { get; set; }
        public bool TimedOut { get; set; }
        public bool Cancelled { get; set; }
        public bool Truncated { get; set; }
        public long LastSequence { get; set; }
        public long DurationMs { get; set; }
    }

    /// <summary>
    /// 主机密钥校验失败异常（未知主机或指纹不匹配）。
    /// </summary>
    public sealed class HostKeyMismatchException : Exception
    {
        public HostKeyMismatchException(string message)
            : base(message)
        {
        }
    }

    /// <summary>
    /// 流式输出块回调委托（用于 exec 分块推送）。
    /// </summary>
    public delegate void SshOutputChunkCallback(string channel, string data, long sequence);

    /// <summary>
    /// 单个受管远程 SSH 会话句柄抽象。
    /// </summary>
    public interface ISshSessionHandle : IDisposable
    {
        string VerifiedHostFingerprint { get; }
        bool IsShellRunning { get; }
        bool SupportsPtyResize { get; }

        /// <summary>启动交互式远程 Shell。</summary>
        void StartShell(int columns, int rows);

        /// <summary>向交互式 Shell 写入 UTF-8 字节。</summary>
        void WriteShell(byte[] buffer, int offset, int count);

        /// <summary>从交互式 Shell 读取输出字节，返回 0 表示远端 EOF。</summary>
        int ReadShell(byte[] buffer, int offset, int count, CancellationToken cancellationToken);

        /// <summary>调整远程伪终端窗口尺寸；不支持原生调整时返回 false。</summary>
        bool ResizeShell(int columns, int rows);

        /// <summary>以结构化安全命令执行单次远端命令并分块回传输出。</summary>
        SshExecResult ExecuteStructured(
            string remoteCommand,
            int maxOutputBytes,
            int maxChunkBytes,
            SshOutputChunkCallback onChunk,
            CancellationToken cancellationToken);
    }

    /// <summary>
    /// 远程 SSH 传输适配器抽象，仅允许由 Sshld.Server 引用与调用。
    /// </summary>
    public interface ISshAdapter : IDisposable
    {
        ISshSessionHandle Connect(SshConnectRequest request);
    }
}
