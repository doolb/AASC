using Aasc.Streamer.Plugin.RemoteGamepad;
using VirtualDesktopClient.Media;
using VirtualDesktopClient.Shared;

internal static class OfficeChecks
{
    internal static void Run(Action<bool,string> check)
    {
        var random = new Random(371);
        var id = Guid.NewGuid();
        DesktopPixels Photo(int w, int h)
        {
            byte[] bytes = new byte[w*h*4];
            random.NextBytes(bytes);
            return new DesktopPixels(bytes,w,h);
        }
        static OfficeCanvas NewCanvas(Guid id, bool exact=true) => new(id, exact,
            (_,_,_)=>throw new Exception("未通过协议校验的内容不应送入系统解码器"));
        static bool Reject(Action read)
        {
            try { read(); return false; }
            catch (Exception e) when (e is InvalidDataException or EndOfStreamException) { return true; }
        }
        var expires=DateTimeOffset.UtcNow.ToUnixTimeSeconds()+60;
        var readOnly=new RemoteAccess(new RemoteAccessProfile{ExpiresAt=expires,Allow=new[]{"media"}});
        var noVideo=new RemoteAccess(new RemoteAccessProfile{ExpiresAt=expires,Allow=new[]{"input"}});
        var expired=new RemoteAccess(new RemoteAccessProfile{ExpiresAt=expires-90,Allow=new[]{"media"}});
        foreach (string verb in new[]{"office.start","office.ack","office.sync"})
        {
            var message=new RemoteRequest{Type=verb};
            check(readOnly.Allows(message) && !noVideo.Allows(message) && !expired.Allows(message),
                "办公权限逐消息生效 "+verb);
        }
        check(!readOnly.Allows(new RemoteRequest{Type="input.send"}) &&
            FileTransferSession.Conflicts(new RemoteRequest{Type="office.start"}),
            "只读画面不附加输入权限，文件传输不能同时启动办公");
        var balanced = OfficeProfile.Find("balanced");
        var economy = OfficeProfile.Find("economy");
        var lossless = OfficeProfile.Find("lossless");
        check(OfficeProfile.Find(null)==economy && OfficeProfile.Find("other")==null, "办公协议缺省省流并拒绝未定义档位");
        check(economy.Quality < balanced.Quality && economy.Interval > balanced.Interval &&
            economy.Settle > balanced.Settle && lossless.Quality==0, "三档压缩质量、刷新与静止修复策略");
        var encoder = new OfficeEncoder(lossless,(_,_,_)=>throw new Exception("无损模式意外启用 JPEG"));
        var canvas = NewCanvas(id);
        var frame = Photo(393,239);
        byte[][] Pack(DesktopPixels image,int seq) => OfficeWire.Pack(id,seq,image.Width,image.Height,
            encoder.NeedsReset(image),encoder.Encode(image,0,default)).ToArray();
        var full = Pack(frame,1);
        check(full.Length>1 && full.All(b=>b.Length<=OfficeWire.MaxPacket), "办公整屏拆分为有界消息");
        check(full.SkipLast(1).All(b=>canvas.Apply(b)==OfficeResult.Pending && !canvas.CanRepaint), "分片未收全绝不重绘");
        check(canvas.Apply(full[^1])==OfficeResult.Present && canvas.Pixels.SequenceEqual(frame.Pixels) &&
            canvas.Resets==1 && canvas.CanRepaint, "奇数宽高、边缘块与一次全屏逐字节还原");
        check(Pack(frame,2).Length==0 && Pack(new DesktopPixels(frame.Pixels.ToArray(),393,239),2).Length==0,
            "缓存命中及独立采集的相同桌面均不传输");
        var moved = new DesktopPixels(frame.Pixels.ToArray(),393,239);
        moved.Pixels[^4] ^= 0xff;
        var single = Pack(moved,2).Single();
        check(!OfficeWire.Unpack(single).Reset && OfficeWire.Unpack(single).Blocks.Count==1 && single.Length<4096 &&
            canvas.Apply(single)==OfficeResult.Present && canvas.Pixels.SequenceEqual(moved.Pixels),
            "单像素修改只发送所在小块，边界精确还原");
        Console.WriteLine($"办公无损测试 393x239 首屏 {full.Sum(p=>p.Length)} B，右下角改一像素 {single.Length} B，静止 0 B");
        check(canvas.Apply(single)==OfficeResult.Ignore && NewCanvas(Guid.NewGuid()).Apply(full[0])==OfficeResult.Ignore,
            "重复序号与旧流分片不能污染当前画布");
        var resized = Photo(33,17);
        check(canvas.Apply(Pack(resized,3).Single())==OfficeResult.Present && canvas.Resets==2 &&
            canvas.Pixels.SequenceEqual(resized.Pixels), "屏幕尺寸变化后全量更新");
        var missing = NewCanvas(id);
        foreach (byte[] part in full.Skip(1).SkipLast(1)) missing.Apply(part);
        check(missing.Apply(full[^1])==OfficeResult.Sync && !missing.CanRepaint, "断片触发同步且不显示残图");
        check(missing.Apply(single)==OfficeResult.Sync, "同步期间禁止应用增量");
        encoder.Reset();
        foreach (var bytes in Pack(frame,3)) missing.Apply(bytes);
        check(missing.CanRepaint && missing.Pixels.SequenceEqual(frame.Pixels), "请求重同步后按下一序号恢复全图");
        var blank = new DesktopPixels(new byte[256*128*4],256,128);
        var plain = new OfficeEncoder(balanced,(_,_,_)=>throw new Exception("纯色应当保留无损"));
        var blocks = plain.Encode(blank,0,default).ToArray();
        byte[] Packet(int width,int height,params OfficeWire.Block[] entries) =>
            OfficeWire.Pack(id,1,width,height,true,entries).Single();
        check(blocks.All(b=>b.Format==OfficeWire.Codec.Solid && b.Data.Length==4), "纯色每区域只发四字节颜色");
        var fill = NewCanvas(id);
        check(fill.Apply(Packet(256,128,blocks))==OfficeResult.Present && fill.Pixels.SequenceEqual(blank.Pixels),
            "纯色整屏逐像素还原");
        check(Reject(()=>NewCanvas(id).Apply(Packet(128,128,new OfficeWire.Block(0,65535,OfficeWire.Codec.Solid,new byte[5])))),
            "纯色长度必须为四字节");
        check(NewCanvas(id).Apply(Packet(256,128,blocks[0]))==OfficeResult.Sync, "重置包缺少区域不得呈现");
        byte[] invalid = Packet(256,128,blocks);
        invalid[36]=2;
        check(Reject(()=>OfficeWire.Unpack(invalid)), "拒绝越界办公区域");
        invalid=Packet(256,128,blocks);
        invalid[38]=invalid[39]=0;
        check(Reject(()=>OfficeWire.Unpack(invalid)), "拒绝空掩码");
        invalid=Packet(256,128,blocks);
        invalid[40]=255;
        check(Reject(()=>OfficeWire.Unpack(invalid)), "拒绝未知压缩格式");
        check(Reject(()=>OfficeWire.Unpack(new byte[OfficeWire.MaxPacket+1])) &&
            Reject(()=>OfficeWire.Regions(8192,8192)) && Reject(()=>OfficeWire.Regions(0,1)) &&
            Reject(()=>OfficeWire.Unpack(full[0][..^1])), "拒绝超大、空尺寸与截断分片");
        var a = OfficeWire.Unpack(full[0]).Blocks[0];
        check(Reject(()=>NewCanvas(id).Apply(Packet(1,1,new OfficeWire.Block(0,1,OfficeWire.Codec.Deflate,a.Data)))),
            "按区域限制无损解压大小，拒绝超长内容");
        check(Reject(()=>NewCanvas(id).Apply(Packet(128,128,new OfficeWire.Block(0,a.Mask,OfficeWire.Codec.Deflate,a.Data[..^1])))),
            "拒绝尾部截断的无损流");
        var preview = Packet(128,128,new OfficeWire.Block(0,a.Mask,OfficeWire.Codec.Jpeg,new byte[]{0xff,0xd8,0xff,0xd9}));
        check(Reject(()=>NewCanvas(id).Apply(preview)) && Reject(()=>NewCanvas(id,false).Apply(preview)),
            "无损模式拒绝 JPEG，混合模式在系统解码前检查图片头部");
        foreach (var tier in new[]{economy,balanced})
        {
            // 此处只隔离测试压缩决策。真实 GDI+ 与 WIC 编解码在 Windows 联测验证。
            int actualQuality=0;
            var mixed = new OfficeEncoder(tier,(_,_,quality)=>{actualQuality=quality;return new byte[1024];});
            var complex = Photo(256,128);
            check(mixed.Encode(complex,0,default).All(b=>b.Jpeg) && actualQuality==tier.Quality,
                tier.Name+" 复杂画面采用所选质量预览");
            check(!mixed.Encode(complex,tier.Settle-1,default).Any(),tier.Name+" 静止修复前不重复发图");
            var cursor = new DesktopPixels(complex.Pixels.ToArray(),complex.Width,complex.Height);
            cursor.Pixels[1] ^= 1;
            var fixedBlocks = mixed.Encode(cursor,tier.Settle,default).ToArray();
            var restored = NewCanvas(id);
            // 逐片应用。LINQ 的 Select(...).Last() 可跳过前面元素的映射，不能用来模拟有副作用的接收循环。
            OfficeResult result = OfficeResult.Ignore;
            foreach (byte[] item in OfficeWire.Pack(id,1,256,128,true,fixedBlocks)) result = restored.Apply(item);
            check(fixedBlocks.Length==2 && fixedBlocks.All(b=>!b.Jpeg) && result==OfficeResult.Present &&
                restored.Pixels.SequenceEqual(cursor.Pixels),tier.Name+" 光标闪动时逐区无损补清");
            check(!mixed.Encode(cursor,5000,default).Any(),tier.Name+" 补清一次后无额外图像流量");
            var large = new OfficeEncoder(tier,(_,_,_)=>new byte[OfficeWire.MaxBlock]);
            check(large.Encode(complex,0,default).All(b=>!b.Jpeg),tier.Name+" 放弃体积更大的 JPEG");
        }
    }
}
