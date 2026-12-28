using System.Net;
using System.Runtime.Versioning;
using System.Security.AccessControl;
using System.Security.Cryptography.X509Certificates;
using System.Security.Principal;
using System.Text;
using VirtualDesktop.Server.Config;
using VirtualDesktop.Server.Gateway;
using VirtualDesktop.Server.Platform;
using VirtualDesktopClient.Shared;

namespace ServerTests;

internal static partial class Suite
{
    [SupportedOSPlatform("windows")]
    private static async Task WindowsTestsAsync(bool filesOnly)
    {
        using CancellationTokenSource timeout = new(TimeSpan.FromMinutes(5));
        string root = Directory.CreateTempSubdirectory("vd-server-win-").FullName;
        try
        {
            WindowsFiles(root);
            await ConversionTestsAsync();
            if (filesOnly) return;
            await LanTestsAsync(root, false, timeout.Token);
            await WindowsDesktopAsync(root, timeout.Token);
        }
        finally { Directory.Delete(root, true); }
    }

    [SupportedOSPlatform("windows")]
    private static void WindowsFiles(string root)
    {
        using PrivateDirectory dir = new(Path.Combine(root, "test-private"), true);
        using WindowsIdentity me = WindowsIdentity.GetCurrent();
        const string name = "test-state.json";
        string file = Path.Combine(dir.FullPath, name);
        dir.Write(name, "first"u8);
        Check(File.GetAttributes(file).HasFlag(FileAttributes.ReparsePoint) == false, "仅普通文件");
        FileSecurity access = new FileInfo(file).GetAccessControl();
        Check(me.User!.Equals(access.GetOwner(typeof(SecurityIdentifier))), "文件归属当前 Windows 用户");
        foreach (FileSystemAccessRule rule in access.GetAccessRules(true, true, typeof(SecurityIdentifier)))
        {
            SecurityIdentifier sid = (SecurityIdentifier)rule.IdentityReference;
            Check(rule.AccessControlType != AccessControlType.Allow || sid.Equals(me.User) ||
                sid.IsWellKnown(WellKnownSidType.LocalSystemSid) || sid.IsWellKnown(WellKnownSidType.BuiltinAdministratorsSid),
                "文件权限未限制到用户");
        }
        dir.Write(name, "second"u8);
        Check(Encoding.UTF8.GetString(dir.Read(name)) == "second" && !Directory.EnumerateFiles(dir.FullPath, ".write-*").Any(),
            "原子覆盖及临时文件回收");
        using (var held = dir.Lock("test.lock"))
        using (PrivateDirectory peer = new(dir.FullPath))
            Check(peer.TryLock("test.lock") == null, "第二个进程不能重复占有 Windows 锁");
        using (var released = dir.Lock("test.lock")) Check(!released.IsInvalid, "关闭句柄后可重新获取");
        foreach (string invalid in new[] { "..", ".", "a/b", @"a\b", "a:b", "bad.", "bad ", "NUL", "con.txt", "Com1 .log", "lpt²" })
            Reject(() => dir.Write(invalid, "rejected"u8), "Windows 拒绝越界文件名");
        ServerConfig defaults = new();
        defaults.Save(dir);
        Check(!ServerConfig.Load(dir).Desktop.Enabled, "旧配置默认不开桌面");
        (defaults with { Desktop = new() { Enabled = true, Scopes = ["media"], Audio = false } }).Save(dir);
        Check(ServerConfig.Load(dir).Desktop is { Enabled: true, Audio: false }, "Windows 桌面配置回读");
        using (FileStream handle = PrivateDirectory.OpenSnapshot(file)) Check(handle.Length == 6, "文件快照句柄");
        dir.DeleteTemporaryFile(name);
        Check(dir.TryRead(name) == null, "暂存清理");
        Console.WriteLine("W1 OK  private owner/ACL, exclusive locks, file lifecycle, configuration");

        byte[] list = DesktopClipboard.EncodeDropFiles([@"C:\temp\测试.bin"]);
        Check(list[0] == 20 && list[16] == 1 && Encoding.Unicode.GetString(list, 20, list.Length - 20) == "C:\\temp\\测试.bin\0\0",
            "Windows 粘贴路径");
        string[] args = DesktopCapture.Arguments(new(), new(-1920, 0, 1920, 1080, false), 720, false);
        Check(args.Contains("gdigrab") && args.Contains("-1920") && args.Contains("desktop") && !args.Contains("x11grab"),
            "Windows 负坐标屏幕");
        Check(new DesktopScreen(-1920, 0, 1920, 1080, false).Point(1, 1) == (-1, 1079), "负原点视口");
        Console.WriteLine("W2 OK  DROPFILES, GDI capture arguments and negative origin mapping");
    }

    private static async Task WindowsDesktopAsync(string root, CancellationToken cancel)
    {
        // 本机测试使用独立目录、独立证书、回环监听和只读配置，绝不发送采集命令或已授权输入。
        using PrivateDirectory dir = new(Path.Combine(root, "test-desktop"), true);
        int port = FreeTcpPort();
        await Setup.ConfigureAsync(dir, new(["setup", "--lan-address", IPAddress.Loopback.ToString(), "--lan-port", port.ToString(),
            "--desktop", "true", "--desktop-scopes", "media", "--audio", "false", "--loopback-only", "true"]), cancel);
        using X509Certificate2 gateway = new Identities(dir).Gateway("gateway.local");
        ForwardOnlyRequest request = ForwardOnlyRequest.Lan(IPAddress.Loopback.ToString(), port.ToString(), Identities.Fingerprint(gateway),
            new(Path.Combine(root, "desktop-user")), new(Path.Combine(root, "empty")), false, "");
        ServerConfig config = ServerConfig.Load(dir);
        (config with { Desktop = config.Desktop with { AllowedControllerPins = [request.ControllerId] } }).Save(dir);
        using CancellationTokenSource running = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        Task host = ForwardGatewayHost.RunAsync(dir, running.Token);
        try
        {
            if (host.IsCompleted) await host;
            DesktopProbe probe = new();
            await using LegacyDesktopClient session = probe.Session;
            await session.ConnectDesktopAsync(request, cancel);
            Check(session.Capabilities.GetProperty("platform").GetString() == "windows" &&
                ClientUi.Capability(session.Capabilities, "desktop") && !ClientUi.Capability(session.Capabilities, "input") &&
                !ClientUi.Capability(session.Capabilities, "audio") && !session.DesktopTunnel!.PortForwardSupported, "只读桌面握手");
            await session.SendAsync(new { type = "input.send", kind = "ReleaseAll", id = "refused" });
            Check((await probe.ExpectAsync("operation.error", "refused", cancel)).GetProperty("error").GetString() == "access_denied",
                "只读设备拒绝控制");
            config.Save(dir);
            await probe.Failure.WaitAsync(TimeSpan.FromSeconds(8), cancel);
            Console.WriteLine("W3 OK  signed LAN session, read-only desktop, denied controls and revocation");
        }
        finally
        {
            running.Cancel();
            await host.WaitAsync(TimeSpan.FromSeconds(15));
        }
    }
}
