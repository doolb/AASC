using System.Buffers.Binary;

namespace VirtualDesktopClient.Media;

// 分开保存存储尺寸、有效区域和行跨度；不能把可见高度当作纹理高度。
internal sealed record VideoFrameLayout(int CodedWidth,int CodedHeight,int Left,int Top,int Width,int Height,int Stride)
{
    public static VideoFrameLayout Create(int codedWidth,int codedHeight,int visibleWidth,int visibleHeight,int stride,byte[]? aperture=null)
    {
        int left=0,top=0,width=visibleWidth,height=visibleHeight;
        if(aperture!=null) {
            if(aperture.Length!=16)throw new InvalidDataException("解码有效区域长度无效");
            if(BinaryPrimitives.ReadUInt16LittleEndian(aperture)!=0||BinaryPrimitives.ReadUInt16LittleEndian(aperture.AsSpan(4))!=0)
                throw new InvalidDataException("暂不支持小数像素裁剪偏移");
            left=BinaryPrimitives.ReadInt16LittleEndian(aperture.AsSpan(2));top=BinaryPrimitives.ReadInt16LittleEndian(aperture.AsSpan(6));
            width=BinaryPrimitives.ReadInt32LittleEndian(aperture.AsSpan(8));height=BinaryPrimitives.ReadInt32LittleEndian(aperture.AsSpan(12));
        }
        if(codedWidth<2||codedHeight<2||codedWidth>16384||codedHeight>16384||(codedWidth&1)!=0||(codedHeight&1)!=0||
            left<0||top<0||width<=0||height<=0||(long)left+width>codedWidth||(long)top+height>codedHeight)
            throw new InvalidDataException("解码有效区域超出输出尺寸");
        return new(codedWidth,codedHeight,left,top,width,height,stride);
    }
    // NV12 色度为双像素采样。保留原有裁剪偏移，附加边距始终成对出现。
    internal static int ZoomMargin(int length,float factor=2)
    {
        if(length<4||!float.IsFinite(factor)||factor<=1)return 0;
        return (int)Math.Floor((length-length/(double)Math.Min(4,factor))/2)&~1;
    }
    internal static float MapZoom(float fraction,int length,float factor=2)
    {
        if(length<2)return fraction;
        int margin=ZoomMargin(length,factor);
        return (margin+fraction*(length-2*margin))/length;
    }
    public void ValidateSurface(int width,int height)
    {
        if((long)Left+Width>width||(long)Top+Height>height)throw new InvalidDataException("解码有效区域超出实际纹理");
    }
    public long RequiredBytes(int pitch)
    {
        // NV12 为正向 Y 平面与交错 UV 平面；拒绝负跨度或不足一行的布局。
        if(pitch<CodedWidth)throw new InvalidDataException("NV12 行跨度无效");
        return checked((long)pitch*CodedHeight+(long)pitch*(CodedHeight/2-1)+CodedWidth);
    }
}
