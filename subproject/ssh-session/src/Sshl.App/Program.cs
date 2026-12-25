using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Text;
using SshSession.Client.ConsoleUi;
using SshSession.Client.Transport;
using SshSession.Shared.Protocol;
using SshSession.Shared.Security;

namespace SshSession.Client
{
    /// <summary>
    /// sshl 类 ssh 命令行参数解析结果。
    /// 支持：
    ///   sshl 22443                           （零登录直进 default 交互式 Shell）
    ///   sshl -p 22443                        （同上）
    ///   sshl 22443 uname -a                  （零登录执行单次结构化 exec 并返回远端 exitCode）
    ///   sshl -p 22443 -T ls -la /tmp         （同上，命令后参数原样作为 arguments 透传）
    ///   sshl 22443 --cmd                     （进入 sshl&gt; 管理命令模式）
    ///   sshl --host ... --port ... --client-id ... （保留完整显式参数模式）
    /// </summary>
    public sealed class SshlCliOptions
    {
        public bool ShowHelp { get; set; }
        public string Host { get; set; }
        public int Port { get; set; }
        public bool PortSpecified { get; set; }
        public string CertSha256 { get; set; }
        public string TlsHost { get; set; }
        public string ClientId { get; set; }
        public string Token { get; set; }
        public string TargetId { get; set; }
        public string WorkingDirectory { get; set; }
        public int ExecTimeoutMs { get; set; }
        public bool ForceShellMode { get; set; }
        public bool DisablePty { get; set; }
        public bool ManagementCommandMode { get; set; }
        public bool ExplicitAuthMode { get; set; }
        public string RemoteProgram { get; set; }
        public string[] RemoteArguments { get; set; }

        public SshlCliOptions()
        {
            Host = "127.0.0.1";
            Port = 22443;
            TargetId = "default";
            ExecTimeoutMs = ProtocolConstants.DefaultExecTimeoutMs;
            RemoteArguments = new string[0];
        }

        public bool IsOneShotExec
        {
            get { return !string.IsNullOrEmpty(RemoteProgram); }
        }

        /// <summary>按 OpenSSH 参数习惯解析 sshl 命令行；遇到远程命令 program 或 "--" 后立即停止解析选项。</summary>
        public static SshlCliOptions Parse(string[] args)
        {
            SshlCliOptions opts = new SshlCliOptions();
            opts.Token = Environment.GetEnvironmentVariable("SSHL_TOKEN");

            if (args == null || args.Length == 0)
            {
                opts.ShowHelp = true;
                return opts;
            }

            List<string> remoteArgs = new List<string>();
            bool parsingRemoteArgs = false;

            for (int i = 0; i < args.Length; i++)
            {
                string arg = args[i];

                if (parsingRemoteArgs)
                {
                    if (string.IsNullOrEmpty(opts.RemoteProgram))
                    {
                        opts.RemoteProgram = arg;
                    }
                    else
                    {
                        remoteArgs.Add(arg);
                    }
                    continue;
                }

                if (string.Equals(arg, "--", StringComparison.Ordinal))
                {
                    parsingRemoteArgs = true;
                    continue;
                }

                if (string.Equals(arg, "--help", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(arg, "-h", StringComparison.OrdinalIgnoreCase))
                {
                    opts.ShowHelp = true;
                    return opts;
                }

                if (string.Equals(arg, "-p", StringComparison.Ordinal) ||
                    string.Equals(arg, "--port", StringComparison.OrdinalIgnoreCase))
                {
                    if (i + 1 >= args.Length) throw new ArgumentException(arg + " 后必须指定 sshld 端口号");
                    opts.Port = ParsePort(args[++i]);
                    opts.PortSpecified = true;
                }
                else if (string.Equals(arg, "-t", StringComparison.Ordinal))
                {
                    opts.ForceShellMode = true;
                }
                else if (string.Equals(arg, "-T", StringComparison.Ordinal))
                {
                    opts.DisablePty = true;
                }
                else if (string.Equals(arg, "--cmd", StringComparison.OrdinalIgnoreCase))
                {
                    opts.ManagementCommandMode = true;
                }
                else if (string.Equals(arg, "--host", StringComparison.OrdinalIgnoreCase))
                {
                    if (i + 1 >= args.Length) throw new ArgumentException("--host 后必须指定 sshld 地址");
                    opts.Host = args[++i];
                    opts.ExplicitAuthMode = true;
                }
                else if (string.Equals(arg, "--cert-sha256", StringComparison.OrdinalIgnoreCase))
                {
                    if (i + 1 >= args.Length) throw new ArgumentException("--cert-sha256 后必须指定服务端证书指纹");
                    opts.CertSha256 = args[++i];
                }
                else if (string.Equals(arg, "--tls-host", StringComparison.OrdinalIgnoreCase))
                {
                    if (i + 1 >= args.Length) throw new ArgumentException("--tls-host 后必须指定 TLS 主机名");
                    opts.TlsHost = args[++i];
                }
                else if (string.Equals(arg, "--client-id", StringComparison.OrdinalIgnoreCase))
                {
                    if (i + 1 >= args.Length) throw new ArgumentException("--client-id 后必须指定客户端 ID");
                    opts.ClientId = args[++i];
                    opts.ExplicitAuthMode = true;
                }
                else if (string.Equals(arg, "--token", StringComparison.OrdinalIgnoreCase))
                {
                    if (i + 1 >= args.Length) throw new ArgumentException("--token 后必须指定鉴权令牌");
                    opts.Token = args[++i];
                }
                else if (string.Equals(arg, "--target", StringComparison.OrdinalIgnoreCase))
                {
                    if (i + 1 >= args.Length) throw new ArgumentException("--target 后必须指定服务端登记的 targetId");
                    opts.TargetId = args[++i];
                }
                else if (string.Equals(arg, "--cwd", StringComparison.OrdinalIgnoreCase))
                {
                    if (i + 1 >= args.Length) throw new ArgumentException("--cwd 后必须指定远端工作目录");
                    opts.WorkingDirectory = args[++i];
                }
                else if (string.Equals(arg, "--timeout", StringComparison.OrdinalIgnoreCase))
                {
                    if (i + 1 >= args.Length) throw new ArgumentException("--timeout 后必须指定毫秒超时");
                    int ms;
                    if (!int.TryParse(args[++i], NumberStyles.None, CultureInfo.InvariantCulture, out ms) || ms < 100)
                    {
                        throw new ArgumentException("--timeout 必须为 >= 100 的整数毫秒值");
                    }
                    opts.ExecTimeoutMs = ms;
                }
                else if (arg.StartsWith("-", StringComparison.Ordinal))
                {
                    throw new ArgumentException("未知选项: " + arg + "（如需传递给远端命令，请在命令前或端口号后书写）");
                }
                else
                {
                    int maybePort;
                    if (!opts.PortSpecified &&
                        int.TryParse(arg, NumberStyles.None, CultureInfo.InvariantCulture, out maybePort) &&
                        maybePort >= 1 && maybePort <= 65535)
                    {
                        opts.Port = maybePort;
                        opts.PortSpecified = true;
                    }
                    else
                    {
                        // 遇到第一个命令词后，立即停止解析 sshl 选项，后续全部原样作为结构化 arguments
                        opts.RemoteProgram = arg;
                        parsingRemoteArgs = true;
                    }
                }
            }

            opts.RemoteArguments = remoteArgs.ToArray();
            return opts;
        }

        private static int ParsePort(string text)
        {
            int port;
            if (!int.TryParse(text, NumberStyles.None, CultureInfo.InvariantCulture, out port) || port < 1 || port > 65535)
            {
                throw new ArgumentException("端口号必须在 1-65535 范围内: " + text);
            }
            return port;
        }
    }

    /// <summary>
    /// sshl 纯控制台应用端入口。
    /// 仅连接 sshld 控制端，严禁直接连接任何远程 SSH 主机。
    /// 支持本机免手工登录（通过同用户 DPAPI 加密连接文件）以及与 ssh 一致的交互/单次命令参数风格。
    /// </summary>
    public static class Program
    {
        public static int Main(string[] args)
        {
            Console.OutputEncoding = Encoding.UTF8;
            Console.InputEncoding = Encoding.UTF8;

            SshlCliOptions opts;
            try
            {
                opts = SshlCliOptions.Parse(args);
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine("[参数错误] " + ex.Message);
                PrintUsage();
                return 2;
            }

            if (opts.ShowHelp)
            {
                PrintUsage();
                return 0;
            }

            bool loadedFromLocalSession = false;
            if (IsLoopbackHost(opts.Host) && (string.IsNullOrEmpty(opts.ClientId) || string.IsNullOrEmpty(opts.Token) || string.IsNullOrEmpty(opts.CertSha256)))
            {
                LocalSessionDescriptor localSession = LocalSessionFile.TryLoad(opts.Port, null);
                if (localSession != null)
                {
                    loadedFromLocalSession = true;
                    if (string.IsNullOrEmpty(opts.CertSha256)) opts.CertSha256 = localSession.CertSha256;
                    if (string.IsNullOrEmpty(opts.ClientId)) opts.ClientId = localSession.ClientId;
                    if (string.IsNullOrEmpty(opts.Token)) opts.Token = localSession.Token;
                    if (string.Equals(opts.TargetId, "default", StringComparison.Ordinal) && !string.IsNullOrEmpty(localSession.DefaultTargetId))
                    {
                        opts.TargetId = localSession.DefaultTargetId;
                    }
                }
            }

            if (string.IsNullOrWhiteSpace(opts.ClientId))
            {
                Console.Error.WriteLine("[ERROR] 未检测到本机端口 " + opts.Port + " 上已登录启动的 sshld 会话。");
                Console.Error.WriteLine("请先在服务端运行: sshld " + opts.Port + " -P <SSH端口> <帐号>@<地址>");
                Console.Error.WriteLine("或显式传入 --host / --port / --cert-sha256 / --client-id。");
                return 2;
            }

            if (string.IsNullOrWhiteSpace(opts.Token))
            {
                opts.Token = ReadSecretFromConsole("请输入控制端鉴权令牌: ");
            }

            try
            {
                using (ControlClient client = ConnectAndHandshake(opts, 10000))
                {
                    if (opts.IsOneShotExec)
                    {
                        return ExecuteOneShotCommand(client, opts, Console.Out, Console.Error);
                    }

                    using (ConsoleShellHost shellHost = new ConsoleShellHost(client))
                    {
                        bool autoAttachShell = (loadedFromLocalSession || opts.ForceShellMode) && !opts.ManagementCommandMode;
                        if (autoAttachShell)
                        {
                            if (!shellHost.OpenAndAttachShell(opts.TargetId, true))
                            {
                                return 1;
                            }
                        }

                        shellHost.RunInteractiveLoop();
                        return 0;
                    }
                }
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine("[ERROR] sshl 运行异常: " + ex.Message);
                return 1;
            }
        }

        /// <summary>建立 TLS 1.2 控制连接并静默完成 hello 与 auth 握手。</summary>
        public static ControlClient ConnectAndHandshake(SshlCliOptions opts, int timeoutMs)
        {
            ControlClient client = new ControlClient(opts.Host, opts.Port, opts.CertSha256, opts.TlsHost);
            try
            {
                client.Connect(timeoutMs);

                ControlEnvelope helloResp = client.Hello("sshl-" + Environment.MachineName, timeoutMs);
                if (string.Equals(helloResp.Type, MessageTypes.Error, StringComparison.Ordinal))
                {
                    throw new InvalidOperationException("hello 协议协商失败: " + PayloadHelper.GetOptionalString(helloResp.Payload, "message", string.Empty, 256));
                }

                ControlEnvelope authResp = client.Authenticate(opts.ClientId, opts.Token, timeoutMs);
                if (string.Equals(authResp.Type, MessageTypes.Error, StringComparison.Ordinal) ||
                    !PayloadHelper.GetOptionalBool(authResp.Payload, "authenticated", false))
                {
                    throw new InvalidOperationException("控制端鉴权失败: " + PayloadHelper.GetOptionalString(authResp.Payload, "message", string.Empty, 256));
                }

                return client;
            }
            catch
            {
                client.Dispose();
                throw;
            }
        }

        /// <summary>
        /// 类 ssh 单次命令执行：自动打开 exec 会话 → 流式输出 stdout/stderr → 自动关闭会话 → 返回远端 exitCode。
        /// </summary>
        public static int ExecuteOneShotCommand(ControlClient client, SshlCliOptions opts, TextWriter stdOut, TextWriter stdErr)
        {
            object ioLock = new object();
            Action<ControlEnvelope> onChunk = delegate(ControlEnvelope env)
            {
                string channel = PayloadHelper.GetOptionalString(env.Payload, "channel", StreamChannels.Stdout, 16);
                string data = PayloadHelper.GetOptionalString(env.Payload, "data", string.Empty, 0);
                if (string.IsNullOrEmpty(data)) return;
                lock (ioLock)
                {
                    if (string.Equals(channel, StreamChannels.Stderr, StringComparison.Ordinal))
                    {
                        stdErr.Write(data);
                    }
                    else
                    {
                        stdOut.Write(data);
                    }
                }
            };

            client.ExecChunkReceived += onChunk;
            string sessionId = null;
            try
            {
                ControlEnvelope openResp = client.OpenSession(opts.TargetId, SessionModes.Exec, 80, 24, null, 15000);
                if (string.Equals(openResp.Type, MessageTypes.Error, StringComparison.Ordinal))
                {
                    stdErr.WriteLine("[服务端错误] " + PayloadHelper.GetOptionalString(openResp.Payload, "message", "打开会话失败", 256));
                    return 255;
                }

                sessionId = PayloadHelper.GetRequiredString(openResp.Payload, "sessionId", 64);
                ControlEnvelope execResp = client.ExecuteStructured(
                    sessionId,
                    opts.RemoteProgram,
                    opts.RemoteArguments,
                    opts.WorkingDirectory,
                    opts.ExecTimeoutMs,
                    null,
                    opts.ExecTimeoutMs + 10000);

                if (string.Equals(execResp.Type, MessageTypes.Error, StringComparison.Ordinal))
                {
                    stdErr.WriteLine("[服务端错误] " + PayloadHelper.GetOptionalString(execResp.Payload, "message", "命令执行失败", 256));
                    return 255;
                }

                bool timedOut = PayloadHelper.GetOptionalBool(execResp.Payload, "timedOut", false);
                bool cancelled = PayloadHelper.GetOptionalBool(execResp.Payload, "cancelled", false);
                int exitCode = PayloadHelper.GetOptionalInt(execResp.Payload, "exitCode", -1, int.MinValue, int.MaxValue);
                if (timedOut)
                {
                    stdErr.WriteLine("[超时] 远程命令执行超时");
                    return 124;
                }
                if (cancelled)
                {
                    stdErr.WriteLine("[已取消] 远程命令已取消");
                    return 130;
                }
                return exitCode;
            }
            finally
            {
                client.ExecChunkReceived -= onChunk;
                if (!string.IsNullOrEmpty(sessionId) && client.IsConnected)
                {
                    try { client.CloseSession(sessionId, null, 3000); } catch { }
                }
            }
        }

        private static bool IsLoopbackHost(string host)
        {
            return string.Equals(host, "127.0.0.1", StringComparison.OrdinalIgnoreCase) ||
                   string.Equals(host, "localhost", StringComparison.OrdinalIgnoreCase) ||
                   string.Equals(host, "::1", StringComparison.OrdinalIgnoreCase);
        }

        private static string ReadSecretFromConsole(string prompt)
        {
            Console.Write(prompt);
            StringBuilder sb = new StringBuilder();
            while (true)
            {
                ConsoleKeyInfo key = Console.ReadKey(true);
                if (key.Key == ConsoleKey.Enter)
                {
                    Console.WriteLine();
                    return sb.ToString();
                }
                if (key.Key == ConsoleKey.Backspace && sb.Length > 0)
                {
                    sb.Length--;
                }
                else if (!char.IsControl(key.KeyChar))
                {
                    sb.Append(key.KeyChar);
                }
            }
        }

        private static void PrintUsage()
        {
            Console.WriteLine("sshl - SSH 会话管理纯控制台应用端（.NET Framework 4.0，仅连接 sshld）");
            Console.WriteLine("用法（与 ssh 习惯一致，本机免手工登录）:");
            Console.WriteLine("  sshl <本机端口>                           # 直接进入交互式 Shell");
            Console.WriteLine("  sshl -p <本机端口>                        # 同上");
            Console.WriteLine("  sshl <本机端口> <命令> [参数...]           # 执行单次远程命令并透传退出码");
            Console.WriteLine("  sshl -p <本机端口> -T <命令> [参数...]     # 非交互单次命令执行");
            Console.WriteLine("  sshl <本机端口> --cmd                     # 进入 sshl> 多会话管理命令模式");
            Console.WriteLine("  sshl --host <地址> --port <端口> --client-id <id> [--cert-sha256 <hex>] [--token <token>]");
        }
    }
}
