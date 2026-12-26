using VirtualDesktopClient.Shared;

internal static class NavigationChecks
{
    private static void Require(bool ok, string reason)
    {
        if (!ok) throw new InvalidOperationException(reason);
    }

    internal static void Run()
    {
        ClientNavigation pages = new();
        Require(pages.Current == ClientPage.Devices, "初始页应为设备");
        foreach (ClientPage source in new[] { ClientPage.Devices, ClientPage.Public, ClientPage.Forward })
        {
            pages.Select(source);
            int attempt = pages.BeginSession();
            Require(pages.EnterWorkspace(attempt) && pages.SessionOrigin == source, "登录来源错误");
            // 自动媒体启动、切换路径都会重复进入工作台。不能把工作台写成自己的返回目标。
            Require(pages.EnterWorkspace(pages.BeginSession()), "重连未留在工作台");
            pages.EndSession();
            Require(pages.Current == source, "断开未回到来源页");
        }
        pages.Select(ClientPage.Public);
        int pending = pages.BeginSession();
        pages.Select(ClientPage.Devices);
        Require(!pages.EnterWorkspace(pending), "握手结束抢走了焦点");
        pages.EndSession();
        Require(pages.Current == ClientPage.Devices, "取消后改动了用户选择");

        pages.Select(ClientPage.Public);
        pages.EnterWorkspace(pages.BeginSession());
        pages.Select(ClientPage.Forward);
        pages.EndSession();
        Require(pages.Current == ClientPage.Forward, "断线覆盖了用户选择");
        pages.Select(ClientPage.Workspace);
        pages.EndSession();
        Require(pages.Current == ClientPage.Forward, "从列表重新进入后没有回到该列表");

        pages.Select(ClientPage.Public);
        pages.OpenPublicForward();
        Require(pages.Current == ClientPage.Forward, "公网仅转发未打开转发页");
        pages.EndSession();
        Require(pages.Current == ClientPage.Forward, "远控断开干扰了转发");
        pages.EndForward();
        Require(pages.Current == ClientPage.Public, "停止公网转发未返回公网");
        pages.OpenPublicForward();
        pages.Select(ClientPage.Devices);
        pages.Select(ClientPage.Forward);
        pages.EndForward();
        Require(pages.Current == ClientPage.Forward, "旧转发结束覆盖了手动切页");
        pages.EndForward();
        Require(pages.Current == ClientPage.Forward, "局域网转发停止不应跳页");

        RelayDevice offline = new("b-22", "同名电脑", "host", false, null);
        RelayDevice incomplete = offline with { Id = "c-33", Online = true, ReverseOnline = true };
        RelayDevice ready = incomplete with { Id = "a-11", Gateway = new RelayGatewayInfo("Office-LAN", 38961, "pin") };
        RelayDevice[] hosts = PublicHostList.Hosts([offline, incomplete, ready, ready with { Role = "controller" }]);
        Require(hosts.SequenceEqual(new[] { ready, incomplete, offline }), "公网目录角色或就绪排序有误");
        Require(PublicHostList.Filter(hosts, " 同名 ", false).Length == 3, "同名电脑被合并");
        Require(PublicHostList.Filter(hosts, "B-22", false).Single() == offline, "未按 ID 查找");
        Require(PublicHostList.Filter(hosts, "office", false).Single() == ready, "未按网关查找");
        Require(PublicHostList.Filter(hosts, null, true).Single() == ready, "缺网关的电脑被视为可连接");
        Require(PublicHostList.Filter(hosts, "不存在", false).Length == 0, "没有匹配时应为空");
        Require(PublicHostList.Filter([], null, false).Length == 0, "空目录行为异常");
        Console.WriteLine("设备、公网、转发导航与目录筛选通过");
    }
}
