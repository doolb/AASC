using System;

namespace VirtualDesktopClient.Shared
{
    /// <summary>只供插件网页会话选择的编码预算；原生客户端不传档位时保持原行为。</summary>
    public sealed class BrowserBandwidth
    {
        public const string Low = "low300";
        public const string Standard = "standard";
        public string Name { get; }
        public int VideoBitrate { get; }
        public int AudioBitrate { get; }
        public int FrameRate { get; }
        public int TotalBytesPerSecond { get; }
        private BrowserBandwidth(string name, int video, int audio, int rate, int total)
        { Name=name;VideoBitrate=video;AudioBitrate=audio;FrameRate=rate;TotalBytesPerSecond=total; }
        public static BrowserBandwidth Parse(string name)
        {
            switch(name) {
                case Low: return new BrowserBandwidth(Low,1500000,48000,30,300000);
                case Standard: return new BrowserBandwidth(Standard,100000000,128000,60,0);
                default: throw new ArgumentException("不支持的网页带宽档位");
            }
        }
    }
}
