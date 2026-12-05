using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    /// <summary>读取当前输入桌面身份；无权查询时必须失败，不能沿用之前缓存的画面。</summary>
    internal static class InputDesktop
    {
        private const uint DesktopReadObjects = 0x0001;
        private const int UoiName = 2;

        internal static string ReadName()
        {
            IntPtr desktop = OpenInputDesktop(0, false, DesktopReadObjects);
            if (desktop == IntPtr.Zero)
                throw new Win32Exception(Marshal.GetLastWin32Error(), "无法访问当前输入桌面；可能已切换到安全桌面");
            try { return ReadObjectName(desktop); }
            finally { CloseDesktop(desktop); }
        }

        internal static void EnsureThreadOnInputDesktop(string inputName)
        {
            IntPtr threadDesktop = GetThreadDesktop(GetCurrentThreadId());
            if (threadDesktop == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error(), "无法访问线程桌面");
            if (!string.Equals(inputName, ReadObjectName(threadDesktop), StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("当前采集线程未绑定输入桌面，无法安全截图");
        }

        internal static IntPtr BindCurrentThreadToInputDesktop()
        {
            // 抓屏工作线程在创建任何窗口或钩子前切换到活动输入桌面。
            IntPtr desktop = OpenInputDesktop(0, false, 0x01ff);
            if (desktop == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error(), "无法打开输入桌面");
            if (!SetThreadDesktop(desktop))
            {
                int error = Marshal.GetLastWin32Error();
                CloseDesktop(desktop);
                throw new Win32Exception(error, "无法绑定输入桌面");
            }
            return desktop;
        }

        internal static void ReleaseDesktop(IntPtr desktop) { if (desktop != IntPtr.Zero) CloseDesktop(desktop); }

        private static string ReadObjectName(IntPtr desktop)
        {
                GetUserObjectInformation(desktop, UoiName, null, 0, out uint bytes);
                if (bytes == 0 || bytes > 65536)
                    throw new Win32Exception(Marshal.GetLastWin32Error(), "无法读取输入桌面名称");
                StringBuilder name = new StringBuilder(checked((int)(bytes / 2 + 1)));
                if (!GetUserObjectInformation(desktop, UoiName, name, bytes, out _))
                    throw new Win32Exception(Marshal.GetLastWin32Error(), "无法读取输入桌面名称");
                if (name.Length == 0) throw new InvalidOperationException("输入桌面名称为空");
                return name.ToString();
        }

        [DllImport("user32.dll", SetLastError = true)] private static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern bool GetUserObjectInformation(IntPtr handle, int index, StringBuilder? information, uint length, out uint needed);
        [DllImport("user32.dll", SetLastError = true)] private static extern bool CloseDesktop(IntPtr desktop);
        [DllImport("user32.dll", SetLastError = true)] private static extern IntPtr GetThreadDesktop(uint threadId);
        [DllImport("user32.dll", SetLastError = true)] private static extern bool SetThreadDesktop(IntPtr desktop);
        [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();
    }
}
