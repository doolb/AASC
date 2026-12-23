namespace VirtualDesktopClient.Shared;

/// <summary>一个来源独占一份余量。低速累加仅在同一次手势内生效，取消不把小数送给下一会话。</summary>
internal sealed class PointerMotion
{
    private double fractionX,fractionY;
    internal double X {get;private set;}=.5;
    internal double Y {get;private set;}=.5;
    internal static int Speed(int value)=>value is >=25 and <=300?value:100;
    internal void Reset(bool center=false)
    {
        fractionX=fractionY=0;
        if(center)X=Y=.5;
    }
    internal (int X,int Y) Delta(double dx,double dy,int speed)
    {
        if(!double.IsFinite(dx)||!double.IsFinite(dy)){Reset();return default;}
        double factor=Speed(speed)/100.0;
        int Scale(double value,ref double remainder)
        {
            double scaled=Math.Clamp(value*factor+remainder,-4096,4096);
            int step=(int)scaled;
            remainder=scaled-step;
            return step;
        }
        return (Scale(dx,ref fractionX),Scale(dy,ref fractionY));
    }
    internal (double X,double Y) Advance(double dx,double dy,int speed,double width,double height)
    {
        if(!(width>0&&height>0)||!double.IsFinite(width+height))return (X,Y);
        var delta=Delta(dx,dy,speed);
        X=Math.Clamp(X+delta.X/width,0,1);
        Y=Math.Clamp(Y+delta.Y/height,0,1);
        return (X,Y);
    }
}

internal enum PadResult { None, Point, Tap, StartDrag, EndDrag, Scroll, Zoom }

/// <summary>触控板手势只保存局部坐标和时间，第二指加入即结束拖拽，本轮剩余触点不再触发点击。</summary>
internal sealed class PadGesture
{
    private bool active,multiple,moved,dragging;
    private double startX,startY,lastX,lastY,startCenter,span,scroll,unit;
    private PadResult pair;
    internal int Generation {get;private set;}
    internal bool Active=>active;
    internal bool Dragging=>dragging;
    internal PadResult Cancel()
    {
        Generation++;
        var result=dragging?PadResult.EndDrag:PadResult.None;
        active=multiple=moved=dragging=false;pair=PadResult.None;scroll=0;
        return result;
    }
    internal int Begin(double x,double y,double density)
    {
        Cancel();active=true;
        startX=lastX=x;startY=lastY=y;unit=Math.Clamp(density,1,8);
        return Generation;
    }
    internal PadResult Hold(int generation)
    {
        if(!active||generation!=Generation||multiple||dragging||moved)return PadResult.None;
        dragging=true;
        return PadResult.StartDrag;
    }
    internal (PadResult Kind,double X,double Y) Single(double x,double y)
    {
        if(!active||multiple)return default;
        if(!dragging&&!moved&&Math.Abs(x-startX)+Math.Abs(y-startY)<5*unit)return default;
        moved=true;
        var result=(PadResult.Point,x-lastX,y-lastY);lastX=x;lastY=y;
        return result;
    }
    internal PadResult Second(double center,double distance)
    {
        if(!active||multiple)return PadResult.None;
        multiple=true;span=Math.Max(1,distance);startCenter=lastY=center;
        if(!dragging)return PadResult.None;
        dragging=false;
        return PadResult.EndDrag;
    }
    internal (PadResult Kind,double Value) Pair(double center,double distance,bool zoom)
    {
        if(!active||!multiple)return default;
        if(pair==PadResult.None){
            double separation=Math.Abs(distance-span),dy=Math.Abs(center-startCenter);
            if(zoom&&separation>9*unit&&separation>dy)pair=PadResult.Zoom;
            else if(dy>7*unit)pair=PadResult.Scroll;
            else return default;
        }
        if(pair==PadResult.Zoom)return (pair,Math.Clamp(distance/span,.25,4));
        scroll+=(center-lastY)/(16*unit);lastY=center;
        int steps=Math.Clamp((int)scroll,-8,8);
        scroll=Math.Clamp(scroll-steps,-1,1);
        return steps==0?default:(pair,steps*15);
    }
    internal PadResult Finish()
    {
        bool tap=active&&!dragging&&!moved&&!multiple;
        var end=Cancel();
        return tap?PadResult.Tap:end;
    }
}
