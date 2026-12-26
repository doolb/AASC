using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

namespace SshSession.Client.ConsoleUi
{
    /// <summary>OpenSSH 风格回车后转义动作。</summary>
    public enum ShellEscapeAction
    {
        None = 0,
        Disconnect = 1,
        DetachToCommandMode = 2,
        CloseSession = 3
    }

    /// <summary>转义过滤器单次处理结果。</summary>
    public sealed class EscapeFilterResult
    {
        public string DataToSend { get; set; }
        public ShellEscapeAction Action { get; set; }
    }

    /// <summary>
    /// OpenSSH 风格行首转义序列过滤器（仅在回车 \r/\n 后识别 '~'，通过映射表分发动作）。
    /// 支持：~.(断开退出)、~m(切回 sshl&gt; 命令模式)、~c(关闭当前会话)、~~(发送字面量 '~')。
    /// </summary>
    public sealed class EscapeSequenceFilter
    {
        private static readonly Dictionary<char, ShellEscapeAction> EscapeActionMap = CreateEscapeActionMap();

        private bool _atLineStart = true;
        private bool _pendingTilde;

        private static Dictionary<char, ShellEscapeAction> CreateEscapeActionMap()
        {
            Dictionary<char, ShellEscapeAction> map = new Dictionary<char, ShellEscapeAction>();
            map['.'] = ShellEscapeAction.Disconnect;
            map['m'] = ShellEscapeAction.DetachToCommandMode;
            map['M'] = ShellEscapeAction.DetachToCommandMode;
            map['c'] = ShellEscapeAction.CloseSession;
            map['C'] = ShellEscapeAction.CloseSession;
            return map;
        }

        public void Reset()
        {
            _atLineStart = true;
            _pendingTilde = false;
        }

        public EscapeFilterResult Process(string input)
        {
            EscapeFilterResult result = new EscapeFilterResult();
            result.Action = ShellEscapeAction.None;
            if (string.IsNullOrEmpty(input))
            {
                result.DataToSend = string.Empty;
                return result;
            }

            StringBuilder sb = new StringBuilder(input.Length + 1);
            for (int i = 0; i < input.Length; i++)
            {
                char ch = input[i];

                if (_pendingTilde)
                {
                    _pendingTilde = false;
                    ShellEscapeAction action;
                    if (EscapeActionMap.TryGetValue(ch, out action))
                    {
                        result.Action = action;
                        _atLineStart = true;
                        break;
                    }

                    if (ch == '~')
                    {
                        sb.Append('~');
                    }
                    else
                    {
                        sb.Append('~');
                        sb.Append(ch);
                    }
                    _atLineStart = (ch == '\r' || ch == '\n');
                    continue;
                }

                if (_atLineStart && ch == '~')
                {
                    _pendingTilde = true;
                    _atLineStart = false;
                    continue;
                }

                sb.Append(ch);
                _atLineStart = (ch == '\r' || ch == '\n');
            }

            result.DataToSend = sb.ToString();
            return result;
        }
    }

    /// <summary>
    /// Windows 原生 Raw + VT100 控制台终端封装（纯 .NET 4.0 P/Invoke，零第三方依赖）。
    /// 进入交互式 Shell 时关闭本地行缓冲、本地回显与 Ctrl+C 信号拦截，并启用 VT100 输入/输出；
    /// 退出或切回命令模式时无条件恢复原控制台模式与代码页。
    /// </summary>
    public sealed class NativeConsoleTerminal : IDisposable
    {
        private const int STD_INPUT_HANDLE = -10;
        private const int STD_OUTPUT_HANDLE = -11;
        private const uint UTF8_CODEPAGE = 65001;

        private const uint ENABLE_PROCESSED_INPUT = 0x0001;
        private const uint ENABLE_LINE_INPUT = 0x0002;
        private const uint ENABLE_ECHO_INPUT = 0x0004;
        private const uint ENABLE_QUICK_EDIT_MODE = 0x0040;
        private const uint ENABLE_EXTENDED_FLAGS = 0x0080;
        private const uint ENABLE_VIRTUAL_TERMINAL_INPUT = 0x0200;

        private const uint ENABLE_PROCESSED_OUTPUT = 0x0001;
        private const uint ENABLE_VIRTUAL_TERMINAL_PROCESSING = 0x0004;
        private const uint DISABLE_NEWLINE_AUTO_RETURN = 0x0008;

        private static readonly IntPtr InvalidHandleValue = new IntPtr(-1);
        private static readonly Dictionary<ConsoleKey, string> FallbackKeyMap = CreateFallbackKeyMap();

        private readonly object _modeLock = new object();
        private readonly object _writeLock = new object();
        private readonly Decoder _inputDecoder = Encoding.UTF8.GetDecoder();
        private readonly byte[] _readBuffer = new byte[1024];
        private readonly char[] _charBuffer = new char[2048];

        private IntPtr _stdIn = IntPtr.Zero;
        private IntPtr _stdOut = IntPtr.Zero;
        private bool _hasConsoleIn;
        private bool _hasConsoleOut;
        private bool _rawModeActive;
        private bool _vtInputEnabled;
        private uint _savedInMode;
        private uint _savedOutMode;
        private uint _savedInCp;
        private uint _savedOutCp;
        private bool _savedTreatControlC;
        private volatile bool _cancelReadRequested;
        private Stream _redirectedInStream;

        public NativeConsoleTerminal()
        {
            _stdIn = GetStdHandle(STD_INPUT_HANDLE);
            _stdOut = GetStdHandle(STD_OUTPUT_HANDLE);

            uint mode;
            _hasConsoleIn = _stdIn != IntPtr.Zero && _stdIn != InvalidHandleValue && GetConsoleMode(_stdIn, out mode);
            _hasConsoleOut = _stdOut != IntPtr.Zero && _stdOut != InvalidHandleValue && GetConsoleMode(_stdOut, out mode);
        }

        public bool IsInteractiveConsole
        {
            get { return _hasConsoleIn && _hasConsoleOut; }
        }

        /// <summary>切换控制台至 Raw + VT100 模式，使交互体验与 OpenSSH 客户端一致。</summary>
        public void EnterRawMode()
        {
            lock (_modeLock)
            {
                if (_rawModeActive)
                {
                    return;
                }

                _cancelReadRequested = false;
                _inputDecoder.Reset();

                try
                {
                    _savedTreatControlC = Console.TreatControlCAsInput;
                    Console.TreatControlCAsInput = true;
                }
                catch { }

                if (_hasConsoleOut && GetConsoleMode(_stdOut, out _savedOutMode))
                {
                    _savedOutCp = GetConsoleOutputCP();
                    SetConsoleOutputCP(UTF8_CODEPAGE);

                    uint desiredOut = _savedOutMode | ENABLE_PROCESSED_OUTPUT | ENABLE_VIRTUAL_TERMINAL_PROCESSING | DISABLE_NEWLINE_AUTO_RETURN;
                    if (!SetConsoleMode(_stdOut, desiredOut))
                    {
                        SetConsoleMode(_stdOut, _savedOutMode | ENABLE_PROCESSED_OUTPUT | ENABLE_VIRTUAL_TERMINAL_PROCESSING);
                    }
                }

                _vtInputEnabled = false;
                if (_hasConsoleIn && GetConsoleMode(_stdIn, out _savedInMode))
                {
                    _savedInCp = GetConsoleCP();
                    SetConsoleCP(UTF8_CODEPAGE);

                    uint rawBase = (_savedInMode & ~(ENABLE_ECHO_INPUT | ENABLE_LINE_INPUT | ENABLE_PROCESSED_INPUT | ENABLE_QUICK_EDIT_MODE))
                        | ENABLE_EXTENDED_FLAGS;

                    if (SetConsoleMode(_stdIn, rawBase | ENABLE_VIRTUAL_TERMINAL_INPUT))
                    {
                        _vtInputEnabled = true;
                    }
                    else
                    {
                        SetConsoleMode(_stdIn, rawBase);
                    }
                }

                _rawModeActive = true;
            }
        }

        /// <summary>恢复原始控制台输入/输出模式与代码页。</summary>
        public void ExitRawMode()
        {
            lock (_modeLock)
            {
                if (!_rawModeActive)
                {
                    return;
                }

                if (_hasConsoleIn)
                {
                    try { SetConsoleMode(_stdIn, _savedInMode); } catch { }
                    if (_savedInCp != 0)
                    {
                        try { SetConsoleCP(_savedInCp); } catch { }
                    }
                }

                if (_hasConsoleOut)
                {
                    try { SetConsoleMode(_stdOut, _savedOutMode); } catch { }
                    if (_savedOutCp != 0)
                    {
                        try { SetConsoleOutputCP(_savedOutCp); } catch { }
                    }
                }

                try { Console.TreatControlCAsInput = _savedTreatControlC; } catch { }

                _vtInputEnabled = false;
                _rawModeActive = false;
            }
        }

        /// <summary>唤醒阻塞在控制台输入上的读操作（用于远端 Shell 结束或断连时立即退出）。</summary>
        public void CancelPendingRead()
        {
            _cancelReadRequested = true;
            if (_hasConsoleIn && _stdIn != IntPtr.Zero && _stdIn != InvalidHandleValue)
            {
                try { CancelIoEx(_stdIn, IntPtr.Zero); } catch { }
            }
        }

        /// <summary>读取实时控制台输入并返回 UTF-8 文本（含 VT100 按键序列）；EOF 或被取消时返回 null。</summary>
        public string ReadInputChunk()
        {
            if (_cancelReadRequested)
            {
                return null;
            }

            if (_hasConsoleIn && _vtInputEnabled)
            {
                return ReadFromWin32Handle(_stdIn);
            }

            if (_hasConsoleIn)
            {
                return ReadFallbackConsoleKey();
            }

            return ReadFromRedirectedStdin();
        }

        /// <summary>将远端输出的 UTF-8/VT100 数据无损写入终端。</summary>
        public void WriteOutput(string text)
        {
            if (string.IsNullOrEmpty(text))
            {
                return;
            }

            lock (_writeLock)
            {
                if (_hasConsoleOut && _rawModeActive)
                {
                    byte[] bytes = Encoding.UTF8.GetBytes(text);
                    int offset = 0;
                    while (offset < bytes.Length)
                    {
                        uint written;
                        int chunk = bytes.Length - offset;
                        byte[] slice;
                        if (offset == 0)
                        {
                            slice = bytes;
                        }
                        else
                        {
                            slice = new byte[chunk];
                            Buffer.BlockCopy(bytes, offset, slice, 0, chunk);
                        }

                        if (!WriteFile(_stdOut, slice, (uint)chunk, out written, IntPtr.Zero) || written == 0)
                        {
                            Console.Write(text.Substring(0));
                            break;
                        }
                        offset += (int)written;
                    }
                }
                else
                {
                    Console.Write(text);
                }
            }
        }

        /// <summary>获取当前控制台可见窗口的列数与行数。</summary>
        public bool TryGetWindowSize(out int columns, out int rows)
        {
            columns = 80;
            rows = 24;

            if (_hasConsoleOut)
            {
                CONSOLE_SCREEN_BUFFER_INFO info;
                if (GetConsoleScreenBufferInfo(_stdOut, out info))
                {
                    int w = info.srWindow.Right - info.srWindow.Left + 1;
                    int h = info.srWindow.Bottom - info.srWindow.Top + 1;
                    if (w > 0 && h > 0)
                    {
                        columns = w;
                        rows = h;
                        return true;
                    }
                }
            }

            try
            {
                int w = Console.WindowWidth;
                int h = Console.WindowHeight;
                if (w > 0 && h > 0)
                {
                    columns = w;
                    rows = h;
                    return true;
                }
            }
            catch { }

            return false;
        }

        private string ReadFromWin32Handle(IntPtr handle)
        {
            while (!_cancelReadRequested)
            {
                uint bytesRead;
                bool ok = ReadFile(handle, _readBuffer, (uint)_readBuffer.Length, out bytesRead, IntPtr.Zero);
                if (!ok || bytesRead == 0)
                {
                    return null;
                }

                int charCount = _inputDecoder.GetChars(_readBuffer, 0, (int)bytesRead, _charBuffer, 0, false);
                if (charCount > 0)
                {
                    return new string(_charBuffer, 0, charCount);
                }
            }

            return null;
        }

        private string ReadFallbackConsoleKey()
        {
            while (!_cancelReadRequested)
            {
                if (!Console.KeyAvailable)
                {
                    System.Threading.Thread.Sleep(15);
                    continue;
                }

                ConsoleKeyInfo key = Console.ReadKey(true);
                string mapped = MapFallbackKey(key);
                if (!string.IsNullOrEmpty(mapped))
                {
                    return mapped;
                }
            }

            return null;
        }

        private string ReadFromRedirectedStdin()
        {
            if (_redirectedInStream == null)
            {
                _redirectedInStream = Console.OpenStandardInput();
            }

            while (!_cancelReadRequested)
            {
                int read;
                try
                {
                    read = _redirectedInStream.Read(_readBuffer, 0, _readBuffer.Length);
                }
                catch
                {
                    return null;
                }

                if (read <= 0)
                {
                    return null;
                }

                int charCount = _inputDecoder.GetChars(_readBuffer, 0, read, _charBuffer, 0, false);
                if (charCount > 0)
                {
                    return new string(_charBuffer, 0, charCount);
                }
            }

            return null;
        }

        private static string MapFallbackKey(ConsoleKeyInfo key)
        {
            string vtSeq;
            if (FallbackKeyMap.TryGetValue(key.Key, out vtSeq))
            {
                return vtSeq;
            }

            if (key.KeyChar != '\0')
            {
                if ((key.Modifiers & ConsoleModifiers.Alt) != 0 && (key.Modifiers & ConsoleModifiers.Control) == 0)
                {
                    return "\x1b" + key.KeyChar;
                }
                return key.KeyChar.ToString();
            }

            return string.Empty;
        }

        private static Dictionary<ConsoleKey, string> CreateFallbackKeyMap()
        {
            Dictionary<ConsoleKey, string> map = new Dictionary<ConsoleKey, string>();
            map[ConsoleKey.UpArrow] = "\x1b[A";
            map[ConsoleKey.DownArrow] = "\x1b[B";
            map[ConsoleKey.RightArrow] = "\x1b[C";
            map[ConsoleKey.LeftArrow] = "\x1b[D";
            map[ConsoleKey.Home] = "\x1b[H";
            map[ConsoleKey.End] = "\x1b[F";
            map[ConsoleKey.Insert] = "\x1b[2~";
            map[ConsoleKey.Delete] = "\x1b[3~";
            map[ConsoleKey.PageUp] = "\x1b[5~";
            map[ConsoleKey.PageDown] = "\x1b[6~";
            map[ConsoleKey.F1] = "\x1bOP";
            map[ConsoleKey.F2] = "\x1bOQ";
            map[ConsoleKey.F3] = "\x1bOR";
            map[ConsoleKey.F4] = "\x1bOS";
            map[ConsoleKey.F5] = "\x1b[15~";
            map[ConsoleKey.F6] = "\x1b[17~";
            map[ConsoleKey.F7] = "\x1b[18~";
            map[ConsoleKey.F8] = "\x1b[19~";
            map[ConsoleKey.F9] = "\x1b[20~";
            map[ConsoleKey.F10] = "\x1b[21~";
            map[ConsoleKey.F11] = "\x1b[23~";
            map[ConsoleKey.F12] = "\x1b[24~";
            map[ConsoleKey.Enter] = "\r";
            map[ConsoleKey.Backspace] = "\x7f";
            map[ConsoleKey.Tab] = "\t";
            map[ConsoleKey.Escape] = "\x1b";
            return map;
        }

        public void Dispose()
        {
            CancelPendingRead();
            ExitRawMode();
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct COORD
        {
            public short X;
            public short Y;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct SMALL_RECT
        {
            public short Left;
            public short Top;
            public short Right;
            public short Bottom;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct CONSOLE_SCREEN_BUFFER_INFO
        {
            public COORD dwSize;
            public COORD dwCursorPosition;
            public ushort wAttributes;
            public SMALL_RECT srWindow;
            public COORD dwMaximumWindowSize;
        }

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr GetStdHandle(int nStdHandle);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool GetConsoleMode(IntPtr hConsoleHandle, out uint lpMode);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool SetConsoleMode(IntPtr hConsoleHandle, uint dwMode);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern uint GetConsoleCP();

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool SetConsoleCP(uint wCodePageID);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern uint GetConsoleOutputCP();

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool SetConsoleOutputCP(uint wCodePageID);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool GetConsoleScreenBufferInfo(IntPtr hConsoleOutput, out CONSOLE_SCREEN_BUFFER_INFO lpConsoleScreenBufferInfo);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool ReadFile(IntPtr hFile, [Out] byte[] lpBuffer, uint nNumberOfBytesToRead, out uint lpNumberOfBytesRead, IntPtr lpOverlapped);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool WriteFile(IntPtr hFile, byte[] lpBuffer, uint nNumberOfBytesToWrite, out uint lpNumberOfBytesWritten, IntPtr lpOverlapped);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CancelIoEx(IntPtr hFile, IntPtr lpOverlapped);
    }
}
