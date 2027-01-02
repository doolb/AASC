using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using VirtualDesktopClient.Shared;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    /// <summary>只对当前交互桌面上已存在的应用做窗口操作。支持单窗口边界读取、弹窗联合矩形、远端尺寸调整及标题栏拖动监听。</summary>
    internal sealed class WindowsAppWindows : IMoveAwareAppWindows
    {
        internal static bool Supported => Environment.OSVersion.Platform == PlatformID.Win32NT && Environment.UserInteractive;
        private const int Style=-16, ExStyle=-20, Owner=4;
        private const int ToolWindow=0x80, AppWindow=0x40000, NoActivate=0x08000000;
        private const int MaximizeBox=0x10000, MinimizeBox=0x20000, Maximize=3, ShowNoActivate=4,
            MinimizeNoActivate=7, Restore=9;
        private const int SettleMilliseconds=75, VisibleMilliseconds=400, TotalMilliseconds=1250;
        private const uint NoSize=0x0001, NoMove=0x0002, NoZOrder=0x0004, NoActivateFlag=0x0010, AsyncPosition=0x4000;
        private const int SmXVirtualScreen=76, SmYVirtualScreen=77, SmCxVirtualScreen=78, SmCyVirtualScreen=79;
        private const int DwmExtendedFrameBounds=9;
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

        private static long ReadProcessCreationTicks(uint processId)
        {
            if (processId == 0) return long.MaxValue;
            IntPtr hProc = OpenProcess(ProcessQueryLimitedInformation, false, processId);
            if (hProc == IntPtr.Zero) return long.MaxValue;
            try
            {
                return GetProcessTimes(hProc, out long created, out _, out _, out _) && created > 0
                    ? created
                    : long.MaxValue;
            }
            catch (Exception) { return long.MaxValue; }
            finally { CloseHandle(hProc); }
        }

        public IReadOnlyList<DesktopWindow> List()
        {
            RequireDesktop();
            List<DesktopWindow> result=new List<DesktopWindow>();
            // 回调内只收集句柄，所有可能抛异常的托管操作都放在返回后处理。
            List<IntPtr> handles=new List<IntPtr>();
            bool complete=EnumWindows((window,_)=>{handles.Add(window);return handles.Count<4096;}, IntPtr.Zero);
            if (!complete && handles.Count<4096) throw new WindowFailure("window_unavailable");
            IntPtr foreground = GetForegroundWindow();
            Dictionary<uint, long> createdCache = new Dictionary<uint, long>();
            foreach (IntPtr window in handles)
            {
                DesktopWindow? candidate=Inspect(window);
                if (candidate==null) continue;
                bool active = foreground != IntPtr.Zero && (window == foreground || OwnedBy(foreground, window));
                if (!createdCache.TryGetValue(candidate.Process, out long created))
                {
                    created = ReadProcessCreationTicks(candidate.Process);
                    createdCache[candidate.Process] = created;
                }
                result.Add(new DesktopWindow(candidate.Handle, candidate.Process, candidate.Thread,
                    candidate.ClassName, candidate.Title, active, created));
                if (result.Count>=WindowCatalog.Limit) break;
            }
            RequireDesktop();
            // 按进程创建时间升序排列（同进程相邻、老应用在左、新应用在右），还原远端 Windows 任务栏默认顺序。
            return System.Linq.Enumerable.ToList(System.Linq.Enumerable.OrderBy(result, w => w.CreatedOrder));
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

        public Task<bool> ActivateAsync(DesktopWindow window, Func<bool> authorized, CancellationToken token) =>
            ActivateCoreAsync(window, false, authorized, token);

        public async Task<(bool Maximized, RemoteWindowBounds? Bounds)> ActivateWindowAsync(
            DesktopWindow window, bool noMaximize, Func<bool> authorized, CancellationToken token)
        {
            bool maximized = await ActivateCoreAsync(window, noMaximize, authorized, token).ConfigureAwait(false);
            return (maximized, Bounds(window));
        }

        private Task<bool> ActivateCoreAsync(DesktopWindow window, bool noMaximize, Func<bool> authorized, CancellationToken token)
        {
            token.ThrowIfCancellationRequested();
            if (!authorized()) throw new WindowFailure("access_denied");
            CheckTarget(window);
            IntPtr root=window.Handle;
            IntPtr previous=GetForegroundWindow();
            uint? initialInput=LastInput();
            bool ordinary=!IsIconic(root) && IsWindowEnabled(root);
            Stopwatch elapsed=Stopwatch.StartNew();
            return Task.Run(()=>ActivateOnWorkerAsync(window,noMaximize,authorized,token,previous,initialInput,ordinary,elapsed),token);
        }

        public RemoteWindowBounds? Bounds(DesktopWindow window)
        {
            try
            {
                RequireDesktop();
                if (!window.SameWindow(Inspect(window.Handle))) return null;
                IntPtr root = window.Handle;
                int originX = GetSystemMetrics(SmXVirtualScreen);
                int originY = GetSystemMetrics(SmYVirtualScreen);
                int desktopW = Math.Max(1, GetSystemMetrics(SmCxVirtualScreen));
                int desktopH = Math.Max(1, GetSystemMetrics(SmCyVirtualScreen));
                if (IsIconic(root)) return new RemoteWindowBounds { Minimized = true, DesktopWidth = desktopW, DesktopHeight = desktopH };
                if (!TryReadRect(root, out WinRect mainRect)) return null;
                WinRect union = mainRect;

                // 合并同一所有者链上的可见弹窗/对话框，以及当前线程活动的弹出菜单（右键菜单/下拉列表）。
                List<IntPtr> popups = new List<IntPtr>();
                EnumWindows((h, _) => { popups.Add(h); return popups.Count < 1024; }, IntPtr.Zero);
                foreach (IntPtr h in popups)
                {
                    if (h == root || !IsWindowVisible(h) || IsHidden(h) || IsIconic(h)) continue;
                    if (!OwnedBy(h, root)) continue;
                    if (TryReadRect(h, out WinRect pr) && pr.Right > pr.Left && pr.Bottom > pr.Top)
                        UnionRect(ref union, pr);
                }
                GuiThreadInfo gui = new GuiThreadInfo { Size = (uint)Marshal.SizeOf<GuiThreadInfo>() };
                if (GetGUIThreadInfo(window.Thread, ref gui) && gui.MenuOwner != IntPtr.Zero &&
                    IsWindowVisible(gui.MenuOwner) && TryReadRect(gui.MenuOwner, out WinRect mr) &&
                    mr.Right > mr.Left && mr.Bottom > mr.Top)
                {
                    UnionRect(ref union, mr);
                }

                // 用目标窗口所在显示器的工作区（rcWork）做交集裁切，自动排除系统任务栏区域。
                IntPtr monitor = MonitorFromWindow(root, MonitorDefaultToNearest);
                if (monitor != IntPtr.Zero)
                {
                    MonitorInfo mi = new MonitorInfo { Size = Marshal.SizeOf<MonitorInfo>() };
                    if (GetMonitorInfoW(monitor, ref mi) && mi.Work.Right > mi.Work.Left && mi.Work.Bottom > mi.Work.Top)
                    {
                        WinRect clippedUnion = IntersectRect(union, mi.Work);
                        if (clippedUnion.Right > clippedUnion.Left && clippedUnion.Bottom > clippedUnion.Top)
                            union = clippedUnion;
                        WinRect clippedMain = IntersectRect(mainRect, mi.Work);
                        if (clippedMain.Right > clippedMain.Left && clippedMain.Bottom > clippedMain.Top)
                            mainRect = clippedMain;
                    }
                }

                OfficeCropRect? clamped = OfficeCropRect.Clamp(
                    union.Left - originX, union.Top - originY,
                    union.Right - union.Left, union.Bottom - union.Top,
                    desktopW, desktopH);
                if (clamped == null) return null;
                OfficeCropRect? clampedMain = OfficeCropRect.Clamp(
                    mainRect.Left - originX, mainRect.Top - originY,
                    mainRect.Right - mainRect.Left, mainRect.Bottom - mainRect.Top,
                    desktopW, desktopH);
                return new RemoteWindowBounds {
                    X = clamped.Value.X, Y = clamped.Value.Y,
                    Width = clamped.Value.Width, Height = clamped.Value.Height,
                    MainX = clampedMain?.X ?? clamped.Value.X,
                    MainY = clampedMain?.Y ?? clamped.Value.Y,
                    MainWidth = clampedMain?.Width ?? clamped.Value.Width,
                    MainHeight = clampedMain?.Height ?? clamped.Value.Height,
                    DesktopWidth = desktopW, DesktopHeight = desktopH,
                    Minimized = false
                };
            }
            catch (Exception) { return null; }
        }

        public Task<RemoteWindowBounds> ResizeAsync(DesktopWindow window, int width, int height,
            Func<bool> authorized, CancellationToken token)
        {
            token.ThrowIfCancellationRequested();
            if (!authorized()) throw new WindowFailure("access_denied");
            CheckTarget(window);
            return Task.Run(async () =>
            {
                IntPtr root = window.Handle;
                if (IsIconic(root)) throw new WindowFailure("window_blocked");
                if (!Responsive(root)) throw new WindowFailure("window_busy");
                int desktopW = Math.Max(SingleWindowGeometry.MinWindowWidth, GetSystemMetrics(SmCxVirtualScreen));
                int desktopH = Math.Max(SingleWindowGeometry.MinWindowHeight, GetSystemMetrics(SmCyVirtualScreen));
                SingleWindowGeometry.ClampResize(width, height, desktopW, desktopH, out int targetW, out int targetH);
                if (IsZoomed(root)) ShowWindowAsync(root, Restore);
                if (!SetWindowPos(root, IntPtr.Zero, 0, 0, targetW, targetH, NoMove | NoZOrder | NoActivateFlag | AsyncPosition))
                    throw new WindowFailure("window_unavailable");
                long deadline = Stopwatch.GetTimestamp() + Stopwatch.Frequency * 350 / 1000;
                RemoteWindowBounds? latest = null;
                while (Stopwatch.GetTimestamp() < deadline)
                {
                    token.ThrowIfCancellationRequested();
                    if (!authorized()) throw new WindowFailure("access_denied");
                    CheckTarget(window);
                    latest = Bounds(window);
                    if (latest != null && !latest.Minimized &&
                        Math.Abs(latest.Width - targetW) <= 16 && Math.Abs(latest.Height - targetH) <= 16)
                        return latest;
                    await Task.Delay(25, token).ConfigureAwait(false);
                }
                return latest ?? Bounds(window) ?? throw new WindowFailure("window_gone");
            }, token);
        }

        private static bool TryReadRect(IntPtr handle, out WinRect rect)
        {
            if (DwmGetWindowAttributeRect(handle, DwmExtendedFrameBounds, out rect, Marshal.SizeOf<WinRect>()) == 0 &&
                rect.Right > rect.Left && rect.Bottom > rect.Top)
                return true;
            return GetWindowRect(handle, out rect) && rect.Right > rect.Left && rect.Bottom > rect.Top;
        }

        private static void UnionRect(ref WinRect target, WinRect add)
        {
            if (add.Left < target.Left) target.Left = add.Left;
            if (add.Top < target.Top) target.Top = add.Top;
            if (add.Right > target.Right) target.Right = add.Right;
            if (add.Bottom > target.Bottom) target.Bottom = add.Bottom;
        }

        private static WinRect IntersectRect(WinRect a, WinRect b) => new WinRect
        {
            Left = Math.Max(a.Left, b.Left),
            Top = Math.Max(a.Top, b.Top),
            Right = Math.Min(a.Right, b.Right),
            Bottom = Math.Min(a.Bottom, b.Bottom)
        };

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

        private static async Task<bool> ActivateOnWorkerAsync(DesktopWindow window,bool noMaximize,Func<bool> authorized,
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
                    maximize=!noMaximize && (GetWindowLongW(root,Style)&MaximizeBox)!=0;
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

        public IDisposable WatchFocusedWindow(DesktopWindow window, Action onMoveStart,
            Action<RemoteWindowBounds, string>? onUpdated, Action<int>? onCursorChanged) =>
            new FocusedWindowWatcher(this, window, onMoveStart, onUpdated, onCursorChanged);

        private static readonly int[] StandardCursorIds = {
            32512, 32513, 32514, 32515, 32516,
            32642, 32643, 32644, 32645, 32646,
            32648, 32649, 32650, 32651
        };

        private static Dictionary<IntPtr, int> LoadStandardCursors()
        {
            Dictionary<IntPtr, int> map = new Dictionary<IntPtr, int>(StandardCursorIds.Length);
            foreach (int idc in StandardCursorIds)
            {
                IntPtr handle = LoadCursorW(IntPtr.Zero, new IntPtr(idc));
                if (handle != IntPtr.Zero && !map.ContainsKey(handle)) map.Add(handle, idc);
            }
            return map;
        }

        private static readonly Lazy<Dictionary<IntPtr, int>> StandardCursorMap = new Lazy<Dictionary<IntPtr, int>>(LoadStandardCursors);

        /// <summary>
        /// 单窗口聚焦期间运行轻量监听：
        /// 1) WinEventHook 实时捕获标题栏拖动、最小化/还原、位置尺寸、弹窗菜单与标题变化（35ms 合并节流）；
        /// 2) 50ms 轻量 GetCursorInfo 仅在标准系统光标句柄变化时推送 IDC 编号（零像素流量）。
        /// </summary>
        private sealed class FocusedWindowWatcher : IDisposable
        {
            private const uint EventMenuPopupStart = 0x0006;
            private const uint EventMenuPopupEnd = 0x0007;
            private const uint EventSystemMoveSizeStart = 0x000A;
            private const uint EventMinimizeStart = 0x0016;
            private const uint EventMinimizeEnd = 0x0017;
            private const uint EventLocationChange = 0x800B;
            private const uint EventNameChange = 0x800C;
            private const uint WinEventOutOfContext = 0x0000;
            private const uint WmQuit = 0x0012;
            private const uint WmCancelMode = 0x001F;
            private const uint WmNcHitTest = 0x0084;
            private const int ObjIdWindow = 0;
            private const long MoveCooldownMs = 250;
            private const int UpdateCoalesceMs = 35;
            private const int CursorPollMs = 50;

            private readonly WindowsAppWindows owner;
            private readonly DesktopWindow target;
            private readonly Action onMoveStart;
            private readonly Action<RemoteWindowBounds, string>? onUpdated;
            private readonly Action<int>? onCursorChanged;
            private readonly WinEventProc callback;
            private readonly ManualResetEventSlim started = new ManualResetEventSlim(false);
            private readonly Thread thread;
            private readonly Timer? updateTimer;
            private readonly Timer? cursorTimer;
            private readonly object updateGate = new object();
            private uint nativeThreadId;
            private long lastMoveTick;
            private int lastCursorId;
            private RemoteWindowBounds? lastBounds;
            private string? lastTitle;
            private volatile bool disposed;

            internal FocusedWindowWatcher(WindowsAppWindows owner, DesktopWindow target, Action onMoveStart,
                Action<RemoteWindowBounds, string>? onUpdated, Action<int>? onCursorChanged)
            {
                this.owner = owner;
                this.target = target;
                this.onMoveStart = onMoveStart;
                this.onUpdated = onUpdated;
                this.onCursorChanged = onCursorChanged;
                callback = OnWinEvent;
                if (onUpdated != null)
                    updateTimer = new Timer(_ => FlushWindowUpdate(), null, Timeout.Infinite, Timeout.Infinite);
                if (onCursorChanged != null)
                    cursorTimer = new Timer(_ => PollCursor(), null, CursorPollMs, CursorPollMs);
                thread = new Thread(RunLoop) { IsBackground = true, Name = "AASC WindowFocusWatch" };
                thread.Start();
                started.Wait(500);
            }

            private void RunLoop()
            {
                IntPtr sysHook = IntPtr.Zero, objHook = IntPtr.Zero;
                try
                {
                    try { InputDesktop.EnsureThreadOnInputDesktop("Default"); } catch (Exception) { }
                    nativeThreadId = GetCurrentThreadId();
                    if (!disposed)
                    {
                        sysHook = SetWinEventHook(
                            EventMenuPopupStart, EventMinimizeEnd,
                            IntPtr.Zero, callback, target.Process, target.Thread, WinEventOutOfContext);
                        if (onUpdated != null)
                        {
                            objHook = SetWinEventHook(
                                EventLocationChange, EventNameChange,
                                IntPtr.Zero, callback, target.Process, target.Thread, WinEventOutOfContext);
                        }
                    }
                    started.Set();
                    if ((sysHook == IntPtr.Zero && objHook == IntPtr.Zero) || disposed) return;
                    while (!disposed && GetMessageW(out NativeMsg msg, IntPtr.Zero, 0, 0) > 0)
                    {
                        TranslateMessage(ref msg);
                        DispatchMessageW(ref msg);
                    }
                }
                catch (Exception) { try { started.Set(); } catch (Exception) { } }
                finally
                {
                    if (sysHook != IntPtr.Zero) UnhookWinEvent(sysHook);
                    if (objHook != IntPtr.Zero) UnhookWinEvent(objHook);
                }
            }

            private void OnWinEvent(IntPtr hook, uint eventType, IntPtr hwnd, int idObject, int idChild,
                                    uint eventThread, uint eventTime)
            {
                if (disposed) return;
                if (eventType == EventSystemMoveSizeStart && idObject == ObjIdWindow && hwnd == target.Handle)
                {
                    HandleMoveStart(hwnd);
                    return;
                }
                if (onUpdated == null) return;
                bool relevant = eventType switch
                {
                    EventMenuPopupStart or EventMenuPopupEnd => true,
                    EventMinimizeStart or EventMinimizeEnd => idObject == ObjIdWindow && hwnd == target.Handle,
                    EventNameChange => idObject == ObjIdWindow && hwnd == target.Handle,
                    EventLocationChange => idObject == ObjIdWindow && (hwnd == target.Handle || OwnedBy(hwnd, target.Handle)),
                    _ => false
                };
                if (!relevant) return;
                try { updateTimer?.Change(UpdateCoalesceMs, Timeout.Infinite); } catch (Exception) { }
            }

            private void HandleMoveStart(IntPtr hwnd)
            {
                long nowMs = Stopwatch.GetTimestamp() * 1000 / Stopwatch.Frequency;
                if (nowMs - Volatile.Read(ref lastMoveTick) < MoveCooldownMs) return;
                if (IsResizeBorderHit(hwnd)) return;
                Volatile.Write(ref lastMoveTick, nowMs);

                bool wasZoomed = IsZoomed(hwnd);
                bool hasOrig = GetWindowRect(hwnd, out WinRect origRect);
                // 立即取消远端系统拖动循环，避免远端窗口在桌面上飘移。
                PostMessageW(hwnd, WmCancelMode, IntPtr.Zero, IntPtr.Zero);
                try { onMoveStart(); } catch (Exception) { }
                if (!wasZoomed && hasOrig)
                {
                    IntPtr targetHwnd = hwnd;
                    Task.Run(async () =>
                    {
                        await Task.Delay(25).ConfigureAwait(false);
                        if (disposed) return;
                        if (GetWindowRect(targetHwnd, out WinRect cur) &&
                            (cur.Left != origRect.Left || cur.Top != origRect.Top) &&
                            Math.Abs(cur.Left - origRect.Left) <= 64 && Math.Abs(cur.Top - origRect.Top) <= 64)
                        {
                            SetWindowPos(targetHwnd, IntPtr.Zero, origRect.Left, origRect.Top, 0, 0,
                                NoSize | NoZOrder | NoActivateFlag | AsyncPosition);
                        }
                    });
                }
            }

            private void FlushWindowUpdate()
            {
                if (disposed || onUpdated == null) return;
                try
                {
                    RemoteWindowBounds? bounds = owner.Bounds(target);
                    if (bounds == null) return;
                    StringBuilder sb = new StringBuilder(161);
                    string title = GetWindowTextW(target.Handle, sb, sb.Capacity) > 0 ? sb.ToString() : target.Title;
                    lock (updateGate)
                    {
                        if (disposed) return;
                        if (lastBounds != null &&
                            lastBounds.X == bounds.X && lastBounds.Y == bounds.Y &&
                            lastBounds.Width == bounds.Width && lastBounds.Height == bounds.Height &&
                            lastBounds.MainX == bounds.MainX && lastBounds.MainY == bounds.MainY &&
                            lastBounds.MainWidth == bounds.MainWidth && lastBounds.MainHeight == bounds.MainHeight &&
                            lastBounds.Minimized == bounds.Minimized &&
                            lastTitle == title)
                        {
                            return;
                        }
                        lastBounds = bounds;
                        lastTitle = title;
                    }
                    onUpdated(bounds, title);
                }
                catch (Exception) { }
            }

            private void PollCursor()
            {
                if (disposed || onCursorChanged == null) return;
                try
                {
                    CursorInfo ci = new CursorInfo { Size = Marshal.SizeOf<CursorInfo>() };
                    if (!GetCursorInfo(ref ci) || (ci.Flags & 1) == 0 || ci.Cursor == IntPtr.Zero) return;
                    int idc = StandardCursorMap.Value.TryGetValue(ci.Cursor, out int knownId) ? knownId : 32512;
                    if (Interlocked.Exchange(ref lastCursorId, idc) != idc)
                        onCursorChanged(idc);
                }
                catch (Exception) { }
            }

            private static bool IsResizeBorderHit(IntPtr hwnd)
            {
                if (!GetCursorPos(out WinPoint pt)) return false;
                IntPtr lParam = new IntPtr(((pt.Y & 0xFFFF) << 16) | (pt.X & 0xFFFF));
                const uint flags = 0x1 | 0x2 | 0x20; // SMTO_BLOCK | SMTO_ABORTIFHUNG | SMTO_ERRORONEXIT
                if (SendMessageTimeoutW(hwnd, WmNcHitTest, UIntPtr.Zero, lParam, flags, 25, out UIntPtr hit) != IntPtr.Zero)
                {
                    int code = unchecked((int)hit.ToUInt64());
                    // HTLEFT(10) 到 HTBOTTOMRIGHT(17) 属于窗口缩放边框，不作为标题栏移动接管。
                    return code >= 10 && code <= 17;
                }
                return false;
            }

            public void Dispose()
            {
                if (disposed) return;
                disposed = true;
                try { updateTimer?.Dispose(); } catch (Exception) { }
                try { cursorTimer?.Dispose(); } catch (Exception) { }
                uint tid = nativeThreadId;
                if (tid != 0) PostThreadMessageW(tid, WmQuit, UIntPtr.Zero, IntPtr.Zero);
            }
        }

        private delegate bool EnumProc(IntPtr window, IntPtr value);
        private delegate void WinEventProc(IntPtr hook, uint eventType, IntPtr hwnd, int idObject, int idChild, uint eventThread, uint eventTime);

        [StructLayout(LayoutKind.Sequential)]
        private struct WinPoint { internal int X, Y; }

        [StructLayout(LayoutKind.Sequential)]
        private struct NativeMsg { internal IntPtr Hwnd; internal uint Message; internal UIntPtr WParam; internal IntPtr LParam; internal uint Time; internal WinPoint Pt; }

        [StructLayout(LayoutKind.Sequential)]
        private struct CursorInfo { internal int Size; internal int Flags; internal IntPtr Cursor; internal WinPoint ScreenPos; }

        [DllImport("user32.dll")] private static extern IntPtr SetWinEventHook(uint eventMin, uint eventMax, IntPtr module, WinEventProc callback, uint processId, uint threadId, uint flags);
        [DllImport("user32.dll")] private static extern bool UnhookWinEvent(IntPtr hook);
        [DllImport("user32.dll", ExactSpelling = true)] private static extern int GetMessageW(out NativeMsg msg, IntPtr hwnd, uint min, uint max);
        [DllImport("user32.dll")] private static extern bool TranslateMessage(ref NativeMsg msg);
        [DllImport("user32.dll", ExactSpelling = true)] private static extern IntPtr DispatchMessageW(ref NativeMsg msg);
        [DllImport("user32.dll", ExactSpelling = true)] private static extern bool PostThreadMessageW(uint threadId, uint msg, UIntPtr wParam, IntPtr lParam);
        [DllImport("user32.dll", ExactSpelling = true)] private static extern bool PostMessageW(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam);
        [DllImport("user32.dll")] private static extern bool GetCursorPos(out WinPoint point);
        [DllImport("user32.dll")] private static extern bool GetCursorInfo(ref CursorInfo info);
        [DllImport("user32.dll", ExactSpelling = true)] private static extern IntPtr LoadCursorW(IntPtr instance, IntPtr name);
        [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();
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
        private const uint MonitorDefaultToNearest = 2;

        [StructLayout(LayoutKind.Sequential)]
        private struct WinRect { internal int Left, Top, Right, Bottom; }

        [StructLayout(LayoutKind.Sequential)]
        private struct MonitorInfo { internal int Size; internal WinRect Monitor, Work; internal uint Flags; }

        [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr handle,int attribute,out int value,int size);
        [DllImport("dwmapi.dll", EntryPoint="DwmGetWindowAttribute")] private static extern int DwmGetWindowAttributeRect(IntPtr handle,int attribute,out WinRect value,int size);
        [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr handle, out WinRect rect);
        [DllImport("user32.dll")] private static extern int GetSystemMetrics(int index);
        [DllImport("user32.dll")] private static extern IntPtr MonitorFromWindow(IntPtr handle, uint flags);
        [DllImport("user32.dll", ExactSpelling=true)] private static extern bool GetMonitorInfoW(IntPtr monitor, ref MonitorInfo info);
        [DllImport("user32.dll")] private static extern bool ShowWindowAsync(IntPtr handle,int command);
        [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr handle);
        [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr handle,IntPtr after,
            int x,int y,int width,int height,uint flags);
        private const uint ProcessQueryLimitedInformation = 0x1000;
        [DllImport("kernel32.dll")] private static extern IntPtr OpenProcess(uint desiredAccess, bool inheritHandle, uint processId);
        [DllImport("kernel32.dll")] private static extern bool GetProcessTimes(IntPtr process, out long creationTime, out long exitTime, out long kernelTime, out long userTime);
        [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
        [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr handle);
        [DllImport("user32.dll")] private static extern bool IsZoomed(IntPtr handle);
    }
}
