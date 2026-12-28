using System.Text.Json;
using System.Windows.Media;
using System.Windows.Media.Imaging;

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
    private sealed record Item(string Title, ImageSource? Icon);
    private string? revision, listing, preparing, switching;
    private long nextList, listDeadline, switchDeadline;

    internal bool Running { get; private set; }
    internal bool HasList => revision != null;
    internal bool Switching => preparing != null || switching != null;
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
        revision = listing = preparing = switching = null;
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
        listDeadline = time + 6000;
        _ = SendAsync(listing, new { type = "window.list", id = listing, revision });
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

    private void Select(string target) => _ = SelectAsync(target);

    private async Task SelectAsync(string target)
    {
        if (!Running || Switching || !entries.ContainsKey(target)) return;
        string id = RequestId();
        preparing = id;
        bool ready;
        try { ready = await prepare(); }
        catch (Exception) { ready = false; }
        if (!Running || preparing != id) return;
        preparing = null;
        if (!ready || !entries.ContainsKey(target))
        {
            render("请先回到可控制的远程画面");
            return;
        }
        switching = id;
        switchDeadline = now() + 4000;
        render("正在切换远程窗口…");
        await SendAsync(id, new { type = "window.activate", id, target });
    }

    private void Hide(string target)
    {
        if (!Running || !entries.Remove(target)) return;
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
            entries[key].Retire();
            entries.Remove(key);
        }
        foreach ((string id, Item item) in items)
        {
            if (hidden.Contains(id)) continue;
            if (entries.TryGetValue(id, out TaskbarEntry? entry))
            {
                entry.Update(item.Title, item.Icon);
                continue;
            }
            TaskbarEntry created = new(id, Select, Hide);
            entries.Add(id, created);
            created.Update(item.Title, item.Icon);
            created.Display();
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

    private void ApplyList(JsonElement message)
    {
        string? version = Text(message, "windowRevision");
        if (!Identifier(version)) throw new InvalidDataException();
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
            next.Add(id, new Item(title, ReadIcon(row, previous?.Icon)));
        }
        revision = version;
        items = next;
        Reconcile();
    }

    private void Failed(string? error, bool list)
    {
        string notice = error switch
        {
            "window_gone" => "远程窗口已关闭或已更换",
            "window_desktop" => "请先解锁宿主并回到普通桌面",
            "window_blocked" => "请先处理远程应用的对话框",
            "window_focus" => "Windows 未将该窗口切到前台，请在远程画面中选择",
            "window_busy" => "切换过快，请稍后再试",
            "access_denied" => "当前会话没有应用控制权限",
            _ => "宿主暂时无法切换窗口"
        };
        if (error == "window_busy" && list)
        {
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

    // 所有 wf- 错误都在这里消费，防止被通用错误分支当作视频或剪贴板失败。
    internal static bool Route(TaskbarFusion? fusion, JsonElement message)
    {
        string? type = Text(message, "type");
        if (type is not ("window.current" or "window.activated" or "window.released" or "operation.error")) return false;
        string? id = Text(message, "id");
        if (id == null || !id.StartsWith("wf-", StringComparison.Ordinal)) return false;
        if (fusion?.Running != true || (id != fusion.listing && id != fusion.switching)) return true;
        bool list = id == fusion.listing;
        if (list) fusion.listing = null;
        else fusion.switching = null;
        try
        {
            switch (type)
            {
                case "window.current" when list:
                    fusion.ApplyList(message);
                    break;
                case "window.activated" when !list:
                    bool maximized = message.GetProperty("maximized").GetBoolean();
                    fusion.render(maximized ? "已切换并最大化远程窗口" : "已切换，当前窗口保持原大小");
                    fusion.activated();
                    break;
                case "operation.error":
                    fusion.Failed(Text(message, "error"), list);
                    break;
                default:
                    throw new InvalidDataException();
            }
        }
        catch (Exception) { fusion.Stop(true, "宿主窗口列表异常，已退出融合模式"); }
        return true;
    }
}
