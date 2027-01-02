using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Runtime.Serialization;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using VirtualDesktopClient.Shared;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    /// <summary>单窗口在采集桌面物理像素坐标系下的可见边界（含主窗口锚点与所属可见弹窗联合区域）。</summary>
    [DataContract]
    public sealed class RemoteWindowBounds
    {
        [DataMember(Name="x")] public int X {get;set;}
        [DataMember(Name="y")] public int Y {get;set;}
        [DataMember(Name="width")] public int Width {get;set;}
        [DataMember(Name="height")] public int Height {get;set;}
        [DataMember(Name="mainX",EmitDefaultValue=false)] public int MainX {get;set;}
        [DataMember(Name="mainY",EmitDefaultValue=false)] public int MainY {get;set;}
        [DataMember(Name="mainWidth",EmitDefaultValue=false)] public int MainWidth {get;set;}
        [DataMember(Name="mainHeight",EmitDefaultValue=false)] public int MainHeight {get;set;}
        [DataMember(Name="minimized",EmitDefaultValue=false)] public bool Minimized {get;set;}
        [IgnoreDataMember] internal int DesktopWidth {get;set;}
        [IgnoreDataMember] internal int DesktopHeight {get;set;}
    }

    /// <summary>只传短期标识、标题、可选定长像素图标及可选桌面矩形。没有路径、进程参数和可执行操作。</summary>
    [DataContract]
    public sealed class RemoteWindowItem
    {
        [DataMember(Name="id")] public string Id {get;set;} = "";
        [DataMember(Name="group",EmitDefaultValue=false)] public string? Group {get;set;}
        [DataMember(Name="title")] public string Title {get;set;} = "";
        [DataMember(Name="icon",EmitDefaultValue=false)] public string? Icon {get;set;}
        [DataMember(Name="x",EmitDefaultValue=false)] public int? X {get;set;}
        [DataMember(Name="y",EmitDefaultValue=false)] public int? Y {get;set;}
        [DataMember(Name="width",EmitDefaultValue=false)] public int? Width {get;set;}
        [DataMember(Name="height",EmitDefaultValue=false)] public int? Height {get;set;}
        [DataMember(Name="mainX",EmitDefaultValue=false)] public int? MainX {get;set;}
        [DataMember(Name="mainY",EmitDefaultValue=false)] public int? MainY {get;set;}
        [DataMember(Name="mainWidth",EmitDefaultValue=false)] public int? MainWidth {get;set;}
        [DataMember(Name="mainHeight",EmitDefaultValue=false)] public int? MainHeight {get;set;}
        [DataMember(Name="minimized",EmitDefaultValue=false)] public bool Minimized {get;set;}
        [DataMember(Name="active",EmitDefaultValue=false)] public bool Active {get;set;}
    }

    internal sealed class DesktopWindow
    {
        internal readonly IntPtr Handle;
        internal readonly uint Process, Thread;
        internal readonly string ClassName, Title;
        internal readonly bool Active;
        internal readonly long CreatedOrder;
        internal DesktopWindow(IntPtr handle, uint process, uint thread, string className, string title,
            bool active = false, long createdOrder = 0)
        {
            Handle=handle; Process=process; Thread=thread; ClassName=className; Title=title;
            Active=active; CreatedOrder=createdOrder;
        }
        internal bool SameWindow(DesktopWindow? other) => other != null && Handle == other.Handle &&
            Process == other.Process && Thread == other.Thread && ClassName == other.ClassName;
    }

    internal interface IAppWindows
    {
        IReadOnlyList<DesktopWindow> List();
        string? Icon(DesktopWindow window);
        Task<bool> ActivateAsync(DesktopWindow window, Func<bool> authorized, CancellationToken token);
    }

    /// <summary>可选单窗口独立显示（RemoteApp 模式）平台扩展，不影响仅支持基础任务栏切换的后端。</summary>
    internal interface ISingleAppWindows : IAppWindows
    {
        RemoteWindowBounds? Bounds(DesktopWindow window);
        Task<(bool Maximized, RemoteWindowBounds? Bounds)> ActivateWindowAsync(
            DesktopWindow window, bool noMaximize, Func<bool> authorized, CancellationToken token);
        Task<RemoteWindowBounds> ResizeAsync(
            DesktopWindow window, int width, int height, Func<bool> authorized, CancellationToken token);
    }

    /// <summary>可选远程聚焦窗口实时监听扩展：标题栏拖动开始、实时几何/最小化/标题变化及系统光标同步。</summary>
    internal interface IMoveAwareAppWindows : ISingleAppWindows
    {
        IDisposable WatchFocusedWindow(DesktopWindow window, Action onMoveStart,
            Action<RemoteWindowBounds, string>? onUpdated, Action<int>? onCursorChanged);
    }

    internal sealed class WindowFailure : Exception
    {
        // 旧客户端只认识 window_focus。新客户端可按固定原因给出操作建议，
        // 未知内容、异常消息和其他错误一律不借用 data 返回给远端。
        internal string? FocusReason { get; }
        internal WindowFailure(string code, string? reason=null) : base(code)
        {
            if (code=="window_focus" && reason is "interrupted" or "restore_timeout" or "rejected" or "unconfirmed")
                FocusReason=reason;
        }
    }

    /// <summary>
    /// 每条已认证连接各持有一个实例，插件接收循环串行调用。标题可以随文档编辑变化，
    /// 不作为身份依据。已移除的窗口再次出现也要重新分配标识，不能复用旧请求。
    /// </summary>
    internal sealed class WindowCatalog
    {
        internal const int Limit = 64;
        internal const int IconSize = 24;
        private const int TitleLimit = 160;
        private readonly IAppWindows platform;
        private readonly ISingleAppWindows? single;
        private readonly IMoveAwareAppWindows? moveAware;
        private readonly Action<string>? onMoveStart;
        private readonly Action<string, RemoteWindowBounds, string>? onWindowUpdated;
        private readonly Action<string, int>? onCursorChanged;
        private readonly Func<bool> authorized;
        private readonly Func<long> now;
        private readonly TaskbarAutoHide.Lease? taskbar;
        private readonly object focusGate = new object();
        internal bool CanHideTaskbar => taskbar != null;
        internal bool CanSingleWindow => single != null;
        internal bool CanWindowMove => moveAware != null;
        private DesktopWindow? focusedWindow;
        private IDisposable? moveWatcher;
        private Dictionary<IntPtr, Entry> known = new Dictionary<IntPtr, Entry>();
        private readonly Dictionary<uint, string> processGroups = new Dictionary<uint, string>();
        private long nextDiscoveryOrder;
        private string? revision;
        private long lastList = -1000, lastSwitch = -1000;

        private sealed class Entry
        {
            internal readonly DesktopWindow Window;
            internal readonly string Id, Title;
            internal readonly string? Icon;
            internal readonly RemoteWindowBounds? Bounds;
            internal readonly bool PendingIcon;
            internal readonly long Order;
            internal Entry(DesktopWindow window, string id, string title, string? icon, RemoteWindowBounds? bounds, bool pendingIcon, long order)
            {
                Window=window; Id=id; Title=title; Icon=icon; Bounds=bounds; PendingIcon=pendingIcon; Order=order;
            }
        }

        internal WindowCatalog(IAppWindows platform, Func<bool> authorized, Func<long>? clock = null,
            TaskbarAutoHide? autoHide = null, Action<string>? onMoveStart = null,
            Action<string, RemoteWindowBounds, string>? onWindowUpdated = null,
            Action<string, int>? onCursorChanged = null)
        {
            this.platform=platform; single=platform as ISingleAppWindows; moveAware=platform as IMoveAwareAppWindows;
            this.onMoveStart=onMoveStart; this.onWindowUpdated=onWindowUpdated; this.onCursorChanged=onCursorChanged;
            this.authorized=authorized;
            taskbar=autoHide?.Open();
            now=clock ?? (() => Stopwatch.GetTimestamp() / (Stopwatch.Frequency / 1000));
        }

        private void SetFocused(Entry? entry)
        {
            IDisposable? oldWatcher = null;
            lock (focusGate)
            {
                DesktopWindow? nextWindow = entry?.Window;
                if (focusedWindow != null && nextWindow != null && focusedWindow.SameWindow(nextWindow))
                    return;
                oldWatcher = moveWatcher;
                moveWatcher = null;
                Volatile.Write(ref focusedWindow, nextWindow);
                if (entry != null && moveAware != null && (onMoveStart != null || onWindowUpdated != null || onCursorChanged != null))
                {
                    string targetId = entry.Id;
                    try
                    {
                        moveWatcher = moveAware.WatchFocusedWindow(
                            entry.Window,
                            () => onMoveStart?.Invoke(targetId),
                            onWindowUpdated == null ? null : (bounds, rawTitle) => onWindowUpdated(targetId, bounds, Clean(rawTitle)),
                            onCursorChanged == null ? null : cursorId => onCursorChanged(targetId, cursorId));
                    }
                    catch (Exception) { moveWatcher = null; }
                }
            }
            try { oldWatcher?.Dispose(); } catch (Exception) { }
        }

        internal OfficeCropRect? ReadFocusedCrop()
        {
            if (single == null) return null;
            DesktopWindow? target = Volatile.Read(ref focusedWindow);
            if (target == null) return null;
            try
            {
                RemoteWindowBounds? bounds = single.Bounds(target);
                if (bounds == null || bounds.Minimized || bounds.Width <= 0 || bounds.Height <= 0) return null;
                return new OfficeCropRect(bounds.X, bounds.Y, bounds.Width, bounds.Height);
            }
            catch (Exception) { return null; }
        }

        private static string Clean(string text)
        {
            // 截断时不拆开 UTF-16 代理对。控件标题不能包含换行或双向控制字符。
            StringBuilder result = new StringBuilder(TitleLimit);
            for (int i=0; i<text.Length && result.Length<TitleLimit; i++)
            {
                char ch=text[i];
                if (char.IsSurrogatePair(text,i))
                {
                    if (result.Length+2>TitleLimit) break;
                    result.Append(ch).Append(text[++i]);
                    continue;
                }
                if (char.IsControl(ch) || char.IsSurrogate(ch) || ch is >= '\u202a' and <= '\u202e' or >= '\u2066' and <= '\u2069') continue;
                result.Append(ch);
            }
            return result.ToString().Trim();
        }

        private string GroupFor(uint process)
        {
            // 按会话随机生成 16 位匿名进程分组 ID：同进程共享同组、新进程分新组，绝不暴露真实 PID。
            if (!processGroups.TryGetValue(process, out string? group))
            {
                group = Guid.NewGuid().ToString("N").Substring(0, 16);
                processGroups.Add(process, group);
            }
            return group;
        }

        internal void Reset()
        {
            SetFocused(null);
            taskbar?.Release();
            known.Clear();
            processGroups.Clear();
            revision=null;
        }

        private static bool ValidId(string? id) => id != null && Guid.TryParseExact(id,"N",out _);

        internal async Task<RemoteReply> ExecuteAsync(RemoteRequest request, CancellationToken token)
        {
            RemoteReply result = new RemoteReply { Id=request.Id, Type="operation.error" };
            try
            {
                token.ThrowIfCancellationRequested();
                if (request.Id == null || request.Id.Length!=35 || !request.Id.StartsWith("wf-",StringComparison.Ordinal) ||
                    !ValidId(request.Id.Substring(3))) throw new WindowFailure("window_invalid");
                if (!authorized()) throw new WindowFailure("access_denied");
                long time=now();
                // 停用时立即释放；客户端断线或休眠超过保活期后也不承认以前的标识。
                if (time-lastList>15000) Reset();
                switch (request.Type)
                {
                    case "window.release":
                        Reset();
                        result.Type="window.released";
                        break;
                    case "window.list":
                        if (request.Revision!=null && !ValidId(request.Revision)) throw new WindowFailure("window_invalid");
                        if (time-lastList<400) throw new WindowFailure("window_busy");
                        lastList=time;
                        Refresh(result,request.Revision,token);
                        // 清单可能只返回版本。即使没有新图标也要传递手动修改、失效或恢复的状态。
                        // 不支持该能力的连接根本不持有任务栏对象，手写请求同样无法更改桌面。
                        token.ThrowIfCancellationRequested();
                        result.TaskbarStatus=taskbar?.Update(request.TaskbarAutoHide);
                        break;
                    case "window.activate":
                        if (!ValidId(request.Target)) throw new WindowFailure("window_invalid");
                        if (time-lastSwitch<100) throw new WindowFailure("window_busy");
                        lastSwitch=time;
                        Entry? entry=known.Values.FirstOrDefault(item=>item.Id==request.Target);
                        if (entry==null) throw new WindowFailure("window_gone");
                        if (single != null)
                        {
                            var (max, bounds) = await single.ActivateWindowAsync(entry.Window, request.NoMaximize, authorized, token).ConfigureAwait(false);
                            result.Maximized = max;
                            result.WindowBounds = bounds;
                            if (bounds != null) { result.DesktopWidth = bounds.DesktopWidth; result.DesktopHeight = bounds.DesktopHeight; }
                            SetFocused(request.NoMaximize ? entry : null);
                        }
                        else
                        {
                            result.Maximized=await platform.ActivateAsync(entry.Window,authorized,token).ConfigureAwait(false);
                        }
                        result.Type="window.activated";
                        break;
                    case "window.resize":
                        if (single == null) throw new WindowFailure("window_unavailable");
                        if (!ValidId(request.Target) || request.Width <= 0 || request.Height <= 0 ||
                            request.Width > 8192 || request.Height > 8192) throw new WindowFailure("window_invalid");
                        if (time-lastSwitch<100) throw new WindowFailure("window_busy");
                        lastSwitch=time;
                        Entry? resizeEntry=known.Values.FirstOrDefault(item=>item.Id==request.Target);
                        if (resizeEntry==null) throw new WindowFailure("window_gone");
                        result.WindowBounds=await single.ResizeAsync(resizeEntry.Window,request.Width,request.Height,authorized,token).ConfigureAwait(false);
                        if (result.WindowBounds != null) { result.DesktopWidth = result.WindowBounds.DesktopWidth; result.DesktopHeight = result.WindowBounds.DesktopHeight; }
                        result.Type="window.resized";
                        break;
                    case "window.crop":
                        if (single == null) throw new WindowFailure("window_unavailable");
                        if (string.IsNullOrEmpty(request.Target))
                        {
                            SetFocused(null);
                            result.Type="window.cropped";
                            break;
                        }
                        if (!ValidId(request.Target)) throw new WindowFailure("window_invalid");
                        Entry? cropEntry=known.Values.FirstOrDefault(item=>item.Id==request.Target);
                        if (cropEntry==null) throw new WindowFailure("window_gone");
                        SetFocused(cropEntry);
                        result.WindowBounds=single.Bounds(cropEntry.Window);
                        if (result.WindowBounds != null) { result.DesktopWidth = result.WindowBounds.DesktopWidth; result.DesktopHeight = result.WindowBounds.DesktopHeight; }
                        result.Type="window.cropped";
                        break;
                    default:
                        throw new WindowFailure("window_invalid");
                }
                return result;
            }
            catch (OperationCanceledException) when (token.IsCancellationRequested) { throw; }
            catch (Exception error)
            {
                // 平台异常可能含路径或窗口标题，线上错误只允许模块内的固定错误码。
                WindowFailure? failure=error as WindowFailure;
                string code=failure?.Message ?? "window_unavailable";
                if (code is "access_denied" or "window_unavailable" or "window_desktop") Reset();
                return new RemoteReply { Type="operation.error", Id=request.Id?.Length<=80?request.Id:null,
                    Error=code, Data=failure?.FocusReason };
            }
        }

        private void Refresh(RemoteReply result, string? previous, CancellationToken token)
        {
            Dictionary<IntPtr,Entry> next = new Dictionary<IntPtr,Entry>();
            bool changed=revision==null;
            long started=now();
            foreach (DesktopWindow item in platform.List())
            {
                token.ThrowIfCancellationRequested();
                if (next.Count>=Limit) break;
                if (item.Handle==IntPtr.Zero || next.ContainsKey(item.Handle)) continue;
                string title=Clean(item.Title);
                if (title.Length==0) continue;
                if (known.TryGetValue(item.Handle,out Entry? prior) && !prior.Window.SameWindow(item)) prior=null;
                // 每个窗口最多提取一次图标。预算耗尽时先发送标题，只在下次正常同步中
                // 补齐尚未尝试的窗口。已读过但没有图标的应用不会反复拖慢控制会话。
                bool pending=prior?.PendingIcon ?? true;
                string? icon=prior?.Icon;
                if (pending && now()-started<90)
                {
                    icon=platform.Icon(item);
                    pending=false;
                }
                RemoteWindowBounds? bounds = single?.Bounds(item);
                long order = prior != null ? prior.Order : (item.CreatedOrder > 0 ? item.CreatedOrder : ++nextDiscoveryOrder);
                changed|=prior==null || prior.Title!=title || prior.Icon!=icon || !SameBounds(prior.Bounds, bounds) || prior.Window.Active!=item.Active;
                next.Add(item.Handle,new Entry(item,prior?.Id ?? Guid.NewGuid().ToString("N"),title,icon,bounds,pending,order));
            }
            if (!authorized()) throw new WindowFailure("access_denied");
            DesktopWindow? currentFocus = Volatile.Read(ref focusedWindow);
            if (currentFocus != null && (!next.TryGetValue(currentFocus.Handle, out Entry? focusedEntry) || !focusedEntry.Window.SameWindow(currentFocus)))
                SetFocused(null);
            bool full=previous==null || previous!=revision;
            if (changed || next.Count!=known.Count) revision=Guid.NewGuid().ToString("N");
            result.Type="window.current";
            result.WindowRevision=revision;
            if (full || previous!=revision)
            {
                // 公网办公控制记录上限 256 KiB。为 64 个标题、短标识及 JSON 保留空间。
                // DataContractJsonSerializer 会转义 Base64 中的斜杠，纯白图标可能接近两倍。
                int iconBudget = 160 * 1024;
                string? Icon(Entry item)
                {
                    if (item.Icon == null || (!full && known.TryGetValue(item.Window.Handle,out Entry? old) && old.Id == item.Id && old.Icon == item.Icon))
                        return null;
                    int bytes = item.Icon.Length + item.Icon.Count(ch => ch == '/');
                    if (bytes > iconBudget) return null;
                    iconBudget -= bytes;
                    return item.Icon;
                }
                RemoteWindowBounds? sampleBounds = next.Values.Select(e => e.Bounds).FirstOrDefault(b => b != null && b.DesktopWidth > 0 && b.DesktopHeight > 0);
                if (sampleBounds != null) { result.DesktopWidth = sampleBounds.DesktopWidth; result.DesktopHeight = sampleBounds.DesktopHeight; }
                // 按远端任务栏稳定先后顺序（进程启动时间 / 首次发现序号升序）输出，不随点击焦点 Z 序跳动。
                result.Windows=next.Values.OrderBy(entry => entry.Order).Select(entry=>new RemoteWindowItem {
                    Id=entry.Id, Group=GroupFor(entry.Window.Process), Title=entry.Title,
                    Icon=Icon(entry),
                    X=entry.Bounds?.X, Y=entry.Bounds?.Y,
                    Width=entry.Bounds?.Width, Height=entry.Bounds?.Height,
                    MainX=entry.Bounds?.MainWidth > 0 ? entry.Bounds.MainX : (int?)null,
                    MainY=entry.Bounds?.MainHeight > 0 ? entry.Bounds.MainY : (int?)null,
                    MainWidth=entry.Bounds?.MainWidth > 0 ? entry.Bounds.MainWidth : (int?)null,
                    MainHeight=entry.Bounds?.MainHeight > 0 ? entry.Bounds.MainHeight : (int?)null,
                    Minimized=entry.Bounds?.Minimized == true,
                    Active=entry.Window.Active
                }).ToArray();
            }
            known=next;
        }

        private static bool SameBounds(RemoteWindowBounds? a, RemoteWindowBounds? b) =>
            a == null && b == null || (a != null && b != null && a.X == b.X && a.Y == b.Y &&
                a.Width == b.Width && a.Height == b.Height &&
                a.MainX == b.MainX && a.MainY == b.MainY &&
                a.MainWidth == b.MainWidth && a.MainHeight == b.MainHeight &&
                a.Minimized == b.Minimized);
    }
}
