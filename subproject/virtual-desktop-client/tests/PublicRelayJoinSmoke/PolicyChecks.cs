using System.Net;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Text.Json;
using VirtualDesktopClient;
using VirtualDesktopClient.Shared;

internal static partial class Program
{
    // 此文件只验证选择端点和拒绝错误输入的分支，真实 HTTP 和 mTLS 另由 LocalAsync 验证。
    private static RelayJoinCreated Sample(Uri directory)
    {
        string id = Guid.NewGuid().ToString("N");
        string uri = $"aasc-approve://v1?relay={Uri.EscapeDataString(directory.AbsoluteUri)}&role=controller&req={id}";
        RelayQrGrid grid = new(21, Enumerable.Repeat(new string('0', 21), 21).ToArray());
        return new RelayJoinCreated(id, "local-sample-only", "0001", "controller", "WPF", 180, uri, grid);
    }

    private static RelayJoinStatus Status(Uri directory, string pin, string role = "controller")
    {
        string uri = $"aasc-bind://v1?relay={Uri.EscapeDataString(directory.AbsoluteUri)}&pin={pin}" +
            $"&token={Guid.NewGuid():N}&role={role}";
        return new RelayJoinStatus("approved", 45, null, role, null, uri);
    }

    private static async Task CheckPolicyAsync()
    {
        int attempts = 0, lookups = 0;
        Uri expected = new("wss://192.0.2.42/vd-relay/devices");
        string expectedPin = RelayAccountStore.DefaultPublicRelayIpPin;
        Task<IPAddress[]> Resolve(string host, CancellationToken token)
        {
            Check(host == PublicUrl.Host && !token.IsCancellationRequested, "只允许解析指定的公网域名");
            lookups++;
            return Task.FromResult(new[] { IPAddress.IPv6Loopback, IPAddress.Parse(expected.Host) });
        }
        static HttpRequestException Secure(Exception error) =>
            new(HttpRequestError.SecureConnectionError, "TLS", error);
        HttpRequestException eof = Secure(new IOException("EOF"));
        PublicRelayJoin direct = await PublicRelayJoin.StartAsync(PublicUrl, " CA ", default, (uri, pin, _) =>
        {
            attempts++;
            Check(uri == PublicUrl && pin == "ca", "应优先使用系统 CA 和原域名");
            return Task.FromResult(Sample(uri));
        }, Resolve);
        Check(!direct.UsedFallback && attempts == 1 && lookups == 0, "正常请求不得额外解析地址");
        Check(direct.ReadApproval(Status(PublicUrl, "ca")).Pin == "ca", "域名绑定应沿用 CA");

        foreach (HttpRequestException error in new[] { eof, Secure(new IOException("socket",
            new SocketException((int)SocketError.ConnectionReset))) })
        {
            attempts = lookups = 0;
            PublicRelayJoin join = await PublicRelayJoin.StartAsync(PublicUrl, "ca", default, (uri, pin, _) =>
            {
                attempts++;
                if (attempts == 1) throw error;
                Check(uri == expected && pin == expectedPin, "备用地址必须与预置证书指纹配套");
                return Task.FromResult(Sample(uri));
            }, Resolve);
            Check(join.UsedFallback && attempts == 2 && lookups == 1, "握手中断只应重试一次");
            Check(join.ReadApproval(Status(expected, expectedPin)).Relay == expected, "回退后的绑定应沿用 IPv4");
            foreach (RelayJoinStatus wrong in new[] {
                Status(PublicUrl, "ca"), Status(expected, new string('0', 64)),
                Status(expected, expectedPin, "host"), Status(expected, expectedPin) with { Status = "pending" } })
                await Reject<InvalidDataException>(() => Task.FromResult(join.ReadApproval(wrong)), "拒绝与原申请不一致的审批");
        }

        // HTTP 服务端拒绝、证书错误、取消、业务或读取响应失败时，重发会掩盖原始错误或重复入网。
        (Uri Url, string Pin, Exception Error)[] forbidden =
        [
            (new Uri("wss://example.com/vd-relay/devices"), "ca", eof),
            (new Uri("wss://c.aasc.us:8443/vd-relay/devices"), "ca", eof),
            (new Uri("wss://c.aasc.us/other/devices"), "ca", eof),
            (expected, expectedPin, eof), (PublicUrl, expectedPin, eof),
            (PublicUrl, "ca", Secure(new AuthenticationException("证书失败"))),
            (PublicUrl, "ca", new HttpRequestException(HttpRequestError.ResponseEnded, "response EOF", new IOException())),
            (PublicUrl, "ca", new HttpRequestException(HttpRequestError.ProxyTunnelError, "proxy")),
            (PublicUrl, "ca", new HttpRequestException(HttpRequestError.ConnectionError, "connection")),
            (PublicUrl, "ca", new IOException("请求过于频繁")), (PublicUrl, "ca", new JsonException()),
            (PublicUrl, "ca", new TaskCanceledException())
        ];
        foreach ((Uri url, string pin, Exception error) in forbidden)
        {
            attempts = lookups = 0;
            try
            {
                await PublicRelayJoin.StartAsync(url, pin, default, (_, _, _) => { attempts++; throw error; }, Resolve);
                throw new InvalidOperationException("错误被吞没");
            }
            catch (Exception seen) when (ReferenceEquals(seen, error))
            {
                Check(attempts == 1 && lookups == 0, "禁止回退的错误触发了重新申请");
            }
        }

        attempts = lookups = 0;
        await Reject<HttpRequestException>(() => PublicRelayJoin.StartAsync(PublicUrl, "ca", default,
            (_, _, _) => { attempts++; throw eof; }, Resolve), "备用请求再次断开应终止");
        Check(attempts == 2 && lookups == 1, "备用请求不得递归重试");
        attempts = 0;
        await Reject<HttpRequestException>(() => PublicRelayJoin.StartAsync(PublicUrl, "ca", default,
            (_, _, _) => { attempts++; throw eof; }, (_, _) => Task.FromResult(new[] { IPAddress.IPv6Loopback })),
            "无 IPv4 应保留初始错误");
        Check(attempts == 1, "无 IPv4 不得额外申请");

        using CancellationTokenSource cancel = new();
        attempts = 0;
        await Reject<OperationCanceledException>(() => PublicRelayJoin.StartAsync(PublicUrl, "ca", cancel.Token,
            (_, _, _) => { attempts++; throw eof; }, (_, _) => { cancel.Cancel(); throw new OperationCanceledException(); }),
            "解析地址时用户取消必须生效");
        await Reject<OperationCanceledException>(() => PublicRelayJoin.StartAsync(PublicUrl, "ca", cancel.Token,
            (_, _, _) => { attempts++; throw eof; }, Resolve), "已取消的请求不能重新开始");
        Check(attempts == 1, "已取消时仍发出请求");

        PublicRelayJoin custom = await PublicRelayJoin.StartAsync(PublicUrl, expectedPin, default,
            (uri, _, _) => Task.FromResult(Sample(uri)));
        Check(custom.ReadApproval(Status(PublicUrl, "ca")).Pin == expectedPin, "显式指纹不能被自动替换为 CA");
        await Reject<InvalidDataException>(() => PublicRelayJoin.StartAsync(PublicUrl, "ca", default,
            (_, _, _) => Task.FromResult(Sample(expected))), "必须拒绝异源二维码");
        await Reject<InvalidDataException>(() => PublicRelayJoin.StartAsync(PublicUrl, "ca", default,
            (url, _, _) => Task.FromResult(Sample(url) with { RequestId = new string('a', 32) })), "申请编号不匹配");
        await Reject<InvalidDataException>(() => PublicRelayJoin.StartAsync(PublicUrl, "ca", default,
            (url, _, _) => Task.FromResult(Sample(url) with { ApproveQrGrid = new RelayQrGrid(21, []) })), "二维码缺行");
        Check(PublicRelayJoin.DescribeFailure(new TaskCanceledException()).Contains("超时"), "超时必须可见");
        Console.WriteLine($"扫码会话策略与异常处理通过 {checks} 项");
    }
}
