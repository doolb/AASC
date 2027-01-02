using Android.Content;
using Android.Views;

namespace VirtualDesktopClient.Android;

// Surface 保持视频比例，容器多余区域由父视图显示黑边。
internal sealed class AspectSurfaceView : SurfaceView
{
    private int videoWidth;
    private int videoHeight;
    private int rotationDegrees;

    public AspectSurfaceView(Context context) : base(context) { FocusableInTouchMode=true; }
    internal Func<MotionEvent,bool>? CapturedMouse {get;set;}
    internal Action<bool>? CaptureState {get;set;}
    public override void OnPointerCaptureChange(bool captured)
    {
        base.OnPointerCaptureChange(captured);
        CaptureState?.Invoke(captured);
    }
    public override bool OnCapturedPointerEvent(MotionEvent? e)=>
        e!=null&&CapturedMouse?.Invoke(e)==true||base.OnCapturedPointerEvent(e);

    public void SetVideoSize(int width, int height)
    {
        videoWidth = width; videoHeight = height; RequestLayout();
    }

    public void SetRotationDegrees(int degrees)
    {
        rotationDegrees = Shared.VideoRotation.Normalize(degrees);
        RequestLayout();
    }

    protected override void OnMeasure(int widthMeasureSpec, int heightMeasureSpec)
    {
        var width = MeasureSpec.GetSize(widthMeasureSpec); var height = MeasureSpec.GetSize(heightMeasureSpec);
        int vw = rotationDegrees is 90 or 270 ? videoHeight : videoWidth;
        int vh = rotationDegrees is 90 or 270 ? videoWidth : videoHeight;
        if (vw > 0 && vh > 0 && width > 0 && height > 0)
        {
            var scale = Math.Min((double)width / vw, (double)height / vh);
            width = Math.Max(1, (int)Math.Round(vw * scale));
            height = Math.Max(1, (int)Math.Round(vh * scale));
        }
        SetMeasuredDimension(width, height);
    }
}
