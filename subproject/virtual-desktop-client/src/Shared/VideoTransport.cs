namespace VirtualDesktopClient.Shared;

// 本地偏好不写入宿主共享编码配置；显式选择不可用时必须给出原因。
internal static class VideoTransport
{
    public static readonly string[] Choices=["自动","WebRTC","WebSocket＋fMP4"];
    public static string Normalize(string? value)=>value is "webrtc" or "fmp4"?value:"auto";
    public static string Resolve(string requested,bool rtc,bool fmp4)=>requested switch {
        "auto" when rtc=>"webrtc",
        "auto" when fmp4=>"fmp4",
        "webrtc" when rtc=>"webrtc",
        "fmp4" when fmp4=>"fmp4",
        _=>throw new NotSupportedException("当前宿主或客户端不支持所选视频传输方式")
    };
    public static string Label(string value)=>value switch{"webrtc"=>"WebRTC","fmp4"=>"WebSocket＋fMP4","direct"=>"原协议",_=>"尚未开始"};
}
