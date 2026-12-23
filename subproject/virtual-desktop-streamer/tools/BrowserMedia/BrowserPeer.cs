using System.Net;
using System.Text.Json;
using System.Text.RegularExpressions;
using SIPSorcery.Net;
using SIPSorceryMedia.Abstractions;
using VirtualDesktopClient.Media;

namespace Aasc.Streamer.BrowserMedia;

/// <summary>复用宿主 H264 与 PCM，仅负责 WebRTC 传输和 Opus；每实例绑定一个已认证控制会话。</summary>
internal sealed class BrowserPeer : IDisposable
{
    private readonly IPAddress bind;
    private readonly string stunServer;
    private readonly int mediaUdpPort;
    private readonly Action<string, object?, string?> reply;
    private readonly CancellationTokenSource stop;
    private readonly FragmentedMp4Reader reader = new();
    private readonly OpusAudio opus;
    private readonly VirtualDesktopClient.Shared.BrowserBandwidth bandwidth;
    private readonly BandwidthController controller=new();
    private readonly VideoClock videoClock=new();
    private readonly TaskCompletionSource<EncodedVideoSample> firstKey = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly TaskCompletionSource connected = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private VirtualDesktopClient.Shared.MediaRelayInfo? relay;
    private string relayTransport="";
    private RTCPeerConnection? peer;
    private RTCDataChannel? controlChannel;
    private volatile bool controlOpen;
    private long lastPliTick = -1000;
    private int controlClosedNotified;
    private Task? negotiation;
    private bool needKey = true;
    private long videoFrames, audioFrames, previousStats;
    private int disposed;
    private string profile = "";
    private static readonly JsonSerializerOptions Json = new() {IncludeFields = true};
    public bool Failed { get; private set; }
    public bool ControlChannelOpen => controlOpen;

    public BrowserPeer(IPAddress bind, Action<string, object?, string?> reply, CancellationTokenSource stop,VirtualDesktopClient.Shared.BrowserBandwidth? bandwidth=null,string stunServer="",int mediaUdpPort=0)
    {
        this.bind = bind; this.reply = reply; this.stop = stop;this.stunServer=stunServer;this.mediaUdpPort=mediaUdpPort;
        this.bandwidth=bandwidth??VirtualDesktopClient.Shared.BrowserBandwidth.Parse("standard");opus=new OpusAudio(this.bandwidth.AudioBitrate);
        reader.SampleReady += Frame;
    }
    public void Video(byte[] bytes) => reader.Feed(bytes);
    public void DirectVideo(byte[] bytes)
    {
        Aasc.Streamer.Media.DirectVideoPacket packet=Aasc.Streamer.Media.DirectVideoPacket.Parse(bytes);
        Frame(new EncodedVideoSample(packet.Data,packet.Time,packet.Duration,packet.KeyFrame,packet.Width,packet.Height));
    }
    public void Audio(byte[] bytes)
    {
        var current = peer;
        if (current?.connectionState != RTCPeerConnectionState.connected) { opus.Reset(); return; }
        opus.Feed(bytes, data => { current.SendAudio(960, data); audioFrames++; });
    }
    public void Signal(byte[] bytes)
    {
        using var json = JsonDocument.Parse(bytes); var root = json.RootElement;
        string data = root.GetProperty("data").GetString() ?? throw new InvalidDataException("缺少信令");
        if (data.Length > 65536) throw new InvalidDataException("信令过大");
        switch (root.GetProperty("type").GetString())
        {
            case "rtc.relay.config":
                // 仅由插件在本地管道注入一次。客户端提供的信令类型不能到达这个入口。
                if(negotiation!=null||relay!=null)throw new InvalidOperationException("重复的中转配置");
                var info=JsonSerializer.Deserialize<VirtualDesktopClient.Shared.MediaRelayInfo>(data)??throw new InvalidDataException("中转参数无效");
                relayTransport=info.Valid("udp")?"udp":info.Valid("tcp")?"tcp":throw new InvalidDataException("中转参数无效");
                relay=info;break;
            case "rtc.offer":
                if (negotiation != null) throw new InvalidOperationException("重复协商");
                if (!RTCSessionDescriptionInit.TryParse(data, out var offer) || offer.type != RTCSdpType.offer || string.IsNullOrEmpty(offer.sdp)) throw new InvalidDataException("SDP offer 无效");
                negotiation = Task.Run(() => Negotiate(offer)); break;
            case "rtc.ice":
                var candidate = JsonSerializer.Deserialize<RTCIceCandidateInit>(data, Json) ?? throw new InvalidDataException("ICE 候选无效");
                if (!string.IsNullOrEmpty(candidate.candidate)) (peer ?? throw new InvalidOperationException("尚未协商")).addIceCandidate(candidate);
                break;
            case "rtc.feedback":
                if(bandwidth.Name!="low300"||peer?.connectionState!=RTCPeerConnectionState.connected)break;
                using(var stats=JsonDocument.Parse(data)) {
                    var value=stats.RootElement;
                    var update=controller.Update(value.GetProperty("lost").GetInt64(),value.GetProperty("received").GetInt64(),value.GetProperty("decoded").GetInt64(),value.GetProperty("bytes").GetInt64(),value.GetProperty("jitter").GetDouble(),value.GetProperty("rtt").GetDouble(),Environment.TickCount64);
                    if(update.changed||update.keyFrame)reply("rtc.encoding",new{bitrate=controller.Bitrate,forceKeyFrame=update.keyFrame},null);
                }
                break;
            default: throw new InvalidDataException("未知信令");
        }
    }

    private async Task Negotiate(RTCSessionDescriptionInit offer)
    {
        try
        {
            var key = await firstKey.Task.WaitAsync(TimeSpan.FromSeconds(25), stop.Token);
            profile = H264Profile(key.Data);
            var formats = OfferedH264(offer.sdp, profile);
            var rtcConfig=new RTCConfiguration {X_BindAddress = bind, X_UseRtpFeedbackProfile = true};
            if(relay!=null){
                if(!relay.Valid(relayTransport))throw new InvalidDataException("中转凭据失效");
                rtcConfig.iceTransportPolicy=RTCIceTransportPolicy.relay;
                rtcConfig.iceServers=new List<RTCIceServer>{new RTCIceServer{urls=relay.urls,username=relay.username,credential=relay.credential}};
                relay=null;
            }
            else if(stunServer.Length>0)rtcConfig.iceServers=new List<RTCIceServer>{new RTCIceServer{urls=stunServer}};
            RTCPeerConnection current;
            try { current = new RTCPeerConnection(rtcConfig,mediaUdpPort); }
            catch(ApplicationException) when(mediaUdpPort!=0) {
                // SIPSorcery 固定端口绑定失败使用 ApplicationException；返回稳定错误码，避免用户误以为正在自动换端口。
                Failed=true;reply("rtc.error",null,"media_udp_start_failed_check_port");stop.Cancel();return;
            }
            peer = current;
            current.onicecandidate += candidate => reply("rtc.ice", candidate.toJSON(), null);
            current.onconnectionstatechange += state => {
                reply("rtc.state", state.ToString(), null);
                if (state == RTCPeerConnectionState.connected) connected.TrySetResult();
                if (state == RTCPeerConnectionState.failed) { NotifyControlClosed(controlChannel); Fail(new IOException("ICE/DTLS 连接失败")); }
                if (state == RTCPeerConnectionState.closed) NotifyControlClosed(controlChannel);
            };
            // 监听对端 RTCP PLI/FIR 关键帧请求，限频转发给宿主编码器以加速弱网恢复。
            current.OnReceiveReport += (_, kind, report) => {
                if (kind != SDPMediaTypesEnum.video || stop.IsCancellationRequested) return;
                var feedback = report?.Feedback;
                if (feedback == null) return;
                if (feedback.Header.PayloadFeedbackMessageType == PSFBFeedbackTypesEnum.PLI ||
                    feedback.Header.PayloadFeedbackMessageType == PSFBFeedbackTypesEnum.FIR)
                {
                    if (ShouldForwardPli(Environment.TickCount64))
                        reply("rtc.encoding", new { bitrate = bandwidth.Name == "low300" ? controller.Bitrate : 0, forceKeyFrame = true }, null);
                }
            };
            // 仅接受首个可靠有序的 control DataChannel，拒绝未知或重复通道并限制单报文体积。
            current.ondatachannel += channel => {
                if (stop.IsCancellationRequested || channel.label != "control" || Interlocked.CompareExchange(ref controlChannel, channel, null) != null)
                {
                    try { channel.close(); } catch (Exception) { }
                    return;
                }
                channel.onopen += () => {
                    if (stop.IsCancellationRequested || !ReferenceEquals(controlChannel, channel)) { try { channel.close(); } catch (Exception) { } return; }
                    controlOpen = true;
                    reply("rtc.control.open", null, null);
                };
                channel.onmessage += (_, protocol, data) => {
                    if (stop.IsCancellationRequested || !ReferenceEquals(controlChannel, channel)) return;
                    if ((protocol != DataChannelPayloadProtocols.WebRTC_String && protocol != DataChannelPayloadProtocols.WebRTC_String_Partial) ||
                        data == null || data.Length == 0 || data.Length > 4096) return;
                    reply("rtc.control", System.Text.Encoding.UTF8.GetString(data), null);
                };
                channel.onclose += () => NotifyControlClosed(channel);
            };
            var track=new MediaStreamTrack(formats, MediaStreamStatusEnum.SendOnly);
            if(bandwidth.Name=="low300")track.MaximumBandwidth=(uint)bandwidth.VideoBitrate;
            current.addTrack(track);
            current.addTrack(new MediaStreamTrack(new AudioFormat(AudioCodecsEnum.OPUS, 111, 48000, 2, "minptime=10;useinbandfec=1;stereo=1"), MediaStreamStatusEnum.SendOnly));
            var result = current.setRemoteDescription(offer);
            if (result != SetDescriptionResultEnum.OK) throw new InvalidDataException("SDP 编码不兼容");
            var answer = current.createAnswer();
            await current.setLocalDescription(answer);
            reply("rtc.answer", answer.toJSON(), null);
            await connected.Task.WaitAsync(TimeSpan.FromSeconds(25), stop.Token);
        }
        catch (OperationCanceledException) when (stop.IsCancellationRequested) { }
        catch (Exception error) { Fail(error); }
    }

    private void Frame(EncodedVideoSample frame)
    {
        if (frame.KeyFrame) firstKey.TrySetResult(frame);
        var current = peer;
        if (current?.connectionState != RTCPeerConnectionState.connected) { needKey = true; return; }
        // 丢弃建联前的采样后必须重新等 IDR，不能把失去参考帧的 P 帧送进浏览器。
        if (needKey && !frame.KeyFrame) return;
        needKey = false;
        // fMP4的采样时长可能只是标称值，使用相邻PTS差；直接视频沿用同一换算规则。
        uint duration=videoClock.NextSample(frame.Time,frame.Duration);
        current.SendVideo(duration, frame.Data); videoFrames++;
        long now = Environment.TickCount64;
        if (now - previousStats > 1000)
        {
            previousStats = now;
            var pair=current.GetRtpChannel().NominatedEntry;
            string route=pair==null?"unknown":pair.LocalCandidate.type==RTCIceCandidateType.relay||pair.RemoteCandidate.type==RTCIceCandidateType.relay?"relay":"direct";
            reply("rtc.stats", new {route,relayTransport,controlChannel=controlOpen,videoFrames, audioFrames, width = frame.Width, height = frame.Height, profile,bandwidth=bandwidth.Name,videoBitrate=bandwidth.Name=="low300"?controller.Bitrate:bandwidth.VideoBitrate,audioBitrate=bandwidth.AudioBitrate,frameRate=bandwidth.FrameRate}, null);
        }
    }

    internal bool ShouldForwardPli(long now)
    {
        while (true)
        {
            long previous = Interlocked.Read(ref lastPliTick);
            if (now - previous < 500) return false;
            if (Interlocked.CompareExchange(ref lastPliTick, now, previous) == previous) return true;
        }
    }

    private void NotifyControlClosed(RTCDataChannel? channel)
    {
        if (channel == null || !ReferenceEquals(controlChannel, channel)) return;
        controlOpen = false;
        if (Interlocked.Exchange(ref controlClosedNotified, 1) == 0)
            reply("rtc.control.closed", null, null);
    }

    internal static string H264Profile(ReadOnlySpan<byte> data)
    {
        for (int i = 0; i + 8 < data.Length; i++)
        {
            int start = data[i] == 0 && data[i + 1] == 0 && data[i + 2] == 1 ? i + 3 :
                data[i] == 0 && data[i + 1] == 0 && data[i + 2] == 0 && data[i + 3] == 1 ? i + 4 : -1;
            if (start >= 0 && (data[start] & 31) == 7) return Convert.ToHexString(data.Slice(start + 1, 3)).ToLowerInvariant();
        }
        throw new InvalidDataException("缺少宿主 SPS");
    }
    internal static List<VideoFormat> OfferedH264(string sdp, string profile)
    {
        var formats = new List<VideoFormat>();
        foreach (Match match in Regex.Matches(sdp, @"(?im)^a=rtpmap:(\d+) H264/90000\s*$"))
        {
            int id = int.Parse(match.Groups[1].Value);
            var fmtp = Regex.Match(sdp, @"(?im)^a=fmtp:" + id + @" ([^\r\n]+)").Groups[1].Value;
            if (!fmtp.Contains("packetization-mode=1", StringComparison.OrdinalIgnoreCase)) continue;
            var offered = Regex.Match(fmtp, @"(?i)profile-level-id=([0-9a-f]{6})").Groups[1].Value;
            if (offered.Length != 6 || !offered.StartsWith(profile[..2], StringComparison.OrdinalIgnoreCase)) continue;
            formats.Add(new VideoFormat(VideoCodecsEnum.H264, id, 90000, fmtp));
        }
        if (formats.Count == 0) throw new NotSupportedException("浏览器未提供兼容宿主 H264 profile 的接收能力");
        return formats;
    }
    private void Fail(Exception error)
    {
        if (stop.IsCancellationRequested) return;
        Failed = true; reply("rtc.error", null, error.GetType().Name); stop.Cancel();
    }
    public void Dispose()
    {
        if (Interlocked.Exchange(ref disposed, 1) != 0) return;
        stop.Cancel(); peer?.Close("plugin_session_closed");
        if (negotiation != null) try { negotiation.GetAwaiter().GetResult(); } catch (Exception) { }
        peer?.Dispose(); opus.Dispose();
    }
}
