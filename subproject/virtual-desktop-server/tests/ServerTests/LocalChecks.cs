using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using VirtualDesktop.Server.Config;
using VirtualDesktopClient.Shared;

namespace ServerTests;

internal static partial class Suite
{
    [DllImport("libc", SetLastError = true)] private static extern int mkfifo(string path, uint mode);
    [DllImport("libc", SetLastError = true)] private static extern int link(string source, string target);

    private static void CheckPrivateFiles(PrivateDirectory files)
    {
        // 只针对本轮临时目录内的测试数据，验证不会误读管道或通过另一个名字共享凭据。
        string PathOf(string file) => Path.Combine(files.FullPath, file);
        files.Write("primary", [1]);
        Check(link(PathOf("primary"), PathOf("secondary")) == 0, "创建临时硬链接");
        Reject(() => files.Read("primary"), "多链接密钥");
        Reject(() => files.Write("secondary", [2]), "覆盖已有硬链接");
        Check(mkfifo(PathOf("fifo"), 384) == 0, "创建测试管道");
        Reject(() => files.Read("fifo"), "非普通文件");
        Directory.CreateDirectory(PathOf("child"));
        Reject(() => files.Read("child"), "目录冒充普通文件");
        using (files.Lock("check.lock"))
            Check(files.TryLock("check.lock") == null, "配置锁互斥");
        using var reopened = files.Lock("check.lock");
        if (!OperatingSystem.IsLinux()) return;
        UnixFileMode current = File.GetUnixFileMode(files.FullPath);
        try
        {
            File.SetUnixFileMode(files.FullPath, current | UnixFileMode.GroupExecute);
            Reject(() => files.Read("check.lock"), "目录运行期间放宽权限");
        }
        finally { File.SetUnixFileMode(files.FullPath, current); }
    }

    private static async Task ReconfigureAsync(PrivateDirectory dir, X509Certificate2 original, CancellationToken cancel)
    {
        byte[] saved = dir.Read("server.json");
        await Setup.ConfigureAsync(dir, new(["setup"]), cancel);
        using X509Certificate2 after = new Identities(dir).Gateway("gateway.local");
        Check(Identities.Fingerprint(after) == Identities.Fingerprint(original), "重复初始化保留网关");
        try
        {
            await Setup.ConfigureAsync(dir, new(["setup", "--max-sessions", "5"]), cancel);
            throw new InvalidOperationException("未拒绝非法配置");
        }
        catch (InvalidDataException) { }
        Check(dir.Read("server.json").SequenceEqual(saved), "非法调整不得覆盖已生效配置");
    }

    private static async Task RejectExpiredAsync(OriginalTunnelOptions options, ServerConfig config, PrivateDirectory dir, CancellationToken cancel)
    {
        using ECDsa key = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        CertificateRequest request = new("CN=expired-test", key, HashAlgorithmName.SHA256);
        using X509Certificate2 expired = request.CreateSelfSigned(DateTimeOffset.UtcNow.AddDays(-2), DateTimeOffset.UtcNow.AddDays(-1));
        (config with { Lan = config.Lan with { AllowedControllerPins = [Identities.Fingerprint(expired)] } }).Save(dir);
        await DenyAsync(options with { Certificate = expired }, cancel);
    }
}
