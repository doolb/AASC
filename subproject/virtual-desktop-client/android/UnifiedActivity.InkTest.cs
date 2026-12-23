#if VD_TEST_PROFILE
using Android.Graphics;
using Android.Views;
using SystemClock=Android.OS.SystemClock;

namespace VirtualDesktopClient.Android;

// 限定独立包的合成会话。直接向本包批注层分发手势，只检查内存中的透明笔迹，不读取视频或系统屏幕。
public sealed partial class UnifiedActivity
{
    private async Task ProbeInkAsync(string room)
    {
        var ink=annotations!;
        RequireTest(ink.Supported&&CanControl);
        var layer=Enumerable.Range(0,pluginVideoArea.ChildCount)
            .Select(index=>pluginVideoArea.GetChildAt(index)).OfType<InkLayer>().Single();
        ink.Join(room);
        await WaitForTest(()=>ink.Joined&&layer.Width>0&&layer.Height>0&&layer.Visibility==ViewStates.Visible);
        Record("ink joined");
        float oldX=pluginSurface.ScaleX,oldY=pluginSurface.ScaleY;
        try{
            pluginSurface.ScaleX=pluginSurface.ScaleY=.75f;
            float width=pluginSurface.Width*.75f,height=pluginSurface.Height*.75f;
            RequireTest(width>32&&height>32);
            float X(float x)=>pluginSurface.GetX()+pluginSurface.Width*.125f+x*width;
            float Y(float y)=>pluginSurface.GetY()+pluginSurface.Height*.125f+y*height;
            long start=SystemClock.UptimeMillis();
            void Emit(MotionEventActions action,float x){
                CheckIdle();
                using var touch=MotionEvent.Obtain(start,SystemClock.UptimeMillis(),action,X(x),Y(.25f),MetaKeyStates.None)!;
                RequireTest(layer.DispatchTouchEvent(touch));
            }
            ink.SetDrawing(true,true);
            RequireTest(ink.Drawing&&!CanControl);
            Input("KeyDown",65);Input("KeyUp",65);
            Emit(MotionEventActions.Down,-.05f);Emit(MotionEventActions.Up,-.05f);
            Emit(MotionEventActions.Down,.25f);Emit(MotionEventActions.Up,.5f);
            Record("ink sent");
            await WaitForTest(()=>ink.Marks.Count>=3);
            Record("ink received");
            RequireTest(ink.Marks.Select(line=>line.Author).Distinct().Count()==2);

            // 只画批注 View 自身。复用同一缓冲并清除旧像素，验证坐标、只清自己的线和对端自动过期。
            using var buffer=Bitmap.CreateBitmap(layer.Width,layer.Height,Bitmap.Config.Argb8888!)!;
            using var canvas=new Canvas(buffer);
            bool Pixel(float x,float y)=>((uint)buffer.GetPixel((int)X(x),(int)Y(y))>>24)!=0;
            void CheckPixels(bool local,bool remote){
                CheckIdle();buffer.EraseColor(Color.Transparent);layer.Draw(canvas);
                RequireTest(Pixel(.375f,.25f)==local&&Pixel(.75f,.75f)==remote);
            }
            CheckPixels(true,true);
            ink.Clear();
            await WaitForTest(()=>ink.Marks.Count==1,2500);
            CheckPixels(false,true);
            Record("ink cleared");
            long deadline=ink.Marks[0].Until;
            await WaitForTest(()=>ink.Marks.Count==0,6200);
            long late=Environment.TickCount64-deadline;
            Record("ink expiry "+late);
            RequireTest(late>=0&&late<=700);
            CheckPixels(false,false);
        }finally{
            pluginSurface.ScaleX=oldX;pluginSurface.ScaleY=oldY;
            ink.Leave();
        }
        RequireTest(CanControl&&!ink.Joined&&!ink.Drawing&&ink.Room.Length==0);
        Record("ink checked");
    }
}
#endif
