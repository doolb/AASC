using Android.Hardware.Display;
using Android.Media;
using Android.Media.Projection;
using Android.Views;
using Java.Nio;
using Stream=System.IO.Stream;
using VirtualDesktopClient.Native;

namespace VirtualDesktopClient.Android;

// 系统同意令牌只创建一个虚拟显示。每次重配只更换输出 Surface，旧方向的编码包不跨代。
internal static class MobileLanCapture
{
    // 一个系统录屏授权只对应一个虚拟显示。观看者离开后编码器和 Surface 都释放，重连只重新挂接。
    internal sealed class Projection(MediaProjection projection):IDisposable
    {
        private VirtualDisplay? display;
        internal async Task Project(Stream destination,NativeNotice request,
            Func<(int W,int H,int Dpi)> geometry,CancellationToken token)
        {
            var writer=new MobileAvcWriter(destination);
            while(true)
            {
                token.ThrowIfCancellationRequested();
                var size=geometry();
                var (width,height)=Scale(size.W,size.H,request.MaxSize);
                void Attach(Surface surface)
                {
                    token.ThrowIfCancellationRequested();
                    if(display==null)
                    {
                        display=projection.CreateVirtualDisplay("VD 局域网共享",width,height,size.Dpi,DisplayFlags.None,
                            surface,null,null)??throw new InvalidOperationException("系统拒绝本次共享");
                        return;
                    }
                    display.Resize(width,height,size.Dpi);
                    display.Surface=surface;
                }
                await Encode(writer,width,height,request.Fps,request.Bitrate,Attach,()=>geometry()==size,
                    ()=>{if(display!=null)display.Surface=null;},token).ConfigureAwait(false);
            }
        }
        public void Dispose()
        {
            try{display?.Release();}catch(Exception){}
            display?.Dispose();
            display=null;
        }
    }
    private static (int W,int H) Scale(int w,int h,int limit)
    {
        if(w<=0 || h<=0)throw new InvalidDataException("共享范围不正确");
        double scale=Math.Min(1,(double)limit/Math.Max(w,h));
        return (Math.Max(16,(int)(w*scale)&~7),Math.Max(16,(int)(h*scale)&~7));
    }
    private static byte[] Take(ByteBuffer buffer,int count)
    {
        if(count<1 || count>8388608 || buffer.Remaining()<count)throw new InvalidDataException("H.264 数据长度无效");
        byte[] data=new byte[count];
        buffer.Get(data);
        return data;
    }
    private static byte[] Configuration(MediaFormat format)
    {
        using var sps=format.GetByteBuffer("csd-0");
        using var pps=format.GetByteBuffer("csd-1");
        if(sps==null)return [];
        byte[] first=Take(sps,sps.Remaining());
        return pps==null?first:[..first,..Take(pps,pps.Remaining())];
    }

    // 生产模式接收投影 Surface。测试模式只接收本进程绘制的合成 Surface。
    internal static async Task Encode(MobileAvcWriter writer,int w,int h,int fps,int rate,
        Action<Surface> attach,Func<bool> current,Action detach,CancellationToken token)
    {
        const string mime="video/avc";
        const int surfaceFormat=0x7f000789;
        using var format=MediaFormat.CreateVideoFormat(mime,w,h)!;
        format.SetInteger("color-format",surfaceFormat);
        format.SetInteger("bitrate",rate);
        format.SetInteger("frame-rate",fps);
        format.SetFloat("max-fps-to-encoder",fps);
        format.SetInteger("i-frame-interval",1);
        using var codec=MediaCodec.CreateEncoderByType(mime)??throw new InvalidOperationException("没有可用的 H.264 编码器");
        codec.Configure(format,null,null,MediaCodecConfigFlags.Encode);
        using var surface=codec.CreateInputSurface()??throw new IOException("编码器没有提供输入面");
        using var info=new MediaCodec.BufferInfo();
        codec.Start();
        try
        {
            await writer.Format(w,h,token).ConfigureAwait(false);
            attach(surface);
            bool configured=false;
            while(current())
            {
                token.ThrowIfCancellationRequested();
                int index=codec.DequeueOutputBuffer(info,30000);
                if(index==(int)MediaCodecInfoState.OutputFormatChanged)
                {
                    using var actual=codec.OutputFormat;
                    byte[] init=Configuration(actual);
                    if(init.Length>0)
                    {
                        await writer.Packet(init,0,true,false,token).ConfigureAwait(false);
                        configured=true;
                    }
                    continue;
                }
                if(index<0)continue;
                byte[] bytes=[];
                try
                {
                    if((info.Flags&MediaCodecBufferFlags.EndOfStream)!=0)
                        throw new IOException("编码器已停止输出");
                    if(info.Size==0)continue;
                    using var buffer=codec.GetOutputBuffer(index)??throw new IOException("无法读取编码结果");
                    buffer.Position(info.Offset);
                    bytes=Take(buffer,info.Size);
                }
                finally{codec.ReleaseOutputBuffer(index,false);}
                if(!current())break;
                bool config=(info.Flags&MediaCodecBufferFlags.CodecConfig)!=0;
                bool key=(info.Flags&MediaCodecBufferFlags.KeyFrame)!=0;
                if(config && configured)continue;
                if(config)configured=true;
                if(!configured)throw new InvalidDataException("编码器未提供 H.264 解码配置");
                await writer.Packet(bytes,info.PresentationTimeUs,config,key,token).ConfigureAwait(false);
            }
        }
        finally
        {
            try{detach();}catch(Exception){}
            try{codec.Stop();}catch(Exception){}
            try{surface.Release();}catch(Exception){}
            codec.Release();
        }
    }
}
