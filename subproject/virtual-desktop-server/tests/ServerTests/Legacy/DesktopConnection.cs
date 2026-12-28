global using LegacyDesktopClient = VirtualDesktopClient.Shared.PluginSessionClient.LegacySession;
using System.IO;
using System.Net.WebSockets;
using System.Security.Cryptography.X509Certificates;
using System.Runtime.InteropServices;
using Concentus;
using VirtualDesktopClient.Media;

namespace VirtualDesktopClient.Shared;

internal enum DesktopPath { Automatic, Direct, Relay }

/// <summary>路径切换只继承本次已核对的目标和身份，不继承任何授权或媒体。重新入网仍会核验证书指纹。</summary>
internal sealed record DesktopRoutePlan(ForwardOnlyRequest Request, string Name, DesktopPath Path = DesktopPath.Automatic)
{
    internal bool Switchable => Request.AllowTurn && Request.Settings is { Reverse: true, Directory: not null };
    internal bool PermitTurn => Switchable && Path != DesktopPath.Direct;
    internal bool RequireTurn => Path == DesktopPath.Relay;
    internal string Button => RequireTurn ? "重连并切至授权中转" : "重连并切回直达";
    internal string Confirmation => "将结束当前连接并重新认证同一台设备，附带的转发、文件传输和临时副屏会中断。需要协助审批时须重新申请。"
        + (RequireTurn ? "本次使用授权中转，可能产生额外流量。" : "本次仅尝试直达。");

    internal DesktopRoutePlan Next(bool relayed)
    {
        if (!Switchable) throw new InvalidOperationException("本次连接未允许公网中转");
        return this with { Path = relayed ? DesktopPath.Direct : DesktopPath.Relay };
    }
}

/// <summary>独立桌面复用现有证书、工作台和插件消息。身份由 mTLS 和隧道绑定，不能用账号或本地回环绕过。</summary>
internal partial class PluginSessionClient
{
    // 仅服务端兼容测试使用受控的 WebSocket 流。真实客户端不引用本文件。
    internal sealed class LegacySession : PluginSessionClient
    {
        private DesktopConnection? transport;
        private readonly object transportGate = new();
        private bool closing;
        private sealed class DesktopConnection(OriginalTunnelClient tunnel, X509Certificate2 certificate, DesktopRoutePlan plan) : IAsyncDisposable
        {
            internal OriginalTunnelClient Tunnel => tunnel;
            internal DesktopRoutePlan? Switch => plan.Switchable && tunnel.DesktopTurnSupported ? plan.Next(tunnel.Relayed) : null;
            private IOpusDecoder? decoder;
            private readonly object audioGate = new();
            private bool disposed;
            internal byte[] Decode(ReadOnlySpan<byte> packet)
            {
                if (packet.Length is < 1 or > 1275) throw new InvalidDataException("无效的桌面音频包");
                // 音频可以在可靠通道与媒体轨间切换，迟到的数据不能与销毁或另一边的解码并发。
                lock (audioGate)
                {
                    ObjectDisposedException.ThrowIf(disposed, this);
                    if (decoder == null)
                    {
                        OpusCodecFactory.AttemptToUseNativeLibrary=false;
                        decoder=OpusCodecFactory.CreateDecoder(48000,2);
                    }
                    byte[] pcm = new byte[3840];
                    try
                    {
                        if (decoder.Decode(packet,MemoryMarshal.Cast<byte,short>(pcm.AsSpan()),960,false)!=960)
                            throw new InvalidDataException("无效的桌面音频帧长");
                    }
                    catch (OpusException ex) { throw new InvalidDataException("无效的桌面音频包", ex); }
                    return pcm;
                }
            }
            public async ValueTask DisposeAsync()
            {
                try { await tunnel.DisposeAsync().ConfigureAwait(false); }
                finally
                {
                    certificate.Dispose();
                    lock (audioGate) { disposed = true; (decoder as IDisposable)?.Dispose(); decoder = null; }
                }
            }
        }

        internal OriginalTunnelClient? DesktopTunnel => (transport as DesktopConnection)?.Tunnel;
        internal DesktopRoutePlan? DesktopSwitch => (transport as DesktopConnection)?.Switch;
        internal Action<EncodedVideoSample>? DesktopVideo { get; set; }

        private void StopDesktopMedia() => DesktopTunnel?.DesktopMedia?.Stop();
        public override async Task StopMediaAsync()
        {
            StopDesktopMedia();
            await base.StopMediaAsync();
        }

        public override async ValueTask DisposeAsync()
        {
            lock (transportGate)
            {
                if (closing) return;
                closing = true;
            }
            try { await base.DisposeAsync(); }
            finally { if (transport != null) await transport.DisposeAsync(); }
        }

        internal async Task StartDesktopVideoAsync(bool realtime, bool audio, string? id = null, string? source = null)
        {
            OriginalTunnelClient tunnel = DesktopTunnel ?? throw new InvalidOperationException("独立桌面未连接");
            if (realtime)
            {
                if (DesktopVideo == null || tunnel.DesktopMedia == null || !ClientUi.Capability(Capabilities, "webrtc"))
                    throw new InvalidOperationException("当前宿主未协商实时媒体");
                tunnel.DesktopMedia.Start(DesktopVideo, DecodeDesktopAudio);
            }
            try { await SendAsync(new { type = "video.start", id, mediaSource = source, enabled = audio, desktopRtp = realtime }); }
            catch { StopDesktopMedia(); throw; }
        }

        protected override void ReceiveBinary(byte kind, ReadOnlyMemory<byte> payload)
        {
            if (kind == 5) DecodeDesktopAudio(payload);
            else base.ReceiveBinary(kind, payload);
        }

        private void DecodeDesktopAudio(ReadOnlyMemory<byte> payload)
        {
            if (transport is DesktopConnection connection &&
                Capabilities.TryGetProperty("desktopAudio",out var codec) && codec.GetString()=="opus")
                Audio?.Invoke(connection.Decode(payload.Span));
        }

        internal Task ConnectDesktopAsync(ForwardOnlyRequest request, CancellationToken cancel = default,
            bool enableForward = true, bool requireTurn = false) =>
            ConnectDesktopRouteAsync(new(request, "", requireTurn ? DesktopPath.Relay : DesktopPath.Automatic), cancel, enableForward);

        internal async Task ConnectDesktopRouteAsync(DesktopRoutePlan plan, CancellationToken cancel = default, bool enableForward = true)
        {
            if (plan.RequireTurn && !plan.PermitTurn) throw new InvalidOperationException("本次连接未允许公网中转");
            ForwardOnlyRequest request = plan.Request;
            using CancellationTokenSource opening = CancellationTokenSource.CreateLinkedTokenSource(stop.Token, cancel);
            CancellationToken token = opening.Token;
            token.ThrowIfCancellationRequested();
            TunnelSettings settings = request.Settings;
            (X509Certificate2 cert, string id) = request.Identity.EnsureCertificate();
            OriginalTunnelClient? tunnel = null;
            bool handedOff = false;
            try
            {
                if (!string.Equals(request.ControllerId, id, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidOperationException("控制证书已变更，请重新核对配对");
                OriginalTunnelOptions options = new(settings.Gateway, settings.GatewayPin, cert,
                    settings.Directory, settings.DirectoryPin, settings.HostId, settings.Stun, settings.Reverse)
                {
                    WindowsPublic = request.WindowsPublic, CanSwitchTurn = request.AllowTurn,
                    RetryDirect = settings.Reverse, AllowTurn = plan.PermitTurn,
                    EnableForward = enableForward, RequireTurn = plan.RequireTurn, Progress = message => Status?.Invoke(message)
                };
                tunnel = await OriginalTunnelClient.ConnectAsync(new LegacyOptions(options, DesktopVideo != null), error =>
                {
                    if (!stop.IsCancellationRequested && !ready.Task.IsCompleted) ready.TrySetException(error);
                }, token).ConfigureAwait(false);
                DesktopChannelStream stream = new(tunnel.DesktopChannel, token);
                try
                {
                    await stream.WaitAsync(token).ConfigureAwait(false);
                    lock (transportGate)
                    {
                        token.ThrowIfCancellationRequested();
                        if (closing || disposing != 0 || transport != null || pump != null) throw new OperationCanceledException();
                        socket.Dispose();
                        socket = WebSocket.CreateFromStream(stream, false, null, Timeout.InfiniteTimeSpan);
                        transport = new DesktopConnection(tunnel, cert, plan);
                        handedOff = true;
                        pump = ReceiveAsync();
                    }
                }
                catch { stream.Dispose(); throw; }

                await SendAsync(new { type = "session.authenticate", protocol = 2, kind = "desktop", desktopAudio = "opus" }).ConfigureAwait(false);
                await Task.WhenAny(ready.Task,waiting.Task).WaitAsync(TimeSpan.FromSeconds(12),token).ConfigureAwait(false);
                await ready.Task.WaitAsync(TimeSpan.FromSeconds(35), token).ConfigureAwait(false);
                Status?.Invoke("独立桌面 · " + tunnel.PathLabel);
                StartHeartbeat();
            }
            catch
            {
                if (handedOff) await DisposeAsync().ConfigureAwait(false);
                throw;
            }
            finally
            {
                if (!handedOff)
                {
                    if (tunnel != null) await tunnel.DisposeAsync().ConfigureAwait(false);
                    cert.Dispose();
                }
            }
        }
    }
}
