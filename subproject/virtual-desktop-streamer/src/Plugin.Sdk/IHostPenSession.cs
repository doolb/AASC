using System;

namespace Aasc.Streamer.Plugin.Sdk
{
    /// <summary>远程数位板（Wintab）单帧数据，跨 AppDomain（net471）可序列化。</summary>
    [Serializable]
    public sealed class HostPenFrame
    {
        public const ushort FlagInRange = 1 << 0;
        public const ushort FlagTipDown = 1 << 1;
        public const ushort FlagBarrel1 = 1 << 2;
        public const ushort FlagBarrel2 = 1 << 3;
        public const ushort FlagEraser = 1 << 4;
        public const ushort FlagCancel = 1 << 5;

        public uint Sequence { get; set; }
        public ushort X { get; set; }
        public ushort Y { get; set; }
        public ushort Pressure { get; set; }
        public short TiltX { get; set; }
        public short TiltY { get; set; }
        public ushort Twist { get; set; }
        public ushort Distance { get; set; }
        public ushort Flags { get; set; }
    }

    /// <summary>可选的远程数位板会话接口，旧插件与测试替身无需强制实现。释放仍走统一 ReleaseInput。</summary>
    public interface IHostPenSession
    {
        bool PenAvailable { get; }
        string? PenBackend { get; }
        void SendPen(HostPenFrame frame);
        void CancelPen();
    }
}
