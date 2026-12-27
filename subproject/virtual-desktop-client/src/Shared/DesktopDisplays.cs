using System.Globalization;
using System.Text.Json;

namespace VirtualDesktopClient.Shared;

/// <summary>共享的屏幕选择。只用宿主已经确认的显示器序号，不把其他控制端的广播当成本机切换成功。</summary>
internal sealed class DesktopDisplays
{
    internal string[] Labels { get; private set; } = [];
    internal int Selected { get; private set; }
    internal bool CanSelect { get; private set; }
    private string? pending;
    private TaskCompletionSource? saved;
    internal bool Busy => pending != null;

    private static bool Number(JsonElement item, string name, out int number)
    {
        number = 0;
        return item.ValueKind == JsonValueKind.Object && item.TryGetProperty(name, out JsonElement value) &&
            value.ValueKind == JsonValueKind.Number && value.TryGetInt32(out number);
    }

    internal void Bind(JsonElement ready)
    {
        saved?.TrySetCanceled();
        saved = null;
        pending = null;
        CanSelect = false;
        Selected = -1;
        Labels = [];
        if (ready.ValueKind != JsonValueKind.Object || !ClientUi.Capability(ready, "desktop") ||
            !ready.TryGetProperty("screens", out JsonElement list) || list.ValueKind != JsonValueKind.Array ||
            list.GetArrayLength() is not (> 0 and <= 64)) return;
        List<string> labels = [];
        foreach (JsonElement item in list.EnumerateArray())
        {
            if (!Number(item, "width", out int width) || !Number(item, "height", out int height) ||
                !Number(item, "index", out int order) || order != labels.Count ||
                width is < 16 or > 16384 || height is < 16 or > 16384) return;
            string primary = ClientUi.Capability(item, "primary") ? "主屏" : "屏幕";
            labels.Add($"{primary} {labels.Count + 1} · {width} × {height}");
        }
        Labels = labels.ToArray();
        // 独立桌面的 display 需要显式授权，旧插件没有此入口。
        CanSelect = Labels.Length > 1 && ready.TryGetProperty("access", out _) && ClientUi.Permitted(ready, "display");
        if (Number(ready, "monitor", out int index) && (uint)index < Labels.Length)
            Selected = index;
    }

    internal bool Receive(JsonElement reply)
    {
        if (!CanSelect || reply.ValueKind != JsonValueKind.Object ||
            !reply.TryGetProperty("type", out JsonElement kind) || kind.ValueKind != JsonValueKind.String) return false;
        string? id = reply.TryGetProperty("id", out JsonElement key) && key.ValueKind == JsonValueKind.String ? key.GetString() : null;
        string? type = kind.GetString();
        if (type == "operation.error" && id != null && id == pending)
        {
            saved?.TrySetException(new InvalidOperationException("切换失败，请核对显示器和权限"));
            return true;
        }
        if (type != "config.current" || !reply.TryGetProperty("data", out JsonElement data) ||
            data.ValueKind != JsonValueKind.String || id?.StartsWith("screen-", StringComparison.Ordinal) == true && id != pending) return false;
        string? scope = reply.TryGetProperty("scope", out JsonElement area) && area.ValueKind == JsonValueKind.String ? area.GetString() : null;
        if (scope is not (null or "" or "desktop.monitor")) return false;
        try
        {
            using JsonDocument config = JsonDocument.Parse(data.GetString()!);
            if (!Number(config.RootElement, "monitor", out int index) || (uint)index >= Labels.Length) return false;
            Selected = index;
            if (id != null && id == pending && scope == "desktop.monitor") saved?.TrySetResult();
        }
        catch (JsonException) { /* 格式错误不能作为切屏成功的回执。 */ }
        return false;
    }

    internal async Task ChangeAsync(int index, Func<object, Task> send)
    {
        if (!CanSelect || Busy || (uint)index >= Labels.Length) throw new InvalidOperationException("当前无法切换屏幕");
        TaskCompletionSource source = new(TaskCreationOptions.RunContinuationsAsynchronously);
        saved = source;
        string id = pending = "screen-" + Guid.NewGuid().ToString("N");
        try
        {
            await send(new { type = "config.set", id, scope = "desktop.monitor", target = index.ToString(CultureInfo.InvariantCulture) });
            await source.Task.WaitAsync(TimeSpan.FromSeconds(10));
            if (Selected != index) throw new InvalidOperationException("其他控制端已更改屏幕，请重新选择");
        }
        finally { if (id == pending) { saved = null; pending = null; } }
    }
}
