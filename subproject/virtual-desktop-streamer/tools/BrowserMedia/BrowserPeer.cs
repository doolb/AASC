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
    private RTCPeerConnection? peer;
    private Task? negotiation;
    private bool needKey = true;
    private long videoFrames, audioFrames, previousStats;
    private int disposed;
    private string profile = "";
    private static readonly JsonSerializerOptions Json = new() {IncludeFields = true};
    public bool Failed { get; private set; }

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
            if(stunServer.Length>0)rtcConfig.iceServers=new List<RTCIceServer>{new RTCIceServer{urls=stunServer}};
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
                if (state == RTCPeerConnectionState.failed) Fail(new IOException("ICE/DTLS 连接失败"));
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
            reply("rtc.stats", new {videoFrames, audioFrames, width = frame.Width, height = frame.Height, profile,bandwidth=bandwidth.Name,videoBitrate=bandwidth.Name=="low300"?controller.Bitrate:bandwidth.VideoBitrate,audioBitrate=bandwidth.AudioBitrate,frameRate=bandwidth.FrameRate}, null);
        }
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
