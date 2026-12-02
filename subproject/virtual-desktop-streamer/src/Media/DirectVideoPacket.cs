using System;
using System.IO;

namespace Aasc.Streamer.Media
{
    /// <summary>插件到所属WebRTC组件的本机管道契约，时间单位固定100ns；不含像素或原生句柄。</summary>
    internal sealed class DirectVideoPacket
    {
        public byte[] Data=Array.Empty<byte>();
        public long Time,Duration;
        public int Width,Height,Generation;
        public bool KeyFrame;
        public byte[] Pack()
        {
            Validate();
            using(MemoryStream stream=new MemoryStream()) using(BinaryWriter writer=new BinaryWriter(stream))
            {
                writer.Write(0x31564341);writer.Write(Width);writer.Write(Height);writer.Write(Generation);
                writer.Write(Time);writer.Write(Duration);writer.Write(KeyFrame?1:0);writer.Write(Data.Length);writer.Write(Data);return stream.ToArray();
            }
        }
        public static DirectVideoPacket Parse(byte[] bytes)
        {
            if(bytes.Length<40 || bytes.Length>32*1024*1024) throw new InvalidDataException("直接视频包长度无效");
            using(BinaryReader reader=new BinaryReader(new MemoryStream(bytes)))
            {
                if(reader.ReadInt32()!=0x31564341) throw new InvalidDataException("直接视频包版本无效");
                DirectVideoPacket packet=new DirectVideoPacket {Width=reader.ReadInt32(),Height=reader.ReadInt32(),Generation=reader.ReadInt32(),Time=reader.ReadInt64(),Duration=reader.ReadInt64()};
                int flags=reader.ReadInt32(),length=reader.ReadInt32();
                if((flags&~1)!=0 || length!=bytes.Length-40) throw new InvalidDataException("直接视频包字段无效");
                packet.KeyFrame=flags==1;packet.Data=reader.ReadBytes(length);packet.Validate();return packet;
            }
        }
        private void Validate()
        {
            if(Width<2 || Height<2 || Width>4096 || Height>4096 || (long)Width*Height>4194304 || (Width&1)!=0 || (Height&1)!=0 ||
                Time<0 || Duration<1 || Duration>100000000 || Generation<1 || Data.Length<5 || Data.Length>32*1024*1024-40)
                throw new InvalidDataException("直接视频帧无效");
        }
    }
}
