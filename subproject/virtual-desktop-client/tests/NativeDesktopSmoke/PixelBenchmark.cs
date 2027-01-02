using System.Diagnostics;
using System.IO.Compression;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using VirtualDesktopClient.Native;

// 按 CPU 时间而非墙钟排序。在系统繁忙的机器上也能区分解码成本与等待调度。
internal static class PixelBenchmark
{
    private const int W=960,H=620,Frames=72;
    private static byte[] Payload(string kind)
    {
        using var source=new MemoryStream();
        if(kind=="Raw")
        {
            for(int i=0;i<W*H;i++)source.Write(BitConverter.GetBytes(i*129));
            return source.ToArray();
        }
        if(kind=="Tight")
        {
            for(int i=0;i<W/8*H;i++)source.WriteByte((byte)(i*37));
            return source.ToArray();
        }
        for(int top=0;top<H;top+=64)
        for(int left=0;left<W;left+=64)
        {
            int rows=Math.Min(64,H-top);
            if(kind=="ZRLE-RGB")
            {
                source.WriteByte(0);
                for(int j=0;j<rows;j++)
                for(int i=0;i<64;i++)
                {
                    source.WriteByte((byte)(i+j));source.WriteByte((byte)(j*3));source.WriteByte((byte)(i*4));
                }
                continue;
            }
            source.Write([130,250,250,250,68,35,18]);
            for(int j=0;j<rows;j++)
            {
                int prefix=12+(j%30);
                source.WriteByte(128);source.WriteByte((byte)(prefix-1));
                source.WriteByte(129);source.WriteByte(6);
                source.WriteByte(128);source.WriteByte((byte)(64-prefix-7-1));
            }
        }
        return source.ToArray();
    }
    private static byte[][] Pack(string kind)
    {
        var raw=Payload(kind);
        using var buffer=new MemoryStream();
        using var z=new ZLibStream(buffer,CompressionLevel.Fastest,true);
        var messages=new byte[Frames][];
        int encoding=kind=="Raw"?0:kind=="Tight"?7:16;
        byte[] rect=[0,0,0,0,..Wire.Short(W),..Wire.Short(H),..Wire.Word(encoding)];
        if(encoding==0)return Enumerable.Repeat<byte[]>([..rect,..raw],Frames).ToArray();
        for(int i=0;i<Frames;i++)
        {
            buffer.SetLength(0);
            z.Write(raw);
            z.Flush();
            byte[] bytes=buffer.ToArray();
            int n=bytes.Length;
            byte[] length=n switch{
                <128=>[(byte)n],
                <16384=>[(byte)(128|(n&127)),(byte)(n>>7)],
                _=>[(byte)(128|(n&127)),(byte)(128|((n>>7)&127)),(byte)(n>>14)]};
            byte[] prefix=encoding==16?Wire.Word(n):[64,1,1,0,1,2,3,4,5,..length];
            messages[i]=[..rect,..prefix,..bytes];
        }
        return messages;
    }
    internal static void Run()
    {
        using var process=Process.GetCurrentProcess();
        foreach(string kind in new[]{"ZRLE-RLE","ZRLE-RGB","Tight","Raw"})
        {
            var packets=Pack(kind);
            var results=new List<(double cpu,long bytes)>();
            string? expected=null;
            for(int pass=0;pass<4;pass++)
            {
                var surface=new PixelSurface();
                using var sink=new RfbPixels(surface,null);
                sink.Resize(W,H);
                long before=GC.GetAllocatedBytesForCurrentThread();
                TimeSpan cpu=process.TotalProcessorTime;
                foreach(byte[] msg in packets)
                {
                    using var source=new MemoryStream(msg,false);
                    if(!sink.Update(source,1) || source.Position!=source.Length)throw new InvalidDataException();
                }
                double elapsed=(process.TotalProcessorTime-cpu).TotalMilliseconds;
                long used=GC.GetAllocatedBytesForCurrentThread()-before;
                surface.Read((pixels,w,h)=>{
                    string check=Convert.ToHexString(SHA256.HashData(MemoryMarshal.AsBytes(pixels.AsSpan())));
                    if(expected!=null && expected!=check)throw new InvalidDataException("重复解码结果不同");
                    expected=check;
                });
                if(pass>0)results.Add((elapsed/Frames,used/Frames));
            }
            Console.WriteLine($"{kind} {results.OrderBy(x=>x.cpu).ElementAt(1).cpu:F3} ms/cpu {results[1].bytes} B/frame {expected![..16]}");
        }
    }
}
