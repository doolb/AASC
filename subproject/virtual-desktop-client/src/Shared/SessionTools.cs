namespace VirtualDesktopClient.Shared;

/// <summary>只保存吸边方向和归一化高度。按钮尺寸由实际布局提供，旋转和缩放不沿用旧屏幕的坐标。</summary>
internal sealed record SessionTools(bool Right=true,double Height=.36,int Visibility=0,bool GuideDone=false)
{
    internal static readonly string[] Modes=["始终显示","映射开启时隐藏","始终隐藏"];
    internal const string Guide="拖动浮动入口后会吸附在左右边缘，点按打开控制中心。隐藏后仍可使用固定按钮。\n\n在画面空白处双指开合缩放。右键可在键鼠工具中点按，或启用映射的右键模式。\n\n打开键鼠工具，启用按键映射并添加按键。编辑时不会向远端发送按键。仅观看会释放输入，画面仍可继续播放。";
    internal SessionTools Validated()=>this with {
        Height=double.IsFinite(Height)?Math.Clamp(Height,0,1):.36,
        Visibility=Visibility is >=0 and <=2?Visibility:0
    };
    internal static bool ShowFixed(bool active, bool small, bool drawer, bool floating) =>
        active && !small && !drawer && !floating;
    internal bool Show(bool mapping,bool editing)=>!editing&&Visibility!=2&&(Visibility!=1||!mapping);
    internal (double X,double Y) Place(double width,double height)=>(
        Right?Space(width):0,Space(height)*Validated().Height);
    internal SessionTools Snap(double x,double y,double width,double height)=>this with {
        Right=width>0&&double.IsFinite(x)?x>=width/2:Right,
        Height=height>0&&double.IsFinite(y)?Math.Clamp(y/height,0,1):Validated().Height
    };
    private static double Space(double value)=>double.IsFinite(value)?Math.Max(0,value):0;
}
