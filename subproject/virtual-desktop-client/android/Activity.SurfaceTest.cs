#if VD_TEST_PROFILE
using Android.Graphics;
using Android.OS;
using Android.Views;

namespace VirtualDesktopClient.Android;

public sealed partial class MainActivity
{
    // 一部分 Android 9 设备的系统截屏对硬解层只给出透明孔洞。只对显式启用的验收会话
    // 检查测试色块，不访问其他窗口、不保存图像，正式包不会编译这个探针。
    private void SampleDirectSurface(DirectSession current)
    {
        string marker=System.IO.Path.Combine(FilesDir!.AbsolutePath,"direct-surface.once");
        if(!File.Exists(marker))return;
        File.Delete(marker);
        surface.PostDelayed(async ()=>{
            if(IsDestroyed || IsFinishing || session!=current || !surface.IsShown)return;
            try
            {
                using var image=Bitmap.CreateBitmap(320,200,Bitmap.Config.Argb8888!);
                using var handler=new Handler(Looper.MainLooper!);
                using var callback=new SampleListener();
                PixelCopy.Request(surface,image,callback,handler);
                int result=await callback.Completed.Task;
                int blue=0,green=0,opaque=0;
                if(result==0)
                {
                    int[] pixels=new int[image.Width*image.Height];
                    image.GetPixels(pixels,0,image.Width,0,0,image.Width,image.Height);
                    foreach(int argb in pixels)
                    {
                        Color color=new(argb);
                        if(color.A>230)opaque++;
                        if(Math.Abs(color.R-20)<15&&Math.Abs(color.G-55)<15&&Math.Abs(color.B-113)<15)blue++;
                        if(Math.Abs(color.R-1)<15&&Math.Abs(color.G-156)<15&&Math.Abs(color.B-116)<15)green++;
                    }
                }
                global::Android.Util.Log.Info("VDValidation",$"surface-sample={result} opaque={opaque} blue={blue} green={green}");
            }
            catch(Exception error){global::Android.Util.Log.Warn("VDValidation","surface-error="+error.GetType().Name);}
        },3500);
    }

    private sealed class SampleListener : Java.Lang.Object, PixelCopy.IOnPixelCopyFinishedListener
    {
        internal TaskCompletionSource<int> Completed {get;}=new(TaskCreationOptions.RunContinuationsAsynchronously);
        public void OnPixelCopyFinished(int copyResult)=>Completed.TrySetResult(copyResult);
    }
}
#endif
