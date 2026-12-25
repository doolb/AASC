using System;
using System.Text;
using SshSession.Shared.Protocol;

namespace SshSession.SshAdapter
{
    /// <summary>
    /// 结构化 exec 参数安全校验与 POSIX 单引号安全转义器。
    /// 安全原则：
    /// 1. 禁止接收并裸拼未校验的 shell 命令行；
    /// 2. program 仅允许安全命令名/路径字符，禁止控制字符、空白与路径穿越；
    /// 3. 每个参数均以 POSIX 单引号包裹，内部单引号转义为 '\''，防止 $(...)、`...`、;、|、&& 等注入执行。
    /// </summary>
    public static class PosixCommandFormatter
    {
        /// <summary>校验并格式化结构化远端命令。</summary>
        public static string FormatStructured(
            string program,
            string[] arguments,
            string workingDirectory,
            int maxArgs,
            int maxCommandLength)
        {
            ValidateProgram(program);

            string[] safeArgs = arguments ?? new string[0];
            int argLimit = maxArgs > 0 ? maxArgs : ProtocolConstants.DefaultMaxExecArgs;
            if (safeArgs.Length > argLimit)
            {
                throw new ProtocolException(ErrorCodes.InvalidArgument, "exec 参数数量超出上限", false);
            }

            StringBuilder sb = new StringBuilder();

            if (!string.IsNullOrEmpty(workingDirectory))
            {
                ValidateWorkingDirectory(workingDirectory);
                sb.Append("cd -- ");
                sb.Append(EscapeSingleQuoted(workingDirectory));
                sb.Append(" && ");
            }

            sb.Append(EscapeSingleQuoted(program));

            for (int i = 0; i < safeArgs.Length; i++)
            {
                string arg = safeArgs[i];
                if (arg == null)
                {
                    throw new ProtocolException(ErrorCodes.InvalidArgument, "exec 参数不能为 null", false);
                }

                if (arg.IndexOf('\0') >= 0)
                {
                    throw new ProtocolException(ErrorCodes.InvalidArgument, "exec 参数禁止包含 NUL 字符", false);
                }

                sb.Append(' ');
                sb.Append(EscapeSingleQuoted(arg));
            }

            int lengthLimit = maxCommandLength > 0 ? maxCommandLength : ProtocolConstants.DefaultMaxExecCommandLength;
            if (sb.Length > lengthLimit)
            {
                throw new ProtocolException(ErrorCodes.InvalidArgument, "格式化后的 exec 命令长度超出上限", false);
            }

            return sb.ToString();
        }

        /// <summary>对单个字符串执行 POSIX 安全单引号转义。</summary>
        public static string EscapeSingleQuoted(string value)
        {
            if (value == null)
            {
                return "''";
            }

            if (value.IndexOf('\0') >= 0)
            {
                throw new ProtocolException(ErrorCodes.InvalidArgument, "参数禁止包含 NUL 字符", false);
            }

            // 在 POSIX shell 中，单引号内除单引号本身外没有任何元字符展开
            return "'" + value.Replace("'", "'\\''") + "'";
        }

        /// <summary>严格校验可执行程序名或路径，防止命令注入和非法字符。</summary>
        public static void ValidateProgram(string program)
        {
            if (string.IsNullOrWhiteSpace(program) || program.Length > 512)
            {
                throw new ProtocolException(ErrorCodes.InvalidArgument, "exec program 不能为空且长度不得超过 512", false);
            }

            if (program.IndexOf("..", StringComparison.Ordinal) >= 0)
            {
                throw new ProtocolException(ErrorCodes.InvalidArgument, "exec program 禁止包含路径穿越段 '..'", false);
            }

            for (int i = 0; i < program.Length; i++)
            {
                char ch = program[i];
                bool ok = (ch >= 'a' && ch <= 'z') ||
                          (ch >= 'A' && ch <= 'Z') ||
                          (ch >= '0' && ch <= '9') ||
                          ch == '.' || ch == '_' || ch == '-' || ch == '/' || ch == '+' || ch == ':' || ch == '@';
                if (!ok)
                {
                    throw new ProtocolException(
                        ErrorCodes.InvalidArgument,
                        "exec program 包含非法字符，仅允许安全可执行名或 POSIX 路径",
                        false);
                }
            }
        }

        private static void ValidateWorkingDirectory(string workingDirectory)
        {
            if (workingDirectory.Length > 1024)
            {
                throw new ProtocolException(ErrorCodes.InvalidArgument, "workingDirectory 超过最大长度限制", false);
            }

            for (int i = 0; i < workingDirectory.Length; i++)
            {
                char ch = workingDirectory[i];
                if (ch < 0x20 || ch == 0x7F)
                {
                    throw new ProtocolException(ErrorCodes.InvalidArgument, "workingDirectory 禁止包含控制字符", false);
                }
            }
        }
    }
}
