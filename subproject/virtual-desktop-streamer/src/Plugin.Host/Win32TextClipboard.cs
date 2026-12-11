using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Threading;
using Aasc.Streamer.Plugin.Sdk;

namespace Aasc.Streamer.Plugin.Host
{
    /// <summary>Windows 交互会话中的 Unicode 文本注入与 CF_UNICODETEXT 剪贴板操作。</summary>
    internal static class Win32TextClipboard
    {
        internal const int MaxTextInputChars = 65536;
        internal const int MaxClipboardChars = 262144;
        private const uint CF_DIB = 8;
        private const uint CF_UNICODETEXT = 13;
        private const uint CF_DIBV5 = 17;
        private const uint GMEM_MOVEABLE = 0x0002;
        private const uint INPUT_KEYBOARD = 1;
        private const uint KEYEVENTF_KEYUP = 0x0002;
        private const uint KEYEVENTF_UNICODE = 0x0004;
        private const ushort VK_TAB = 0x09;
        private const ushort VK_RETURN = 0x0D;
        private const int InputBatchSize = 256;

        private static readonly object ClipboardGate = new object();
        private static readonly object InputGate = new object();
        private static uint lastWrittenSequence;

        [StructLayout(LayoutKind.Sequential)]
        private struct INPUT
        {
            public uint type;
            public INPUTUNION input;
        }

        [StructLayout(LayoutKind.Explicit)]
        private struct INPUTUNION
        {
            // 必须包含 MOUSEINPUT，确保 x86/x64 下 SendInput 校验的 cbSize 与原生定义一致。
            [FieldOffset(0)] public MOUSEINPUT mouse;
            [FieldOffset(0)] public KEYBDINPUT keyboard;
            [FieldOffset(0)] public HARDWAREINPUT hardware;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct MOUSEINPUT
        {
            public int dx;
            public int dy;
            public uint mouseData;
            public uint flags;
            public uint time;
            public IntPtr extraInfo;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct KEYBDINPUT
        {
            public ushort virtualKey;
            public ushort scanCode;
            public uint flags;
            public uint time;
            public IntPtr extraInfo;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct HARDWAREINPUT
        {
            public uint message;
            public ushort parameterLow;
            public ushort parameterHigh;
        }

        [DllImport("user32.dll", SetLastError = true)]
        private static extern uint SendInput(uint numberOfInputs, INPUT[] inputs, int size);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool OpenClipboard(IntPtr newOwner);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool CloseClipboard();

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool EmptyClipboard();

        [DllImport("user32.dll")]
        private static extern bool IsClipboardFormatAvailable(uint format);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern IntPtr GetClipboardData(uint format);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern IntPtr SetClipboardData(uint format, IntPtr memory);

        [DllImport("user32.dll")]
        private static extern uint GetClipboardSequenceNumber();

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern uint RegisterClipboardFormatW(string format);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern UIntPtr GlobalSize(IntPtr memory);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr GlobalAlloc(uint flags, UIntPtr bytes);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr GlobalLock(IntPtr memory);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool GlobalUnlock(IntPtr memory);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr GlobalFree(IntPtr memory);

        private static void EnsureWindows()
        {
            if (Environment.OSVersion.Platform != PlatformID.Win32NT)
                throw new PlatformNotSupportedException("当前操作仅支持 Windows");
        }

        public static void SendUnicodeText(string text)
        {
            EnsureWindows();
            if (string.IsNullOrEmpty(text) || text.Length > MaxTextInputChars)
                throw new ArgumentException("文本输入长度无效");

            string normalized = text.Replace("\r\n", "\n").Replace('\r', '\n');
            var events = new List<INPUT>(normalized.Length * 2);
            for (int index = 0; index < normalized.Length; index++)
            {
                char ch = normalized[index];
                if (ch == '\n')
                {
                    AddVirtualKey(events, VK_RETURN);
                    continue;
                }
                if (ch == '\t')
                {
                    AddVirtualKey(events, VK_TAB);
                    continue;
                }
                if (char.IsHighSurrogate(ch) && index + 1 < normalized.Length && char.IsLowSurrogate(normalized[index + 1]))
                {
                    char low = normalized[++index];
                    AddUnicodeKey(events, ch, false);
                    AddUnicodeKey(events, low, false);
                    AddUnicodeKey(events, ch, true);
                    AddUnicodeKey(events, low, true);
                    continue;
                }
                AddUnicodeKey(events, ch, false);
                AddUnicodeKey(events, ch, true);
            }

            if (events.Count == 0) return;
            int structSize = Marshal.SizeOf(typeof(INPUT));
            lock (InputGate)
            {
                for (int offset = 0; offset < events.Count; offset += InputBatchSize)
                {
                    int count = Math.Min(InputBatchSize, events.Count - offset);
                    INPUT[] batch = events.GetRange(offset, count).ToArray();
                    uint sent = SendInput((uint)batch.Length, batch, structSize);
                    if (sent != batch.Length)
                    {
                        int error = Marshal.GetLastWin32Error();
                        throw new Win32Exception(error, $"Unicode 文本注入失败 (Win32={error}, sent={sent}/{batch.Length})");
                    }
                }
            }
        }

        private static void AddVirtualKey(List<INPUT> events, ushort virtualKey)
        {
            events.Add(new INPUT
            {
                type = INPUT_KEYBOARD,
                input = new INPUTUNION { keyboard = new KEYBDINPUT { virtualKey = virtualKey } }
            });
            events.Add(new INPUT
            {
                type = INPUT_KEYBOARD,
                input = new INPUTUNION { keyboard = new KEYBDINPUT { virtualKey = virtualKey, flags = KEYEVENTF_KEYUP } }
            });
        }

        private static void AddUnicodeKey(List<INPUT> events, char character, bool keyUp)
        {
            events.Add(new INPUT
            {
                type = INPUT_KEYBOARD,
                input = new INPUTUNION
                {
                    keyboard = new KEYBDINPUT
                    {
                        virtualKey = 0,
                        scanCode = character,
                        flags = keyUp ? (KEYEVENTF_UNICODE | KEYEVENTF_KEYUP) : KEYEVENTF_UNICODE
                    }
                }
            });
        }

        public static HostClipboardSnapshot GetText()
        {
            EnsureWindows();
            lock (ClipboardGate)
            {
                uint sequence = GetClipboardSequenceNumber();
                if (!IsClipboardFormatAvailable(CF_UNICODETEXT))
                    return new HostClipboardSnapshot { Sequence = sequence, Text = "" };

                OpenClipboardWithRetry();
                try
                {
                    IntPtr handle = GetClipboardData(CF_UNICODETEXT);
                    if (handle == IntPtr.Zero)
                        return new HostClipboardSnapshot { Sequence = GetClipboardSequenceNumber(), Text = "" };
                    IntPtr pointer = GlobalLock(handle);
                    if (pointer == IntPtr.Zero)
                        throw new Win32Exception(Marshal.GetLastWin32Error(), "无法锁定剪贴板数据");
                    try
                    {
                        string value = Marshal.PtrToStringUni(pointer) ?? "";
                        if (value.Length > MaxClipboardChars) value = value.Substring(0, MaxClipboardChars);
                        return new HostClipboardSnapshot { Sequence = GetClipboardSequenceNumber(), Text = value };
                    }
                    finally
                    {
                        GlobalUnlock(handle);
                    }
                }
                finally
                {
                    CloseClipboard();
                }
            }
        }

        public static void SetText(string text)
        {
            EnsureWindows();
            if (text == null || text.Length > MaxClipboardChars)
                throw new ArgumentException("剪贴板文本长度超出范围");

            int bytes = checked((text.Length + 1) * 2);
            lock (ClipboardGate)
            {
                IntPtr memory = GlobalAlloc(GMEM_MOVEABLE, (UIntPtr)bytes);
                if (memory == IntPtr.Zero)
                    throw new Win32Exception(Marshal.GetLastWin32Error(), "分配剪贴板内存失败");

                bool transferOwnership = false;
                try
                {
                    IntPtr pointer = GlobalLock(memory);
                    if (pointer == IntPtr.Zero)
                        throw new Win32Exception(Marshal.GetLastWin32Error(), "锁定剪贴板内存失败");
                    try
                    {
                        char[] chars = text.ToCharArray();
                        if (chars.Length > 0) Marshal.Copy(chars, 0, pointer, chars.Length);
                        Marshal.WriteInt16(pointer, chars.Length * 2, 0);
                    }
                    finally
                    {
                        GlobalUnlock(memory);
                    }

                    OpenClipboardWithRetry();
                    try
                    {
                        if (!EmptyClipboard())
                            throw new Win32Exception(Marshal.GetLastWin32Error(), "清空剪贴板失败");
                        if (SetClipboardData(CF_UNICODETEXT, memory) == IntPtr.Zero)
                            throw new Win32Exception(Marshal.GetLastWin32Error(), "写入剪贴板失败");
                        transferOwnership = true;
                    }
                    finally
                    {
                        CloseClipboard();
                    }
                    // 关闭剪贴板后再读取序列号，确保包含系统及监听链路可能产生的最终序号变化。
                    lastWrittenSequence = GetClipboardSequenceNumber();
                }
                finally
                {
                    if (!transferOwnership) GlobalFree(memory);
                }
            }
        }

        public static HostClipboardSnapshot? ReadChange(long lastSequence)
        {
            EnsureWindows();
            uint current;
            lock (ClipboardGate)
            {
                current = GetClipboardSequenceNumber();
                if (current == 0 || current == lastSequence || current == lastWrittenSequence)
                    return null;
            }
            return GetText();
        }

        public static HostClipboardSnapshot? GetImage()
        {
            EnsureWindows();
            lock (ClipboardGate)
            {
                uint sequence = GetClipboardSequenceNumber();
                uint pngFormat = RegisterClipboardFormatW("PNG");
                bool hasPng = pngFormat != 0 && IsClipboardFormatAvailable(pngFormat);
                bool hasDibV5 = IsClipboardFormatAvailable(CF_DIBV5);
                bool hasDib = IsClipboardFormatAvailable(CF_DIB);
                if (!hasPng && !hasDibV5 && !hasDib)
                    return new HostClipboardSnapshot { Sequence = sequence, Kind = HostClipboardKind.None };

                OpenClipboardWithRetry();
                try
                {
                    if (hasPng)
                    {
                        byte[]? rawPng = ReadClipboardBytes(pngFormat, ClipboardImageCodec.MaxImageBytes);
                        if (ClipboardImageCodec.IsValidPng(rawPng))
                            return new HostClipboardSnapshot { Sequence = GetClipboardSequenceNumber(), Kind = HostClipboardKind.Image, ImagePng = rawPng };
                    }
                    uint dibFormat = hasDib ? CF_DIB : CF_DIBV5;
                    byte[]? dibBytes = ReadClipboardBytes(dibFormat, 64 * 1024 * 1024);
                    if (dibBytes == null || dibBytes.Length < 40)
                        return new HostClipboardSnapshot { Sequence = GetClipboardSequenceNumber(), Kind = HostClipboardKind.None };
                    byte[] encoded = ClipboardImageCodec.EncodeDibToPng(dibBytes);
                    return new HostClipboardSnapshot { Sequence = GetClipboardSequenceNumber(), Kind = HostClipboardKind.Image, ImagePng = encoded };
                }
                finally
                {
                    CloseClipboard();
                }
            }
        }

        public static void SetImage(byte[] pngBytes)
        {
            EnsureWindows();
            if (!ClipboardImageCodec.IsValidPng(pngBytes))
                throw new ArgumentException("剪贴板图片格式或大小无效");
            byte[] dibBytes = ClipboardImageCodec.DecodePngToDib(pngBytes);

            lock (ClipboardGate)
            {
                uint pngFormat = RegisterClipboardFormatW("PNG");
                IntPtr dibMem = AllocGlobalBytes(dibBytes);
                IntPtr pngMem = pngFormat != 0 ? AllocGlobalBytes(pngBytes) : IntPtr.Zero;
                bool dibOwned = false, pngOwned = false;
                try
                {
                    OpenClipboardWithRetry();
                    try
                    {
                        if (!EmptyClipboard())
                            throw new Win32Exception(Marshal.GetLastWin32Error(), "清空剪贴板失败");
                        if (SetClipboardData(CF_DIB, dibMem) == IntPtr.Zero)
                            throw new Win32Exception(Marshal.GetLastWin32Error(), "写入 DIB 剪贴板失败");
                        dibOwned = true;
                        if (pngMem != IntPtr.Zero && SetClipboardData(pngFormat, pngMem) != IntPtr.Zero)
                            pngOwned = true;
                    }
                    finally
                    {
                        CloseClipboard();
                    }
                    lastWrittenSequence = GetClipboardSequenceNumber();
                }
                finally
                {
                    if (!dibOwned && dibMem != IntPtr.Zero) GlobalFree(dibMem);
                    if (!pngOwned && pngMem != IntPtr.Zero) GlobalFree(pngMem);
                }
            }
        }

        public static HostClipboardSnapshot? ReadAnyChange(long lastSequence)
        {
            EnsureWindows();
            uint current;
            lock (ClipboardGate)
            {
                current = GetClipboardSequenceNumber();
                if (current == 0 || current == lastSequence || current == lastWrittenSequence)
                    return null;
            }
            if (IsClipboardFormatAvailable(CF_UNICODETEXT))
                return GetText();
            uint pngFormat = RegisterClipboardFormatW("PNG");
            if ((pngFormat != 0 && IsClipboardFormatAvailable(pngFormat)) || IsClipboardFormatAvailable(CF_DIB) || IsClipboardFormatAvailable(CF_DIBV5))
                return GetImage();
            return null;
        }

        private static byte[]? ReadClipboardBytes(uint format, int maxBytes)
        {
            IntPtr handle = GetClipboardData(format);
            if (handle == IntPtr.Zero) return null;
            ulong rawSize = GlobalSize(handle).ToUInt64();
            if (rawSize == 0 || rawSize > (ulong)maxBytes) return null;
            IntPtr pointer = GlobalLock(handle);
            if (pointer == IntPtr.Zero) return null;
            try
            {
                byte[] buffer = new byte[(int)rawSize];
                Marshal.Copy(pointer, buffer, 0, buffer.Length);
                return buffer;
            }
            finally
            {
                GlobalUnlock(handle);
            }
        }

        private static IntPtr AllocGlobalBytes(byte[] bytes)
        {
            IntPtr memory = GlobalAlloc(GMEM_MOVEABLE, (UIntPtr)bytes.Length);
            if (memory == IntPtr.Zero)
                throw new Win32Exception(Marshal.GetLastWin32Error(), "分配剪贴板内存失败");
            IntPtr pointer = GlobalLock(memory);
            if (pointer == IntPtr.Zero)
            {
                int err = Marshal.GetLastWin32Error();
                GlobalFree(memory);
                throw new Win32Exception(err, "锁定剪贴板内存失败");
            }
            try
            {
                Marshal.Copy(bytes, 0, pointer, bytes.Length);
                return memory;
            }
            finally
            {
                GlobalUnlock(memory);
            }
        }

        private static void OpenClipboardWithRetry()
        {
            int lastError = 0;
            for (int attempt = 0; attempt < 8; attempt++)
            {
                if (OpenClipboard(IntPtr.Zero)) return;
                lastError = Marshal.GetLastWin32Error();
                Thread.Sleep(15);
            }
            throw new Win32Exception(lastError, "宿主剪贴板正在被占用");
        }
    }
}
