using Android.Graphics;
using Android.Hardware.Display;
using Android.Media;
using Android.Media.Projection;
using Android.Views;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

/// <summary>单个系统录屏令牌只创建一次虚拟显示，旋转时替换输出面。每次只取最新图像，避免堆积旧画面。</summary>
internal sealed class MobileShareCapture(MediaProjection projection,MobileShareLink link,Action<string> fail) : IDisposable
{
    private readonly object gate=new();
    private readonly CancellationTokenSource ending=new();
    private VirtualDisplay? display;
    private ImageReader? reader;
    private int width,height;
    public void Resize(int sourceWidth,int sourceHeight,int density)
    {
        double scale=Math.Min(1,960d/Math.Max(sourceWidth,sourceHeight));
        int w=Math.Clamp((int)(sourceWidth*scale),1,960),h=Math.Clamp((int)(sourceHeight*scale),1,960);
        lock(gate){
            if(ending.IsCancellationRequested||width==w&&height==h)return;
            var next=ImageReader.NewInstance(w,h,(ImageFormatType)(int)Format.Rgba8888,3)!;
            try{
                if(display==null){
                    display=projection.CreateVirtualDisplay("VD 本次手机共享",w,h,density,DisplayFlags.None,next.Surface,null,null)
                        ??throw new InvalidOperationException();
                }else{
                    display.Resize(w,h,density);
                    display.Surface=next.Surface;
                }
            }catch(Exception){next.Close();throw;}
            var previous=reader;reader=next;width=w;height=h;previous?.Close();
        }
    }
    public void Start()=>_=Task.Run(async()=>{
        try{
            while(!ending.IsCancellationRequested){
                byte[]? jpeg=Latest();
                if(jpeg!=null&&!ending.IsCancellationRequested)await link.WriteAsync(1,jpeg);
                await Task.Delay(200,ending.Token);
            }
        }catch(OperationCanceledException)when(ending.IsCancellationRequested){}
        catch(Exception){if(!ending.IsCancellationRequested)fail("当前设备无法继续采集画面，已停止共享");}
    });
    private byte[]? Latest()
    {
        int w,h;byte[] pixels;
        lock(gate){
            using var image=reader?.AcquireLatestImage();
            if(image==null)return null;
            try{
                var plane=image.GetPlanes()![0];var source=plane.Buffer!;
                w=image.Width;h=image.Height;
                int bytes=checked(w*4),stride=plane.RowStride;
                if(plane.PixelStride!=4||w<1||w>960||h<1||h>960||stride<bytes||stride>16384)
                    throw new InvalidDataException();
                // 整行对齐并不代表尾行也有填充，仅读取到最后一个有效像素。
                pixels=new byte[checked(stride*(h-1)+bytes)];
                source.Get(pixels);
                if(stride!=bytes)for(int y=1;y<h;y++)Buffer.BlockCopy(pixels,y*stride,pixels,y*bytes,bytes);
            }finally{image.Close();}
        }
#if VD_TEST_PROFILE
        // 真机授权限独立验收页。只允许内侧四块全色样本进入 JPEG，其他内容一律丢弃。
        if(link.ValidationPattern&&!SharePattern.TrySelect(ref pixels,ref w,ref h))return null;
#endif
        using var bitmap=Bitmap.CreateBitmap(w,h,Bitmap.Config.Argb8888!)!;
        using var buffer=Java.Nio.ByteBuffer.Wrap(pixels);
        bitmap.CopyPixelsFromBuffer(buffer);
        using var jpeg=new MemoryStream();
        if(!bitmap.Compress(Bitmap.CompressFormat.Jpeg!,65,jpeg))throw new InvalidDataException();
        if(jpeg.Length>524288){
            jpeg.SetLength(0);
            if(!bitmap.Compress(Bitmap.CompressFormat.Jpeg!,38,jpeg)||jpeg.Length>524288)throw new InvalidDataException();
        }
        return jpeg.ToArray();
    }
    public void Dispose()
    {
        ending.Cancel();
        lock(gate){
            try{display?.Release();}finally{reader?.Close();display=null;reader=null;}
        }
    }
}
