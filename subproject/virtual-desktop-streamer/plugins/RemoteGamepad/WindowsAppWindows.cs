using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    /// <summary>只对当前交互桌面上已存在的应用做窗口操作。宿主继续使用原来的整屏采集。</summary>
    internal sealed class WindowsAppWindows : IAppWindows
    {
        internal static bool Supported => Environment.OSVersion.Platform == PlatformID.Win32NT && Environment.UserInteractive;
        private const int Style=-16, ExStyle=-20, Owner=4;
        private const int ToolWindow=0x80, AppWindow=0x40000, NoActivate=0x08000000;
        private const int MaximizeBox=0x10000, Maximize=3, Restore=9;
        private const uint NoSize=0x0001, NoMove=0x0002, AsyncPosition=0x4000;
        private static readonly HashSet<string> ShellClasses=new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
            "Shell_TrayWnd","Shell_SecondaryTrayWnd","Progman","WorkerW","MultitaskingViewFrame",
            "Windows.UI.Core.CoreWindow","XamlExplorerHostIslandWindow","ApplicationManager_DesktopShellWindow"
        };

        private static void RequireDesktop()
        {
            try
            {
                if (!Supported || !string.Equals(InputDesktop.ReadName(),"Default",StringComparison.OrdinalIgnoreCase))
                    throw new WindowFailure("window_desktop");
                InputDesktop.EnsureThreadOnInputDesktop("Default");
            }
            catch (Exception) { throw new WindowFailure("window_desktop"); }
        }

        private static bool IsHidden(IntPtr handle) =>
            DwmGetWindowAttribute(handle,14,out int cloaked,sizeof(int))==0 && cloaked!=0;

        private static DesktopWindow? Inspect(IntPtr handle)
        {
            if (!IsWindowVisible(handle) || handle==GetShellWindow()) return null;
            uint thread=GetWindowThreadProcessId(handle,out uint process);
            // 排除宿主自己的窗口，避免用户通过任务栏切换到管理面或引发跨线程自等待。
            if (thread==0 || process==0 || process==GetCurrentProcessId()) return null;
            int style=GetWindowLongW(handle,ExStyle);
            if ((style & (ToolWindow|NoActivate))!=0 ||
                ((style & AppWindow)==0 && GetWindow(handle,Owner)!=IntPtr.Zero) || IsHidden(handle)) return null;
            StringBuilder name=new StringBuilder(256);
            if (GetClassNameW(handle,name,name.Capacity)==0 || ShellClasses.Contains(name.ToString())) return null;
            StringBuilder title=new StringBuilder(161);
            if (GetWindowTextW(handle,title,title.Capacity)==0 || string.IsNullOrWhiteSpace(title.ToString())) return null;
            return new DesktopWindow(handle,process,thread,name.ToString(),title.ToString());
        }

        public IReadOnlyList<DesktopWindow> List()
        {
            RequireDesktop();
            List<DesktopWindow> result=new List<DesktopWindow>();
            // 回调内只收集句柄，所有可能抛异常的托管操作都放在返回后处理。
            List<IntPtr> handles=new List<IntPtr>();
            bool complete=EnumWindows((window,_)=>{handles.Add(window);return handles.Count<4096;}, IntPtr.Zero);
            if (!complete && handles.Count<4096) throw new WindowFailure("window_unavailable");
            foreach (IntPtr window in handles)
            {
                DesktopWindow? candidate=Inspect(window);
                if (candidate!=null) result.Add(candidate);
                if (result.Count>=WindowCatalog.Limit) break;
            }
            RequireDesktop();
            return result;
        }

        public string? Icon(DesktopWindow window)
        {
            // 图标获取失败不妨碍切换，不能因为一个应用的响应慢就让整个目录不可用。
            try { return window.SameWindow(Inspect(window.Handle)) ? WindowIcon.Read(window.Handle) : null; }
            catch (Exception) { return null; }
        }

        private static void CheckTarget(DesktopWindow window)
        {
            RequireDesktop();
            if (!window.SameWindow(Inspect(window.Handle))) throw new WindowFailure("window_gone");
        }

        private static bool OwnedBy(IntPtr popup,IntPtr root)
        {
            // WPF 的对话框可以是普通的重叠窗口。直接跟随 GW_OWNER，避免仅按子窗口
            // 父级或弹窗样式判断。任何跨进程、中途消失或环形的拥有关系都不能用于切换。
            if (GetWindowThreadProcessId(root,out uint process)==0 || process==0) return false;
            IntPtr current=popup;
            for (int depth=0; depth<8 && current!=IntPtr.Zero; depth++)
            {
                if (GetWindowThreadProcessId(current,out uint ownerProcess)==0 || process!=ownerProcess) return false;
                current=GetWindow(current,Owner);
                if (current==root) return true;
            }
            return false;
        }

        private static IntPtr InteractiveTarget(IntPtr root)
        {
            if (IsWindowEnabled(root)) return root;
            // 文件选择器、保存提示等会禁用所属窗口，只允许激活同一所有者链中的可见对话框。
            IntPtr popup=GetLastActivePopup(root);
            if (popup!=IntPtr.Zero && popup!=root && OwnedBy(popup,root) &&
                IsWindowEnabled(popup) && IsWindowVisible(popup) && !IsHidden(popup)) return popup;
            throw new WindowFailure("window_blocked");
        }

        internal enum FocusStep { Wait, Request, Confirm, Interrupted }

        // ShowWindowAsync 成功仅代表已提交操作。恢复未完成时请求前台容易丢失，
        // 其他应用在等待期间被用户激活时也不能继续尝试把它盖住。
        internal static FocusStep NextFocusStep(IntPtr previous, IntPtr active, IntPtr root, IntPtr target,
            bool minimized, bool requested)
        {
            if (active!=IntPtr.Zero && active!=previous && active!=root && active!=target)
                return FocusStep.Interrupted;
            if (minimized) return FocusStep.Wait;
            if (active==target) return FocusStep.Confirm;
            return requested ? FocusStep.Wait : FocusStep.Request;
        }

        public async Task<bool> ActivateAsync(DesktopWindow window, Func<bool> authorized, CancellationToken token)
        {
            token.ThrowIfCancellationRequested();
            if (!authorized()) throw new WindowFailure("access_denied");
            CheckTarget(window);
            IntPtr root=window.Handle;
            bool maximize=(GetWindowLongW(root,Style)&MaximizeBox)!=0;
            IntPtr target=InteractiveTarget(root);
            IntPtr previous=GetForegroundWindow();
            Stopwatch elapsed=Stopwatch.StartNew();
            // 不向其他应用发送同步窗口消息。固定大小的工具、模态对话框只恢复，保留其布局。
            if (target!=root && IsIconic(root)) ShowWindowAsync(root,Restore);
            // 可见窗口再次执行 SW_SHOW 时可能不改变前后顺序。后台原尺寸窗口用 HWND_TOP
            // 请求正常层级的前台位置，不设为永久置顶，不改变位置、大小，也不模拟按键。
            switch (target==root && maximize && !IsZoomed(root), IsIconic(target))
            {
                case (true, _): ShowWindowAsync(target,Maximize); break;
                case (_, true): ShowWindowAsync(target,Restore); break;
                default:
                    if (GetForegroundWindow()!=target)
                        SetWindowPos(target,IntPtr.Zero,0,0,0,0,NoSize|NoMove|AsyncPosition);
                    break;
            }
            // 最小化的慢应用单独等待恢复。普通可见窗口仍然只等待短确认期，
            // 不对同一请求重复调用 SetForegroundWindow，不在窗口等待期间占用 UI 线程。
            bool requested=false;
            long visibleSince=-1;
            while (elapsed.ElapsedMilliseconds < 1250)
            {
                token.ThrowIfCancellationRequested();
                if (!authorized()) throw new WindowFailure("access_denied");
                CheckTarget(window);
                IntPtr current=InteractiveTarget(root);
                bool minimized=IsIconic(root) || IsIconic(current);
                IntPtr active=GetForegroundWindow();
                long time=elapsed.ElapsedMilliseconds;
                if (!minimized && visibleSince<0) visibleSince=time;
                switch (NextFocusStep(previous,active,root,current,minimized,requested))
                {
                    case FocusStep.Interrupted:
                        throw new WindowFailure("window_focus");
                    case FocusStep.Request:
                        requested=true;
                        SetForegroundWindow(current);
                        break;
                    case FocusStep.Confirm:
                        // 最大化消息仍在排队时允许短暂等待。应用拒绝调整尺寸时只报告实际状态。
                        bool zoomed=IsZoomed(root);
                        if (current!=root || !maximize || zoomed || time-visibleSince>=360)
                        {
                            if (!authorized()) throw new WindowFailure("access_denied");
                            return current==root && zoomed;
                        }
                        requested=true;
                        break;
                }
                if (visibleSince>=0 && time-visibleSince>=400) break;
                await Task.Delay(25,token).ConfigureAwait(false);
            }
            throw new WindowFailure("window_focus");
        }

        private delegate bool EnumProc(IntPtr window, IntPtr value);
        [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc callback, IntPtr data);
        [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr handle);
        [DllImport("user32.dll")] private static extern bool IsWindowEnabled(IntPtr handle);
        [DllImport("user32.dll")] private static extern IntPtr GetShellWindow();
        [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr handle,int command);
        [DllImport("user32.dll")] private static extern IntPtr GetLastActivePopup(IntPtr handle);
        [DllImport("user32.dll")] private static extern int GetWindowLongW(IntPtr handle,int index);
        [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr handle,out uint process);
        [DllImport("kernel32.dll")] private static extern uint GetCurrentProcessId();
        [DllImport("user32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]
        private static extern int GetClassNameW(IntPtr handle,StringBuilder text,int size);
        [DllImport("user32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]
        private static extern int GetWindowTextW(IntPtr handle,StringBuilder text,int size);
        [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr handle,int attribute,out int value,int size);
        [DllImport("user32.dll")] private static extern bool ShowWindowAsync(IntPtr handle,int command);
        [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr handle);
        [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr handle,IntPtr after,
            int x,int y,int width,int height,uint flags);
        [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr handle);
        [DllImport("user32.dll")] private static extern bool IsZoomed(IntPtr handle);
    }
}
