using System;
using System.IO.MemoryMappedFiles;
using System.Threading;

namespace Aasc.Streamer.FrameSignals
{
    /// <summary>固定布局仅包含版本、随机捕获代次与64位序号；调用方必须持有对应纹理互斥。</summary>
    internal static class FrameSignalWire
    {
        internal const int Magic = 0x31465341;
        internal const int Size = 32;
        internal static string Name(IntPtr handle) => @"Local\AASC.VD.FrameSignal.V1." + handle.ToInt64().ToString("X16");
        internal static SourceFrame Read(MemoryMappedViewAccessor view)
        {
            if (view.ReadInt32(0) != Magic) return default(SourceFrame);
            Thread.MemoryBarrier();
            return new SourceFrame(view.ReadInt64(8), view.ReadInt64(16), view.ReadInt64(24));
        }
    }

    internal readonly struct SourceFrame : IEquatable<SourceFrame>
    {
        internal readonly long GenerationLow, GenerationHigh, Sequence;
        internal bool Valid => (GenerationLow != 0 || GenerationHigh != 0) && Sequence > 0;
        internal SourceFrame(long low, long high, long sequence) { GenerationLow = low; GenerationHigh = high; Sequence = sequence; }
        public bool Equals(SourceFrame other) => GenerationLow == other.GenerationLow && GenerationHigh == other.GenerationHigh && Sequence == other.Sequence;
        public override bool Equals(object? other) => other is SourceFrame frame && Equals(frame);
        public override int GetHashCode() => GenerationLow.GetHashCode() ^ GenerationHigh.GetHashCode() ^ Sequence.GetHashCode();
    }
}
