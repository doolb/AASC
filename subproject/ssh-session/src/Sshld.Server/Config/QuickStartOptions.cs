using System;
using System.Globalization;
using System.IO;
using System.Net;
using System.Text;
using System.Threading;
using SshSession.Server.Security;
using SshSession.Shared.Protocol;
using SshSession.Shared.Security;
using SshSession.SshAdapter;

namespace SshSession.Server.Config
{
    /// <summary>
    /// sshld 极简快速启动参数：sshld &lt;管道名&gt; [-P|-p &lt;SSH端口&gt;] &lt;帐号&gt;@&lt;地址&gt; [选项]。
    /// 管道名支持任意字母/数字组合（例如 dev 或 2233），不监听任何网络端口。
    /// </summary>
    public sealed class QuickStartOptions
    {
        public string PipeName { get; set; }
        public int RemotePort { get; set; }
        public string RemoteUser { get; set; }
        public string RemoteHost { get; set; }
        public string IdentityFilePath { get; set; }
        public string KnownHostsPath { get; set; }
        public string ExpectedHostKeySha256 { get; set; }
        public string SshExecutablePath { get; set; }
        public bool PromptPassword { get; set; }
        public bool AllowLoopback { get; set; }
        public bool AllowSandboxClients { get; set; }
        public int LoginTimeoutMs { get; set; }

        public QuickStartOptions()
        {
            RemotePort = 22;
            AllowLoopback = true; // 快速模式由服务端命令行显式指定目标，默认允许环回（如 localhost 端口转发），仍拦截云元数据网段
            AllowSandboxClients = true; // 默认允许本机低完整性/AppContainer/受限令牌沙盒中的 sshl 连接（仍拒绝 NETWORK）
            LoginTimeoutMs = 20000;
        }

        /// <summary>判断命令行参数是否为快速启动模式（首个参数不以 '-' 开头，即管道名）。</summary>
        public static bool IsQuickStartInvocation(string[] args)
        {
            if (args == null || args.Length < 2)
            {
                return false;
            }
            string first = args[0];
            return !string.IsNullOrWhiteSpace(first) && !first.StartsWith("-", StringComparison.Ordinal);
        }

        /// <summary>解析 sshld &lt;管道名&gt; [-P|-p &lt;SSH端口&gt;] &lt;帐号&gt;@&lt;地址&gt; 及可选安全参数。</summary>
        public static QuickStartOptions Parse(string[] args)
        {
            if (args == null || args.Length < 2)
            {
                throw new ArgumentException("用法: sshld <管道名> [-P|-p <远程SSH端口>] <帐号>@<地址> [-i <私钥>] [--password] [--known-hosts <路径>] [--host-key <SHA256:...>]");
            }

            QuickStartOptions opts = new QuickStartOptions();
            opts.PipeName = ProtocolConstants.NormalizePipeName(args[0]);

            string userAtHost = null;
            for (int i = 1; i < args.Length; i++)
            {
                string arg = args[i];
                if (string.Equals(arg, "-P", StringComparison.Ordinal) ||
                    string.Equals(arg, "-p", StringComparison.Ordinal))
                {
                    if (i + 1 >= args.Length) throw new ArgumentException(arg + " 后必须指定远程 SSH 端口号");
                    int remotePort;
                    if (!int.TryParse(args[++i], NumberStyles.None, CultureInfo.InvariantCulture, out remotePort) ||
                        remotePort < 1 || remotePort > 65535)
                    {
                        throw new ArgumentException("远程 SSH 端口必须在 1-65535 范围内");
                    }
                    opts.RemotePort = remotePort;
                }
                else if (string.Equals(arg, "-i", StringComparison.Ordinal))
                {
                    if (i + 1 >= args.Length) throw new ArgumentException("-i 后必须指定私钥文件路径");
                    opts.IdentityFilePath = args[++i];
                }
                else if (string.Equals(arg, "--known-hosts", StringComparison.OrdinalIgnoreCase))
                {
                    if (i + 1 >= args.Length) throw new ArgumentException("--known-hosts 后必须指定文件路径");
                    opts.KnownHostsPath = args[++i];
                }
                else if (string.Equals(arg, "--host-key", StringComparison.OrdinalIgnoreCase))
                {
                    if (i + 1 >= args.Length) throw new ArgumentException("--host-key 后必须指定 SHA256:... 指纹");
                    opts.ExpectedHostKeySha256 = args[++i];
                }
                else if (string.Equals(arg, "--ssh-path", StringComparison.OrdinalIgnoreCase))
                {
                    if (i + 1 >= args.Length) throw new ArgumentException("--ssh-path 后必须指定 ssh 可执行文件路径");
                    opts.SshExecutablePath = args[++i];
                }
                else if (string.Equals(arg, "--password", StringComparison.OrdinalIgnoreCase))
                {
                    opts.PromptPassword = true;
                }
                else if (string.Equals(arg, "--allow-loopback", StringComparison.OrdinalIgnoreCase))
                {
                    opts.AllowLoopback = true;
                }
                else if (string.Equals(arg, "--deny-loopback", StringComparison.OrdinalIgnoreCase))
                {
                    opts.AllowLoopback = false;
                }
                else if (string.Equals(arg, "--strict-acl", StringComparison.OrdinalIgnoreCase))
                {
                    opts.AllowSandboxClients = false;
                }
                else if (arg.StartsWith("-", StringComparison.Ordinal))
                {
                    throw new ArgumentException("未知参数: " + arg);
                }
                else
                {
                    if (userAtHost != null)
                    {
                        throw new ArgumentException("检测到多余位置参数: " + arg);
                    }
                    userAtHost = arg;
                }
            }

            if (string.IsNullOrWhiteSpace(userAtHost))
            {
                throw new ArgumentException("缺少远程目标参数 <帐号>@<地址>");
            }

            int atIdx = userAtHost.IndexOf('@');
            if (atIdx <= 0 || atIdx == userAtHost.Length - 1 || userAtHost.IndexOf('@', atIdx + 1) >= 0)
            {
                throw new ArgumentException("远程目标格式必须为 <帐号>@<地址>，当前值: " + userAtHost);
            }

            opts.RemoteUser = userAtHost.Substring(0, atIdx).Trim();
            opts.RemoteHost = userAtHost.Substring(atIdx + 1).Trim();

            Win32ArgvFormatter.ValidateUsername(opts.RemoteUser);
            HostKeyVerifier.ValidateHostAndPort(opts.RemoteHost, opts.RemotePort);

            if (string.IsNullOrWhiteSpace(opts.KnownHostsPath))
            {
                opts.KnownHostsPath = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                    @".ssh\known_hosts");
            }

            return opts;
        }
    }

    /// <summary>前置远程 SSH 登录验证通过后生成的服务端启动上下文。</summary>
    public sealed class QuickStartBootstrapResult : IDisposable
    {
        public ServerConfig Config { get; set; }
        public string VerifiedRemoteHostFingerprint { get; set; }
        private SshCredentialMaterial _retainedCredential;
        private bool _disposed;

        internal QuickStartBootstrapResult(SshCredentialMaterial retainedCredential)
        {
            _retainedCredential = retainedCredential;
        }

        public void Dispose()
        {
            if (_disposed) return;
            _disposed = true;
            if (_retainedCredential != null)
            {
                _retainedCredential.ZeroizeAndDispose();
                _retainedCredential = null;
            }
            if (Config != null && Config.InMemoryCredentials != null)
            {
                Config.InMemoryCredentials.Clear();
            }
        }
    }

    /// <summary>
    /// 快速启动模式引导器：
    /// 只有远程 SSH 登录验证成功后才生成本机命名管道服务配置；
    /// 登录失败立即清零内存凭据并退出，严禁创建本机命名管道。
    /// </summary>
    public static class QuickStartBootstrapper
    {
        /// <summary>执行前置远程 SSH 登录验证；仅在登录验证通过后返回可启动的 ServerConfig。</summary>
        public static QuickStartBootstrapResult AuthenticateAndBuildServerConfig(
            QuickStartOptions opts,
            ISshAdapter sshAdapter,
            Func<string, char[]> passwordReader,
            Func<string, IPAddress[]> dnsResolver)
        {
            if (opts == null) throw new ArgumentNullException("opts");
            if (sshAdapter == null) throw new ArgumentNullException("sshAdapter");

            TargetConfig target = new TargetConfig();
            target.TargetId = "default";
            target.DisplayName = opts.RemoteUser + "@" + opts.RemoteHost + ":" + opts.RemotePort.ToString(CultureInfo.InvariantCulture);
            target.Host = opts.RemoteHost;
            target.Port = opts.RemotePort;
            target.Username = opts.RemoteUser;
            target.CredentialRef = "inmem:default";
            target.ExpectedHostKeySha256 = opts.ExpectedHostKeySha256;
            target.KnownHostsPath = opts.KnownHostsPath;
            target.AllowLoopback = opts.AllowLoopback;
            target.AllowPrivateNetwork = true;
            target.Enabled = true;

            ServerConfig baseCfg = new ServerConfig();
            OutboundTargetPolicy policy = new OutboundTargetPolicy(new TargetConfig[] { target }, baseCfg.BlockedCidrs, dnsResolver);
            policy.ValidateOutboundDestination(target);

            SshCredentialMaterial credential = ResolveCredentialForQuickStart(opts, passwordReader);
            string verifiedFingerprint;

            try
            {
                // 前置远程 SSH 登录验证（含 HostKeyVerifier 严格校验与超时保护）
                SshConnectRequest connectReq = new SshConnectRequest();
                connectReq.TargetId = target.TargetId;
                connectReq.Host = target.Host;
                connectReq.Port = target.Port;
                connectReq.Username = target.Username;
                connectReq.Credential = credential;
                connectReq.ExpectedHostKeySha256 = target.ExpectedHostKeySha256;
                connectReq.KnownHostsPath = target.KnownHostsPath;
                connectReq.ConnectTimeoutMs = Math.Min(15000, opts.LoginTimeoutMs);
                connectReq.UseConPtyIfAvailable = false;

                using (ISshSessionHandle handle = sshAdapter.Connect(connectReq))
                {
                    verifiedFingerprint = handle.VerifiedHostFingerprint;
                    string probeCmd = PosixCommandFormatter.FormatStructured("true", new string[0], null, 4, 64);

                    StringBuilder stderrPreview = new StringBuilder();
                    CancellationTokenSource cts = new CancellationTokenSource();
                    Timer timer = null;
                    try
                    {
                        timer = new Timer(delegate
                        {
                            try { cts.Cancel(); } catch { }
                        }, null, opts.LoginTimeoutMs, Timeout.Infinite);

                        SshExecResult probeResult = handle.ExecuteStructured(
                            probeCmd,
                            4096,
                            1024,
                            delegate(string channel, string data, long seq)
                            {
                                if (string.Equals(channel, StreamChannels.Stderr, StringComparison.Ordinal) &&
                                    stderrPreview.Length < 200 && !string.IsNullOrEmpty(data))
                                {
                                    stderrPreview.Append(data);
                                }
                            },
                            cts.Token);

                        if (probeResult.TimedOut || probeResult.Cancelled || probeResult.ExitCode != 0)
                        {
                            string detail = LogRedactor.RedactText(stderrPreview.ToString().Trim(), 160);
                            string reason = probeResult.TimedOut || probeResult.Cancelled
                                ? "远程 SSH 登录超时"
                                : ("远程 SSH 登录被拒绝 (exitCode=" + probeResult.ExitCode + ")" +
                                   (string.IsNullOrEmpty(detail) ? string.Empty : (": " + detail)));
                            throw new InvalidOperationException(reason);
                        }
                    }
                    finally
                    {
                        if (timer != null) { try { timer.Dispose(); } catch { } }
                        try { cts.Dispose(); } catch { }
                    }
                }
            }
            catch
            {
                // 登录失败立即清零内存凭据，绝不开启本机命名管道服务
                credential.ZeroizeAndDispose();
                throw;
            }

            try
            {
                ServerConfig config = new ServerConfig();
                config.ServerId = opts.PipeName;
                config.PipeName = opts.PipeName;
                config.AllowSandboxClients = opts.AllowSandboxClients;
                config.SshExecutablePath = opts.SshExecutablePath;
                config.KnownHostsPath = opts.KnownHostsPath;
                config.AllowDevPlaintextCredentials = false;
                config.Targets.Add(target);
                config.InMemoryCredentials["default"] = credential;

                PrincipalConfig principal = new PrincipalConfig();
                principal.ClientId = ProtocolConstants.DefaultLocalPrincipalId;
                principal.PrincipalId = ProtocolConstants.DefaultLocalPrincipalId;
                principal.AllowedTargets.Add("default");
                config.Principals.Add(principal);

                QuickStartBootstrapResult result = new QuickStartBootstrapResult(credential);
                result.Config = config;
                result.VerifiedRemoteHostFingerprint = verifiedFingerprint;
                return result;
            }
            catch
            {
                credential.ZeroizeAndDispose();
                throw;
            }
        }

        /// <summary>解析快速启动模式凭据：优先显式 -i 私钥或默认 ~/.ssh 私钥；否则在 sshld 控制台隐藏输入密码。</summary>
        public static SshCredentialMaterial ResolveCredentialForQuickStart(
            QuickStartOptions opts,
            Func<string, char[]> passwordReader)
        {
            if (!opts.PromptPassword)
            {
                string keyPath = opts.IdentityFilePath;
                if (string.IsNullOrWhiteSpace(keyPath))
                {
                    keyPath = TryFindDefaultPrivateKeyPath();
                }
                else if (!File.Exists(keyPath))
                {
                    throw new FileNotFoundException("指定的私钥文件不存在: " + keyPath, keyPath);
                }

                if (!string.IsNullOrWhiteSpace(keyPath))
                {
                    SshCredentialMaterial keyMat = new SshCredentialMaterial();
                    keyMat.SourceScheme = "inmem";
                    keyMat.AuthType = SshAuthTypes.PublicKeyFile;
                    keyMat.PrivateKeyPath = keyPath;
                    return keyMat;
                }
            }

            if (passwordReader == null)
            {
                throw new InvalidOperationException("未找到可用 SSH 私钥，请通过 -i 指定私钥或交互输入密码");
            }

            char[] pwdChars = passwordReader("请输入 " + opts.RemoteUser + "@" + opts.RemoteHost + " 的 SSH 密码: ");
            if (pwdChars == null || pwdChars.Length == 0)
            {
                throw new InvalidOperationException("未输入 SSH 密码，取消启动");
            }

            SshCredentialMaterial pwdMat = new SshCredentialMaterial();
            pwdMat.SourceScheme = "inmem";
            pwdMat.AuthType = SshAuthTypes.Password;
            pwdMat.PasswordChars = pwdChars;
            return pwdMat;
        }

        private static string TryFindDefaultPrivateKeyPath()
        {
            string sshDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                ".ssh");
            string[] candidates = new string[] { "id_ed25519", "id_rsa", "id_ecdsa" };
            for (int i = 0; i < candidates.Length; i++)
            {
                string full = Path.Combine(sshDir, candidates[i]);
                if (File.Exists(full))
                {
                    return full;
                }
            }
            return null;
        }
    }
}
