using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace VirtualDesktopClient.Shared;

/// <summary>目录仅提供身份和候选。普通连接的账号、令牌仍由本机向用户获取，不从目录推导。</summary>
internal sealed record LocalEndpoint(string Address, int Port)
{
    [JsonIgnore] internal string Id => Address + "|" + Port;
    [JsonIgnore] internal string Display => Address + ":" + Port;

    internal static LocalEndpoint Parse(string? text, int port)
    {
        string value = text?.Trim() ?? "";
        // TryParse 还接受整型和八进制 IP。只接受用户能逐段核对的标准私网点分十进制。
        if (!IPAddress.TryParse(value, out var ip) || ip.ToString() != value || port is < 1024 or > 65535 ||
            ip.GetAddressBytes() is not ([10, _, _, _] or [172, >= 16 and <= 31, _, _] or [192, 168, _, _]))
            throw new ArgumentException("请填写局域网 IPv4 地址和 1024 到 65535 的插件端口");
        return new(value, port);
    }

    internal static LocalEndpoint? Hint(JsonElement ready)
    {
        if (ready.ValueKind != JsonValueKind.Object || !ready.TryGetProperty("type", out var type) ||
            type.ValueKind != JsonValueKind.String || type.GetString() != "session.ready" ||
            !ready.TryGetProperty("lanAddress", out var address) || address.ValueKind != JsonValueKind.String ||
            !ready.TryGetProperty("lanPort", out var number) || number.ValueKind != JsonValueKind.Number ||
            !number.TryGetInt32(out int port)) return null;
        try { return Parse(address.GetString(), port); }
        catch (ArgumentException) { return null; }
    }
}

internal sealed record DeviceLink(string Scope, string Host, LocalEndpoint Endpoint, bool Confirmed);
internal sealed record LocalMode(string Target, bool Direct);
internal sealed record DeviceLinkBook(int Version, DeviceLink[] Links, LocalMode[] Modes);

/// <summary>与旧版严格校验的 devices.json 分开。仅对已保存的端点启用关联，孤立的记录不触发连接。</summary>
internal sealed class DeviceLinks(string path)
{
    private const int Limit = 128, MaxBytes = 96 * 1024;
    private static readonly JsonSerializerOptions Schema = new() { MaxDepth=6, UnmappedMemberHandling=JsonUnmappedMemberHandling.Disallow };
    private DeviceLinkBook book = new(1, [], []);
    private bool readable;

    private static string Digest(string input) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(input)));
    internal static string Scope(RelayAccountProfile profile) => Digest(JsonSerializer.Serialize(
        new[] { profile.RelayUrl, profile.RelayPin, profile.Account, profile.DeviceId }));
    private static string HostKey(string id) => Digest(id.ToLowerInvariant());

    private static DeviceLinkBook Validate(DeviceLinkBook? data)
    {
        static bool Hash(string? value) => value?.Length == 64 && value.All(char.IsAsciiHexDigitUpper);
        static bool ModeValid(LocalMode? mode)
        {
            if (mode?.Target == null || mode.Target.Length > 80) return false;
            string[] pair = mode.Target.Split('|');
            return pair.Length == 2 && int.TryParse(pair[1], out int port) &&
                new SavedDevice(pair[0],port,"").Validated().Id == mode.Target;
        }
        if (data is not { Version:1, Links.Length:<= Limit, Modes.Length:<= DeviceLibrary.Limit } ||
            data.Links.Any(x => x == null || !Hash(x.Scope) || !Hash(x.Host) || x.Endpoint == null ||
                LocalEndpoint.Parse(x.Endpoint.Address,x.Endpoint.Port) != x.Endpoint) ||
            data.Links.GroupBy(x => (x.Scope, x.Host)).Any(g => g.Count() != 1) ||
            data.Links.Where(x => x.Confirmed).GroupBy(x => (x.Scope, x.Endpoint)).Any(g => g.Count() != 1) ||
            data.Modes.Any(x => !ModeValid(x)) || data.Modes.Select(x => x.Target).Distinct().Count() != data.Modes.Length)
            throw new InvalidDataException("设备关联文件格式或数量无效");
        return data;
    }

    internal void Load()
    {
        readable = false;
        if (File.Exists(path))
        {
            if (new FileInfo(path).Length is < 1 or > MaxBytes) throw new InvalidDataException("设备关联文件大小无效");
            byte[] bytes = File.ReadAllBytes(path);
            if (bytes.Length > MaxBytes) throw new InvalidDataException("设备关联文件过大");
            book = Validate(JsonSerializer.Deserialize<DeviceLinkBook>(bytes, Schema));
        }
        readable = true;
    }

    private void Commit(DeviceLinkBook next)
    {
        if (!readable) throw new IOException("设备关联文件不可读，原文件已保护");
        byte[] bytes = JsonSerializer.SerializeToUtf8Bytes(Validate(next), Schema);
        if (bytes.Length > MaxBytes) throw new InvalidDataException("设备关联文件过大");
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        string temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try { File.WriteAllBytes(temp,bytes); File.Move(temp,path,true); book = next; }
        finally { if (File.Exists(temp)) File.Delete(temp); }
    }

    internal DeviceLink? Find(string? scope, string id) => scope == null ? null :
        book.Links.FirstOrDefault(x => x.Scope == scope && x.Host == HostKey(id));

    internal bool Direct(SavedDevice device) => book.Modes.FirstOrDefault(x => x.Target == device.Id)?.Direct == true;

    private LocalMode[] Modes(DeviceLibrary library, string target, bool direct) =>
        [..book.Modes.Where(x => x.Target != target && library.Items.Any(d => d.Id == x.Target)), new(target,direct)];

    internal void Remember(DeviceLibrary library, SavedDevice device, bool direct)
    {
        if (!library.Items.Any(x => x.Id == device.Id)) throw new ArgumentException("请先保存设备");
        if (Direct(device) == direct) return;
        Commit(book with { Modes=Modes(library,device.Id,direct) });
    }

    private DeviceLink[] Updated(DeviceLink link)
    {
        DeviceLink[] keep = book.Links.Where(x => x.Scope != link.Scope || x.Host != link.Host).ToArray();
        if (keep.Length >= Limit)
        {
            // 候选信息只可替换最早的未确认项，不挤掉用户手动关联的设备。
            var oldest = keep.FirstOrDefault(x => !x.Confirmed) ?? throw new InvalidOperationException("关联已满，请先取消不需要的关联");
            keep = keep.Where(x => x != oldest).ToArray();
        }
        return [..keep,link];
    }

    internal bool Suggest(string scope, string id, LocalEndpoint endpoint)
    {
        DeviceLink? old = Find(scope,id);
        if (old?.Confirmed == true || old?.Endpoint == endpoint) return false;
        Commit(book with { Links=Updated(new(scope,HostKey(id),endpoint,false)) });
        return true;
    }

    internal void Confirm(string scope, RelayDevice host, LocalEndpoint endpoint, bool direct, DeviceList list)
    {
        if (host.Role != "host" || !readable) throw new InvalidOperationException("无法更新设备关联");
        endpoint = LocalEndpoint.Parse(endpoint.Address,endpoint.Port);
        string key = HostKey(host.Id);
        if (book.Links.Any(x => x.Scope == scope && x.Host != key && x.Confirmed && x.Endpoint == endpoint))
            throw new InvalidOperationException("此地址已关联其他电脑，请先取消原关联");
        var links = Updated(new(scope,key,endpoint,true));
        SavedDevice? existing = list.Book.Items.FirstOrDefault(d => d.Id == endpoint.Id);
        // 保留用户命名、收藏、伙伴和唤醒地址。先保存本地记录，中断也不会给未经确认的地址启用自动连接。
        if (existing == null)
        {
            // 目录名最多 80 个字符，本地书签最多 64 个且拒绝双向控制字符。
            // 端点已由 Parse 校验，名称无法复用时以该 IP 作为本地别名，公网卡仍使用目录名称。
            SavedDevice target = new(endpoint.Address,endpoint.Port,host.Name);
            try { target = target.Validated(); }
            catch (ArgumentException) { target = target with { Name = endpoint.Address }; }
            list.Commit(list.Book.Store(target));
        }
        Commit(new(1,links,Modes(list.Book,endpoint.Id,direct)));
    }

    internal void Unlink(string scope,string id)
    {
        if (Find(scope,id) is { } link) Commit(book with { Links=book.Links.Where(x => x != link).ToArray() });
    }

    internal void ForgetScope(string scope)
    {
        if (book.Links.Any(x => x.Scope == scope)) Commit(book with { Links=book.Links.Where(x => x.Scope != scope).ToArray() });
    }

    internal void ForgetLocal(string target)
    {
        if (book.Links.Any(x => x.Endpoint.Id == target) || book.Modes.Any(x => x.Target == target))
            Commit(new(1,book.Links.Where(x => x.Endpoint.Id != target).ToArray(),book.Modes.Where(x => x.Target != target).ToArray()));
    }
}

internal enum DeviceRoute { Stopped, Public, Original, Plugin, Office }

/// <summary>两端使用同一张不可变卡片快照。目录没有返回该电脑时，本地记录仍单独可用。</summary>
internal sealed record DeviceRow(RelayDevice? Host, SavedDevice? Local, LocalEndpoint? Hint, bool Direct, DeviceState State)
{
    internal bool PublicReady => Host != null && PublicHostList.Ready(Host);
    internal bool Ready => PublicReady || State is DeviceState.Connected or DeviceState.Reachable;
    internal bool Favorite => Local?.Favorite == true;
    internal string Title => (Favorite ? "★ " : "") + (Host?.Name ?? Local!.Name);
    internal string LocalMethod => Direct ? "原协议" : "插件";
    internal string Badge => Host == null ? DeviceList.Labels[(int)State] :
        State == DeviceState.Connected ? "本地已连接" : PublicHostList.State(Host);
    internal string Summary => Local != null
        ? (Host == null ? "本地" : "本地优先") + " · " + LocalMethod + " · " + Local.Endpoint + (Local.Partner ? " · 伙伴" : "")
        : Hint != null ? "待确认本地地址 · " + Hint.Display : PublicHostList.Summary(Host!);
    // 普通原协议用正式发现报文本身判断，不能假设 TCP 通道在发现前已监听。
    // 插件只在有公网备选时做一次无凭据握手。取消与超时分开处理，取消不得触发公网连接。
    internal async Task<DeviceRoute> RouteAsync(DeviceList list, bool office)
    {
        if (Local == null) return PublicReady ? DeviceRoute.Public : DeviceRoute.Stopped;
        if (!office && Direct) return DeviceRoute.Original;
        if (PublicReady)
        {
            if (!await list.CheckAsync(Local,quick:true)) return DeviceRoute.Stopped;
            if (list.State(Local) == DeviceState.Unavailable) return DeviceRoute.Public;
        }
        return office ? DeviceRoute.Office : DeviceRoute.Plugin;
    }

    internal bool Matches(string query) => new[] { Host?.Name, Host?.Id, Host?.Gateway?.Name, Local?.Description, Hint?.Display }
        .Any(value => value?.Contains(query, StringComparison.OrdinalIgnoreCase) == true);

    internal static DeviceRow[] Join(DeviceList list, DeviceLinks links, string? scope, RelayDevice[] hosts)
    {
        var remaining = list.List().ToDictionary(d => d.Id);
        List<DeviceRow> rows = [];
        DeviceRow Row(RelayDevice? host, SavedDevice? local, LocalEndpoint? hint) =>
            new(host,local,hint,local != null && links.Direct(local),local == null ? DeviceState.Unknown : list.State(local));
        foreach (var host in hosts)
        {
            var link = links.Find(scope,host.Id);
            SavedDevice? local = null;
            if (link?.Confirmed == true) remaining.Remove(link.Endpoint.Id, out local);
            rows.Add(Row(host,local,local == null ? link?.Endpoint : null));
        }
        rows.AddRange(remaining.Values.Select(d => Row(null,d,null)));
        return rows.OrderByDescending(r => r.State == DeviceState.Connected).ThenByDescending(r => r.Favorite)
            .ThenByDescending(r => r.Ready).ThenByDescending(r => r.Local?.LastConnected ?? 0).ToArray();
    }

    internal static DeviceRow[] Filter(DeviceRow[] rows, string? text, bool favorites, bool ready)
    {
        string query = text?.Trim() ?? "";
        return rows.Where(r => (!favorites || r.Favorite) && (!ready || r.Ready) && (query.Length == 0 || r.Matches(query))).ToArray();
    }

    internal static string Count(DeviceRow[] rows,int visible) =>
        $"共 {rows.Length} 台 · 就绪 {rows.Count(r => r.Ready)} 台" + (rows.Length == visible ? "" : $" · 匹配 {visible} 台");
}
