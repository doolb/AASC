using System;
using System.Runtime.InteropServices;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    /// <summary>窗口句柄和进程只在插件内部用于识别同一任务栏。不接受客户端提供的句柄或标志。</summary>
    internal readonly struct TaskbarState
    {
        internal const uint AutoHide = 1;
        internal readonly IntPtr Handle;
        internal readonly uint Process, Flags;
        internal readonly bool Revealed;
        internal bool Hidden => (Flags & AutoHide) != 0;
        internal TaskbarState(IntPtr handle, uint process, uint flags, bool revealed=false)
        {
            Handle=handle; Process=process; Flags=flags; Revealed=revealed;
        }
        internal bool SameBar(TaskbarState other) => Handle==other.Handle && Process==other.Process;
    }

    internal interface ITaskbar
    {
        bool Interactive { get; }
        TaskbarState Read();
        bool SetAutoHide(TaskbarState expected, bool enabled);
    }

#if !VD_SERVER
    /// <summary>
    /// 交给 Explorer 管理工作区和边缘唤出。每次只改自动隐藏位，不隐藏窗口、不改注册表。
    /// 恢复可以发生在锁屏后，但线程必须仍属于原来的 Default 桌面，且任务栏身份必须一致。
    /// </summary>
    internal sealed class WindowsTaskbar : ITaskbar
    {
        private const uint GetState=4, SetState=10;
        [StructLayout(LayoutKind.Sequential)]
        private struct Bounds { internal int Left, Top, Right, Bottom; }
        [StructLayout(LayoutKind.Sequential)]
        private struct AppBarData
        {
            internal uint Size;
            internal IntPtr Window;
            internal uint Message, Edge;
            internal int Left, Top, Right, Bottom;
            internal IntPtr Param;
        }

        [DllImport("user32.dll", CharSet=CharSet.Unicode)]
        private static extern IntPtr FindWindow(string className, string? title);
        [DllImport("user32.dll")] private static extern IntPtr GetShellWindow();
        [DllImport("user32.dll")] private static extern int GetSystemMetrics(int index);
        [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr handle, out Bounds bounds);
        [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr handle);
        [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr handle, out uint process);
        [DllImport("shell32.dll")] private static extern UIntPtr SHAppBarMessage(uint message, ref AppBarData data);

        public bool Interactive
        {
            get
            {
                try { WindowsAppWindows.RequireDesktop(); return true; }
                catch (WindowFailure) { return false; }
            }
        }

        private static AppBarData Data(IntPtr handle) => new AppBarData {
            Size=(uint)Marshal.SizeOf<AppBarData>(), Window=handle
        };

        private static bool Revealed(IntPtr handle)
        {
            // 这里只判断主任务栏是否还占着可见区域。收起后留在屏幕边缘的窄条用于唤出，
            // Windows 的鼠标停留和应用提醒可能令任务栏暂时保持展开，不代替用户处理它们。
            if (!IsWindowVisible(handle) || !GetWindowRect(handle,out Bounds bounds)) return false;
            int width=Math.Min(bounds.Right,GetSystemMetrics(0))-Math.Max(bounds.Left,0);
            int height=Math.Min(bounds.Bottom,GetSystemMetrics(1))-Math.Max(bounds.Top,0);
            return width>8 && height>8;
        }

        public TaskbarState Read()
        {
            InputDesktop.EnsureThreadOnInputDesktop("Default");
            IntPtr handle=FindWindow("Shell_TrayWnd",null);
            if (handle==IntPtr.Zero || GetWindowThreadProcessId(handle,out uint process)==0 || process==0 ||
                GetWindowThreadProcessId(GetShellWindow(),out uint shell)==0 || shell!=process)
                throw new InvalidOperationException("无法确认当前用户的 Windows 任务栏");
            AppBarData data=Data(handle);
            uint flags=SHAppBarMessage(GetState,ref data).ToUInt32();
            return new TaskbarState(handle,process,flags,(flags & TaskbarState.AutoHide)!=0 && Revealed(handle));
        }

        public bool SetAutoHide(TaskbarState expected, bool enabled)
        {
            // 开启前再次确认输入桌面。撤销只允许命中本轮记录的外壳，即使暂时切去了安全桌面。
            if (enabled && !Interactive) return false;
            TaskbarState current=Read();
            if (!current.SameBar(expected) || current.Hidden!=expected.Hidden) return false;
            AppBarData data=Data(current.Handle);
            uint flags=enabled ? current.Flags | TaskbarState.AutoHide : current.Flags & ~TaskbarState.AutoHide;
            data.Param=new IntPtr(unchecked((int)flags));
            SHAppBarMessage(SetState,ref data);
            // ABM_SETSTATE 返回成功不代表 Explorer 已采纳，必须回读同一任务栏。
            TaskbarState after=Read();
            return after.SameBar(current) && after.Hidden==enabled;
        }
    }
#endif
}
