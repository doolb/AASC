using System.Buffers.Binary;
using System.IO;
using static System.Buffers.Binary.BinaryPrimitives;

namespace VirtualDesktopClient.Native;

internal static class PhoneModes
{
    internal static bool Relative(string? mode)=>mode is "uhid" or "uhid-keyboard" or "uhid-dex";
    internal static bool Point(string? mode)=>mode is "dex" or "dex-keys";
    internal static bool SamsungKeys(string? mode)=>mode is "uhid-dex" or "dex-keys";
    internal static bool Keys(string? mode)=>mode is "sdk" or "uhid-keyboard" || SamsungKeys(mode);
    internal static string Pointer(string mode)=>Relative(mode)?"uhid":Point(mode)?"dex":mode;
    internal static bool Valid(string mode)=>mode is "view" or "sdk" || Relative(mode) || Point(mode);
}

internal readonly record struct MediaHeader(int Width,int Height,int Length,long Pts,bool Config,bool KeyFrame)
{
    internal bool Session=>Width>0;
}

// scrcpy-server 4.1。首部是大端。session 包的后八字节是宽高，此时没有负载。
internal static class ScrcpyWire
{
    internal const int VideoCodec=0x68323634,AudioCodec=0x6f707573;
    internal static MediaHeader Header(ReadOnlySpan<byte> header,bool audio)
    {
        if(header.Length!=12)throw new InvalidDataException("scrcpy 包头长度无效");
        ulong word=ReadUInt64BigEndian(header);
        int tail=ReadInt32BigEndian(header[8..]);
        if((word>>63)!=0)
        {
            int width=ReadInt32BigEndian(header[4..]);
            if(audio || (word>>32)>0x80000001 || width is <1 or >8192 || tail is <1 or >8192 ||
                (long)width*tail>16777216)throw new InvalidDataException("scrcpy 画面尺寸无效");
            return new(width,tail,0,0,false,false);
        }
        if(tail<1 || tail>(audio?65536:8*1024*1024))throw new InvalidDataException("scrcpy 数据包过大或为空");
        return new(0,0,tail,(long)(word & ((1UL<<61)-1)),(word & 1UL<<62)!=0,(word & 1UL<<61)!=0);
    }

    internal static async Task<int> ReadCodec(Stream source,Stream? destination,CancellationToken token)
    {
        byte[] id=new byte[4];
        await source.ReadExactlyAsync(id,token).ConfigureAwait(false);
        if(destination!=null)await destination.WriteAsync(id,token).ConfigureAwait(false);
        return ReadInt32BigEndian(id);
    }
    internal static async Task Forward(Stream source,Stream destination,bool audio,
        Func<MediaHeader,Task>? resize,CancellationToken token)
    {
        int codec=await ReadCodec(source,destination,token);
        if(codec!=(audio?AudioCodec:VideoCodec))throw new InvalidDataException("scrcpy 编码不匹配");
        byte[] header=new byte[12],scratch=new byte[16384];
        bool initialized=audio;
        while(true)
        {
            await source.ReadExactlyAsync(header,token).ConfigureAwait(false);
            var packet=Header(header,audio);
            if(packet.Session)
            {
                if(resize!=null)await resize(packet).ConfigureAwait(false);
                initialized=true;
            }
            if(!initialized)throw new InvalidDataException("缺少 scrcpy 视频尺寸");
            await destination.WriteAsync(header,token).ConfigureAwait(false);
            int remaining=packet.Length;
            while(remaining>0)
            {
                int n=await source.ReadAsync(scratch.AsMemory(0,Math.Min(remaining,scratch.Length)),token).ConfigureAwait(false);
                if(n==0)throw new EndOfStreamException();
                await destination.WriteAsync(scratch.AsMemory(0,n),token).ConfigureAwait(false);
                remaining-=n;
            }
        }
    }

    internal static byte[] Touch(byte action,int x,int y,int width,int height)
    {
        byte[] b=new byte[32];b[0]=2;b[1]=action;
        WriteUInt64BigEndian(b.AsSpan(2),ulong.MaxValue-1); // scrcpy 的通用手指指针
        PutPosition(b.AsSpan(10),x,y,width,height);
        WriteUInt16BigEndian(b.AsSpan(22),action==1?(ushort)0:ushort.MaxValue);
        return b;
    }
    internal static byte[] Scroll(int ticks,int x,int y,int width,int height)
    {
        byte[] b=new byte[21];b[0]=3;
        PutPosition(b.AsSpan(1),x,y,width,height);
        WriteInt16BigEndian(b.AsSpan(15),(short)(2048*Math.Clamp(ticks,-8,8)));
        return b;
    }
    private static void PutPosition(Span<byte> b,int x,int y,int width,int height)
    {
        WriteInt32BigEndian(b,x);WriteInt32BigEndian(b[4..],y);
        WriteUInt16BigEndian(b[8..],checked((ushort)width));WriteUInt16BigEndian(b[10..],checked((ushort)height));
    }
    internal static (int X,int Y) Position(ReadOnlySpan<byte> b,int width,int height)
    {
        int x=ReadInt32BigEndian(b),y=ReadInt32BigEndian(b[4..]);
        if((uint)x>=width || (uint)y>=height || ReadUInt16BigEndian(b[8..])!=width || ReadUInt16BigEndian(b[10..])!=height)
            throw new InvalidDataException("触点超出当前画面");
        return (x,y);
    }
    internal static byte[] Key(int code,bool down)
    {
        byte[] data=new byte[14];data[1]=down?(byte)0:(byte)1;
        WriteInt32BigEndian(data.AsSpan(2),code);
        return data;
    }
    internal static bool ValidKey(int key)=>key is 3 or 4 or >=7 and <=16 or >=19 and <=23 or >=29 and <=56
        or >=57 and <=62 or 66 or 67 or >=68 and <=76 or 92 or 93 or 111 or 112 or 113 or 114 or 122 or 123 or 187;
    internal static byte[] Mouse(int buttons,int dx,int dy,int wheel)=>
        [(byte)buttons,unchecked((byte)checked((sbyte)dx)),unchecked((byte)checked((sbyte)dy)),
            unchecked((byte)checked((sbyte)wheel)),0];
    internal static byte[] Dex(bool tap,int x,int y,int width,int height)
    {
        byte[] bytes=new byte[13];bytes[0]=tap?(byte)1:(byte)0;
        PutPosition(bytes.AsSpan(1),x,y,width,height);
        return bytes;
    }
}

internal enum PhoneAction :byte { Frame,Release,Calibrate,Event,Pause,Resume }
internal sealed record PhoneInput(Guid StreamId,int Generation,PhoneAction Action,byte[] Payload)
{
    // 同一个输入通道同时承载首帧、失焦、校准和实际事件，避免跨通道次序竞态。
    internal byte[] Encode()
    {
        if(Payload.Length>32)throw new InvalidDataException();
        byte[] bytes=new byte[22+Payload.Length];
        StreamId.TryWriteBytes(bytes);WriteInt32BigEndian(bytes.AsSpan(16),Generation);
        bytes[20]=(byte)Action;bytes[21]=(byte)Payload.Length;Payload.CopyTo(bytes,22);
        return bytes;
    }
    internal static async Task<PhoneInput> Read(Stream input,CancellationToken token)
    {
        byte[] header=new byte[22];
        await input.ReadExactlyAsync(header,token).ConfigureAwait(false);
        int n=header[21];
        if(n>32 || !Enum.IsDefined((PhoneAction)header[20]) || ((PhoneAction)header[20]!=PhoneAction.Event && n!=0))
            throw new InvalidDataException();
        byte[] data=new byte[n];
        if(n!=0)await input.ReadExactlyAsync(data,token).ConfigureAwait(false);
        return new(new Guid(header.AsSpan(0,16)),ReadInt32BigEndian(header.AsSpan(16)),(PhoneAction)header[20],data);
    }
}
