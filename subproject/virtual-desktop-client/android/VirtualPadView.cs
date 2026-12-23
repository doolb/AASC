using Android.Content;
using Android.Graphics;
using Android.Views;

namespace VirtualDesktopClient.Android;

// 手柄控件支持摇杆和按键同时触摸，不依赖屏幕方向。
internal sealed class VirtualPadView : View
{
    private readonly Paint paint = new() { AntiAlias = true, TextSize = 28, TextAlign = Paint.Align.Center };
    private int leftPointer = -1, rightPointer = -1;
    public Action<short, short, short, short, short, byte, byte>? Changed { get; set; }
    public void Reset(){leftPointer=rightPointer=-1;Changed?.Invoke(0,0,0,0,0,0,0);Invalidate();}
    public VirtualPadView(Context context) : base(context) { }
    private float Radius => Math.Min(Width, Height) * .095f;
    private bool mirror;
    public bool Mirror {get=>mirror;set{mirror=value;Reset();}}
    private (float X,float Y) Position(string key)
    {
        var point=BasePosition(key);return mirror?(Width-point.X,point.Y):point;
    }
    private (float X, float Y) BasePosition(string key) => key switch
    {
        "L" => (Width * .16f, Height * .72f), "R" => (Width * .60f, Height * .72f), "A" => (Width * .84f, Height * .78f),
        "B" => (Width * .92f, Height * .65f), "X" => (Width * .76f, Height * .65f),
        "Y" => (Width * .84f, Height * .52f), "LB" => (Width * .11f, Height * .25f),
        "RB" => (Width * .89f, Height * .25f), "LT" => (Width * .24f, Height * .25f),
        "RT" => (Width * .76f, Height * .25f), "START" => (Width * .56f, Height * .32f),
        "BACK" => (Width * .44f, Height * .32f), "↑" => (Width * .35f, Height * .56f),
        "↓" => (Width * .35f, Height * .82f), "←" => (Width * .28f, Height * .69f), "→" => (Width * .42f, Height * .69f), _ => (0, 0)
    };
    private static readonly string[] Names = { "L", "R", "A", "B", "X", "Y", "LB", "RB", "LT", "RT", "START", "BACK", "↑", "↓", "←", "→" };
    protected override void OnDraw(Canvas canvas)
    {
        base.OnDraw(canvas);
        foreach (var name in Names)
        {
            var (x, y) = Position(name); paint.Color = Color.Argb(110, 25, 25, 25); canvas.DrawCircle(x, y, Radius, paint);
            paint.Color = Color.White; canvas.DrawText(name, x, y + paint.TextSize / 3, paint);
        }
    }
    private bool Hit(string key, float x, float y)
    {
        var p = Position(key); var dx = x - p.X; var dy = y - p.Y;
        return dx * dx + dy * dy <= Radius * Radius * 1.8f;
    }
    public override bool OnTouchEvent(MotionEvent? e)
    {
        if (e == null) return false;
        if (e.ActionMasked == MotionEventActions.Down && !Names.Any(name => Hit(name, e.GetX(), e.GetY()))) return false;
        if(e.ActionMasked==MotionEventActions.Down)Parent?.RequestDisallowInterceptTouchEvent(true);
        if(e.ActionMasked is MotionEventActions.Up or MotionEventActions.Cancel)Parent?.RequestDisallowInterceptTouchEvent(false);
        if (e.ActionMasked is MotionEventActions.Down or MotionEventActions.PointerDown)
        {
            var index = e.ActionIndex; var id = e.GetPointerId(index); var x = e.GetX(index); var y = e.GetY(index);
            if (leftPointer < 0 && Hit("L", x, y)) leftPointer = id;
            else if (rightPointer < 0 && Hit("R", x, y)) rightPointer = id;
        }
        if (e.ActionMasked is MotionEventActions.Up or MotionEventActions.PointerUp)
        {
            var id = e.GetPointerId(e.ActionIndex); if (id == leftPointer) leftPointer = -1; if (id == rightPointer) rightPointer = -1;
        }
        if (e.ActionMasked == MotionEventActions.Cancel) leftPointer = rightPointer = -1;
        int flags = 0; short lx = 0, ly = 0, rx = 0, ry = 0; byte lt = 0, rt = 0;
        for (var i = 0; i < e.PointerCount; i++)
        {
            if ((e.ActionMasked is MotionEventActions.Up or MotionEventActions.PointerUp) && i == e.ActionIndex) continue;
            if (e.ActionMasked == MotionEventActions.Cancel) continue;
            var x = e.GetX(i); var y = e.GetY(i);
            var id = e.GetPointerId(i);
            if (id == leftPointer)
            {
                var center = Position("L"); lx = (short)(Math.Clamp((x - center.X) / Radius, -1, 1) * short.MaxValue);
                ly = (short)(-Math.Clamp((y - center.Y) / Radius, -1, 1) * short.MaxValue);
                continue;
            }
            if (id == rightPointer)
            {
                var center = Position("R"); rx = (short)(Math.Clamp((x - center.X) / Radius, -1, 1) * short.MaxValue);
                ry = (short)(-Math.Clamp((y - center.Y) / Radius, -1, 1) * short.MaxValue);
                continue;
            }
            if (Hit("A", x, y)) flags |= 4096;
            if (Hit("B", x, y)) flags |= 8192;
            if (Hit("X", x, y)) flags |= 16384;
            if (Hit("Y", x, y)) flags |= 32768;
            if (Hit("LB", x, y)) flags |= 256;
            if (Hit("RB", x, y)) flags |= 512;
            if (Hit("START", x, y)) flags |= 16;
            if (Hit("BACK", x, y)) flags |= 32;
            if (Hit("↑", x, y)) flags |= 1;
            if (Hit("↓", x, y)) flags |= 2;
            if (Hit("←", x, y)) flags |= 4;
            if (Hit("→", x, y)) flags |= 8;
            if (Hit("LT", x, y)) lt = 255;
            if (Hit("RT", x, y)) rt = 255;
        }
        Changed?.Invoke(unchecked((short)flags), lx, ly, rx, ry, lt, rt);
        return true;
    }
}
