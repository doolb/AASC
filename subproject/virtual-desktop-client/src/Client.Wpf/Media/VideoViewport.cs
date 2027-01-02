namespace VirtualDesktopClient.Media;

/// <summary>呈现器与鼠标共同使用客户区物理像素，避免 DPI 和取整方式不同导致偏移。</summary>
internal readonly record struct VideoViewport(int Left,int Top,int Width,int Height)
{
    public static VideoViewport Fit(int clientWidth,int clientHeight,int videoWidth,int videoHeight,int rotationDegrees=0)
    {
        if(clientWidth<=0||clientHeight<=0||videoWidth<=0||videoHeight<=0)return default;
        if(Shared.VideoRotation.Normalize(rotationDegrees) is 90 or 270)(videoWidth,videoHeight)=(videoHeight,videoWidth);
        double scale=Math.Min((double)clientWidth/videoWidth,(double)clientHeight/videoHeight);
        int width=Math.Max(1,(int)(videoWidth*scale)),height=Math.Max(1,(int)(videoHeight*scale));
        return new((clientWidth-width)/2,(clientHeight-height)/2,width,height);
    }
    public bool Map(int px,int py,bool dragging,out float x,out float y)
    {
        x=y=0;if(Width<=0||Height<=0)return false;
        bool inside=px>=Left&&px<Left+Width&&py>=Top&&py<Top+Height;
        if(!inside&&!dragging)return false;
        x=(float)Math.Clamp((double)(px-Left)/Math.Max(1,Width-1),0,1);
        y=(float)Math.Clamp((double)(py-Top)/Math.Max(1,Height-1),0,1);
        return true;
    }
}
