namespace VirtualDesktopClient.Shared;

internal enum ClientPage { Devices, Public, Forward, Workspace }

/// <summary>每个窗口独立使用。只记录导航意图，凭据、连接和滚动位置由各自的宿主保管。</summary>
internal sealed class ClientNavigation
{
    internal ClientPage Current { get; private set; } = ClientPage.Devices;
    internal ClientPage SessionOrigin { get; private set; } = ClientPage.Devices;
    private ClientPage? forwardOrigin;
    private int revision;

    internal static string Title(ClientPage page) => page switch
    {
        ClientPage.Public => "公网",
        ClientPage.Forward => "转发",
        ClientPage.Workspace => "远控工作台",
        _ => "设备"
    };

    // 只在用户主动操作时调用。哪怕随后又点回原页，也应以新选择为准。
    internal void Select(ClientPage page)
    {
        revision++;
        forwardOrigin = null;
        if (page == ClientPage.Workspace && Current != page) SessionOrigin = Current;
        Current = page;
    }

    internal int BeginSession()
    {
        if (Current != ClientPage.Workspace) SessionOrigin = Current;
        return revision;
    }

    internal bool EnterWorkspace(int startedAt)
    {
        if (revision != startedAt) return false;
        Current = ClientPage.Workspace;
        return true;
    }

    internal void EndSession()
    {
        if (Current == ClientPage.Workspace) Current = SessionOrigin;
    }

    // 公网卡片跳转与手动点击转发页的语义不同。直接打开的转发页在停止后保留。
    internal void OpenPublicForward()
    {
        Select(ClientPage.Forward);
        forwardOrigin = ClientPage.Public;
    }

    internal void EndForward()
    {
        if (forwardOrigin is ClientPage origin)
        {
            if (Current == ClientPage.Forward) Current = origin;
            if (Current == ClientPage.Workspace && SessionOrigin == ClientPage.Forward) SessionOrigin = origin;
        }
        forwardOrigin = null;
    }
}

/// <summary>目录数据只影响列表呈现。鉴权、指纹确认和最终权限判断仍在连接流程执行。</summary>
internal static class PublicHostList
{
    internal static bool CanWake(RelayDevice host) => host.Role == "host" && !host.Online && !host.ReverseOnline && host.Access == "original.control";
    internal static bool Ready(RelayDevice host) => host.ReverseOnline && host.Gateway != null;
    internal static string State(RelayDevice host) => Ready(host) ? "公网就绪" :
        host.ReverseOnline ? "待配置网关" : host.Online ? "在线" : "离线";
    internal static string Summary(RelayDevice host) => host.Gateway is { } gateway
        ? $"{gateway.Name}:{gateway.Port} · {host.AccessLabel}"
        : $"{host.AccessLabel} · 未上报网关";

    internal static RelayDevice[] Hosts(IEnumerable<RelayDevice> devices) =>
        devices.Where(host => host.Role == "host")
            .OrderByDescending(Ready).ThenByDescending(host => host.ReverseOnline)
            .ThenByDescending(host => host.Online).ThenBy(host => host.Name, StringComparer.OrdinalIgnoreCase)
            .ThenBy(host => host.Id, StringComparer.OrdinalIgnoreCase).ToArray();

    internal static RelayDevice[] Filter(RelayDevice[] hosts, string? search, bool readyOnly)
    {
        string query = search?.Trim() ?? "";
        bool Matches(string value) => value.Contains(query, StringComparison.OrdinalIgnoreCase);
        return hosts.Where(host => (!readyOnly || Ready(host)) &&
            (Matches(host.Name) || Matches(host.Id) || (host.Gateway != null && Matches(host.Gateway.Name)))).ToArray();
    }

    internal static string Count(RelayDevice[] hosts, int visible) =>
        $"共 {hosts.Length} 台 · 就绪 {hosts.Count(Ready)} 台" + (visible == hosts.Length ? "" : $" · 匹配 {visible} 台");
}
