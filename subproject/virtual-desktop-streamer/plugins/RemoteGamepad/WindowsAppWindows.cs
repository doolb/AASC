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
        private const int MaximizeBox=0x10000, MinimizeBox=0x20000, Maximize=3, ShowNoActivate=4,
            MinimizeNoActivate=7, Restore=9;
        private const int SettleMilliseconds=75, VisibleMilliseconds=400, TotalMilliseconds=1250;
        private const uint NoSize=0x0001, NoMove=0x0002, AsyncPosition=0x4000;
        private static readonly HashSet<string> ShellClasses=new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
            "Shell_TrayWnd","Shell_SecondaryTrayWnd","Progman","WorkerW","MultitaskingViewFrame",
            "Windows.UI.Core.CoreWindow","XamlExplorerHostIslandWindow","ApplicationManager_DesktopShellWindow"
        };

        internal static void RequireDesktop()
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

        private static IntPtr InteractiveTarget(IntPtr root,IntPtr active)
        {
            bool enabled=IsWindowEnabled(root);
            if (enabled && (active==root || active==IntPtr.Zero)) return root;
            // 文件选择器、保存提示等会禁用所属窗口，只允许激活同一所有者链中的可见对话框。
            // 非模态窗口也可能在恢复过程中主动转到前台。仅在它已经是实际前台时接受，
            // 不以同进程的其他窗口代替用户明确选择的目标。
            IntPtr popup=GetLastActivePopup(root);
            if ((!enabled || active==popup) && popup!=IntPtr.Zero && popup!=root && OwnedBy(popup,root) &&
                IsWindowEnabled(popup) && IsWindowVisible(popup) && !IsHidden(popup) &&
                (GetWindowLongW(popup,ExStyle)&NoActivate)==0) return popup;
            if (enabled) return root;
            throw new WindowFailure("window_blocked");
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct InputInfo { internal uint Size, Tick; }

        [StructLayout(LayoutKind.Sequential)]
        private struct GuiThreadInfo
        {
            internal uint Size, Flags;
            internal IntPtr Active, Focus, Capture, MenuOwner, MoveSize, Caret;
            internal int Left, Top, Right, Bottom;
        }

        private static uint? LastInput()
        {
            InputInfo info=new InputInfo { Size=(uint)Marshal.SizeOf<InputInfo>() };
            return GetLastInputInfo(ref info) ? info.Tick : null;
        }

        private static bool Responsive(IntPtr handle)
        {
            // WM_NULL 不改变应用状态。只在工作线程上短时等待目标处理消息，不能把还原命令
            // 提前塞进繁忙窗口的队列，否则即使用户已切走，应用恢复时仍会执行旧的还原操作。
            const uint block=0x1, abortIfHung=0x2, errorOnExit=0x20;
            return SendMessageTimeoutW(handle,0,UIntPtr.Zero,IntPtr.Zero,block|abortIfHung|errorOnExit,
                25,out _)!=IntPtr.Zero;
        }

        private static bool IdleWindow(uint thread,IntPtr expected)
        {
            // 线程号为零时读取实际前台队列。菜单、鼠标捕获、拖动或状态未知时均不打断。
            const uint movingOrMenu=0x2|0x4|0x8|0x10;
            GuiThreadInfo info=new GuiThreadInfo { Size=(uint)Marshal.SizeOf<GuiThreadInfo>() };
            // 后台线程可能尚未有活动窗口，或有多个共享队列的文档。只核对前台线程的活动句柄。
            return GetGUIThreadInfo(thread,ref info) && (thread!=0 || info.Active==expected) && (info.Flags&movingOrMenu)==0 &&
                info.Capture==IntPtr.Zero && info.MenuOwner==IntPtr.Zero && info.MoveSize==IntPtr.Zero;
        }

        internal static bool CanRestoreAfterDenial(bool? accepted, long sinceRequest, IntPtr previous,
            IntPtr active, IntPtr root, IntPtr current, bool ready, uint? initialInput, uint? latestInput) =>
            accepted==false && sinceRequest>=SettleMilliseconds && previous!=IntPtr.Zero && previous==active &&
            active!=root && current==root && ready && initialInput.HasValue && initialInput==latestInput;

        private static bool RestoreVisibleWindow(DesktopWindow window,IntPtr previous,uint? initialInput,
            Func<bool> authorized,CancellationToken token)
        {
            // 桌面切换由远端明确点击发起。不能让被拒的调用变成持续抢焦点的重试。
            // 只处理原先可见、支持最小化且没有弹窗的普通窗口；原来最大化的窗口保持最大化。
            IntPtr root=window.Handle;
            if ((GetWindowLongW(root,Style)&MinimizeBox)==0 || GetWindow(root,Owner)!=IntPtr.Zero ||
                !IsWindowEnabled(root) || IsIconic(root) || !Responsive(root) ||
                !IdleWindow(0,previous) || !IdleWindow(window.Thread,IntPtr.Zero)) return false;
            IntPtr popup=GetLastActivePopup(root);
            if (popup!=root && popup!=IntPtr.Zero && IsWindowVisible(popup)) return false;
            bool zoomed=IsZoomed(root);
            CheckTarget(window);
            token.ThrowIfCancellationRequested();
            if (!authorized()) throw new WindowFailure("access_denied");
            if (GetForegroundWindow()!=previous || LastInput()!=initialInput)
                throw new WindowFailure("window_focus","interrupted");
            // 对已经在后台的窗口，直接最大化可能只改尺寸。连续向同一线程排入两条系统显示请求，
            // 中间不等待、不观察取消，以免留下最小化的窗口。失败时仍尽量恢复显示，不再要求激活。
            if (!ShowWindowAsync(root,MinimizeNoActivate)) return false;
            if (!ShowWindowAsync(root,zoomed ? Maximize : Restore)) ShowWindowAsync(root,ShowNoActivate);
            return true;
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

        public Task<bool> ActivateAsync(DesktopWindow window, Func<bool> authorized, CancellationToken token)
        {
            token.ThrowIfCancellationRequested();
            if (!authorized()) throw new WindowFailure("access_denied");
            CheckTarget(window);
            IntPtr root=window.Handle;
            IntPtr previous=GetForegroundWindow();
            uint? initialInput=LastInput();
            bool ordinary=!IsIconic(root) && IsWindowEnabled(root);
            Stopwatch elapsed=Stopwatch.StartNew();
            return Task.Run(()=>ActivateOnWorkerAsync(window,authorized,token,previous,initialInput,ordinary,elapsed),token);
        }

        private static void RequestDisplay(IntPtr root,IntPtr target,bool maximize)
        {
            // 固定大小的工具、模态对话框只恢复，保留其布局。修改显示状态的操作始终异步。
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
        }

        private static async Task<bool> ActivateOnWorkerAsync(DesktopWindow window,Func<bool> authorized,
            CancellationToken token,IntPtr previous,uint? initialInput,bool ordinary,Stopwatch elapsed)
        {
            IntPtr root=window.Handle, responsiveTarget=IntPtr.Zero;
            bool displayed=false, maximize=false;
            // 最小化的慢应用单独等待恢复。普通可见窗口仍然只等待短确认期，
            // 不对同一请求重复调用 SetForegroundWindow，不在窗口等待期间占用 UI 线程。
            bool requested=false, consideredRestore=false, minimized=false;
            bool? accepted=null;
            long visibleSince=-1, requestedAt=-1;
            while (elapsed.ElapsedMilliseconds < TotalMilliseconds)
            {
                token.ThrowIfCancellationRequested();
                if (!authorized()) throw new WindowFailure("access_denied");
                CheckTarget(window);
                IntPtr active=GetForegroundWindow();
                IntPtr current=InteractiveTarget(root,active);
                minimized=IsIconic(root) || IsIconic(current);
                long time=elapsed.ElapsedMilliseconds;
                FocusStep step=NextFocusStep(previous,active,root,current,minimized,requested);
                uint? latestInput=LastInput();
                if (step==FocusStep.Interrupted ||
                    (step!=FocusStep.Confirm && initialInput.HasValue && latestInput!=initialInput))
                    throw new WindowFailure("window_focus","interrupted");
                if (!displayed)
                {
                    if (responsiveTarget!=current)
                    {
                        if (Responsive(current) && (current==root || !IsIconic(root) || Responsive(root)))
                            responsiveTarget=current;
                        else await Task.Delay(25,token).ConfigureAwait(false);
                        // 即使探测成功也从循环顶部开始，重查授权、桌面、窗口身份和前台。
                        continue;
                    }
                    maximize=(GetWindowLongW(root,Style)&MaximizeBox)!=0;
                    RequestDisplay(root,current,maximize);
                    displayed=true;
                    continue;
                }
                if (!minimized && visibleSince<0) visibleSince=time;
                switch (step)
                {
                    case FocusStep.Request:
                        requested=true;
                        requestedAt=time;
                        accepted=SetForegroundWindow(current);
                        break;
                    case FocusStep.Wait when ordinary && !consideredRestore && !minimized &&
                        CanRestoreAfterDenial(accepted,time-requestedAt,previous,active,root,current,
                            !maximize || IsZoomed(root),initialInput,latestInput):
                        consideredRestore=true;
                        if (RestoreVisibleWindow(window,previous,initialInput,authorized,token)) visibleSince=time;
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
                if (!minimized && visibleSince>=0 && time-visibleSince>=VisibleMilliseconds) break;
                await Task.Delay(25,token).ConfigureAwait(false);
            }
            throw new WindowFailure("window_focus",minimized ? "restore_timeout" :
                accepted==false ? "rejected" : "unconfirmed");
        }

        private delegate bool EnumProc(IntPtr window, IntPtr value);
        [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc callback, IntPtr data);
        [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr handle);
        [DllImport("user32.dll")] private static extern bool IsWindowEnabled(IntPtr handle);
        [DllImport("user32.dll")] private static extern IntPtr GetShellWindow();
        [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] private static extern bool GetLastInputInfo(ref InputInfo info);
        [DllImport("user32.dll")] private static extern bool GetGUIThreadInfo(uint thread,ref GuiThreadInfo info);
        [DllImport("user32.dll",ExactSpelling=true)] private static extern IntPtr SendMessageTimeoutW(
            IntPtr handle,uint message,UIntPtr wParam,IntPtr lParam,uint flags,uint timeout,out UIntPtr result);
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
