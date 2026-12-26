using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Text;
using SshSession.Client.ConsoleUi;
using SshSession.Client.Transport;
using SshSession.Shared.Protocol;

namespace SshSession.Client
{
    /// <summary>
    /// sshl 类 ssh 命令行参数解析结果（通过本机 Windows 命名管道连接 sshld，无网络端口、无需认证）。
    /// 支持与 OpenSSH 一致的用法：
    ///   sshl dev                            （直进 default 交互式 Shell）
    ///   sshl 2233                           （同上，管道名支持数字或名称）
    ///   sshl -p 2233                        （兼容 ssh -p 习惯）
    ///   sshl dev uname -a                   （执行单次结构化 exec 并透传远端 exitCode）
    ///   sshl -p 2233 -T ls -la /tmp         （同上，命令后参数原样作为 arguments 透传）
    ///   sshl dev --cmd                      （进入 sshl&gt; 多会话管理命令模式）
    /// </summary>
    public sealed class SshlCliOptions
    {
        public bool ShowHelp { get; set; }
        public string PipeName { get; set; }
        public bool PipeSpecified { get; set; }
        public string TargetId { get; set; }
        public string WorkingDirectory { get; set; }
        public int ExecTimeoutMs { get; set; }
        public bool ForceShellMode { get; set; }
        public bool DisablePty { get; set; }
        public bool ManagementCommandMode { get; set; }
        public string RemoteProgram { get; set; }
        public string[] RemoteArguments { get; set; }

        public SshlCliOptions()
        {
            PipeName = ProtocolConstants.DefaultPipeName;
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
                    string.Equals(arg, "--pipe", StringComparison.OrdinalIgnoreCase))
                {
                    if (i + 1 >= args.Length) throw new ArgumentException(arg + " 后必须指定 sshld 管道名");
                    opts.PipeName = ProtocolConstants.NormalizePipeName(args[++i]);
                    opts.PipeSpecified = true;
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
                    throw new ArgumentException("未知选项: " + arg + "（如需传递给远端命令，请在命令前或管道名后书写）");
                }
                else
                {
                    if (!opts.PipeSpecified)
                    {
                        // 与 ssh <host> [command...] 一致：首个位置参数为 sshld 管道名
                        opts.PipeName = ProtocolConstants.NormalizePipeName(arg);
                        opts.PipeSpecified = true;
                    }
                    else
                    {
                        // 遇到第一个命令词后，立即停止解析 sshl 选项，后续全部原样作为结构化 arguments
                        opts.RemoteProgram = arg;
                        parsingRemoteArgs = true;
                    }
                }
            }

            if (!opts.PipeSpecified)
            {
                opts.PipeName = ProtocolConstants.NormalizePipeName(opts.PipeName);
            }

            opts.RemoteArguments = remoteArgs.ToArray();
            return opts;
        }
    }

    /// <summary>
    /// sshl 纯控制台应用端入口。
    /// 仅通过本机 Windows 命名管道连接 sshld，严禁直接连接任何远程 SSH 主机；
    /// 零网络端口、无需应用层认证，参数习惯与 ssh 保持一致。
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

            try
            {
                using (ControlClient client = ConnectAndHandshake(opts, 5000))
                {
                    if (opts.IsOneShotExec)
                    {
                        return ExecuteOneShotCommand(client, opts, Console.Out, Console.Error);
                    }

                    using (ConsoleShellHost shellHost = new ConsoleShellHost(client))
                    {
                        bool autoAttachShell = !opts.ManagementCommandMode;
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
            catch (TimeoutException)
            {
                Console.Error.WriteLine("[ERROR] 连接本机命名管道超时: \\\\.\\pipe\\" + opts.PipeName);
                Console.Error.WriteLine("请先在服务端运行: sshld <管道名> [-p <SSH端口>] <帐号>@<地址>");
                return 1;
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine("[ERROR] sshl 运行异常: " + ex.Message);
                return 1;
            }
        }

        /// <summary>建立本机命名管道控制连接并完成 hello 协议协商（无需应用层认证）。</summary>
        public static ControlClient ConnectAndHandshake(SshlCliOptions opts, int timeoutMs)
        {
            ControlClient client = new ControlClient(opts.PipeName);
            try
            {
                client.Connect(timeoutMs);

                ControlEnvelope helloResp = client.Hello("sshl-" + Environment.MachineName, timeoutMs);
                if (string.Equals(helloResp.Type, MessageTypes.Error, StringComparison.Ordinal))
                {
                    throw new InvalidOperationException("hello 协议协商失败: " + PayloadHelper.GetOptionalString(helloResp.Payload, "message", string.Empty, 256));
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

        private static void PrintUsage()
        {
            Console.WriteLine("sshl - SSH 会话管理纯控制台应用端（.NET Framework 4.0，本机命名管道，无网络端口、无需认证）");
            Console.WriteLine("用法（参数习惯与 ssh 一致）:");
            Console.WriteLine("  sshl <管道名>                             # 直接进入 Raw+VT100 交互式 Shell");
            Console.WriteLine("  sshl -p <管道名>                          # 同上（兼容 ssh -p 习惯）");
            Console.WriteLine("  sshl <管道名> <命令> [参数...]             # 执行单次远程命令并透传退出码");
            Console.WriteLine("  sshl -p <管道名> -T <命令> [参数...]       # 非交互单次命令执行");
            Console.WriteLine("  sshl <管道名> --cmd                       # 进入 sshl> 多会话管理命令模式");
            Console.WriteLine("可选参数: --target <targetId>  --cwd <远端目录>  --timeout <毫秒>");
        }
    }
}
