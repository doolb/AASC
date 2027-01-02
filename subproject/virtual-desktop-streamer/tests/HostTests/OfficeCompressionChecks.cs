using Aasc.Streamer.Plugin.RemoteGamepad;
using VirtualDesktopClient.Media;
using VirtualDesktopClient.Shared;

internal static class OfficeCompressionChecks
{
    private static readonly Guid Id = Guid.NewGuid();
    private static OfficeEncoder Encoder(bool extensions = true) =>
        new(OfficeProfile.Find("lossless")!, (_, _, _) => throw new Exception("无损不能选择 JPEG"), extensions);
    private static OfficeCanvas Canvas() => new(Id, true, (_, _, _) => throw new InvalidDataException("测试只接受无损"));
    private static byte[][] Frames(OfficeEncoder encoder, DesktopPixels frame, int sequence) =>
        OfficeWire.Pack(Id,sequence,frame.Width,frame.Height,encoder.NeedsReset(frame),encoder.Encode(frame,sequence*100,default)).ToArray();
    private static void Decode(OfficeCanvas canvas, DesktopPixels frame, byte[][] parts)
    {
        OfficeResult result=OfficeResult.Ignore;
        foreach (byte[] part in parts) result=canvas.Apply(part);
        if(result!=OfficeResult.Present || !canvas.Pixels.AsSpan().SequenceEqual(frame.Pixels))
            throw new Exception("滚动前后逐字节校验失败");
    }

    // 同源、同尺寸、同帧数比较。刻意保留固定表头和左右栏，行高不与编码块对齐。
    private static DesktopPixels Sheet(int shift)
    {
        const int width=1280,height=800;
        int[] image=new int[width*height];
        for(int y=0;y<height;y++)
        {
            int line=y<68?y:y+shift;
            for(int x=0;x<width;x++)
            {
                int row=x<95 || x>=1190?y:line;
                int value=(row/23*487+x/75*133) ^ (row/23+12345)*113;
                int color=(row/23)%2==0?0xf3f8fa:0xffffff;
                if (row%23==0 || x%75==0) color=0xafcaca;
                if (row%23 is >=6 and <=16 && x%75 is >=5 and <63 && (value>>(x/2%15)&1)!=0)
                    color=0x193452;
                image[y*width+x]=color | unchecked((int)0xff000000);
            }
        }
        var data=new byte[image.Length*4];
        Buffer.BlockCopy(image,0,data,0,data.Length);
        return new DesktopPixels(data,width,height);
    }

    internal static void Run(Action<bool,string> check)
    {
        var decoder=Canvas();
        var advanced=Encoder();
        var old=Encoder(false);
        var legacy=Canvas();
        long totalOld=0,totalNew=0;
        int sequence=0;
        foreach(int shift in new[]{0,23,46,69,92,115,86,57,28,7,0})
        {
            var frame=Sheet(shift);
            byte[][] next=Frames(advanced,frame,++sequence),previous=Frames(old,frame,sequence);
            Decode(decoder,frame,next);
            Decode(legacy,frame,previous);
            if(previous.SelectMany(p=>OfficeWire.Unpack(p).Blocks).Any(b=>b.Format>OfficeWire.Codec.Solid))
                throw new Exception("未协商的旧客户端收到了扩展编码");
            if(sequence==1)continue;
            totalNew+=next.Sum(p=>p.Length);
            totalOld+=previous.Sum(p=>p.Length);
        }
        Console.WriteLine($"办公编码比较 1280x800 10 次滚动 legacy={totalOld} extended={totalNew} copies={decoder.Copies} palette={decoder.Palettes}");
        check(totalNew*100<totalOld*70 && decoder.Copies>0, "同序列滚动不降帧，字节减少超过三成且无损画布一致");
        check(legacy.Copies==0 && legacy.Palettes==0 && decoder.Palettes>0,"新旧格式协商与低色数表格压缩");
        check(Frames(advanced,Sheet(0),sequence+1).Length==0,"扩展画布静止不重复传输");
        var random=new Random(9872);
        byte[] noisy=new byte[389*271*4];
        random.NextBytes(noisy);
        var baseFrame=new DesktopPixels(noisy,389,271);
        Decode(decoder,baseFrame,Frames(advanced,baseFrame,++sequence));
        long before=decoder.Copies;
        foreach(int dx in new[]{13,-22,19})
        {
            byte[] next=noisy.ToArray();
            for(int y=0;y<271;y++)
                Buffer.BlockCopy(noisy,(389*y+Math.Max(dx,0))*4,next,(389*y-Math.Min(dx,0))*4,(389-Math.Abs(dx))*4);
            var frame=new DesktopPixels(next,389,271);
            Decode(decoder,frame,Frames(advanced,frame,++sequence));
            noisy=next;
        }
        check(decoder.Copies>before,"横向双向复用且奇数分辨率和边缘像素一致");
        foreach(int n in new[]{2,3,11,92,256})
        {
            int[] values=Enumerable.Range(0,121*117).Select(_=>random.Next(n)*43131).ToArray();
            var image=new DesktopPixels(new byte[values.Length*4],121,117);
            Buffer.BlockCopy(values,0,image.Pixels,0,image.Pixels.Length);
            var canvas=Canvas();
            Decode(canvas,image,Frames(Encoder(),image,1));
            check(canvas.Palettes==1,$"索引色 {n} 色及非整字节边缘逐像素一致");
        }
        foreach(bool up in new[]{false,true})
        {
            var area=new OfficeWire.Area(0,83,91);
            int mask=area.Mask & 0x757;
            byte[] input=new byte[area.Bytes(mask)], filtered=new byte[input.Length], result=new byte[input.Length];
            random.NextBytes(input);
            OfficeWire.Filter(area,mask,input,filtered,up,false);
            OfficeWire.Filter(area,mask,filtered,result,up,true);
            check(input.AsSpan().SequenceEqual(result),up?"Up 垂直预测和稀疏边缘还原":"Sub 水平预测和稀疏边缘还原");
        }
        var gradient=new DesktopPixels(new byte[128*128*4],128,128);
        for(int i=0;i<128*128;i++){gradient.Pixels[i*4]=(byte)(i%128);gradient.Pixels[i*4+1]=(byte)(i/128);}
        var filteredCanvas=Canvas();
        Decode(filteredCanvas,gradient,Frames(Encoder(),gradient,1));
        check(filteredCanvas.Filters>0,"平滑渐变使用可逆预测且解码一致");
        Repairs(check);
        ColorPreview(check);
        Invalid(check);
        foreach(string tier in new[]{"economy","balanced","lossless"})
        {
            var profile=OfficeProfile.Find(tier)!;
            var pace=new OfficePacing(profile);
            int smallElapsed=Math.Min(10, profile.Interval-1);
            check(pace.Delay(100000,smallElapsed,true)==profile.Interval-smallElapsed && pace.Pressure==0,tier+" 首屏不累积限速");
            long heavyBytes=(long)profile.BytesPerSecond*2;
            check(pace.Delay(heavyBytes,10,false)==profile.MaxInterval-10 && pace.Delay(heavyBytes,1200,false)==0,
                tier+" 大画面软预算扣除编码与确认耗时");
            check(pace.Delay(profile.BytesPerSecond/20,10,false)==Math.Max(50,profile.Interval)-10,
                tier+" 未达上限时按字节比例限速");
            check(pace.Delay(0,smallElapsed,false)==profile.Interval-smallElapsed && pace.Pressure==0,tier+" 静止恢复输入响应采样");
        }
    }

    private static void ColorPreview(Action<bool,string> check)
    {
        var random=new Random(1903);
        var flat=new DesktopPixels(new byte[128*128*4],128,128);
        byte[] pixels=new byte[flat.Pixels.Length];
        for(int pos=0;pos<pixels.Length;pos+=4)
        {
            byte tint=(byte)(133+random.Next(-4,5));
            pixels[pos]=pos%512<112?(byte)255:tint;
            pixels[pos+1]=pos%512<112?(byte)255:(byte)(48+random.Next(5));
            pixels[pos+2]=35;
            pixels[pos+3]=255;
        }
        var next=new DesktopPixels(pixels,128,128);
        foreach(string tier in new[]{"balanced","economy","lossless"})
        {
            var encoder=new OfficeEncoder(OfficeProfile.Find(tier)!,(_,_,_)=>[],true);
            var canvas=new OfficeCanvas(Id,tier=="lossless",(_,_,_)=>throw new Exception("禁止用 JPEG 代替索引色测试"));
            var zero=Frames(encoder,flat,1);
            Decode(canvas,flat,zero);
            byte[] packet=OfficeWire.Pack(Id,2,128,128,false,encoder.Encode(next,200,default,4)).Single();
            check(canvas.Apply(packet)==OfficeResult.Present,tier+" 大面积更新到达");
            if(tier=="lossless")
            {
                check(canvas.PalettePreviews==0 && canvas.Pixels.AsSpan().SequenceEqual(pixels),"无损高清在高压下仍逐字节一致");
                continue;
            }
            int maxError=canvas.Pixels.Zip(pixels,(a,b)=>Math.Abs(a-b)).Max();
            check(canvas.PalettePreviews==1 && maxError>0 && maxError<=(tier=="economy"?9:5),tier+" 减色有界且独立计数");
            var strict=Canvas();
            Decode(strict,flat,zero);
            bool rejected=false;
            try{strict.Apply(packet);}catch(InvalidDataException){rejected=true;}
            check(rejected,"无损接收端拒绝减色预览");
            var restored=OfficeWire.Pack(Id,3,128,128,false,encoder.Encode(next,1800,default)).ToArray();
            Decode(canvas,next,restored);
            check(Frames(encoder,next,4).Length==0,tier+" 静止后恢复原始颜色且不重复传输");
        }
    }

    private static void Repairs(Action<bool,string> check)
    {
        const int edge=128, pitch=edge*4;
        byte[] noisy=new byte[edge*edge*4*3];
        new Random(828).NextBytes(noisy);
        var first=new DesktopPixels(noisy,edge,edge*3);
        int quality=0;
        // 用受控长度的编码器输出检查选择策略，不将此内容送给系统 JPEG 解码器。
        var encoder=new OfficeEncoder(OfficeProfile.Find("balanced")!,(_,_,q)=>{quality=q;return new byte[600];},true);
        OfficeWire.Block[] Start(DesktopPixels frame,long time,int pressure=0)=>
            encoder.Encode(frame,time,default,pressure).ToArray();
        var initial=Start(first,0);
        check(initial.Length==3 && initial.All(b=>b.Format==OfficeWire.Codec.Jpeg) && quality==76,
            "均衡首帧使用正常预览质量");
        var shifted=new DesktopPixels(noisy.ToArray(),edge,edge*3);
        Buffer.BlockCopy(noisy,0,shifted.Pixels,edge*pitch,edge*2*pitch);
        // 本轮第一块已经补清，但接收端在整帧提交前仍持有 JPEG。第二、三块不能向它借像素。
        var next=Start(shifted,490,5);
        check(next.Length==3 && next[0].Format!=OfficeWire.Codec.Jpeg &&
            next.Skip(1).All(b=>b.Format==OfficeWire.Codec.Jpeg) && quality==47,
            "补清预算用完后继续传新变化，禁止复制上一帧的预览像素");
        check(Start(shifted,500).Length==0,"未到补清时间不重发大块");
        var repair1=Start(shifted,1100);
        var repair2=Start(shifted,1400);
        check(repair1.Length==1 && repair2.Length==1 && repair1[0].Index==1 && repair2[0].Index==2 &&
            repair1.Concat(repair2).All(b=>b.Format!=OfficeWire.Codec.Jpeg && b.Format!=OfficeWire.Codec.Copy) &&
            Start(shifted,1500).Length==0,"静止后分次完整补清且不重复传输");
        var exact=Start(first,1510);
        check(exact.Any(b=>b.Format==OfficeWire.Codec.Copy),"完全修复后才能继续借用可见像素");
        encoder.Reset();
        check(Start(first,1800,4).All(b=>b.Format!=OfficeWire.Codec.Copy) && quality==76,
            "强制重建后清除滚动基线和预览压力");
    }

    private static void Invalid(Action<bool,string> check)
    {
        byte[] Packet(int sequence,bool reset,OfficeWire.Codec codec,byte[] data)=>
            OfficeWire.Pack(Id,sequence,16,16,reset,[new OfficeWire.Block(0,1,codec,data)]).Single();
        bool Reject(OfficeWire.Codec format,byte[] bytes,bool reset=false)
        {
            var canvas=Canvas();
            canvas.Apply(Packet(1,true,OfficeWire.Codec.Solid,new byte[4]));
            try {canvas.Apply(Packet(2,reset,format,bytes));return false;}
            catch(InvalidDataException){return true;}
        }
        check(Reject(OfficeWire.Codec.Copy,[0,0,0,0],true) && Reject(OfficeWire.Codec.Copy,[1,0,0,0])
            && Reject(OfficeWire.Codec.Copy,[0,0,255,255]),"重置、越界和非法复制源均拒绝");
        check(Reject(OfficeWire.Codec.Palette,new byte[10]) && Reject(OfficeWire.Codec.Palette,Enumerable.Repeat((byte)255,10).ToArray()),
            "空调色板和色表截断均拒绝");
        check(Reject(OfficeWire.Codec.Sub,[1,2,3]) && Reject(OfficeWire.Codec.Up,[1,2,3]),"压缩预测载荷截断拒绝");
    }
}
