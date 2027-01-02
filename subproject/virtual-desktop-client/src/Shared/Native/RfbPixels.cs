using System.Buffers.Binary;
using System.IO;
using System.IO.Compression;
using System.Runtime.InteropServices;

namespace VirtualDesktopClient.Native;

// 协议线程按顺序解码。回调只表示有新内容，界面合并通知时仍能取得完整基线。
internal readonly record struct PixelRect(int X,int Y,int Width,int Height)
{
    internal PixelRect Union(PixelRect next)
    {
        if(Width==0)return next;
        int x=Math.Min(X,next.X),y=Math.Min(Y,next.Y);
        return new(x,y,Math.Max(X+Width,next.X+next.Width)-x,Math.Max(Y+Height,next.Y+next.Height)-y);
    }
}

internal sealed class PixelSurface
{
    private readonly object gate=new();
    private int[] pixels=[];
    private int width,height;
    private PixelRect dirty;
    public event Action? Changed;
    internal static int Area(int w,int h)
    {
        if(w is <1 or >8192 || h is <1 or >8192 || (long)w*h>16777216)
            throw new InvalidDataException("远程画面尺寸不受支持");
        return w*h;
    }
    internal void Read(Action<int[],int,int> render)
    {
        lock(gate) if(pixels.Length!=0)render(pixels,width,height);
    }
    // 协议线程先累积变化范围。多个 UI 回调合并后也不能漏掉较早的矩形。
    internal void Drain(Action<int[],int,int,PixelRect> render)
    {
        lock(gate)
        {
            if(dirty.Width==0)return;
            render(pixels,width,height,dirty);
            dirty=default;
        }
    }
    internal void Apply(int w,int h,PixelRect region,Action<int[]> update)
    {
        if(region.X<0 || region.Y<0 || region.Width<1 || region.Height<1 ||
           region.X>w-region.Width || region.Y>h-region.Height)throw new InvalidDataException("桌面更新区域无效");
        lock(gate)
        {
            if(w!=width || h!=height)
            {
                pixels=new int[Area(w,h)];width=w;height=h;
                dirty=new(0,0,w,h);
            }
            else dirty=dirty.Union(region);
            update(pixels);
        }
        Changed?.Invoke();
    }
    internal void Copy(int w,int h,int[] from,int x,int y,int rw,int rh) =>
        Apply(w,h,new(x,y,rw,rh),to=>{ for(int row=y;row<y+rh;row++)Array.Copy(from,row*w+x,to,row*w+x,rw); });
}

internal sealed class RfbPixels(PixelSurface sink,Func<byte[],int,int,byte[]>? jpeg):IDisposable
{
    private int[] pixels=[];
    private byte[] row=[];
    private readonly Inflate[] zip = Enumerable.Range(0,6).Select(_=>new Inflate()).ToArray();
    internal int Width {get;private set;}
    internal int Height {get;private set;}
    internal Func<byte[],int,int,byte[]>? Jpeg => jpeg;
    internal void Resize(int w,int h)
    {
        pixels=new int[PixelSurface.Area(w,h)];Width=w;Height=h;
        if(row.Length<w*4)row=new byte[w*4];
    }
    private void Check(int x,int y,int w,int h)
    {
        if(w<=0 || h<=0 || x<0 || y<0 || x+w>Width || y+h>Height)
            throw new InvalidDataException("VNC 更新超出桌面范围");
    }

    internal bool Update(Stream s,int count)
    {
        bool resized=false;
        int l=Width,t=Height,r=0,b=0;
        for(int n=0;n<count;n++)
        {
            int x=s.U16(),y=s.U16(),w=s.U16(),h=s.U16(),enc=s.I32();
            if(enc == -224)break;
            if(enc == -223){Resize(w,h);resized=true;l=w;t=h;r=b=0;continue;}
            Check(x,y,w,h);
            l=Math.Min(l,x);t=Math.Min(t,y);r=Math.Max(r,x+w);b=Math.Max(b,y+h);
            switch(enc)
            {
                case 0: Raw(s,x,y,w,h);break;
                case 1:
                    int sx=s.U16(),sy=s.U16();
                    Check(sx,sy,w,h);
                    for(int i=0;i<h;i++)
                    {
                        int k=y>sy?h-1-i:i;
                        Array.Copy(pixels,(sy+k)*Width+sx,pixels,(y+k)*Width+x,w);
                    }
                    break;
                case 6:
                    var plain=zip[4].Feed(s,s.I32());
                    Raw(plain,x,y,w,h);End(plain);
                    break;
                case 7: Tight(s,x,y,w,h);break;
                case 16:
                    var tiles=zip[5].Feed(s,s.I32());
                    for(int ty=y;ty<y+h;ty+=64)
                        for(int tx=x;tx<x+w;tx+=64)
                            Tile(tiles,tx,ty,Math.Min(64,x+w-tx),Math.Min(64,y+h-ty));
                    End(tiles);
                    break;
                default: throw new InvalidDataException("VNC 服务使用了未协商的编码");
            }
        }
        if (r>l && b>t) sink.Copy(Width,Height,pixels,l,t,r-l,b-t);
        return !resized;
    }
    private void Raw(Stream s,int x,int y,int w,int h)
    {
        var scan=row.AsSpan(0,w*4);
        for(int j=0;j<h;j++)
        {
            s.ReadExactly(scan);
            var line=pixels.AsSpan((j+y)*Width+x,w);
            for(int i=0;i<w;i++)line[i]=BinaryPrimitives.ReadInt32LittleEndian(scan[(i*4)..])|Black;
        }
    }
    private const int Black=unchecked((int)0xff000000);
    private static int Rgb(Stream s)=>Black|(s.U8()<<16)|(s.U8()<<8)|s.U8();
    private static int Bgr(Stream s)=>Black|s.U8()|(s.U8()<<8)|(s.U8()<<16);
    private void Fill(int x,int y,int w,int h,int color)
    {
        for(int j=y;j<y+h;j++)Array.Fill(pixels,color,j*Width+x,w);
    }
    private void Tile(Stream s,int x,int y,int w,int h)
    {
        int tag=s.U8(),size=tag&127;
        if(tag==1){Fill(x,y,w,h,Bgr(s));return;}
        if(tag is >16 and <128 or 129)throw new InvalidDataException("ZRLE 色表无效");
        Span<int> palette=stackalloc int[128];
        for(int i=0;i<size;i++)palette[i]=Bgr(s);
        if(tag<128)
        {
            int bits=size<=2?1:size<=4?2:4,mask=(1<<bits)-1;
            var scan=row.AsSpan(0,size==0?w*3:(w*bits+7)/8);
            for(int j=0;j<h;j++)
            {
                s.ReadExactly(scan);
                var line=pixels.AsSpan((y+j)*Width+x,w);
                if(size==0)
                {
                    for(int i=0,k=0;i<w;i++,k+=3)
                        line[i]=Black|scan[k]|(scan[k+1]<<8)|(scan[k+2]<<16);
                    continue;
                }
                for(int i=0,bit=0;i<w;i++,bit+=bits)
                {
                    int index=(scan[bit>>3]>>(8-bits-(bit&7)))&mask;
                    if(index>=size)throw new InvalidDataException("ZRLE 索引无效");
                    line[i]=palette[index];
                }
            }
            return;
        }
        int remain=w*h,position=y*Width+x,left=w;
        while(remain>0)
        {
            int index=size==0?0:s.U8();
            if(size>0 && (index&127)>=size)throw new InvalidDataException("ZRLE 索引无效");
            int color=size==0?Bgr(s):palette[index&127];
            int length=1;
            if(size==0 || index>=128)
            {
                int next;
                do {
                    length+=next=s.U8();
                    if(length>remain)throw new InvalidDataException("ZRLE 游程超界");
                }while(next==255);
            }
            // 一段可能跨过多行。按行余量切开，无须为每个背景像素做整数除法。
            remain-=length;
            while(length>0)
            {
                int n=Math.Min(length,left);
                if(n==1)pixels[position]=color;
                else pixels.AsSpan(position,n).Fill(color);
                position+=n;length-=n;left-=n;
                if(left==0){position+=Width-w;left=w;}
            }
        }
    }
    private static int Compact(Stream s)
    {
        int a=s.U8();if(a<128)return a;
        int b=s.U8();return (a&127)|((b&127)<<7)|(b>=128?s.U8()<<14:0);
    }
    private void Tight(Stream s,int x,int y,int w,int h)
    {
        int flags=s.U8(),kind=flags>>4;
        for(int i=0;i<4;i++)if((flags&(1<<i))!=0)zip[i].Reset();
        if(kind==8){Fill(x,y,w,h,Rgb(s));return;}
        if(kind==9 && jpeg!=null)
        {
            byte[] raw=jpeg(s.Bytes(Compact(s)),w,h);
            if(raw.Length!=w*h*4)throw new InvalidDataException("JPEG 尺寸无效");
            // 直接按 int 行拷贝并补齐不透明 Alpha，避免为每块 JPEG 构造临时流逐像素移位。
            var srcWords=MemoryMarshal.Cast<byte,int>(raw.AsSpan());
            for(int j=0;j<h;j++)
            {
                var srcLine=srcWords.Slice(j*w,w);
                var dstLine=pixels.AsSpan((y+j)*Width+x,w);
                for(int i=0;i<w;i++)dstLine[i]=srcLine[i]|Black;
            }
            return;
        }
        if(kind>7)throw new InvalidDataException("不支持的 Tight 编码");
        int filter=(kind&4)!=0?s.U8():0;
        if(filter>2)throw new InvalidDataException("不支持的 Tight 过滤器");
        int colors=filter==1?s.U8()+1:0;
        Span<int> palette=stackalloc int[256];
        for(int i=0;i<colors;i++)palette[i]=Rgb(s);
        int size=colors==0?w*h*3:colors==2?((w+7)/8)*h:w*h;
        Stream data=size<12?s:zip[kind&3].Feed(s,Compact(s));
        var scan=row.AsSpan(0,size/h);
        for(int j=0;j<h;j++)
        {
            data.ReadExactly(scan);
            for(int i=0;i<w;i++)
            {
                int p=(y+j)*Width+x+i;
                if(filter==1)
                {
                    int k=colors==2?(scan[i>>3]>>(7-(i&7)))&1:scan[i];
                    if(k>=colors)throw new InvalidDataException("Tight 色表越界");
                    pixels[p]=palette[k];
                }
                else if(filter==0)pixels[p]=Black|(scan[3*i]<<16)|(scan[3*i+1]<<8)|scan[3*i+2];
                else
                {
                    int left=i>0?pixels[p-1]:0, up=j>0?pixels[p-Width]:0, diag=i*j>0?pixels[p-Width-1]:0;
                    int color=Black;
                    for(int bit=16;bit>=0;bit-=8)
                    {
                        int guess=((left>>bit)&255)+((up>>bit)&255)-((diag>>bit)&255);
                        color|=((Math.Clamp(guess,0,255)+scan[i*3+2-bit/8])&255)<<bit;
                    }
                    pixels[p]=color;
                }
            }
        }
        if(size>=12)End(data);
    }

    // RFB 使用连续 zlib 字典，矩形边界只做 Z_SYNC_FLUSH。
    private static void End(Stream s)
    {
        if(s.ReadByte()!=-1) throw new InvalidDataException("压缩块有多余像素");
    }
    private sealed class Inflate
    {
        private readonly MemoryStream buffer=new();
        private BufferedStream? decoder;
        internal Stream Feed(Stream input,int length)
        {
            if(length is <1 or >16777216)throw new InvalidDataException("压缩块长度无效");
            // 直接填充连续字典的输入缓冲，避免每个矩形重复分配并复制压缩字节。
            buffer.SetLength(length);
            buffer.Position=0;
            input.ReadExactly(buffer.GetBuffer().AsSpan(0,length));
            // ZRLE、Tight 的像素常逐字节读取。缓冲后按块解压，避免频繁调用底层 zlib。
            return decoder??=new BufferedStream(new ZLibStream(buffer,CompressionMode.Decompress,true),16384);
        }
        internal void Reset(){decoder?.Dispose();decoder=null;buffer.SetLength(0);}
    }
    public void Dispose(){foreach(var z in zip)z.Reset();}
}
