using System.Text.Json;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient;

/// <summary>
/// 一次开启对应一个独立目录，所有状态只在 WPF Dispatcher 上读写。
/// 复用已认证的插件连接，列表、切换分别至多一个在途请求，迟到的回执不参与下一轮。
/// </summary>
internal sealed class TaskbarFusion
{
    private const int IconSize = 24, ListInterval = 1500, Limit = 64;
    private readonly Func<object, Task> send;
    private readonly Func<Task<bool>> prepare;
    private readonly Action activated;
    private readonly Action<string> render;
    private readonly Func<long> now;
    private readonly Dictionary<string, TaskbarEntry> entries = new();
    private readonly HashSet<string> hidden = new();
    private Dictionary<string, Item> items = new();
    private sealed record Item(string? Group, string Title, ImageSource? Icon, OfficeCropRect? Bounds, OfficeCropRect? MainBounds, bool Minimized, bool Active);
    // 在途请求无法撤回。保存一份最新选择即可，避免旧目标在网络延迟后依次跳到前台。
    private sealed class Selection(string target, bool noMaximize)
    {
        internal string Target { get; } = target;
        internal bool NoMaximize { get; } = noMaximize;
        internal bool Prepared, Waiting, Retried;
    }

    private const int SwitchSpacing = 120;
    private Selection? desired, sent;
    private string? revision, listing, switching, resizing, cropping;
    private string? resizingTarget;
    private string? suppressedEntryId;
    private bool pendingForegroundSingle;
    private long nextList, listDeadline, switchDeadline, sendAfter;
    private long earliestList;
    private bool? queuedTaskbar, sentTaskbar;
    private const string TaskbarHint = "仅本次融合，影响远程桌面的所有人。移到屏幕边缘可呼出任务栏。";
    internal bool CanAutoHide { get; init; }
    internal bool CanSingleWindow { get; init; }
    internal string TitlePrefix { get; init; } = "[远程] ";
    internal bool SingleWindowMode { get; set; }
    internal bool AutoHide { get; private set; }
    internal int DesktopWidth { get; private set; }
    internal int DesktopHeight { get; private set; }
    internal string TaskbarNotice { get; private set; } = TaskbarHint;

    internal Action<string, string?, string, ImageSource?, OfficeCropRect?, OfficeCropRect?, int, int>? OnSingleWindowOpen { get; init; }
    internal Action<string, string?, string, ImageSource?, OfficeCropRect?, OfficeCropRect?, int, int, bool>? OnSingleWindowUpdated { get; init; }
    internal Action<string>? OnSingleWindowRemoved { get; init; }
    internal Action<string>? OnSingleWindowMoveStart { get; init; }
    internal Action<string, int>? OnSingleWindowCursor { get; init; }

    // 前台判断由拥有播放器的窗口提供。等待间隔和异步回执中不主动去激活本地窗口。
    internal Func<bool> PlayerInFront { private get; init; } = () => true;

    internal bool Running { get; private set; }
    internal bool HasList => revision != null;
    internal bool Switching => desired != null || sent != null;
    internal int Count => entries.Count;
    internal int Hidden => hidden.Count;

    internal TaskbarFusion(Func<object, Task> send, Func<Task<bool>> prepare, Action activated,
        Action<string> render, Func<long>? clock = null)
    {
        this.send = send;
        this.prepare = prepare;
        this.activated = activated;
        this.render = render;
        now = clock ?? (() => Environment.TickCount64);
    }

    private static string RequestId() => "wf-" + Guid.NewGuid().ToString("N");
    private static bool Identifier(string? value) => value?.Length == 32 && Guid.TryParseExact(value, "N", out _);

    internal void Start()
    {
        if (Running) return;
        Running = true;
        nextList = now();
        render("");
        Tick();
    }

    internal void Stop(bool release, string reason = "")
    {
        if (!Running) return;
        Running = false;
        desired = sent = null;
        revision = listing = switching = resizing = cropping = resizingTarget = suppressedEntryId = null;
        DesktopWidth = DesktopHeight = 0;
        queuedTaskbar = sentTaskbar = null;
        AutoHide = false;
        SingleWindowMode = false;
        pendingForegroundSingle = false;
        TaskbarNotice = TaskbarHint;
        items.Clear();
        hidden.Clear();
        foreach (TaskbarEntry entry in entries.Values) entry.Retire();
        entries.Clear();
        // 先清空本机状态。断线时不重试，也绝不能将旧会话的释放请求改投新会话。
        if (release) _ = SendAsync(null, new { type = "window.release", id = RequestId() });
        render(reason);
    }

    internal void Tick()
    {
        if (!Running) return;
        long time = now();
        if ((listing != null && time >= listDeadline) || (switching != null && time >= switchDeadline))
        {
            Stop(true, "宿主响应超时，已退出融合模式");
            return;
        }
        if (listing != null || time < nextList) return;
        listing = RequestId();
        nextList = time + ListInterval;
        earliestList = time + 500;
        listDeadline = time + 6000;
        // 普通轮询使用原来的消息，不能用重复的 true 覆盖宿主用户刚刚改过的设置。
        sentTaskbar = queuedTaskbar;
        queuedTaskbar = null;
        object request = sentTaskbar is bool requested
            ? new { type = "window.list", id = listing, revision, taskbarAutoHide = requested }
            : new { type = "window.list", id = listing, revision };
        _ = SendAsync(listing, request);
    }

    internal void SetAutoHide(bool enabled)
    {
        if (!Running || !CanAutoHide) return;
        AutoHide = enabled;
        TaskbarNotice = enabled ? "正在请求自动隐藏远程任务栏…" : "正在取消本次自动隐藏…";
        queuedTaskbar = enabled;
        // 仍只允许一条清单请求在途。给宿主的 400 毫秒限速留出余量，连点只保留最后一次选择。
        nextList = earliestList;
        render("");
        Tick();
    }

    private void ApplyTaskbar(JsonElement message)
    {
        bool? request = sentTaskbar;
        sentTaskbar = null;
        if (!CanAutoHide || queuedTaskbar != null || (!AutoHide && request == null)) return;
        string? status = Text(message, "taskbarStatus");
        bool active = status is "enabled" or "visible" or "existing";
        if ((active && request == false) || status is not ("enabled" or "visible" or "existing" or "kept" or "shared" or
            "released" or "changed" or "expired" or "restoreFailed" or "unavailable"))
        {
            // 能力与回执不一致时，最多补发一次撤销。不能让一个未知响应导致反复设置或误报成功。
            if (request != false)
            {
                queuedTaskbar = false;
                nextList = earliestList;
            }
            status = null;
            active = false;
        }
        AutoHide = active;
        TaskbarNotice = status switch
        {
            "enabled" => "自动隐藏已开启。将指针移到屏幕边缘可呼出远程任务栏。",
            "visible" => "自动隐藏已开启。任务栏仍可见时，请移开指针、查看闪烁的应用，或打开再收起远程开始菜单。",
            "existing" => "远程电脑原已开启自动隐藏，退出融合后仍会保留。",
            "kept" => "已取消本次请求。远程电脑原已开启自动隐藏。",
            "shared" => "已取消本次请求。其他连接仍在使用自动隐藏。",
            "released" => "已取消自动隐藏。" + TaskbarHint,
            "changed" => "远程任务栏设置已变化，已停止控制。可重新勾选。",
            "expired" => "自动隐藏已超时，可重新勾选。",
            "unavailable" => "暂时无法设置远程任务栏，仍可切换应用。",
            "restoreFailed" => "未确认恢复，请检查远程 Windows 的任务栏设置。",
            _ => "未收到有效确认，请检查远程任务栏设置。"
        };
        render("");
    }

    private async Task SendAsync(string? id, object request)
    {
        try { await send(request); }
        catch (Exception)
        {
            if (id != null && (id == listing || id == switching))
                Stop(false, "插件连接不可用，已退出融合模式");
        }
    }

    private void Select(string target)
    {
        if (!Running || !entries.ContainsKey(target)) return;
        bool singleMode = SingleWindowMode && CanSingleWindow;
        if (singleMode && items.TryGetValue(target, out Item? item))
            OnSingleWindowOpen?.Invoke(target, item.Group, item.Title, item.Icon, item.Bounds, item.MainBounds, DesktopWidth, DesktopHeight);
        if (desired?.Target == target && desired.NoMaximize == singleMode) return;
        // 不能等前一条回执再处理本机激活。入口马上会被最小化，此时才能把焦点交给现有客户端主窗口。
        // 选择对象代表一次用户意图，故意不按窗口 ID 判断准备结果，避免 A → B → A 时复用过期结果。
        Selection next = new(target, singleMode);
        desired = next;
        _ = PrepareAsync(next);
    }

    internal void CancelPendingForegroundSingle() => pendingForegroundSingle = false;

    /// <summary>
    /// 勾选 RemoteApp 单窗口开关时立即定位远端当前前台窗口并切入小窗模式；
    /// 若窗口清单尚未首次返回，则记录一次性等待并在首份清单到达后自动触发。
    /// </summary>
    internal bool SelectForegroundForSingleWindow()
    {
        if (!Running || !CanSingleWindow || !SingleWindowMode) return false;
        string? pick = null;
        foreach ((string id, Item item) in items)
        {
            if (item.Active && !item.Minimized && entries.ContainsKey(id)) { pick = id; break; }
        }
        if (pick == null)
        {
            foreach ((string id, Item item) in items)
            {
                if (item.Active && entries.ContainsKey(id)) { pick = id; break; }
            }
        }
        if (pick == null)
        {
            foreach ((string id, Item item) in items)
            {
                if (!item.Minimized && item.Bounds is { Empty: false } && entries.ContainsKey(id)) { pick = id; break; }
            }
        }
        if (pick == null)
        {
            foreach ((string id, Item item) in items)
            {
                if (!item.Minimized && entries.ContainsKey(id)) { pick = id; break; }
            }
        }
        if (pick == null)
        {
            foreach (string id in items.Keys)
            {
                if (entries.ContainsKey(id)) { pick = id; break; }
            }
        }
        if (pick != null)
        {
            pendingForegroundSingle = false;
            Select(pick);
            return true;
        }
        if (!HasList)
        {
            pendingForegroundSingle = true;
            nextList = now();
            Tick();
        }
        return false;
    }

    internal void SuppressActiveEntry(string? target)
    {
        if (suppressedEntryId == target) return;
        if (suppressedEntryId != null && entries.TryGetValue(suppressedEntryId, out TaskbarEntry? prev))
            prev.SetSuppressed(false);
        suppressedEntryId = target;
        if (target != null && entries.TryGetValue(target, out TaskbarEntry? current))
            current.SetSuppressed(true);
    }

    internal void RestoreSingleWindow(string target)
    {
        if (!Running || !CanSingleWindow || !SingleWindowMode || !items.ContainsKey(target)) return;
        string id = RequestId();
        _ = SendAsync(id, new { type = "window.activate", id, target, noMaximize = true });
    }

    internal void ResizeSingleWindow(string target, int width, int height)
    {
        if (!Running || !CanSingleWindow || !SingleWindowMode || !items.ContainsKey(target)) return;
        string id = resizing = RequestId();
        resizingTarget = target;
        _ = SendAsync(id, new { type = "window.resize", id, target, width, height });
    }

    internal void ClearCrop()
    {
        if (!Running || !CanSingleWindow) return;
        string id = cropping = RequestId();
        _ = SendAsync(id, new { type = "window.crop", id });
    }

    private async Task PrepareAsync(Selection next)
    {
        bool ready;
        try { ready = await prepare(); }
        catch (Exception) { ready = false; }
        if (!Running || desired != next) return;
        if (!ready || !entries.ContainsKey(next.Target))
        {
            desired = null;
            render("本机播放器未获得前台，请先回到可控制的远程画面");
            return;
        }
        // A 已发出，B 在等待，此时又点回 A。继续等正在处理的 A，取消中间选择。
        if (sent?.Target == next.Target)
        {
            desired = sent;
            return;
        }
        next.Prepared = true;
        DispatchLatest();
    }

    private void DispatchLatest()
    {
        if (!Running || sent != null || desired is not { Prepared: true, Waiting: false } next) return;
        next.Waiting = true;
        _ = DispatchAsync(next);
    }

    private async Task DispatchAsync(Selection next)
    {
        // 宿主间隔为 100 毫秒。首条立即发送，后续只等剩余间隔，不依赖 1.5 秒一次的窗口列表。
        long remaining = sendAfter - now();
        if (remaining > 0) await Task.Delay((int)Math.Min(remaining, SwitchSpacing));
        if (!Running || desired != next || sent != null) return;
        next.Waiting = false;
        // 等待期间用户可能切到本地程序。这里只检查主播放器前台，绝不再次抢夺焦点。
        if (!entries.ContainsKey(next.Target) || !PlayerInFront())
        {
            desired = null;
            render("本机已切离播放器，已取消待切换的窗口");
            return;
        }
        sent = next;
        string id = switching = RequestId();
        long time = now();
        sendAfter = time + SwitchSpacing;
        switchDeadline = time + 4000;
        render(next.NoMaximize ? "正在切换到单窗口视图…" : "正在切换远程窗口…");
        object payload = next.NoMaximize
            ? new { type = "window.activate", id, target = next.Target, noMaximize = true }
            : new { type = "window.activate", id, target = next.Target };
        await SendAsync(id, payload);
    }

    private void Forget(string target)
    {
        if (desired?.Target != target) return;
        desired = null;
        render("远程入口已关闭或已移除，已取消切换");
    }

    private void Hide(string target)
    {
        if (!Running || !entries.Remove(target)) return;
        Forget(target);
        hidden.Add(target);
        render("");
    }

    internal void RestoreHidden()
    {
        if (!Running || hidden.Count == 0) return;
        hidden.Clear();
        try { Reconcile(); }
        catch (Exception) { Stop(true, "无法创建任务栏入口，已退出融合模式"); }
    }

    private void Reconcile()
    {
        // 不重建列表中仍存在的窗口，保留任务栏顺序与本地隐藏偏好。
        hidden.RemoveWhere(id => !items.ContainsKey(id));
        foreach (string key in entries.Keys.Where(key => !items.ContainsKey(key)).ToArray())
        {
            Forget(key);
            entries[key].Retire();
            entries.Remove(key);
            OnSingleWindowRemoved?.Invoke(key);
        }
        foreach ((string id, Item item) in items)
        {
            OnSingleWindowUpdated?.Invoke(id, item.Group, item.Title, item.Icon, item.Bounds, item.MainBounds, DesktopWidth, DesktopHeight, item.Minimized);
            if (hidden.Contains(id)) continue;
            if (entries.TryGetValue(id, out TaskbarEntry? entry))
            {
                entry.Update(item.Title, item.Icon);
                entry.SetSuppressed(id == suppressedEntryId);
                continue;
            }
            TaskbarEntry created = new(id, item.Group, Select, Hide, TitlePrefix);
            entries.Add(id, created);
            created.Update(item.Title, item.Icon);
            if (id == suppressedEntryId) created.SetSuppressed(true);
            else created.Display();
        }
        render("");
    }

    private static string? Text(JsonElement message, string name) =>
        message.ValueKind == JsonValueKind.Object && message.TryGetProperty(name, out JsonElement field) &&
        field.ValueKind == JsonValueKind.String ? field.GetString() : null;

    private static ImageSource? ReadIcon(JsonElement item, ImageSource? previous)
    {
        // 禁止从宿主给出的 URI 或文件解码图标。仅接受固定尺寸像素，图标缺失使用应用默认图标。
        if (!item.TryGetProperty("icon", out JsonElement icon)) return previous;
        const int bytes = IconSize * IconSize * 4;
        if (icon.ValueKind != JsonValueKind.String || icon.GetString()?.Length != bytes / 3 * 4 ||
            !icon.TryGetBytesFromBase64(out byte[]? pixels) || pixels.Length != bytes) throw new InvalidDataException();
        BitmapSource bitmap = BitmapSource.Create(IconSize, IconSize, 96, 96, PixelFormats.Pbgra32,
            null, pixels, IconSize * 4);
        bitmap.Freeze();
        return bitmap;
    }

    private void UpdateDesktopSize(JsonElement message)
    {
        if (message.TryGetProperty("desktopWidth", out JsonElement dwEl) && dwEl.TryGetInt32(out int dw) && dw > 0 &&
            message.TryGetProperty("desktopHeight", out JsonElement dhEl) && dhEl.TryGetInt32(out int dh) && dh > 0)
        {
            DesktopWidth = dw;
            DesktopHeight = dh;
        }
    }

    private void ApplyList(JsonElement message)
    {
        string? version = Text(message, "windowRevision");
        if (!Identifier(version)) throw new InvalidDataException();
        UpdateDesktopSize(message);
        if (!message.TryGetProperty("windows", out JsonElement array))
        {
            if (revision != version) throw new InvalidDataException();
            return;
        }
        if (array.ValueKind != JsonValueKind.Array || array.GetArrayLength() > Limit) throw new InvalidDataException();
        Dictionary<string, Item> next = new();
        foreach (JsonElement row in array.EnumerateArray())
        {
            string? id = Text(row, "id"), title = Text(row, "title");
            if (id == null || !Identifier(id) || next.ContainsKey(id) ||
                string.IsNullOrWhiteSpace(title) || title.Length > 160 ||
                title.Any(ch => char.IsControl(ch) || ch is >= '\u202a' and <= '\u202e' or >= '\u2066' and <= '\u2069'))
                throw new InvalidDataException();
            items.TryGetValue(id, out Item? previous);
            string? group = Text(row, "group");
            if (group != null && (group.Length is < 8 or > 32 || !group.All(Uri.IsHexDigit))) group = null;
            OfficeCropRect? bounds = ReadBounds(row);
            OfficeCropRect? mainBounds = ReadMainBounds(row) ?? bounds;
            bool minimized = row.TryGetProperty("minimized", out JsonElement minEl) && minEl.ValueKind == JsonValueKind.True;
            bool active = row.TryGetProperty("active", out JsonElement actEl) && actEl.ValueKind == JsonValueKind.True;
            next.Add(id, new Item(group ?? previous?.Group, title, ReadIcon(row, previous?.Icon), bounds, mainBounds, minimized, active));
        }
        revision = version;
        items = next;
        Reconcile();
        if (pendingForegroundSingle && SingleWindowMode && CanSingleWindow)
        {
            pendingForegroundSingle = false;
            SelectForegroundForSingleWindow();
        }
    }

    private static OfficeCropRect? ReadBounds(JsonElement element)
    {
        if (element.ValueKind != JsonValueKind.Object) return null;
        if (!element.TryGetProperty("x", out JsonElement xEl) || !element.TryGetProperty("y", out JsonElement yEl) ||
            !element.TryGetProperty("width", out JsonElement wEl) || !element.TryGetProperty("height", out JsonElement hEl))
            return null;
        if (!xEl.TryGetInt32(out int x) || !yEl.TryGetInt32(out int y) ||
            !wEl.TryGetInt32(out int w) || !hEl.TryGetInt32(out int h) || w <= 0 || h <= 0)
            return null;
        return new OfficeCropRect(x, y, w, h);
    }

    private static OfficeCropRect? ReadMainBounds(JsonElement element)
    {
        if (element.ValueKind != JsonValueKind.Object) return null;
        if (!element.TryGetProperty("mainX", out JsonElement xEl) || !element.TryGetProperty("mainY", out JsonElement yEl) ||
            !element.TryGetProperty("mainWidth", out JsonElement wEl) || !element.TryGetProperty("mainHeight", out JsonElement hEl))
            return null;
        if (!xEl.TryGetInt32(out int x) || !yEl.TryGetInt32(out int y) ||
            !wEl.TryGetInt32(out int w) || !hEl.TryGetInt32(out int h) || w <= 0 || h <= 0)
            return null;
        return new OfficeCropRect(x, y, w, h);
    }

    private void Failed(string? error, bool list, string? reason = null)
    {
        string notice = error switch
        {
            "window_gone" => "远程窗口已关闭或已更换",
            "window_desktop" => "请先解锁宿主并回到普通桌面",
            "window_blocked" => "请先处理远程应用的对话框",
            // 只使用约定的短码。旧宿主没有 data，其他版本也不能把自由文本显示到任务栏反馈中。
            "window_focus" => reason switch
            {
                "interrupted" => "宿主上有其他操作，已停止切换，请重新选择窗口",
                "restore_timeout" => "远程窗口尚未还原，请等待应用响应后重试",
                "rejected" => "Windows 未允许切到前台，请在远程画面中点击该窗口",
                "unconfirmed" => "宿主未能确认前台窗口，请检查远程画面",
                _ => "宿主未将该窗口切到前台，请在远程画面中选择"
            },
            "window_busy" => "切换过快，请稍后再试",
            "access_denied" => "当前会话没有应用控制权限",
            _ => "宿主暂时无法切换窗口"
        };
        if (error == "window_busy" && list)
        {
            // 被限速的清单未执行。若期间有新选择，以新选择为准。
            queuedTaskbar ??= sentTaskbar;
            sentTaskbar = null;
            nextList = now() + ListInterval;
            return;
        }
        if (list || error is "access_denied" or "window_desktop" or "window_unavailable")
        {
            Stop(true, notice);
            return;
        }
        render(notice);
    }

    private void CompleteSwitch(JsonElement message, string? type)
    {
        Selection? completed = sent;
        sent = null;
        switching = null;
        string? error = type == "operation.error" ? Text(message, "error") : null;
        // 失去交互桌面或授权时，后续意图也不能执行。其余过时的成功和错误都不再影响用户。
        if (error is "access_denied" or "window_desktop" or "window_unavailable")
        {
            Failed(error, false);
            return;
        }
        if (completed != desired || completed == null)
        {
            DispatchLatest();
            return;
        }
        if (error == "window_busy" && !completed.Retried)
        {
            // 网络抖动可能使两个请求挤在一起。只有明确被限频的最新选择允许补发一次。
            completed.Retried = true;
            sendAfter = now() + SwitchSpacing;
            DispatchLatest();
            return;
        }
        desired = null;
        if (type == "operation.error")
        {
            Failed(error, false, Text(message, "data"));
            return;
        }
        if (type != "window.activated") throw new InvalidDataException();
        UpdateDesktopSize(message);
        bool maximized = message.TryGetProperty("maximized", out JsonElement maxEl) && maxEl.ValueKind == JsonValueKind.True;
        if (message.TryGetProperty("windowBounds", out JsonElement boundsEl) &&
            ReadBounds(boundsEl) is { } updatedBounds && items.TryGetValue(completed.Target, out Item? currentItem))
        {
            OfficeCropRect updatedMain = ReadMainBounds(boundsEl) ?? updatedBounds;
            bool min = boundsEl.TryGetProperty("minimized", out JsonElement minEl) && minEl.ValueKind == JsonValueKind.True;
            Item refreshed = currentItem with { Bounds = updatedBounds, MainBounds = updatedMain, Minimized = min };
            items[completed.Target] = refreshed;
            OnSingleWindowUpdated?.Invoke(completed.Target, refreshed.Group, refreshed.Title, refreshed.Icon, refreshed.Bounds, refreshed.MainBounds, DesktopWidth, DesktopHeight, refreshed.Minimized);
        }
        if (!PlayerInFront()) return;
        render(completed.NoMaximize ? "已切换到单窗口视图" : (maximized ? "已切换并最大化远程窗口" : "已切换，当前窗口保持原大小"));
        activated();
    }

    // 所有 wf- 错误都在这里消费，防止被通用错误分支当作视频或剪贴板失败。
    internal static bool Route(TaskbarFusion? fusion, JsonElement message)
    {
        string? type = Text(message, "type");
        if (type == "window.moveStart")
        {
            string? target = Text(message, "target");
            if (fusion is { Running: true, SingleWindowMode: true, CanSingleWindow: true } && target != null)
                fusion.OnSingleWindowMoveStart?.Invoke(target);
            return true;
        }
        if (type == "window.cursor")
        {
            string? target = Text(message, "target");
            int cursorId = message.TryGetProperty("cursor", out JsonElement cEl) && cEl.TryGetInt32(out int cid) ? cid : 0;
            if (fusion is { Running: true, SingleWindowMode: true, CanSingleWindow: true } && target != null)
                fusion.OnSingleWindowCursor?.Invoke(target, cursorId);
            return true;
        }
        if (type == "window.updated")
        {
            string? target = Text(message, "target");
            if (fusion is { Running: true, SingleWindowMode: true, CanSingleWindow: true } && target != null &&
                fusion.items.TryGetValue(target, out Item? existing))
            {
                fusion.UpdateDesktopSize(message);
                string? updatedTitle = Text(message, "data");
                string title = !string.IsNullOrWhiteSpace(updatedTitle) && updatedTitle.Length <= 160 ? updatedTitle : existing.Title;
                OfficeCropRect? bounds = existing.Bounds;
                OfficeCropRect? mainBounds = existing.MainBounds;
                bool min = existing.Minimized;
                if (message.TryGetProperty("windowBounds", out JsonElement bEl))
                {
                    min = bEl.TryGetProperty("minimized", out JsonElement mEl) && mEl.ValueKind == JsonValueKind.True;
                    if (!min && ReadBounds(bEl) is { } nb)
                    {
                        bounds = nb;
                        mainBounds = ReadMainBounds(bEl) ?? nb;
                    }
                }
                Item refreshed = existing with { Title = title, Bounds = bounds, MainBounds = mainBounds, Minimized = min };
                fusion.items[target] = refreshed;
                if (fusion.entries.TryGetValue(target, out TaskbarEntry? entry)) entry.Update(title, refreshed.Icon);
                fusion.OnSingleWindowUpdated?.Invoke(target, refreshed.Group, title, refreshed.Icon, bounds, mainBounds, fusion.DesktopWidth, fusion.DesktopHeight, min);
            }
            return true;
        }
        if (type is not ("window.current" or "window.activated" or "window.released" or "window.resized" or "window.cropped" or "operation.error")) return false;
        string? id = Text(message, "id");
        if (id == null || !id.StartsWith("wf-", StringComparison.Ordinal)) return false;
        if (fusion?.Running != true) return true;
        if (id == fusion.resizing)
        {
            string? target = fusion.resizingTarget;
            fusion.resizing = fusion.resizingTarget = null;
            if (type == "window.resized" && target != null &&
                message.TryGetProperty("windowBounds", out JsonElement boundsEl) &&
                ReadBounds(boundsEl) is { } bounds && fusion.items.TryGetValue(target, out Item? item))
            {
                fusion.UpdateDesktopSize(message);
                OfficeCropRect mainBounds = ReadMainBounds(boundsEl) ?? bounds;
                Item refreshed = item with { Bounds = bounds, MainBounds = mainBounds, Minimized = false };
                fusion.items[target] = refreshed;
                fusion.OnSingleWindowUpdated?.Invoke(target, refreshed.Group, refreshed.Title, refreshed.Icon, bounds, mainBounds, fusion.DesktopWidth, fusion.DesktopHeight, false);
            }
            return true;
        }
        if (id == fusion.cropping)
        {
            fusion.cropping = null;
            return true;
        }
        if (id != fusion.listing && id != fusion.switching) return true;
        bool list = id == fusion.listing;
        try
        {
            if (!list)
            {
                fusion.CompleteSwitch(message, type);
                return true;
            }
            fusion.listing = null;
            switch (type)
            {
                case "window.current":
                    fusion.ApplyTaskbar(message);
                    fusion.ApplyList(message);
                    break;
                case "operation.error":
                    fusion.Failed(Text(message, "error"), true);
                    break;
                default:
                    throw new InvalidDataException();
            }
        }
        catch (Exception) { fusion.Stop(true, "宿主窗口列表异常，已退出融合模式"); }
        return true;
    }
}
