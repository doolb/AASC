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

    [Serializable]
    public sealed class HostMediaCapabilities
    {
        public int Version { get; set; } = 1;
        public bool Audio { get; set; }
        public bool Input { get; set; }
        public bool Gamepad { get; set; }
        public bool Rumble { get; set; }
        public string ListenAddress { get; set; } = "127.0.0.1";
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

    public enum HostInputKind { KeyDown, KeyUp, MouseMove, MouseDown, MouseUp, Scroll, Gamepad, ReleaseAll }

    [Serializable]
    public sealed class HostInputCommand
    {
        public HostInputKind Kind { get; set; }
        public int Code { get; set; }
        public float X { get; set; }
        public float Y { get; set; }
        public int Buttons { get; set; }
        public int LeftTrigger { get; set; }
        public int RightTrigger { get; set; }
        public int LeftX { get; set; }
        public int LeftY { get; set; }
        public int RightX { get; set; }
        public int RightY { get; set; }
    }
}
