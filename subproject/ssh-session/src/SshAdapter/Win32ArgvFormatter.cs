using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace SshSession.SshAdapter
{
    /// <summary>
    /// Win32 进程命令行参数安全引号转义器与 OpenSSH CLI 参数构造器。
    /// 遵循 Microsoft CommandLineToArgvW 解析规范，杜绝参数拆分与 OpenSSH 选项注入。
    /// </summary>
    public static class Win32ArgvFormatter
    {
        /// <summary>将单个参数安全转义为 Win32 命令行片段。</summary>
        public static string QuoteArgument(string arg)
        {
            if (arg == null)
            {
                throw new ArgumentNullException("arg");
            }

            if (arg.IndexOf('\0') >= 0 || arg.IndexOf('\r') >= 0 || arg.IndexOf('\n') >= 0)
            {
                throw new ArgumentException("进程参数禁止包含 NUL 或换行符", "arg");
            }

            if (arg.Length == 0)
            {
                return "\"\"";
            }

            bool needsQuotes = false;
            for (int i = 0; i < arg.Length; i++)
            {
                char ch = arg[i];
                if (ch == ' ' || ch == '\t' || ch == '"')
                {
                    needsQuotes = true;
                    break;
                }
            }

            if (!needsQuotes)
            {
                return arg;
            }

            StringBuilder sb = new StringBuilder(arg.Length + 8);
            sb.Append('"');

            int backslashes = 0;
            for (int i = 0; i < arg.Length; i++)
            {
                char ch = arg[i];
                if (ch == '\\')
                {
                    backslashes++;
                }
                else if (ch == '"')
                {
                    sb.Append('\\', backslashes * 2 + 1);
                    sb.Append('"');
                    backslashes = 0;
                }
                else
                {
                    if (backslashes > 0)
                    {
                        sb.Append('\\', backslashes);
                        backslashes = 0;
                    }
                    sb.Append(ch);
                }
            }

            if (backslashes > 0)
            {
                sb.Append('\\', backslashes * 2);
            }

            sb.Append('"');
            return sb.ToString();
        }

        /// <summary>将参数数组拼接为完整的 Win32 命令行参数字符串。</summary>
        public static string Join(IList<string> args)
        {
            if (args == null || args.Count == 0)
            {
                return string.Empty;
            }

            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < args.Count; i++)
            {
                if (i > 0)
                {
                    sb.Append(' ');
                }
                sb.Append(QuoteArgument(args[i]));
            }
            return sb.ToString();
        }

        /// <summary>校验 SSH 用户名合法性，防止空白、控制字符与选项注入。</summary>
        public static void ValidateUsername(string username)
        {
            if (string.IsNullOrWhiteSpace(username) || username.Length > 128)
            {
                throw new ArgumentException("SSH 用户名不能为空且长度不得超过 128", "username");
            }

            if (username.StartsWith("-", StringComparison.Ordinal))
            {
                throw new ArgumentException("SSH 用户名不允许以 '-' 开头", "username");
            }

            for (int i = 0; i < username.Length; i++)
            {
                char ch = username[i];
                if (ch <= 0x20 || ch == 0x7F || ch == '@' || ch == '"' || ch == '\'' || ch == '\\')
                {
                    throw new ArgumentException("SSH 用户名包含非法字符", "username");
                }
            }
        }

        /// <summary>
        /// 构造强制安全加固的 OpenSSH 命令行参数数组。
        /// 永远不包含明文密码或私钥口令，始终启用 StrictHostKeyChecking=yes 与 '--' 选项终止符。
        /// </summary>
        public static List<string> BuildSshArguments(
            SshConnectRequest request,
            string pinnedKnownHostsPath,
            string identityFilePath,
            bool useAskPass,
            bool forShell,
            bool useConPty,
            string remoteCommand)
        {
            if (request == null)
            {
                throw new ArgumentNullException("request");
            }

            HostKeyVerifier.ValidateHostAndPort(request.Host, request.Port);
            ValidateUsername(request.Username);

            if (string.IsNullOrWhiteSpace(pinnedKnownHostsPath))
            {
                throw new ArgumentException("隔离 known_hosts 路径不能为空", "pinnedKnownHostsPath");
            }

            int connectTimeoutSec = Math.Max(1, (request.ConnectTimeoutMs + 999) / 1000);
            int aliveInterval = Math.Max(5, request.ServerAliveIntervalSeconds);
            int aliveCount = Math.Max(1, request.ServerAliveCountMax);

            List<string> args = new List<string>();
            // 强制主机指纹校验，禁止接受未知主机，禁止回退全局 known_hosts
            args.Add("-o");
            args.Add("StrictHostKeyChecking=yes");
            args.Add("-o");
            args.Add("GlobalKnownHostsFile=none");
            args.Add("-o");
            args.Add("UserKnownHostsFile=" + pinnedKnownHostsPath);
            args.Add("-o");
            args.Add("CheckHostIP=no");
            args.Add("-o");
            args.Add("ConnectTimeout=" + connectTimeoutSec.ToString(CultureInfo.InvariantCulture));
            args.Add("-o");
            args.Add("ServerAliveInterval=" + aliveInterval.ToString(CultureInfo.InvariantCulture));
            args.Add("-o");
            args.Add("ServerAliveCountMax=" + aliveCount.ToString(CultureInfo.InvariantCulture));
            args.Add("-p");
            args.Add(request.Port.ToString(CultureInfo.InvariantCulture));

            if (forShell)
            {
                // ConPTY 模式下分配本地伪终端使用 -t；无 ConPTY 管道回退时使用 -tt 强制远端分配 PTY
                args.Add(useConPty ? "-t" : "-tt");
            }
            else
            {
                // exec 禁止分配 PTY 并关闭标准输入，保证 stdout/stderr 干净分离
                args.Add("-T");
                args.Add("-n");
            }

            bool hasKeyFile = !string.IsNullOrWhiteSpace(identityFilePath);
            if (hasKeyFile)
            {
                args.Add("-o");
                args.Add("IdentitiesOnly=yes");
                args.Add("-o");
                args.Add("PreferredAuthentications=publickey");
                args.Add("-i");
                args.Add(identityFilePath);
                if (!useAskPass)
                {
                    args.Add("-o");
                    args.Add("BatchMode=yes");
                }
            }
            else if (useAskPass)
            {
                // 口令通过一次性本机命名管道 SSH_ASKPASS 提供，不进入命令行参数
                args.Add("-o");
                args.Add("NumberOfPasswordPrompts=1");
                args.Add("-o");
                args.Add("PreferredAuthentications=password,keyboard-interactive");
            }
            else
            {
                args.Add("-o");
                args.Add("BatchMode=yes");
            }

            // '--' 确保后续目标和命令不会被 OpenSSH 解析为选项
            args.Add("--");
            args.Add(request.Username + "@" + request.Host);

            if (!forShell && !string.IsNullOrEmpty(remoteCommand))
            {
                args.Add(remoteCommand);
            }

            return args;
        }
    }
}
