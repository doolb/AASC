using System.Diagnostics;
using System.Security.Cryptography.X509Certificates;
using VirtualDesktopClient;
using VirtualDesktopClient.Shared;

internal static partial class Program
{
    private static readonly Uri PublicUrl = new(RelayAccountStore.DefaultPublicRelayUrl);
    private static int checks;

    private static void Check(bool ok, string message)
    {
        if (!ok) throw new InvalidOperationException(message);
        checks++;
    }

    private static async Task Reject<T>(Func<Task> action, string message) where T : Exception
    {
        try { await action(); }
        catch (T) { checks++; return; }
        throw new InvalidOperationException(message);
    }

    private static async Task<int> Main(string[] args)
    {
        using CancellationTokenSource limit = new(TimeSpan.FromSeconds(60));
        try
        {
            switch (args)
            {
                case ["--local", string root, string address, string pin]:
                    await CheckPolicyAsync();
                    await LocalAsync(root, new Uri(address), pin, limit.Token);
                    break;
                case ["--live" or "--tls12"]:
                    await LiveAsync(args[0] == "--tls12", limit.Token);
                    break;
                default:
                    throw new ArgumentException("请通过 npm run test:public-join 启动");
            }
            Console.WriteLine($"WPF 公网扫码检查通过 {checks} 项");
            return 0;
        }
        catch (Exception error)
        {
            // 错误中不附加返回文档、确认码、申请编号或一次性凭据。
            Console.Error.WriteLine($"第 {checks + 1} 项失败 {error.GetType().Name} / {error.GetBaseException().GetType().Name}");
            Console.Error.WriteLine(error.Message);
            return 1;
        }
    }

    // 仅本机临时目录中的模拟审批端持有测试身份。真正的 /enroll、设备证书和目录查询都走 mTLS。
    private static async Task LocalAsync(string root, Uri url, string pin, CancellationToken token)
    {
        Check(url.IsLoopback && url.Scheme == "wss", "临时 Relay 必须使用回环地址");
        await Reject<HttpRequestException>(() => PublicRelayJoin.CreateAsync(url, new string('0', 64), "WPF", token),
            "错误的服务器指纹应被拒绝");
        PublicRelayJoin join = await PublicRelayJoin.CreateAsync(url, pin, "WPF", token);
        Check(!join.UsedFallback && join.Request.ApproveQrGrid.Size >= 21, "回环 Relay 应返回真实二维码");
        Check((await join.PollAsync(token)).Status == "pending", "新申请应处于待批准状态");
        RelayApproveUri approval = RelayApproveUri.Parse(join.Request.ApproveUri);
        using X509Certificate2 phone = X509Certificate2.CreateFromPemFile(
            Path.Combine(root, "phone.pem"), Path.Combine(root, "phone.key"));
        RelayJoinApproved approved = await RelayDirectoryClient.ApproveJoinAsync(url, pin, phone,
            approval.RequestId, join.Request.Code, token);
        Check(approved.Approved && approved.Role == "controller", "控制端审批失败");
        RelayJoinStatus completed = await join.PollAsync(token);
        RelayBindUri bind = join.ReadApproval(completed);
        Check(bind.Relay == url && bind.Pin == pin, "绑定未保持端点与指纹");
        Check((await join.PollAsync(token)).Status == "expired", "批准结果只可领取一次");
        RelayAccountStore store = new(Path.Combine(root, "identity"));
        RelayAccountProfile profile = await store.BindWithUriAsync(bind, "WPF", token);
        Check(profile.Account == "testuser" && profile.RelayUrl == url.AbsoluteUri && profile.RelayPin == pin,
            "入网后保存的身份不符");
        (X509Certificate2 certificate, string fingerprint) = store.EnsureCertificate("WPF");
        using (certificate)
        {
            Check(store.LoadProfile()?.DeviceId == fingerprint, "已落盘的设备身份无法重新载入");
            RelayDevice[] devices = await RelayDirectoryClient.ListAsync(url, profile.RelayPin, certificate, token);
            Check(devices.Any(device => device.Name == "Office" && device.Role == "host"), "绑定后未读到同账号宿主");
        }
        Console.WriteLine("本机 Relay 二维码、待审批、mTLS 批准、一次性领取、绑定与设备列表通过");
    }

    // 外部服务只用默认入口申请短期二维码并轮询两次。测试不读取用户身份或执行审批。
    private static async Task LiveAsync(bool tls12, CancellationToken token)
    {
        Stopwatch clock = Stopwatch.StartNew();
        PublicRelayJoin join = await PublicRelayJoin.CreateAsync(PublicUrl, "ca", "WPF-Join-Check", token);
        Console.WriteLine($"创建耗时 {clock.ElapsedMilliseconds} ms，固定指纹 IPv4={join.UsedFallback}，二维码边长 {join.Request.ApproveQrGrid.Size}");
        Check(join.UsedFallback == tls12, "当前网络的握手路径与预期不同");
        int previous = join.Request.TtlSeconds;
        for (int index = 0; index < 2; index++)
        {
            await Task.Delay(2000, token);
            RelayJoinStatus status = await join.PollAsync(token);
            Check(status.Status == "pending" && status.RemainingSeconds > 0 && status.RemainingSeconds < previous,
                "审批倒计时没有推进");
            previous = status.RemainingSeconds;
            Console.WriteLine($"轮询 {index + 1} 待审批，剩余 {previous} 秒");
        }
    }
}
