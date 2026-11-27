using System;
using System.Runtime.InteropServices;
using System.Text;

// 测试工具只向指定客户端的 NativeVideo 子窗口发送消息，不注入系统鼠标点击。
public static class NativeInputProbe
{
    public delegate bool EnumChild(IntPtr window,IntPtr parameter);
    [StructLayout(LayoutKind.Sequential)] public struct Rect {public int Left,Top,Right,Bottom;}
    [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr parent,EnumChild callback,IntPtr data);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr window,StringBuilder text,int max);
    [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr window,out Rect rect);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr window,int message,IntPtr wParam,IntPtr lParam);
    public static IntPtr Find(IntPtr parent){IntPtr result=IntPtr.Zero;EnumChildWindows(parent,delegate(IntPtr child,IntPtr ignored){StringBuilder text=new StringBuilder(128);GetWindowText(child,text,128);if(text.ToString()=="NativeVideo")result=child;return true;},IntPtr.Zero);return result;}
    [StructLayout(LayoutKind.Sequential)] public struct Point {public int X,Y;}
    [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr window,ref Point point);
    public static void Wheel(IntPtr window,int x,int y,bool horizontal){Point point=new Point{X=x,Y=y};ClientToScreen(window,ref point);SendMessage(window,horizontal?0x20e:0x20a,new IntPtr(120<<16),new IntPtr((point.Y<<16)|(point.X&65535)));}
    public static void ExtraButton(IntPtr window,int message,int x,int y,int button){SendMessage(window,message,new IntPtr(button<<16),new IntPtr((y<<16)|(x&65535)));}
    public static void Mouse(IntPtr window,int message,int x,int y){SendMessage(window,message,IntPtr.Zero,new IntPtr((y<<16)|(x&65535)));}
    public static void Key(IntPtr window,int message,int key){SendMessage(window,message,new IntPtr(key),IntPtr.Zero);}
}
