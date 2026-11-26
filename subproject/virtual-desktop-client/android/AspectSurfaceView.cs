using Android.Content;
using Android.Views;

namespace VirtualDesktopClient.Android;

// Surface 保持视频比例，容器多余区域由父视图显示黑边。
internal sealed class AspectSurfaceView : SurfaceView
{
    private int videoWidth;
    private int videoHeight;

    public AspectSurfaceView(Context context) : base(context) { }

    public void SetVideoSize(int width, int height)
    {
        videoWidth = width; videoHeight = height; RequestLayout();
    }

    protected override void OnMeasure(int widthMeasureSpec, int heightMeasureSpec)
    {
        var width = MeasureSpec.GetSize(widthMeasureSpec); var height = MeasureSpec.GetSize(heightMeasureSpec);
        if (videoWidth > 0 && videoHeight > 0 && width > 0 && height > 0)
        {
            var scale = Math.Min((double)width / videoWidth, (double)height / videoHeight);
            width = Math.Max(1, (int)Math.Round(videoWidth * scale));
            height = Math.Max(1, (int)Math.Round(videoHeight * scale));
        }
        SetMeasuredDimension(width, height);
    }
}
