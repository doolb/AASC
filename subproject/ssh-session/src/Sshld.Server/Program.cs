using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text;
using System.Threading;
using SshSession.Server.Config;
using SshSession.Server.Security;
using SshSession.Server.Transport;
using SshSession.Shared.Security;
using SshSession.SshAdapter;

namespace SshSession.Server
{
    /// <summary>
    /// sshld 纯控制台服务端入口。
    /// 支持两种模式：
    /// 1. 本机极简模式：sshld &lt;本机端口&gt; [-P &lt;SSH端口&gt;] &lt;帐号&gt;@&lt;地址&gt;（先完成远程 SSH 登录验证，成功后才开启本机服务）；
    /// 2. 完整配置模式：sshld --config &lt;server-config.json&gt;。
    /// 同时承载 OpenSSH 一次性命名管道 SSH_ASKPASS 子模式。
    /// </summary>
    public static class Program
    {
        public static int Main(string[] args)
        {
            // 若由 OpenSSH 以 SSH_ASKPASS 方式拉起，则只从一次性本机命名管道读取并输出一次口令后退出
            if (!string.IsNullOrEmpty(Environment.GetEnvironmentVariable(AskPassPipeServer.AskPassPipeEnv)) &&
                !string.IsNullOrEmpty(Environment.GetEnvironmentVariable(AskPassPipeServer.AskPassNonceEnv)))
            {
                return AskPassPipeServer.RunAskPassClient();
            }

            Console.OutputEncoding = Encoding.UTF8;
            Console.InputEncoding = Encoding.UTF8;

            if (args == null || args.Length == 0)
            {
                PrintUsage();
                return 2;
            }

            if (QuickStartOptions.IsQuickStartInvocation(args))
            {
                return RunQuickStartMode(args);
            }

            string configPath = null;
            for (int i = 0; i < args.Length; i++)
            {
                string arg = args[i];
                if (string.Equals(arg, "--help", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(arg, "-h", StringComparison.OrdinalIgnoreCase))
                {
                    PrintUsage();
                    return 0;
                }

                if (string.Equals(arg, "--config", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                {
                    configPath = args[++i];
                    continue;
                }

                if (string.Equals(arg, "--dpapi-save", StringComparison.OrdinalIgnoreCase))
                {
                    return HandleDpapiSaveCommand(args, i + 1);
                }
            }

            if (string.IsNullOrWhiteSpace(configPath))
            {
                PrintUsage();
                return 2;
            }

            return RunConfigFileMode(configPath);
        }

        private static int RunQuickStartMode(string[] args)
        {
            int localPortToClean = 0;
            try
            {
                QuickStartOptions opts = QuickStartOptions.Parse(args);
                string selfExePath = Assembly.GetExecutingAssembly().Location;

                Console.WriteLine("正在登录验证远程 SSH: " + opts.RemoteUser + "@" + opts.RemoteHost + ":" + opts.RemotePort + " ...");

                using (CliSshAdapter adapter = new CliSshAdapter(opts.SshExecutablePath, selfExePath))
                using (QuickStartBootstrapResult boot = QuickStartBootstrapper.AuthenticateAndBuildServerConfig(
                    opts,
                    adapter,
                    ReadSecretCharsFromConsole,
                    null,
                    null))
                using (ControlServer server = new ControlServer(boot.Config, adapter, false, null, true, null, null))
                using (ManualResetEventSlim exitEvent = new ManualResetEventSlim(false))
                {
                    Console.CancelKeyPress += delegate(object sender, ConsoleCancelEventArgs e)
                    {
                        e.Cancel = true;
                        exitEvent.Set();
                    };

                    // 只有远程 SSH 登录验证通过后才执行到此并开启本机 TLS 1.2 监听
                    server.Start();
                    localPortToClean = server.ListeningPort;

                    LocalSessionDescriptor desc = new LocalSessionDescriptor();
                    desc.Host = "127.0.0.1";
                    desc.Port = server.ListeningPort;
                    desc.CertSha256 = server.CertificateSha256Hex;
                    desc.ClientId = "default";
                    desc.Token = boot.ControlToken;
                    desc.DefaultTargetId = "default";
                    desc.ServerPid = Process.GetCurrentProcess().Id;
                    LocalSessionFile.Save(desc, null);

                    Console.WriteLine("远程 SSH 登录成功（主机指纹: " + boot.VerifiedRemoteHostFingerprint + "）");
                    Console.WriteLine("sshld 服务已开启（TLS 1.2，仅本机监听 127.0.0.1:" + server.ListeningPort + "）");
                    Console.WriteLine("ConPTY 原生终端缩放支持: " + (NativeProcessSupport.IsConPtySupported() ? "已启用" : "回退管道模式"));
                    Console.WriteLine("可直接运行应用端（无需再次登录）:");
                    Console.WriteLine("  sshl " + server.ListeningPort + "                  # 进入交互式 Shell");
                    Console.WriteLine("  sshl " + server.ListeningPort + " uname -a         # 执行单次远程命令");
                    Console.WriteLine("按 Ctrl+C 优雅停止服务并清理会话与本机临时凭证...");

                    exitEvent.Wait();
                    Console.WriteLine("正在停止 sshld 并清理远程 SSH 会话...");
                    server.Stop();
                }

                return 0;
            }
            catch (HostKeyMismatchException ex)
            {
                Console.Error.WriteLine("[安全拒绝] " + ex.Message + "（服务未开启）");
                Console.Error.WriteLine("请先核验目标主机指纹并将其加入 known_hosts 后重试。");
                return 3;
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine("[ERROR] sshld 登录或启动失败（服务未开启）: " + ex.Message);
                return 1;
            }
            finally
            {
                if (localPortToClean > 0)
                {
                    LocalSessionFile.DeleteSecurely(localPortToClean, null);
                }
            }
        }

        private static int RunConfigFileMode(string configPath)
        {
            try
            {
                ServerConfig config = ServerConfigLoader.LoadFromFile(configPath);
                if (config.AllowDevPlaintextCredentials)
                {
                    Console.WriteLine("[DEV-MODE WARNING] allowDevPlaintextCredentials=true 已开启，明文凭据配置仅限本地开发调试，严禁用于生产环境！");
                }

                string selfExePath = Assembly.GetExecutingAssembly().Location;
                using (CliSshAdapter adapter = new CliSshAdapter(config.SshExecutablePath, selfExePath))
                using (ControlServer server = new ControlServer(config, adapter, false, null, true, null, null))
                using (ManualResetEventSlim exitEvent = new ManualResetEventSlim(false))
                {
                    Console.CancelKeyPress += delegate(object sender, ConsoleCancelEventArgs e)
                    {
                        e.Cancel = true;
                        exitEvent.Set();
                    };

                    server.Start();
                    Console.WriteLine("sshld 已启动（纯控制台 / TLS 1.2 / 系统 ssh 命令模式）");
                    Console.WriteLine("监听地址: " + config.ListenAddress + ":" + server.ListeningPort);
                    Console.WriteLine("服务端证书 SHA-256: " + server.CertificateSha256Hex);
                    Console.WriteLine("系统 ssh 路径: " + adapter.SshExecutablePath);
                    Console.WriteLine("ConPTY 原生终端缩放支持: " + (NativeProcessSupport.IsConPtySupported() ? "已启用" : "回退管道模式"));
                    Console.WriteLine("按 Ctrl+C 优雅停止服务并清理全部远程 SSH 会话...");

                    exitEvent.Wait();
                    Console.WriteLine("正在停止 sshld 并清理远程 SSH 会话...");
                    server.Stop();
                }

                return 0;
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine("[ERROR] sshld 启动失败: " + ex.Message);
                return 1;
            }
        }

        private static int HandleDpapiSaveCommand(string[] args, int startIndex)
        {
            if (startIndex + 2 >= args.Length)
            {
                Console.Error.WriteLine("用法: sshld --dpapi-save <storeDir> <keyName> <publickey_file|password> [value]");
                return 2;
            }

            string storeDir = args[startIndex];
            string keyName = args[startIndex + 1];
            string authType = args[startIndex + 2];
            string value = startIndex + 3 < args.Length ? args[startIndex + 3] : new string(ReadSecretCharsFromConsole("请输入凭据值: "));

            string saved;
            if (string.Equals(authType, SshAuthTypes.Password, StringComparison.OrdinalIgnoreCase))
            {
                saved = DpapiCredentialProvider.SaveEncryptedCredential(storeDir, keyName, SshAuthTypes.Password, null, null, null, value);
            }
            else
            {
                saved = DpapiCredentialProvider.SaveEncryptedCredential(storeDir, keyName, SshAuthTypes.PublicKeyFile, value, null, null, null);
            }

            Console.WriteLine("已使用 Windows DPAPI 加密保存凭据至: " + saved);
            return 0;
        }

        private static char[] ReadSecretCharsFromConsole(string prompt)
        {
            Console.Write(prompt);
            StringBuilder sb = new StringBuilder();
            while (true)
            {
                ConsoleKeyInfo key = Console.ReadKey(true);
                if (key.Key == ConsoleKey.Enter)
                {
                    Console.WriteLine();
                    char[] result = new char[sb.Length];
                    sb.CopyTo(0, result, 0, sb.Length);
                    sb.Length = 0;
                    return result;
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
            Console.WriteLine("sshld - SSH 会话管理服务端（.NET Framework 4.0 纯控制台）");
            Console.WriteLine("用法:");
            Console.WriteLine("  1) 本机极简模式（先在 sshld 登录验证，成功后再开启服务，sshl 无需登录）:");
            Console.WriteLine("     sshld <本机端口> [-P|-p <远程SSH端口>] <帐号>@<地址> [-i <私钥>] [--password] [--known-hosts <路径>] [--host-key <SHA256:...>]");
            Console.WriteLine("  2) 完整配置模式:");
            Console.WriteLine("     sshld --config <server-config.json>");
            Console.WriteLine("  3) DPAPI 凭据保存工具:");
            Console.WriteLine("     sshld --dpapi-save <storeDir> <keyName> <publickey_file|password> [value]");
        }
    }
}
