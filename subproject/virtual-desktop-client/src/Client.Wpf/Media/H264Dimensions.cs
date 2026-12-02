namespace VirtualDesktopClient.Media;

// 只解析 SPS 的可见尺寸；去除防竞争字节并处理 High profile 缩放表和宏块裁剪。
internal static class H264Dimensions
{
    public static (int Width,int Height)? Read(ReadOnlySpan<byte> data)
    {
        for(int i=0;i+4<data.Length;i++){
            if(data[i]!=0||data[i+1]!=0)continue;
            int start=data[i+2]==1?i+3:data[i+2]==0&&data[i+3]==1?i+4:-1;
            if(start<0||(data[start]&31)!=7)continue;
            int end=start+1;while(end+3<data.Length&&!(data[end]==0&&data[end+1]==0&&(data[end+2]==1||(data[end+2]==0&&data[end+3]==1))))end++;
            if(end+3>=data.Length)end=data.Length;
            var raw=new List<byte>();int zeros=0;
            foreach(byte b in data[(start+1)..end]){if(zeros>=2&&b==3){zeros=0;continue;}raw.Add(b);zeros=b==0?zeros+1:0;}
            return Parse(raw.ToArray());
        }
        return null;
    }
    private static (int,int) Parse(byte[] data)
    {
        var r=new Bits(data);int profile=r.Read(8);r.Read(16);r.Ue();int chroma=1,separate=0;
        if(new[]{100,110,122,244,44,83,86,118,128,138,139,134,135}.Contains(profile)){
            chroma=r.Ue();if(chroma>3)throw new InvalidDataException("SPS 色度格式无效");if(chroma==3)separate=r.Read(1);
            r.Ue();r.Ue();r.Read(1);
            if(r.Read(1)!=0)for(int i=0;i<(chroma==3?12:8);i++)if(r.Read(1)!=0){int last=8,next=8;for(int j=0;j<(i<6?16:64);j++){if(next!=0)next=(last+r.Se()+256)%256;last=next==0?last:next;}}
        }
        r.Ue();int poc=r.Ue();
        if(poc==0)r.Ue();
        if(poc==1){r.Read(1);r.Se();r.Se();int count=r.Ue();if(count>255)throw new InvalidDataException("SPS POC 超限");for(int i=0;i<count;i++)r.Se();}
        r.Ue();r.Read(1);int w=r.Ue()+1,h=r.Ue()+1,frame=r.Read(1);if(frame==0)r.Read(1);r.Read(1);
        int left=0,right=0,top=0,bottom=0;if(r.Read(1)!=0){left=r.Ue();right=r.Ue();top=r.Ue();bottom=r.Ue();}
        int format=separate!=0?0:chroma;int unitX=format is 1 or 2?2:1,unitY=(format==1?2:1)*(2-frame);
        int width=checked(w*16-(left+right)*unitX),height=checked(h*16*(2-frame)-(top+bottom)*unitY);
        if(width<16||height<16||width>16384||height>16384)throw new InvalidDataException("SPS 尺寸无效");return(width,height);
    }
    private sealed class Bits(byte[] data)
    {
        private int position;
        public int Read(int count){if(count<0||count>31||position+count>data.Length*8)throw new InvalidDataException("SPS 截断");int value=0;while(count-->0){value=(value<<1)|((data[position/8]>>(7-position%8))&1);position++;}return value;}
        public int Ue(){int zeros=0;while(Read(1)==0){if(++zeros>25)throw new InvalidDataException("SPS Exp-Golomb 超限");}return (1<<zeros)-1+Read(zeros);}
        public int Se(){int value=Ue();return (value&1)!=0?(value+1)/2:-value/2;}
    }
}
