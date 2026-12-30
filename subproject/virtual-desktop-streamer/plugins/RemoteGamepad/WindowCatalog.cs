using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Runtime.Serialization;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    /// <summary>只传短期标识、标题和可选的定长像素。没有路径、进程参数、句柄和可执行操作。</summary>
    [DataContract]
    public sealed class RemoteWindowItem
    {
        [DataMember(Name="id")] public string Id {get;set;} = "";
        [DataMember(Name="title")] public string Title {get;set;} = "";
        [DataMember(Name="icon",EmitDefaultValue=false)] public string? Icon {get;set;}
    }

    internal sealed class DesktopWindow
    {
        internal readonly IntPtr Handle;
        internal readonly uint Process, Thread;
        internal readonly string ClassName, Title;
        internal DesktopWindow(IntPtr handle, uint process, uint thread, string className, string title)
        {
            Handle=handle; Process=process; Thread=thread; ClassName=className; Title=title;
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
        private readonly Func<bool> authorized;
        private readonly Func<long> now;
        private readonly TaskbarAutoHide.Lease? taskbar;
        internal bool CanHideTaskbar => taskbar != null;
        private Dictionary<IntPtr, Entry> known = new Dictionary<IntPtr, Entry>();
        private string? revision;
        private long lastList = -1000, lastSwitch = -1000;

        private sealed class Entry
        {
            internal readonly DesktopWindow Window;
            internal readonly string Id, Title;
            internal readonly string? Icon;
            internal readonly bool PendingIcon;
            internal Entry(DesktopWindow window, string id, string title, string? icon, bool pendingIcon)
            {
                Window=window; Id=id; Title=title; Icon=icon; PendingIcon=pendingIcon;
            }
        }

        internal WindowCatalog(IAppWindows platform, Func<bool> authorized, Func<long>? clock = null,
            TaskbarAutoHide? autoHide = null)
        {
            this.platform=platform; this.authorized=authorized;
            taskbar=autoHide?.Open();
            now=clock ?? (() => Stopwatch.GetTimestamp() / (Stopwatch.Frequency / 1000));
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

        internal void Reset()
        {
            taskbar?.Release();
            known.Clear();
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
                        result.Maximized=await platform.ActivateAsync(entry.Window,authorized,token).ConfigureAwait(false);
                        result.Type="window.activated";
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
                changed|=prior==null || prior.Title!=title || prior.Icon!=icon;
                next.Add(item.Handle,new Entry(item,prior?.Id ?? Guid.NewGuid().ToString("N"),title,icon,pending));
            }
            if (!authorized()) throw new WindowFailure("access_denied");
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
                result.Windows=next.Values.Select(entry=>new RemoteWindowItem {
                    Id=entry.Id, Title=entry.Title,
                    Icon=Icon(entry)
                }).ToArray();
            }
            known=next;
        }
    }
}
