using System.Text.Json;
using SIPSorcery.Net;

namespace VirtualDesktopClient.Shared;

/// <summary>仅在旧服务端的兼容性测试中协商独立桌面。仍复用客户端当前的认证、ICE 重试和转发实现。</summary>
internal sealed record LegacyOptions : OriginalTunnelOptions
{
    private readonly bool receiveMedia;
    internal LegacyOptions(OriginalTunnelOptions source, bool receiveMedia) : base(source) => this.receiveMedia = receiveMedia;
    internal override TunnelChannelPlan CreatePlan() => new LegacyChannelPlan(this, receiveMedia);
}

internal sealed class LegacyChannelPlan(OriginalTunnelOptions options, bool media) : TunnelChannelPlan(options)
{
    private readonly TaskCompletionSource<RTCDataChannel> channel = new(TaskCreationOptions.RunContinuationsAsynchronously);
    internal RTCDataChannel Channel => channel.Task.IsCompletedSuccessfully
        ? channel.Task.Result : throw new IOException("旧桌面通道未就绪");
    internal DesktopRtpReceiver? Receiver { get; private set; }
    internal bool Turn { get; private set; }
    internal override bool CanRelay => Turn && options.AllowTurn;
    internal override bool ProxyOriginal => false;

    internal override void Validate(JsonElement gateway, bool relayed)
    {
        bool Enabled(string name) => gateway.TryGetProperty(name, out JsonElement value) && value.ValueKind == JsonValueKind.True;
        if (!Enabled("desktop")) throw new IOException("宿主未启用独立桌面，或本机尚未获授桌面查看权限");
        Turn = options.ReverseRelay && Enabled("desktopTurn");
        if (relayed && !Turn) throw new IOException("宿主未开启独立桌面中转");
        if (media && Enabled("desktopRtp")) Receiver = new();
    }

    internal override RTCPeerConnection CreatePeer(RTCConfiguration configuration)
    {
        if (Receiver != null) configuration.X_UseRtpFeedbackProfile = true;
        RTCPeerConnection peer = base.CreatePeer(configuration);
        try { Receiver?.Attach(peer); return peer; }
        catch { peer.Close("media_failed"); throw; }
    }

    internal override object Offer(string id, string data, bool allowTurn, bool enablePlugin) =>
        new { type = "rtc.original.offer", id, data, allowTurn, desktop = true, desktopRtp = Receiver != null, enableForward = Forward != null };

    internal override bool Register(RTCDataChannel incoming) =>
        incoming.label == "Desktop" ? channel.TrySetResult(incoming) : base.Register(incoming);

    internal override async Task WaitReadyAsync(Action<string> report, CancellationToken cancel)
    {
        report("等待独立桌面通道");
        await channel.Task.WaitAsync(TimeSpan.FromSeconds(8), cancel);
        await base.WaitReadyAsync(report, cancel);
    }

    public override void Dispose()
    {
        try { Receiver?.Stop(); }
        finally { base.Dispose(); }
    }
}

// 测试仍能直接断言同一条隧道的协商结果和发往转发管理器的负载。
internal sealed partial class OriginalTunnelClient
{
    private LegacyChannelPlan Legacy => (LegacyChannelPlan)plan;
    internal RTCDataChannel DesktopChannel => Legacy.Channel;
    internal DesktopRtpReceiver? DesktopMedia => Legacy.Receiver;
    internal bool DesktopTurnSupported => Legacy.Turn;
}
