using VirtualDesktopClient.Media;
int checks=0;
void Check(bool condition,string label){if(!condition)throw new Exception(label);checks++;}
// 多种物理像素尺寸涵盖常见 DPI 缩放、竖屏和控制面板展开后的剩余区域。
foreach((int w,int h) in new[]{(1920,1080),(1280,1024),(720,1280),(801,599),(1543,997),(1,1)}){
    VideoViewport viewport=VideoViewport.Fit(w,h,1920,1080);
    Check(viewport.Width<=w&&viewport.Height<=h,"画面不能超出视口");
    Check(viewport.Map(viewport.Left,viewport.Top,false,out float x,out float y)&&x==0&&y==0,"左上角");
    Check(viewport.Map(viewport.Left+viewport.Width-1,viewport.Top+viewport.Height-1,false,out x,out y),"右下角有效");
    if(viewport.Width>1&&viewport.Height>1)Check(x==1&&y==1,"右下角完整归一化");
    Check(!viewport.Map(viewport.Left-1,viewport.Top,false,out _,out _),"黑边不能点击");
    Check(!viewport.Map(viewport.Left+viewport.Width,viewport.Top,false,out _,out _),"右边界半开区间");
    Check(viewport.Map(-100,-100,true,out x,out y)&&x==0&&y==0,"拖出画面可释放");
    Check(viewport.Map(w+100,h+100,true,out x,out y)&&x==1&&y==1,"右下拖出钳制");
}
Check(!VideoViewport.Fit(0,1,1920,1080).Map(0,0,true,out _,out _),"零宽不可输入");
Check(!VideoViewport.Fit(100,100,0,1080).Map(0,0,true,out _,out _),"未知视频尺寸不可输入");
Console.WriteLine($"Native input geometry: {checks} passed");
