using System.Buffers.Binary;
using System.IO.Compression;
using System.Text;
using VirtualDesktopClient.Native;

internal static partial class ProtocolChecks
{
    private static void Check(bool value,[System.Runtime.CompilerServices.CallerLineNumber]int line=0)
    {
        if(!value)throw new InvalidOperationException($"协议断言失败 {line}");
    }
    private static void Throws<T>(Action action) where T:Exception
    {
        try{action();}
        catch(T){return;}
        throw new Exception("未拒绝无效参数 "+typeof(T).Name);
    }
    private static byte[] Zip(byte[] data)
    {
        using var result=new MemoryStream();
        using(var z=new ZLibStream(result,CompressionLevel.Fastest,true))z.Write(data);
        return result.ToArray();
    }
    private const int Caps=1<<24,Request=1<<25,Peek=1<<26,Notify=1<<27,Provide=1<<28;
    private const int Full=Caps|Request|Peek|Notify|Provide|1;
    // 故意每次只读 1–7 字节，覆盖跨包首部与媒体分片。
    private sealed class Fragments(byte[] input):MemoryStream(input,false)
    {
        private int size;
        public override ValueTask<int> ReadAsync(Memory<byte> target,CancellationToken token=default)=>
            base.ReadAsync(target[..Math.Min(1+size++%7,target.Length)],token);
    }
    internal static async Task Test()
    {
        Clipboard();Pixels();DesktopSecurity();
        byte[] fence=[0,0,0,128,0,0,7,3,244,9,1];
        Check(RfbClient.Fence(new MemoryStream(fence))!.SequenceEqual(new byte[]{248,0,0,0,0,0,0,3,3,244,9,1}));
        fence[3]=0;Check(RfbClient.Fence(new MemoryStream(fence))==null);
        fence[7]=65;Throws<InvalidDataException>(()=>RfbClient.Fence(new MemoryStream(fence)));
        Console.WriteLine("PASS RFB fence flags / marker / bounds");
        Check(NativeProfile.PortFromDisplay("1")==5901 && NativeProfile.ParsePort("5901")==5901);
        Throws<ArgumentException>(()=>NativeProfile.PortFromDisplay("65535"));
        Throws<ArgumentException>(()=>new NativeProfile{Host="192.168.2.1",Security=VncSecurity.LocalTunnel}.Validate());
        new NativeProfile{Host="127.0.0.1",Security=VncSecurity.LocalTunnel}.Validate();
        Throws<ArgumentException>(()=>new NativeProfile{Protocol="rdp",Host="localhost",User="user",ServerPin="42"}.Validate());
        Check(!NativeGeometry.Map(400,4,800,800,1600,900,false,out _,out _));
        Check(NativeGeometry.Map(400,400,800,800,1600,900,false,out int x,out int y) && x==800 && y==450);
        Check(NativeGeometry.Map(900,799,800,800,1600,900,true,out x,out y) && x==1599 && y==899);
        Check(NativeKeys.FromVirtual(NativeKeys.FromAndroid(29))==('a',30,29));
        Check(NativeKeys.FromVirtual(46).Scan==0x153);
        var ime=RfbClient.TextEvents("中𠮷\n"+new string('a',4092));
        Check(ime.Length==4095*16 && BinaryPrimitives.ReadUInt32BigEndian(ime.AsSpan(4))==0x01004e2d &&
            BinaryPrimitives.ReadUInt32BigEndian(ime.AsSpan(20))==0x01020bb7 && ime[25]==0 &&
            BinaryPrimitives.ReadUInt32BigEndian(ime.AsSpan(36))==0xff0d);
        Throws<ArgumentOutOfRangeException>(()=>RfbClient.TextEvents(new string('x',4097)));
        Console.WriteLine("PASS device profiles / loopback / keys / coordinate mapping");
        foreach(bool audio in new[]{false,true})
        {
            byte[] start=Wire.Word(audio?ScrcpyWire.AudioCodec:ScrcpyWire.VideoCodec);
            byte[] Session(int w,int h)=>audio?[]:[..Wire.Word(int.MinValue),..Wire.Word(w),..Wire.Word(h)];
            byte[] Packet(byte flags,byte[] payload)=>[flags,0,0,0,0,0,0,12,..Wire.Word(payload.Length),..payload];
            byte[] bytes=[..start,..Session(720,1280),..Packet(64,[1,2,3]),..Packet(32,[0,1,5,2]),
                ..Session(1280,720),..Packet(64,[6,8,7]),..Packet(32,new byte[18201])];
            var snapshots=new List<(int,int)>();
            using var output=new MemoryStream();
            try{await ScrcpyWire.Forward(new Fragments(bytes),output,audio,p=>{
                snapshots.Add((p.Width,p.Height));return Task.CompletedTask;
            },default);throw new Exception("missing EOF");}
            catch(EndOfStreamException){}
            Check(output.ToArray().SequenceEqual(bytes));
            if(audio)Check(snapshots.Count==0);
            else Check(snapshots.SequenceEqual(new[]{(720,1280),(1280,720)}));
        }
        Throws<InvalidDataException>(()=>ScrcpyWire.Header(new byte[11],false));
        Throws<InvalidDataException>(()=>ScrcpyWire.Header([128,0,0,0,..Wire.Word(42),..Wire.Word(40)],true));
        Throws<InvalidDataException>(()=>ScrcpyWire.Header([..new byte[8],..Wire.Word(8388609)],false));
        foreach(var gif in new[]{ScrcpyWire.Key(29,true),ScrcpyWire.Touch(0,100,200,300,400),
            ScrcpyWire.Mouse(1,-12,27,3),ScrcpyWire.Scroll(1,20,35,40,55)})
        {
            var call=new PhoneInput(Guid.NewGuid(),3,PhoneAction.Event,gif);
            var second=await PhoneInput.Read(new Fragments(call.Encode()),default);
            Check(second.Generation==3 && second.StreamId==call.StreamId && call.Payload.SequenceEqual(second.Payload));
        }
        Throws<InvalidDataException>(()=>ScrcpyWire.Position(ScrcpyWire.Touch(0,10,30,20,40).AsSpan(10),40,20));
        Check(!ScrcpyWire.ValidKey(26));
        Console.WriteLine("PASS scrcpy byte identity / header fragmentation / resize / channel bounds / input generations");
    }

    private static void Clipboard()
    {
        var writes=new List<byte[]>();
        var values=new List<string>();
        var board=new RfbClipboard(writes.Add,_=>{});
        board.Received+=values.Add;
        void Legacy(params byte[] bytes)=>board.Read(new MemoryStream([0,0,0,..Wire.Word(bytes.Length),..bytes]));
        void Extended(int flags,params byte[] bytes)=>
            board.Read(new MemoryStream([0,0,0,..Wire.Word(-4-bytes.Length),..Wire.Word(flags),..bytes]));
        void Payload(byte[] bytes,int remove=0)
        {
            var body=Zip([..Wire.Word(bytes.Length),..bytes]);
            Extended(Provide|1,body[..(body.Length-remove)]);
        }
        int Flags()=>BinaryPrimitives.ReadInt32BigEndian(writes[^1].AsSpan(8));
        board.Mode(true,false,true);
        Legacy(0x20,0xe9,10,32);
        Check(values.Count==0 && board.CanRead);
        board.Fetch();Check(values.Single()==" é\n ");
        board.Offer("é\r\n",true);Check(writes.Single().AsSpan(8).SequenceEqual(new byte[]{0xe9,10}));
        Throws<NotSupportedException>(()=>board.Offer("中文",true));
        Check(writes.Count==1);
        Extended(Full,Wire.Word(0));Check(board.Unicode && Flags()==Full && writes[^1].Length==16);
        board.Offer("第一行\r\n 🌏𠮷e\u0301\t  \n",true);Check(Flags()==(Notify|1));
        Extended(Request|1);Check(Flags()==(Provide|1));
        using(var wire=new ZLibStream(new MemoryStream(writes[^1][12..]),CompressionMode.Decompress))
        {
            var bytes=wire.Bytes(wire.I32());
            Check(Encoding.UTF8.GetString(bytes)=="第一行\r\n 🌏𠮷e\u0301\t  \r\n\0");
        }
        board.Offer("vdm1."+new string('a',43),true);
        Check(Flags()==Notify);
        int old=writes.Count;
        Extended(Request|1);board.Offer("aasc-bind://invite",true);
        Check(old==writes.Count);
        Throws<InvalidDataException>(()=>board.Offer("a\0b",true));
        Throws<InvalidDataException>(()=>board.Offer(new string('中',87382),true));
        Throws<InvalidDataException>(()=>board.Offer("\ud800",true));
        Extended(Notify|1);Check(writes.Count==old);
        board.Fetch();Check(Flags()==(Request|1));
        Payload(Encoding.UTF8.GetBytes("全角，\r\n二  \t\0"));
        Check(values.Count==2 && values[1]=="全角，\n二  \t");
        board.Mode(true,true,true);board.Written(board.Revision,values[^1]);
        old=writes.Count;board.Offer(values[^1],false);Check(old==writes.Count);
        Extended(Notify|1);int prior=board.Revision;
        board.Mode(false,true,true);Payload([65,0]);Check(values.Count==2 && !board.IsCurrent(prior));
        board.Mode(true,true,true);Check(values.Count==2);
        Extended(Notify|1);Extended(Notify|1);
        Payload([66,0]);Check(values.Count==2 && Flags()==(Request|1));
        Payload([67,0]);Check(values.Count==3 && values[^1]=="C");
        Extended(Notify|1);board.Offer("本机新内容",true);Payload([68,0]);Check(values.Count==3);
        foreach(byte[] bad in new byte[][]{[0xc0,0x80,0],[65,0,66,0],[65],[]})
        {
            Extended(Notify|1);Payload(bad);Check(values.Count==3);
        }
        Extended(Notify|1);Payload([69,0],3);Check(values.Count==3);
        Extended(Notify|1);Payload(Encoding.UTF8.GetBytes("aasc-bind://secret\0"));Check(values.Count==3);
        Legacy(65,0,66);Check(values.Count==3);
        board.Mode(true,false,true,false);
        Extended(Notify|1);board.Fetch();board.Mode(false,false,true,false);
        board.Mode(true,false,true,false);Payload([70,0]);Check(values.Count==3);
        Extended(Caps|Provide|1,Wire.Word(0));Throws<NotSupportedException>(()=>board.Offer("中文",true));
        Extended(Caps|Provide|1,Wire.Word(7));board.Offer("中文",true);Check(Flags()==(Provide|1));
        Throws<InvalidDataException>(()=>board.Read(new MemoryStream([0,0,0,..Wire.Word(int.MinValue)])));
        // 敏感文本一次性确认：本地发送、远端取回、取消后不重复询问、失焦与内容变更后旧确认失效。
        var prompts=new List<SensitiveClipboardRequest>();
        var sWrites=new List<byte[]>();
        var sValues=new List<string>();
        var sBoard=new RfbClipboard(sWrites.Add,_=>{});
        sBoard.Received+=sValues.Add;
        sBoard.SensitiveRequested+=prompts.Add;
        void sExt(int flags,params byte[] bytes)=>
            sBoard.Read(new MemoryStream([0,0,0,..Wire.Word(-4-bytes.Length),..Wire.Word(flags),..bytes]));
        void sPay(string text){var b=Encoding.UTF8.GetBytes(text+"\0");var z=Zip([..Wire.Word(b.Length),..b]);sExt(Provide|1,z);}
        sBoard.Mode(true,true,true);
        sExt(Full,Wire.Word(0));
        int baseWrites=sWrites.Count;
        // 1) 本地敏感文本取消 → 不发送，自动轮询同内容不再重复弹窗
        sBoard.Offer("aasc-bind://one-time",false);
        Check(prompts.Count==1 && prompts[^1].Outgoing && sWrites.Count==baseWrites);
        sBoard.ApproveSensitive(prompts[^1].Revision,false);
        sBoard.Offer("aasc-bind://one-time",false);
        Check(prompts.Count==1 && sWrites.Count==baseWrites);
        // 2) 用户切换普通内容后再复制敏感内容 → 重新弹窗并点击「仅本次复制」
        sBoard.Offer("普通文本",false);
        sBoard.Offer("aasc-bind://one-time",false);
        Check(prompts.Count==2 && prompts[^1].Outgoing);
        int beforeApprove=sWrites.Count;
        sBoard.ApproveSensitive(prompts[^1].Revision,true);
        Check(sWrites.Count==beforeApprove+1 && BinaryPrimitives.ReadInt32BigEndian(sWrites[^1].AsSpan(8))==(Notify|1));
        // 3) 过期版本（如失焦或新内容覆盖后）审批必须被忽略
        sBoard.Offer("-----BEGIN PRIVATE KEY-----\nabc",false);
        Check(prompts.Count==3);
        int staleRev=prompts[^1].Revision;
        sBoard.Mode(false,true,true);sBoard.Mode(true,true,true);
        int afterFocus=sWrites.Count;
        sBoard.ApproveSensitive(staleRev,true);
        Check(sWrites.Count==afterFocus);
        // 4) 远端敏感文本：先取消不写入且同内容不重复问，再手动取回允许「仅本次复制」
        sExt(Notify|1);sPay("aasc-bind://remote-token");
        Check(prompts.Count==4 && !prompts[^1].Outgoing && sValues.Count==0);
        sBoard.ApproveSensitive(prompts[^1].Revision,false);
        Check(sValues.Count==0);
        sExt(Notify|1);sPay("aasc-bind://remote-token");
        Check(prompts.Count==4 && sValues.Count==0);
        sBoard.Fetch();
        Check(prompts.Count==5 && !prompts[^1].Outgoing && sValues.Count==0);
        sBoard.ApproveSensitive(prompts[^1].Revision,true);
        Check(sValues.Count==1 && sValues[0]=="aasc-bind://remote-token");
        Console.WriteLine("PASS RFB clipboard manual / auto / Latin-1 / UTF-8 / stale / privacy / sensitive-prompt / malformed / limits");
    }
    private static void Pixels()
    {
        var surface=new PixelSurface();
        var rects=new List<PixelRect>();
        void Drain()=>surface.Drain((_,_,_,r)=>rects.Add(r));
        var test=new int[80];
        surface.Copy(10,8,test,3,3,1,1);
        Drain();Drain();
        surface.Copy(10,8,test,7,1,2,3);
        surface.Copy(10,8,test,1,4,1,2);
        Drain();
        surface.Copy(8,10,test,0,3,1,2);
        Drain();
        Check(rects.SequenceEqual(new PixelRect[]{new(0,0,10,8),new(1,1,8,5),new(0,0,8,10)}));
        Throws<InvalidDataException>(()=>surface.Copy(8,10,test,7,6,2,4));
        Console.WriteLine("PASS framebuffer bounds / coalescing / resize");
        int[] image=[];
        surface.Changed+=()=>surface.Read((pixels,_,_)=>image=pixels.ToArray());
        using var sink=new RfbPixels(surface,(data,w,h)=>{Check(w==1&&h==1&&data.SequenceEqual(new byte[]{9,9}));return [6,5,4,0];});
        sink.Resize(5,1);
        bool Update(int enc,int x,int w,params byte[] blob)=>sink.Update(new MemoryStream(
            [..Wire.Short(x),0,0,..Wire.Short(w),0,1,..Wire.Word(enc),..blob]),1);
        int[] Colors()=>image.Select(c=>c&0xffffff).ToArray();
        Update(0,0,5,[3,2,1,0,4,2,1,0,5,2,1,0,6,2,1,0,7,2,1,0]);
        Check(Colors().SequenceEqual(new[]{0x010203,0x010204,0x010205,0x010206,0x010207}));
        Update(1,1,4,0,0,0,0);
        Check(Colors().SequenceEqual(new[]{0x010203,0x010203,0x010204,0x010205,0x010206}));
        Update(7,0,2,128,1,2,3);Check(Colors()[1]==0x010203);
        Update(7,0,1,144,2,9,9);Check(Colors()[0]==0x040506);
        Update(7,0,2,64,1,1,1,2,3,5,6,7,0x40);Check(Colors()[1]==0x050607);
        Update(7,0,2,64,2,1,2,3,1,1,1);Check(Colors()[1]==0x020304);
        var tight=Zip(Enumerable.Repeat((byte)7,15).ToArray());
        Update(7,0,5,[1,(byte)tight.Length,..tight]);Check(Colors().All(c=>c==0x070707));
        var zrle=Zip([128,9,8,7,4]);
        Update(16,0,5,[..Wire.Word(zrle.Length),..zrle]);Check(Colors().All(c=>c==0x070809));
        Throws<InvalidDataException>(()=>Update(0,4,2));
        Throws<InvalidDataException>(()=>Update(1,0,3,0,4,0,0));
        Throws<InvalidDataException>(()=>Update(6,0,4,255,255,255,255));
        Throws<InvalidDataException>(()=>PixelSurface.Area(8192,8192));
        Check(!Update(-223,0,3));
        Update(7,0,3,128,5,6,7);Check(image.Length==3);
        Console.WriteLine("PASS RFB Raw / overlap CopyRect / Tight palette + gradient + JPEG path / ZRLE / resize");
        int[] Tile(int width,int height,params byte[] payload)
        {
            var view=new PixelSurface();
            using var tiles=new RfbPixels(view,null);
            tiles.Resize(width+2,height+1);
            var z=Zip(payload);
            tiles.Update(new MemoryStream([0,1,0,1,..Wire.Short(width),..Wire.Short(height),..Wire.Word(16),
                ..Wire.Word(z.Length),..z]),1);
            int[] results=[];
            view.Read((frame,w,h)=>{
                Check(frame.Take(w).All(pixel=>pixel==0));
                var inside=new List<int>();
                for(int j=1;j<h;j++)
                {
                    Check(frame[j*w]==0 && frame[(j+1)*w-1]==0);
                    for(int i=1;i<w-1;i++)inside.Add(frame[j*w+i]&0xffffff);
                }
                results=inside.ToArray();
            });
            return results;
        }
        Check(Tile(3,2,128,1,0,0,4,2,0,0,0).SequenceEqual(new[]{1,1,1,1,1,2}));
        Check(Tile(3,2,130,1,0,0,2,0,0,128,3,1,0).SequenceEqual(new[]{1,1,1,1,2,1}));
        Check(Tile(3,2,3,1,0,0,2,0,0,3,0,0,0x18,0x90).SequenceEqual(new[]{1,2,3,3,2,1}));
        Check(Tile(65,1,1,42,0,0,0,3,2,1).SequenceEqual(Enumerable.Repeat(42,64).Append(0x010203)));
        Check(Tile(16,16,128,9,0,0,255,0).All(v=>v==9));
        Throws<InvalidDataException>(()=>Tile(3,2,128,0,0,0,6));
        Throws<InvalidDataException>(()=>Tile(1,1,3,1,0,0,2,0,0,3,0,0,0xc0));
        Console.WriteLine("PASS ZRLE multi-row runs / packed palette / partial tiles / bounds");
    }
}
