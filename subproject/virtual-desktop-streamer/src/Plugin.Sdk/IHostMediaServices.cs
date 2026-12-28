using System;

namespace Aasc.Streamer.Plugin.Sdk
{
    /// <summary>宿主主域提供的版本化能力。插件不直接持有厂商对象或原生指针。</summary>
    public interface IHostMediaServices
    {
        HostMediaCapabilities GetCapabilities();
        bool Authenticate(string authorization);
        IHostMediaSession OpenSession();
    }

    public interface IHostMediaSession
    {
        HostAudioFormat StartAudio();
        byte[]? ReadAudio(int timeoutMilliseconds);
        void StopAudio();
        void SendInput(HostInputCommand command);
        void ReleaseInput();
        void Close();
    }

    /// <summary>可选反馈接口，旧插件无需实现或引用；只有控制租约拥有者能消费反馈。</summary>
    public interface IHostInputFeedbackSession
    {
        HostGamepadFeedback? ReadInputFeedback();
    }

    /// <summary>可选原协议用户名认证接口，供媒体控制端口复用 Streamer 已配置的账号集合。</summary>
    public interface IHostAccountAuthentication
    {
        bool AuthenticateAccount(string account);
    }

    /// <summary>可选剪贴板会话接口，旧插件与测试替身无需强制实现。</summary>
    public interface IHostClipboardSession
    {
        HostClipboardSnapshot? GetClipboardText();
        void SetClipboardText(string text);
        HostClipboardSnapshot? ReadClipboardChange(long lastSequence);
    }

    /// <summary>可选图片剪贴板扩展接口，支持 PNG 原始字节的读写与文本/图片统一变更监听。</summary>
    public interface IHostClipboardImageSession
    {
        HostClipboardSnapshot? GetClipboardImage();
        void SetClipboardImage(byte[] pngBytes);
        HostClipboardSnapshot? ReadClipboardAnyChange(long lastSequence);
    }

    public enum HostClipboardKind
    {
        None = 0,
        Text = 1,
        Image = 2
    }

    /// <summary>可选绝对指针模式接口，支持在普通鼠标与 Windows 触屏输入之间实时切换。</summary>
    public interface IHostPointerModeSettings
    {
        bool GetTouchInputEnabled();
        bool SetTouchInputEnabled(bool enabled);
    }

    [Serializable]
    public sealed class HostClipboardSnapshot
    {
        public long Sequence { get; set; }
        public HostClipboardKind Kind { get; set; } = HostClipboardKind.Text;
        public string Text { get; set; } = "";
        public byte[]? ImagePng { get; set; }
    }

    /// <summary>主域启动原厂本地会话；密钥只在受管插件与本机工作进程之间使用，不发给网络客户端。</summary>
    public interface IHostNativePeerSession
    {
        HostNativePeer StartNativePeer(bool requireH264 = false);
        void StopNativePeer();
    }
    [Serializable]
    public sealed class HostNativePeer
    {
        public byte[] Key { get; set; } = Array.Empty<byte>();
        public byte[] IV { get; set; } = Array.Empty<byte>();
        public bool Encrypted { get; set; }
        public int[] Ports { get; set; } = Array.Empty<int>();
    }
    [Serializable]
    public sealed class HostGamepadFeedback
    {
        public float LeftMotor { get; set; }
        public float RightMotor { get; set; }
        public long TimestampUtcTicks { get; set; }
    }

    [Serializable]
    public sealed class HostMediaCapabilities
    {
        public int Version { get; set; } = 1;
        public bool Audio { get; set; }
        public bool Input { get; set; }
        public bool Gamepad { get; set; }
        public bool Rumble { get; set; }
        public bool NativePeer { get; set; }
        public bool Clipboard { get; set; }
        public bool ClipboardImage { get; set; }
        public bool TextInput { get; set; }
        public string ListenAddress { get; set; } = "127.0.0.1";
        public bool UseReservedLoopbackPrefix { get; set; }
        public int ManagementPort { get; set; } = 38890;
        public string? UnavailableReason { get; set; }
    }

    [Serializable]
    public sealed class HostAudioFormat
    {
        public int SampleRate { get; set; } = 48000;
        public int Channels { get; set; } = 2;
        public int BitsPerSample { get; set; } = 16;
        public string Encoding { get; set; } = "pcm-s16le";
    }

    public enum HostInputKind { KeyDown, KeyUp, MouseMove, MouseDown, MouseUp, Scroll, Gamepad, ReleaseAll, MouseRelative, TextInput }

    [Serializable]
    public sealed class HostInputCommand
    {
        public HostInputKind Kind { get; set; }
        public int Code { get; set; }
        public float X { get; set; }
        public float Y { get; set; }
        public bool VirtualDesktop { get; set; }
        public int Buttons { get; set; }
        public int LeftTrigger { get; set; }
        public int RightTrigger { get; set; }
        public int LeftX { get; set; }
        public int LeftY { get; set; }
        public int RightX { get; set; }
        public int RightY { get; set; }
        public string? Text { get; set; }
    }
}
