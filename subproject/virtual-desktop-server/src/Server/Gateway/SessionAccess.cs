using VirtualDesktop.Server.Config;

namespace VirtualDesktop.Server.Gateway;

/// <summary>入口授权只取本机策略与本次有效凭证的交集。不根据远端 offer 增加权限。</summary>
internal sealed record SessionAccess(bool Forward, string[] Scopes)
{
    internal bool Desktop => Scopes.Contains("media");
    internal bool Any => Forward || Desktop;

    internal static SessionAccess Offline(ServerConfig config, byte[] controller)
    {
        if (config.Lan is not { Enabled: true, Auth: "pins" }) return new(false, []);
        return new(config.Trusted(controller), config.Desktop.Trusted(controller) ? config.Desktop.Scopes : []);
    }

    internal static SessionAccess Directory(ServerConfig config, string[] signed) =>
        new(signed.Contains("port.forward"), config.Desktop.Enabled ? config.Desktop.Scopes.Intersect(signed).ToArray() : []);

    internal bool Covers(SessionAccess previous) =>
        (!previous.Forward || Forward) && !previous.Scopes.Except(Scopes).Any();
}
