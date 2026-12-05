using System.Buffers.Binary;
using System.IO;
using System.Text;

namespace VirtualDesktopClient.Media;

internal sealed record EncodedVideoSample(byte[] Data, long Time, long Duration, bool KeyFrame, int Width, int Height, long ReceivedTimestamp = 0);

/// <summary>增量拆分现有插件 fMP4；网络块、MP4 box、NAL 和视频帧边界彼此独立。</summary>
internal sealed class FragmentedMp4Reader
{
    private const int MaximumBox = 32 * 1024 * 1024;
    private byte[] buffer = new byte[65536];
    private int buffered;
    private long position, moofPosition, decodeTime;
    private uint track, timescale, defaultDuration, defaultSize, defaultFlags;
    private int nalLength = 4;
    private byte[] parameters = [];
    private readonly List<Sample> samples = [];
    private sealed record Sample(long Offset, int Size, uint Duration, uint Flags, long Time);
    public int Width { get; private set; }
    public int Height { get; private set; }
    public long SampleCount { get; private set; }
    public event Action<EncodedVideoSample>? SampleReady;

    public void Feed(ReadOnlySpan<byte> bytes)
    {
        if (bytes.Length > MaximumBox || buffered > MaximumBox - bytes.Length) throw new InvalidDataException("视频封装缓存超限");
        if (buffer.Length < buffered + bytes.Length) Array.Resize(ref buffer, Math.Min(MaximumBox, Math.Max(buffer.Length * 2, buffered + bytes.Length)));
        bytes.CopyTo(buffer.AsSpan(buffered)); buffered += bytes.Length;
        int used = 0;
        while (buffered - used >= 8)
        {
            var remaining = buffer.AsSpan(used, buffered - used);
            long length = U32(remaining, 0); int header = 8;
            if (length == 1) { if (remaining.Length < 16) break; length = checked((long)U64(remaining, 8)); header = 16; }
            if (length < header || length > MaximumBox) throw new InvalidDataException("MP4 box 长度无效");
            if (remaining.Length < length) break;
            var box = remaining[..(int)length];
            switch (Type(box))
            {
                case "moov": ParseMovie(box); break;
                case "moof": moofPosition = position + used; ParseFragment(box); break;
                case "mdat": Publish(box[header..], position + used + header); break;
            }
            used += (int)length;
        }
        if (used == 0) return;
        buffer.AsSpan(used, buffered - used).CopyTo(buffer); buffered -= used; position += used;
    }

    public void Complete()
    {
        if (buffered != 0 || samples.Count != 0) throw new EndOfStreamException("视频封装尚未完整接收");
    }

    private void ParseMovie(ReadOnlySpan<byte> movie)
    {
        foreach (var entry in Children(movie, 8))
        {
            if (entry.Type != "trak") continue;
            var current = movie.Slice(entry.Start, entry.Size);
            var media = Child(current, "mdia"); var handler = Child(media, "hdlr");
            if (handler.Length < 20 || Encoding.ASCII.GetString(handler.Slice(16, 4)) != "vide") continue;
            var id = Child(current, "tkhd"); track = U32(id, id[8] == 1 ? 28 : 20);
            var clock = Child(media, "mdhd"); timescale = U32(clock, clock[8] == 1 ? 28 : 20);
            if (timescale == 0) throw new InvalidDataException("视频时间基无效");
            var descriptions = Child(Child(Child(media, "minf"), "stbl"), "stsd");
            var visual = Children(descriptions, 16).FirstOrDefault(value => value.Type == "avc1" || value.Type == "avc3");
            if (visual == null) throw new NotSupportedException("原生播放器当前支持 H.264");
            var avc = descriptions.Slice(visual.Start, visual.Size);
            Width = U16(avc, 32); Height = U16(avc, 34);
            if (Width <= 0 || Height <= 0 || Width > 8192 || Height > 8192) throw new InvalidDataException("视频尺寸无效");
            var config = Child(avc, "avcC", 86)[8..];
            if (config.Length < 7 || config[0] != 1) throw new InvalidDataException("H.264 参数配置无效");
            nalLength = (config[4] & 3) + 1;
            using var annex = new MemoryStream(); int offset = 6;
            void AddParameter(ReadOnlySpan<byte> value) { annex.Write(new byte[] { 0, 0, 0, 1 }); annex.Write(value); }
            int spsCount = config[5] & 31;
            for (int n = 0; n < spsCount; n++) { int size = U16(config, offset); offset += 2; AddParameter(Slice(config, offset, size)); offset += size; }
            if (offset >= config.Length) throw new InvalidDataException("缺少 H.264 PPS");
            int ppsCount = config[offset++];
            for (int n = 0; n < ppsCount; n++) { int size = U16(config, offset); offset += 2; AddParameter(Slice(config, offset, size)); offset += size; }
            if (spsCount == 0 || ppsCount == 0) throw new InvalidDataException("缺少 H.264 参数集");
            parameters = annex.ToArray();
        }
        foreach (var container in Children(movie, 8).Where(value => value.Type == "mvex"))
        {
            var extension = movie.Slice(container.Start, container.Size);
            foreach (var entry in Children(extension, 8).Where(value => value.Type == "trex"))
            {
                var defaults = extension.Slice(entry.Start, entry.Size);
                if (U32(defaults, 12) != track) continue;
                defaultDuration = U32(defaults, 20); defaultSize = U32(defaults, 24); defaultFlags = U32(defaults, 28);
            }
        }
        if (track == 0 || parameters.Length == 0) throw new InvalidDataException("缺少 H.264 视频轨道");
    }

    private void ParseFragment(ReadOnlySpan<byte> fragment)
    {
        if (track == 0 || samples.Count != 0) throw new InvalidDataException("视频片段顺序无效");
        foreach (var entry in Children(fragment, 8).Where(value => value.Type == "traf"))
        {
            var traf = fragment.Slice(entry.Start, entry.Size); var header = Child(traf, "tfhd");
            if (U32(header, 12) != track) continue;
            uint flags = U32(header, 8) & 0xffffff; int cursor = 16; long dataBase = moofPosition;
            if ((flags & 1) != 0) { dataBase = checked((long)U64(header, cursor)); cursor += 8; }
            if ((flags & 2) != 0) cursor += 4;
            uint duration = defaultDuration, size = defaultSize, sampleFlags = defaultFlags;
            if ((flags & 8) != 0) { duration = U32(header, cursor); cursor += 4; }
            if ((flags & 16) != 0) { size = U32(header, cursor); cursor += 4; }
            if ((flags & 32) != 0) sampleFlags = U32(header, cursor);
            var time = Child(traf, "tfdt", required: false);
            if (!time.IsEmpty) decodeTime = time[8] == 1 ? checked((long)U64(time, 12)) : U32(time, 12);
            long dataOffset = -1;
            foreach (var runEntry in Children(traf, 8).Where(value => value.Type == "trun"))
            {
                var run = traf.Slice(runEntry.Start, runEntry.Size); uint runFlags = U32(run, 8) & 0xffffff;
                uint count = U32(run, 12); if (count > 4096) throw new InvalidDataException("片段采样数量超限");
                cursor = 16;
                if ((runFlags & 1) != 0) { dataOffset = checked(dataBase + unchecked((int)U32(run, cursor))); cursor += 4; }
                if (dataOffset < 0) throw new InvalidDataException("缺少视频采样偏移");
                uint firstFlags = sampleFlags;
                if ((runFlags & 4) != 0) { firstFlags = U32(run, cursor); cursor += 4; }
                for (int n = 0; n < count; n++)
                {
                    uint sampleDuration = duration, sampleSize = size, valueFlags = n == 0 ? firstFlags : sampleFlags;
                    if ((runFlags & 0x100) != 0) { sampleDuration = U32(run, cursor); cursor += 4; }
                    if ((runFlags & 0x200) != 0) { sampleSize = U32(run, cursor); cursor += 4; }
                    if ((runFlags & 0x400) != 0) { valueFlags = U32(run, cursor); cursor += 4; }
                    long composition = 0;
                    if ((runFlags & 0x800) != 0) { uint raw = U32(run, cursor); composition = run[8] == 1 ? unchecked((int)raw) : raw; cursor += 4; }
                    if (sampleSize == 0 || sampleSize > MaximumBox || sampleDuration == 0) throw new InvalidDataException("视频采样参数无效");
                    samples.Add(new Sample(dataOffset, checked((int)sampleSize), sampleDuration, valueFlags, checked(decodeTime + composition)));
                    decodeTime = checked(decodeTime + sampleDuration); dataOffset = checked(dataOffset + sampleSize);
                }
            }
        }
    }

    private void Publish(ReadOnlySpan<byte> data, long start)
    {
        foreach (var sample in samples)
        {
            long offset = sample.Offset - start;
            if (offset < 0 || offset > data.Length - sample.Size) throw new InvalidDataException("视频采样越过 mdat");
            var avcc = data.Slice((int)offset, sample.Size);
            using var annex = new MemoryStream(); bool key = (sample.Flags & 0x10000) == 0;
            if (key || SampleCount == 0) annex.Write(parameters);
            int cursor = 0;
            while (cursor < avcc.Length)
            {
                var prefix = Slice(avcc, cursor, nalLength); uint length = 0;
                foreach (byte value in prefix) length = checked((length << 8) | value);
                cursor += nalLength;
                if (length == 0 || length > MaximumBox) throw new InvalidDataException("H.264 NAL 长度无效");
                var nal = Slice(avcc, cursor, checked((int)length));
                if ((nal[0] & 31) == 5) key = true;
                annex.Write(new byte[] { 0, 0, 0, 1 }); annex.Write(nal); cursor += nal.Length;
            }
            SampleReady?.Invoke(new EncodedVideoSample(annex.ToArray(), Ticks(sample.Time), Ticks(sample.Duration), key, Width, Height));
            SampleCount++;
        }
        samples.Clear();
    }

    private long Ticks(long value) => checked((long)((decimal)value * 10_000_000 / timescale));
    private static ReadOnlySpan<byte> Slice(ReadOnlySpan<byte> bytes, int offset, int count)
    {
        if (offset < 0 || count < 0 || offset > bytes.Length - count) throw new InvalidDataException("视频封装数据不完整");
        return bytes.Slice(offset, count);
    }
    private static uint U32(ReadOnlySpan<byte> bytes, int offset) => BinaryPrimitives.ReadUInt32BigEndian(Slice(bytes, offset, 4));
    private static ulong U64(ReadOnlySpan<byte> bytes, int offset) => BinaryPrimitives.ReadUInt64BigEndian(Slice(bytes, offset, 8));
    private static ushort U16(ReadOnlySpan<byte> bytes, int offset) => BinaryPrimitives.ReadUInt16BigEndian(Slice(bytes, offset, 2));
    private static string Type(ReadOnlySpan<byte> bytes) => Encoding.ASCII.GetString(Slice(bytes, 4, 4));
    private sealed record Box(string Type, int Start, int Size);
    private static List<Box> Children(ReadOnlySpan<byte> bytes, int offset)
    {
        List<Box> result = [];
        while (offset < bytes.Length)
        {
            uint size = U32(bytes, offset);
            if (size < 8 || size > bytes.Length - offset) throw new InvalidDataException("MP4 子 box 长度无效");
            result.Add(new Box(Type(bytes[offset..]), offset, checked((int)size))); offset += (int)size;
        }
        return result;
    }
    private static ReadOnlySpan<byte> Child(ReadOnlySpan<byte> bytes, string type, int offset = 8, bool required = true)
    {
        var entry = Children(bytes, offset).FirstOrDefault(value => value.Type == type);
        if (entry == null) { if (required) throw new InvalidDataException("缺少 MP4 "+type); return []; }
        return bytes.Slice(entry.Start, entry.Size);
    }
}
