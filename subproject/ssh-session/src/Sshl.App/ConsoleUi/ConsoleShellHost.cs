using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Text;
using SshSession.Client.Transport;
using SshSession.Shared.Protocol;

namespace SshSession.Client.ConsoleUi
{
    /// <summary>纯控制台指令处理器抽象（映射表分发，无大段 if/else-if）。</summary>
    public interface IConsoleCommandHandler
    {
        string Name { get; }
        string Usage { get; }
        void Execute(ConsoleShellHost host, string[] args);
    }

    /// <summary>
    /// sshl 纯控制台交互宿主：支持命令模式与交互式 Shell 模式切换。
    /// 严禁直接连接远程 SSH 主机，所有操作均经 ControlClient 转发给 sshld。
    /// </summary>
    public sealed class ConsoleShellHost
    {
        private readonly ControlClient _client;
        private readonly Dictionary<string, IConsoleCommandHandler> _commands;
        private readonly object _consoleLock = new object();
        private volatile bool _exitRequested;
        private volatile string _attachedSessionId;
        private long _pingSeq;

        public ConsoleShellHost(ControlClient client)
        {
            _client = client;
            _commands = new Dictionary<string, IConsoleCommandHandler>(StringComparer.OrdinalIgnoreCase);

            RegisterCommand(new DelegateConsoleCommand("help", "help - 显示全部命令用法", ShowHelp));
            RegisterCommand(new DelegateConsoleCommand("list", "list - 列出已授权目标与当前活动会话", HandleList));
            RegisterCommand(new DelegateConsoleCommand("open", "open <targetId> [shell|exec] [cols] [rows] - 打开会话", HandleOpen));
            RegisterCommand(new DelegateConsoleCommand("attach", "attach <sessionId> - 进入指定交互式 Shell 会话", HandleAttach));
            RegisterCommand(new DelegateConsoleCommand("exec", "exec <sessionId> <program> [args...] [--timeout <ms>] [--cwd <dir>] - 执行结构化命令", HandleExec));
            RegisterCommand(new DelegateConsoleCommand("resize", "resize <sessionId> <cols> <rows> - 调整终端窗口尺寸", HandleResize));
            RegisterCommand(new DelegateConsoleCommand("close", "close <sessionId> - 关闭指定会话", HandleClose));
            RegisterCommand(new DelegateConsoleCommand("ping", "ping - 检测与 sshld 的控制链路保活", HandlePing));
            RegisterCommand(new DelegateConsoleCommand("quit", "quit - 退出 sshl", HandleQuit));
            RegisterCommand(new DelegateConsoleCommand("exit", "exit - 退出 sshl", HandleQuit));

            WireClientEvents();
        }

        /// <summary>直接打开指定目标的交互式 Shell 并附着（用于 sshl &lt;端口&gt; 零操作直进 Shell）。</summary>
        public bool OpenAndAttachShell(string targetId)
        {
            int cols = 80;
            int rows = 24;
            try
            {
                cols = Math.Max(ProtocolConstants.MinTerminalColumns, Math.Min(ProtocolConstants.MaxTerminalColumns, Console.WindowWidth));
                rows = Math.Max(ProtocolConstants.MinTerminalRows, Math.Min(ProtocolConstants.MaxTerminalRows, Console.WindowHeight));
            }
            catch { }

            ControlEnvelope resp = _client.OpenSession(targetId, SessionModes.Shell, cols, rows, null, 20000);
            if (IsErrorEnvelope(resp))
            {
                PrintErrorEnvelope(resp);
                return false;
            }

            string sessionId = PayloadHelper.GetRequiredString(resp.Payload, "sessionId", 64);
            string fp = PayloadHelper.GetOptionalString(resp.Payload, "hostFingerprint", string.Empty, 128);
            bool ptyResize = PayloadHelper.GetOptionalBool(resp.Payload, "ptyResize", false);
            _attachedSessionId = sessionId;

            WriteLineSafe("已连接远程 Shell: target=" + targetId + " session=" + sessionId + " fingerprint=" + fp + " ptyResize=" + ptyResize);
            WriteLineSafe("[交互式 Shell 模式：行首输入 '~.' 切回 sshl> 命令模式，'~c' 关闭会话，'~r [cols rows]' 调整窗口]");
            return true;
        }

        public void RunInteractiveLoop()
        {
            if (string.IsNullOrEmpty(_attachedSessionId))
            {
                WriteLineSafe("已连接 sshld 控制端。输入 'help' 查看命令，输入 'list' 查看已授权目标。");
            }

            while (!_exitRequested && _client.IsConnected)
            {
                string activeSession = _attachedSessionId;
                if (string.IsNullOrEmpty(activeSession))
                {
                    RunCommandPromptIteration();
                }
                else
                {
                    RunShellModeIteration(activeSession);
                }
            }
        }

        private void RunCommandPromptIteration()
        {
            lock (_consoleLock)
            {
                Console.Write("sshl> ");
            }

            string line = Console.ReadLine();
            if (line == null)
            {
                _exitRequested = true;
                return;
            }

            string[] tokens = SplitConsoleTokens(line);
            if (tokens.Length == 0)
            {
                return;
            }

            string cmdName = tokens[0];
            string[] cmdArgs = new string[tokens.Length - 1];
            Array.Copy(tokens, 1, cmdArgs, 0, cmdArgs.Length);

            IConsoleCommandHandler handler;
            if (!_commands.TryGetValue(cmdName, out handler))
            {
                WriteLineSafe("未知命令: " + cmdName + "（输入 help 查看可用命令）");
                return;
            }

            try
            {
                handler.Execute(this, cmdArgs);
            }
            catch (Exception ex)
            {
                WriteLineSafe("[错误] " + ex.Message);
            }
        }

        private void RunShellModeIteration(string sessionId)
        {
            string line = Console.ReadLine();
            if (line == null)
            {
                _attachedSessionId = null;
                _exitRequested = true;
                return;
            }

            // 行首转义序列控制会话，无需图形界面按钮
            if (string.Equals(line, "~.", StringComparison.Ordinal))
            {
                _attachedSessionId = null;
                WriteLineSafe("[已切回命令模式，会话 " + sessionId + " 仍在后台运行]");
                return;
            }

            if (string.Equals(line, "~c", StringComparison.Ordinal))
            {
                CloseAndDetach(sessionId);
                return;
            }

            if (line.StartsWith("~r", StringComparison.Ordinal))
            {
                HandleInlineResize(sessionId, line);
                return;
            }

            string toSend = line.StartsWith("~~", StringComparison.Ordinal) ? line.Substring(1) : line;
            try
            {
                ControlEnvelope resp = _client.WriteShell(sessionId, toSend + "\n", null, 10000);
                if (IsErrorEnvelope(resp))
                {
                    PrintErrorEnvelope(resp);
                    _attachedSessionId = null;
                }
            }
            catch (Exception ex)
            {
                WriteLineSafe("[发送失败] " + ex.Message);
                _attachedSessionId = null;
            }
        }

        private void HandleInlineResize(string sessionId, string line)
        {
            string[] parts = line.Split(new char[] { ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries);
            int cols;
            int rows;
            if (parts.Length >= 3 && int.TryParse(parts[1], out cols) && int.TryParse(parts[2], out rows))
            {
                SendResizeAndPrint(sessionId, cols, rows);
                return;
            }

            try
            {
                cols = Math.Max(ProtocolConstants.MinTerminalColumns, Math.Min(ProtocolConstants.MaxTerminalColumns, Console.WindowWidth));
                rows = Math.Max(ProtocolConstants.MinTerminalRows, Math.Min(ProtocolConstants.MaxTerminalRows, Console.WindowHeight));
            }
            catch
            {
                cols = 80;
                rows = 24;
            }
            SendResizeAndPrint(sessionId, cols, rows);
        }

        private void ShowHelp(ConsoleShellHost host, string[] args)
        {
            WriteLineSafe("可用命令:");
            HashSet<string> printed = new HashSet<string>(StringComparer.Ordinal);
            foreach (IConsoleCommandHandler h in _commands.Values)
            {
                if (printed.Add(h.Usage))
                {
                    WriteLineSafe("  " + h.Usage);
                }
            }
            WriteLineSafe("交互式 Shell 转义命令（行首输入）: '~.' 返回命令模式 | '~c' 关闭会话 | '~r [cols rows]' 调整窗口 | '~~' 发送字面 '~'");
        }

        private void HandleList(ConsoleShellHost host, string[] args)
        {
            ControlEnvelope resp = _client.ListSessions(10000);
            if (IsErrorEnvelope(resp))
            {
                PrintErrorEnvelope(resp);
                return;
            }

            WriteLineSafe("--- 已授权目标 ---");
            object rawTargets;
            if (resp.Payload.TryGetValue("targets", out rawTargets) && rawTargets is IEnumerable)
            {
                int count = 0;
                foreach (object item in (IEnumerable)rawTargets)
                {
                    Dictionary<string, object> td = item as Dictionary<string, object>;
                    if (td == null) continue;
                    string id = PayloadHelper.GetOptionalString(td, "targetId", string.Empty, 128);
                    string name = PayloadHelper.GetOptionalString(td, "displayName", id, 256);
                    string[] modes = PayloadHelper.GetOptionalStringArray(td, "allowedModes", 8, 32);
                    WriteLineSafe(string.Format(CultureInfo.InvariantCulture, "  {0,-20} {1,-24} 模式=[{2}]", id, name, string.Join(",", modes)));
                    count++;
                }
                if (count == 0) WriteLineSafe("  (无可用目标)");
            }

            WriteLineSafe("--- 当前活动会话 ---");
            object rawSessions;
            if (resp.Payload.TryGetValue("sessions", out rawSessions) && rawSessions is IEnumerable)
            {
                int count = 0;
                foreach (object item in (IEnumerable)rawSessions)
                {
                    Dictionary<string, object> sd = item as Dictionary<string, object>;
                    if (sd == null) continue;
                    string sid = PayloadHelper.GetOptionalString(sd, "sessionId", string.Empty, 64);
                    string tid = PayloadHelper.GetOptionalString(sd, "targetId", string.Empty, 128);
                    string mode = PayloadHelper.GetOptionalString(sd, "mode", string.Empty, 32);
                    WriteLineSafe(string.Format(CultureInfo.InvariantCulture, "  {0,-20} target={1,-18} mode={2}", sid, tid, mode));
                    count++;
                }
                if (count == 0) WriteLineSafe("  (无活动会话)");
            }
        }

        private void HandleOpen(ConsoleShellHost host, string[] args)
        {
            if (args.Length < 1)
            {
                WriteLineSafe("用法: open <targetId> [shell|exec] [cols] [rows]");
                return;
            }

            string targetId = args[0];
            string mode = args.Length >= 2 ? args[1] : SessionModes.Shell;
            int cols = 80;
            int rows = 24;
            try
            {
                cols = Math.Max(ProtocolConstants.MinTerminalColumns, Math.Min(ProtocolConstants.MaxTerminalColumns, Console.WindowWidth));
                rows = Math.Max(ProtocolConstants.MinTerminalRows, Math.Min(ProtocolConstants.MaxTerminalRows, Console.WindowHeight));
            }
            catch { }

            if (args.Length >= 3) int.TryParse(args[2], out cols);
            if (args.Length >= 4) int.TryParse(args[3], out rows);

            ControlEnvelope resp = _client.OpenSession(targetId, mode, cols, rows, null, 20000);
            if (IsErrorEnvelope(resp))
            {
                PrintErrorEnvelope(resp);
                return;
            }

            string sessionId = PayloadHelper.GetRequiredString(resp.Payload, "sessionId", 64);
            string fp = PayloadHelper.GetOptionalString(resp.Payload, "hostFingerprint", string.Empty, 128);
            bool ptyResize = PayloadHelper.GetOptionalBool(resp.Payload, "ptyResize", false);

            WriteLineSafe("会话已打开: sessionId=" + sessionId + " target=" + targetId + " mode=" + mode + " fingerprint=" + fp + " ptyResize=" + ptyResize);

            if (string.Equals(mode, SessionModes.Shell, StringComparison.Ordinal))
            {
                _attachedSessionId = sessionId;
                WriteLineSafe("[已进入交互式 Shell 模式，行首输入 '~.' 返回命令模式，'~c' 关闭会话]");
            }
        }

        private void HandleAttach(ConsoleShellHost host, string[] args)
        {
            if (args.Length < 1)
            {
                WriteLineSafe("用法: attach <sessionId>");
                return;
            }
            _attachedSessionId = args[0];
            WriteLineSafe("[已切换到会话 " + _attachedSessionId + "，行首输入 '~.' 返回命令模式]");
        }

        private void HandleExec(ConsoleShellHost host, string[] args)
        {
            if (args.Length < 2)
            {
                WriteLineSafe("用法: exec <sessionId> <program> [args...] [--timeout <ms>] [--cwd <dir>]");
                return;
            }

            string sessionId = args[0];
            string program = args[1];
            List<string> execArgs = new List<string>();
            int timeoutMs = ProtocolConstants.DefaultExecTimeoutMs;
            string cwd = null;

            for (int i = 2; i < args.Length; i++)
            {
                if (string.Equals(args[i], "--timeout", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                {
                    int.TryParse(args[++i], out timeoutMs);
                }
                else if (string.Equals(args[i], "--cwd", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                {
                    cwd = args[++i];
                }
                else
                {
                    execArgs.Add(args[i]);
                }
            }

            ControlEnvelope resp = _client.ExecuteStructured(
                sessionId,
                program,
                execArgs.ToArray(),
                cwd,
                timeoutMs,
                null,
                timeoutMs + 10000);

            if (IsErrorEnvelope(resp))
            {
                PrintErrorEnvelope(resp);
                return;
            }

            int exitCode = PayloadHelper.GetOptionalInt(resp.Payload, "exitCode", -1, int.MinValue, int.MaxValue);
            long durationMs = PayloadHelper.GetOptionalLong(resp.Payload, "durationMs", 0);
            bool timedOut = PayloadHelper.GetOptionalBool(resp.Payload, "timedOut", false);
            bool cancelled = PayloadHelper.GetOptionalBool(resp.Payload, "cancelled", false);
            bool truncated = PayloadHelper.GetOptionalBool(resp.Payload, "truncated", false);

            WriteLineSafe(string.Format(
                CultureInfo.InvariantCulture,
                "[exec 完成] exitCode={0} durationMs={1} timedOut={2} cancelled={3} truncated={4}",
                exitCode, durationMs, timedOut, cancelled, truncated));
        }

        private void HandleResize(ConsoleShellHost host, string[] args)
        {
            int cols;
            int rows;
            if (args.Length < 3 || !int.TryParse(args[1], out cols) || !int.TryParse(args[2], out rows))
            {
                WriteLineSafe("用法: resize <sessionId> <cols> <rows>");
                return;
            }
            SendResizeAndPrint(args[0], cols, rows);
        }

        private void HandleClose(ConsoleShellHost host, string[] args)
        {
            if (args.Length < 1)
            {
                WriteLineSafe("用法: close <sessionId>");
                return;
            }
            CloseAndDetach(args[0]);
        }

        private void HandlePing(ConsoleShellHost host, string[] args)
        {
            Stopwatch sw = Stopwatch.StartNew();
            ControlEnvelope resp = _client.SendHeartbeat(++_pingSeq, 5000);
            sw.Stop();
            if (IsErrorEnvelope(resp))
            {
                PrintErrorEnvelope(resp);
                return;
            }
            string serverTime = PayloadHelper.GetOptionalString(resp.Payload, "serverTime", string.Empty, 64);
            WriteLineSafe("heartbeat OK rtt=" + sw.ElapsedMilliseconds + "ms serverTime=" + serverTime);
        }

        private void HandleQuit(ConsoleShellHost host, string[] args)
        {
            _exitRequested = true;
        }

        private void SendResizeAndPrint(string sessionId, int cols, int rows)
        {
            ControlEnvelope resp = _client.ResizeShell(sessionId, cols, rows, 5000);
            if (IsErrorEnvelope(resp))
            {
                PrintErrorEnvelope(resp);
                return;
            }
            bool applied = PayloadHelper.GetOptionalBool(resp.Payload, "applied", false);
            WriteLineSafe("窗口调整结果: sessionId=" + sessionId + " " + cols + "x" + rows + " applied=" + applied);
        }

        private void CloseAndDetach(string sessionId)
        {
            ControlEnvelope resp = _client.CloseSession(sessionId, null, 10000);
            if (string.Equals(_attachedSessionId, sessionId, StringComparison.Ordinal))
            {
                _attachedSessionId = null;
            }
            if (IsErrorEnvelope(resp))
            {
                PrintErrorEnvelope(resp);
                return;
            }
            WriteLineSafe("会话已关闭: " + sessionId);
        }

        private void WireClientEvents()
        {
            _client.ShellDataReceived += delegate(ControlEnvelope env)
            {
                string sessionId = PayloadHelper.GetOptionalString(env.Payload, "sessionId", string.Empty, 64);
                string data = PayloadHelper.GetOptionalString(env.Payload, "data", string.Empty, 0);
                bool isFinal = PayloadHelper.GetOptionalBool(env.Payload, "isFinal", false);

                if (!string.IsNullOrEmpty(data))
                {
                    lock (_consoleLock)
                    {
                        Console.Write(data);
                    }
                }

                if (isFinal)
                {
                    if (string.Equals(_attachedSessionId, sessionId, StringComparison.Ordinal))
                    {
                        _attachedSessionId = null;
                    }
                    WriteLineSafe("\n[远端 Shell 已结束: " + sessionId + "]");
                }
            };

            _client.ExecChunkReceived += delegate(ControlEnvelope env)
            {
                string channel = PayloadHelper.GetOptionalString(env.Payload, "channel", StreamChannels.Stdout, 16);
                string data = PayloadHelper.GetOptionalString(env.Payload, "data", string.Empty, 0);
                if (string.IsNullOrEmpty(data)) return;
                lock (_consoleLock)
                {
                    if (string.Equals(channel, StreamChannels.Stderr, StringComparison.Ordinal))
                    {
                        Console.Error.Write(data);
                    }
                    else
                    {
                        Console.Out.Write(data);
                    }
                }
            };

            _client.SessionClosedReceived += delegate(ControlEnvelope env)
            {
                string sid = PayloadHelper.GetOptionalString(env.Payload, "sessionId", string.Empty, 64);
                string reason = PayloadHelper.GetOptionalString(env.Payload, "reason", string.Empty, 128);
                if (string.Equals(_attachedSessionId, sid, StringComparison.Ordinal))
                {
                    _attachedSessionId = null;
                }
                WriteLineSafe("\n[服务端通知会话已关闭: " + sid + " reason=" + reason + "]");
            };

            _client.ServerErrorReceived += delegate(ControlEnvelope env)
            {
                PrintErrorEnvelope(env);
            };

            _client.SequenceGapDetected += delegate(string streamId, long expected, long actual)
            {
                WriteLineSafe("\n[协议告警] 流 " + streamId + " 序号不连续: expected=" + expected + " actual=" + actual);
            };

            _client.Disconnected += delegate(string reason)
            {
                _attachedSessionId = null;
                WriteLineSafe("\n[控制连接已断开] " + reason);
            };
        }

        private void RegisterCommand(IConsoleCommandHandler handler)
        {
            _commands[handler.Name] = handler;
        }

        private static bool IsErrorEnvelope(ControlEnvelope env)
        {
            return env == null || string.Equals(env.Type, MessageTypes.Error, StringComparison.Ordinal);
        }

        private void PrintErrorEnvelope(ControlEnvelope env)
        {
            if (env == null)
            {
                WriteLineSafe("[错误] 空响应");
                return;
            }
            string code = PayloadHelper.GetOptionalString(env.Payload, "code", ErrorCodes.InternalError, 64);
            string msg = PayloadHelper.GetOptionalString(env.Payload, "message", string.Empty, 512);
            WriteLineSafe("[服务端错误] code=" + code + " message=" + msg);
        }

        private void WriteLineSafe(string text)
        {
            lock (_consoleLock)
            {
                Console.WriteLine(text);
            }
        }

        /// <summary>支持双引号包裹参数的控制台输入切分器。</summary>
        public static string[] SplitConsoleTokens(string line)
        {
            List<string> tokens = new List<string>();
            if (string.IsNullOrWhiteSpace(line))
            {
                return new string[0];
            }

            StringBuilder current = new StringBuilder();
            bool inQuotes = false;
            for (int i = 0; i < line.Length; i++)
            {
                char ch = line[i];
                if (ch == '"')
                {
                    inQuotes = !inQuotes;
                    continue;
                }
                if (char.IsWhiteSpace(ch) && !inQuotes)
                {
                    if (current.Length > 0)
                    {
                        tokens.Add(current.ToString());
                        current.Length = 0;
                    }
                    continue;
                }
                current.Append(ch);
            }

            if (current.Length > 0)
            {
                tokens.Add(current.ToString());
            }

            return tokens.ToArray();
        }

        private sealed class DelegateConsoleCommand : IConsoleCommandHandler
        {
            private readonly string _name;
            private readonly string _usage;
            private readonly Action<ConsoleShellHost, string[]> _execute;

            public DelegateConsoleCommand(string name, string usage, Action<ConsoleShellHost, string[]> execute)
            {
                _name = name;
                _usage = usage;
                _execute = execute;
            }

            public string Name { get { return _name; } }
            public string Usage { get { return _usage; } }

            public void Execute(ConsoleShellHost host, string[] args)
            {
                _execute(host, args);
            }
        }
    }
}
