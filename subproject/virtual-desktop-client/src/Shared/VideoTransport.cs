namespace VirtualDesktopClient.Shared;

// 本地偏好不写入宿主共享编码配置；显式选择不可用时必须给出原因。
internal static class VideoTransport
{
    public static readonly string[] Choices=["自动","WebRTC","WebSocket＋fMP4","办公模式（增量画面）"];
    public static string Normalize(string? value)=>value is "webrtc" or "fmp4" or "office"?value:"auto";
    public static string Resolve(string requested,bool rtc,bool fmp4,bool office=false)=>requested switch {
        "office" when office=>"office",
        "office"=>throw new NotSupportedException("此连接未提供办公模式，请更新宿主插件并确认桌面访问权限"),
        "auto" when rtc=>"webrtc",
        "auto" when fmp4=>"fmp4",
        // X11 辅助插件可以只提供增量画面，原协议视频仍由直连入口负责。
        "auto" when office=>"office",
        "webrtc" when rtc=>"webrtc",
        "fmp4" when fmp4=>"fmp4",
        _=>throw new NotSupportedException("当前宿主或客户端不支持所选视频传输方式")
    };
    public static string Label(string value)=>value switch{"office"=>"办公模式","webrtc"=>"WebRTC","fmp4"=>"WebSocket＋fMP4","direct"=>"原协议",_=>"尚未开始"};
    public static readonly string[] Tiers=["极致省流","均衡办公","无损高清"];
    public static string Tier(int index)=>index switch{1=>"balanced",2=>"lossless",_=>"economy"};
    public static int TierIndex(string? value)=>value switch{"balanced"=>1,"lossless"=>2,_=>0};
    public static string NormalizeTier(string? value)=>Tier(TierIndex(value));
    public static string TierLabel(string? value)=>Tiers[TierIndex(value)];
}
