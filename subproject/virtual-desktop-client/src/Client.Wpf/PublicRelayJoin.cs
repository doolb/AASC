using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Text.Json;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient;

/// <summary>
/// 一次扫码申请只能使用创建成功的目录和证书策略。窗口可随时重新生成二维码，
/// 旧申请的轮询不能读到用户随后编辑的地址，也不能把轮询密钥送到另一个目录。
/// </summary>
internal sealed class PublicRelayJoin
{
    private static readonly Uri DefaultDirectory = new(RelayAccountStore.DefaultPublicRelayUrl);
    private readonly Uri directory;
    private readonly string pin;

    internal RelayJoinCreated Request { get; }
    internal bool UsedFallback { get; }

    private PublicRelayJoin(Uri directory, string pin, RelayJoinCreated request, bool usedFallback)
    {
        RelayApproveUri approval = RelayApproveUri.Parse(request.ApproveUri);
        RelayQrGrid grid = request.ApproveQrGrid;
        if (!RelayApproveUri.SameRelayEndpoint(directory, approval.Relay) ||
            approval.RequestId != request.RequestId || approval.Role != "controller" || request.Role != "controller")
            throw new InvalidDataException("审批二维码与本次控制端申请不一致，请检查 Relay 配置");
        if (request.Code.Length != 4 || !request.Code.All(char.IsAsciiDigit) ||
            grid.Size is < 21 or > 177 || grid.Rows.Length != grid.Size ||
            grid.Rows.Any(row => row.Length != grid.Size || row.Any(bit => bit is not ('0' or '1'))))
            throw new InvalidDataException("Relay 返回了无效的二维码或确认码");

        this.directory = directory;
        this.pin = pin;
        Request = request;
        UsedFallback = usedFallback;
    }

    internal static Task<PublicRelayJoin> CreateAsync(Uri directory, string pin, string deviceName, CancellationToken token)
        => StartAsync(directory, pin, token, (target, fingerprint, cancel) =>
            RelayDirectoryClient.CreateJoinRequestAsync(target, fingerprint, "controller", deviceName, cancel));

    // 只允许在 HTTP 请求体尚未发出的 TLS 阶段切换。服务端限流、证书验证失败、
    // 上传后断流及读取业务响应失败都不能安全地重新创建一次性申请。
    private static bool HandshakeInterrupted(HttpRequestException error) =>
        error.HttpRequestError == HttpRequestError.SecureConnectionError &&
        error.InnerException is IOException or SocketException &&
        error.GetBaseException() is IOException or SocketException
        {
            SocketErrorCode: SocketError.ConnectionAborted or SocketError.ConnectionReset
        };

    internal static async Task<PublicRelayJoin> StartAsync(Uri directory, string rawPin, CancellationToken token,
        Func<Uri, string, CancellationToken, Task<RelayJoinCreated>> create,
        Func<string, CancellationToken, Task<IPAddress[]>>? resolve = null)
    {
        if (!RelayDirectoryClient.TryExtractBasePath(directory, "/devices", out _))
            throw new ArgumentException("请在高级设置中填写有效的 Relay 目录 WSS 地址");
        string pin = RelayBindUri.NormalizeRelayPin(rawPin, directory);
        bool defaultCa = pin == "ca" && RelayApproveUri.SameRelayEndpoint(directory, DefaultDirectory);

        // 单次 HTTP 已有限时，整个创建过程另设上限，防止 DNS 阻塞后重新开始完整等待。
        using CancellationTokenSource budget = CancellationTokenSource.CreateLinkedTokenSource(token);
        budget.CancelAfter(TimeSpan.FromSeconds(20));
        CancellationToken cancel = budget.Token;
        cancel.ThrowIfCancellationRequested();
        try
        {
            RelayJoinCreated created = await create(directory, pin, cancel).ConfigureAwait(false);
            cancel.ThrowIfCancellationRequested();
            return new PublicRelayJoin(directory, pin, created, false);
        }
        catch (HttpRequestException error) when (defaultCa && HandshakeInterrupted(error))
        {
            cancel.ThrowIfCancellationRequested();
            // 与宿主向导共用 DNS 和内置固定指纹。域名证书校验保持原样，备用连接依然校验叶证书。
            (Uri RelayUrl, string Pin)? alternative = await RelayAccountStore
                .TryResolveDefaultPublicRelayIpEndpointAsync(directory, pin, cancel, resolve).ConfigureAwait(false);
            cancel.ThrowIfCancellationRequested();
            if (alternative is not { } endpoint) throw;
            RelayDirectoryClient.Diagnostic("join create: TLS interrupted, retry with pinned IPv4");
            RelayJoinCreated created = await create(endpoint.RelayUrl, endpoint.Pin, cancel).ConfigureAwait(false);
            cancel.ThrowIfCancellationRequested();
            return new PublicRelayJoin(endpoint.RelayUrl, endpoint.Pin, created, true);
        }
    }

    internal Task<RelayJoinStatus> PollAsync(CancellationToken token) =>
        RelayDirectoryClient.PollJoinStatusAsync(directory, pin, Request.RequestId, Request.PollSecret, token);

    internal RelayBindUri ReadApproval(RelayJoinStatus status)
    {
        if (!string.Equals(status.Status, "approved", StringComparison.OrdinalIgnoreCase) ||
            string.IsNullOrWhiteSpace(status.BindUri))
            throw new InvalidDataException("Relay 未返回有效的入网批准信息");
        RelayBindUri bind = RelayBindUri.Parse(status.BindUri);
        if (!RelayApproveUri.SameRelayEndpoint(directory, bind.Relay) || bind.Role != "controller" ||
            status.Role is not (null or "controller"))
            throw new InvalidDataException("批准的目录或设备角色与申请不一致，已停止绑定");
        // 反代按 Host 为域名生成 ca。若用户已手填叶证书指纹，绑定和后续刷新仍须沿用该指纹。
        if (bind.Pin != pin && bind.Pin != "ca")
            throw new InvalidDataException("批准的证书指纹与申请不一致，已停止绑定");
        return bind with { Pin = pin };
    }

    internal static string DescribeFailure(Exception error) => error switch
    {
        OperationCanceledException or TimeoutException => "连接 Relay 超时，请检查网络或代理后重新生成二维码",
        HttpRequestException http when HandshakeInterrupted(http) => "Relay 在 TLS 握手时断开，请检查网络、代理及高级设置",
        HttpRequestException { HttpRequestError: HttpRequestError.SecureConnectionError } or AuthenticationException
            => "无法验证 Relay 的安全连接，请核对地址、证书指纹和系统时间",
        HttpRequestException => "无法连接 Relay，请检查网络与代理设置",
        JsonException or KeyNotFoundException or InvalidOperationException => "Relay 返回的扫码数据无效",
        ArgumentException or InvalidDataException or IOException => error.Message,
        _ => "申请未完成，请重新生成二维码"
    };
}
