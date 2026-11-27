using System;
using System.Runtime.InteropServices;
using System.Text;

// 系统路由测试仅在隔离代理会话使用；发送前确认前台窗口和实际命中目标。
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
    [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
    [StructLayout(LayoutKind.Sequential)] public struct MouseInput { public int X,Y;public uint Data,Flags,Time;public UIntPtr Extra; }
    [StructLayout(LayoutKind.Sequential)] public struct Input { public uint Type;public MouseInput Mouse; }
    [DllImport("user32.dll",SetLastError=true)] public static extern uint SendInput(uint count,Input[] inputs,int size);
    public static void RealMove(IntPtr parent,IntPtr window,int x,int y){
        Point point=new Point{X=x,Y=y};
        if(!ClientToScreen(window,ref point))throw new InvalidOperationException("ClientToScreen failed");
        long hit=SendMessage(window,0x84,IntPtr.Zero,new IntPtr((point.Y<<16)|(point.X&65535))).ToInt64();
        if(hit!=1)throw new InvalidOperationException("Video hit test must be HTCLIENT (1), actual="+hit);
        if(GetForegroundWindow()!=parent||WindowFromPoint(point)!=window)throw new InvalidOperationException("Video is not the foreground pointer target");
        if(!SetCursorPos(point.X,point.Y))throw new InvalidOperationException("SetCursorPos failed");
        System.Threading.Thread.Sleep(120);
    }
    public static void RealClick(IntPtr parent,IntPtr window,int x,int y,uint down,uint up){
        RealMove(parent,window,x,y);
        // 一个批次保证按下后必有抬起，且输入走系统路由而非绕过命中的 SendMessage。
        Input[] inputs={new Input{Mouse=new MouseInput{Flags=down}},new Input{Mouse=new MouseInput{Flags=up}}};
        if(SendInput(2,inputs,Marshal.SizeOf(typeof(Input)))!=2)throw new InvalidOperationException("SendInput failed");
        System.Threading.Thread.Sleep(80);
    }
    public static void Wheel(IntPtr window,int x,int y,bool horizontal){Point point=new Point{X=x,Y=y};ClientToScreen(window,ref point);SendMessage(window,horizontal?0x20e:0x20a,new IntPtr(120<<16),new IntPtr((point.Y<<16)|(point.X&65535)));}
    public static void ExtraButton(IntPtr window,int message,int x,int y,int button){SendMessage(window,message,new IntPtr(button<<16),new IntPtr((y<<16)|(x&65535)));}
    public static void Mouse(IntPtr window,int message,int x,int y){SendMessage(window,message,IntPtr.Zero,new IntPtr((y<<16)|(x&65535)));}
    public static void Key(IntPtr window,int message,int key){SendMessage(window,message,new IntPtr(key),IntPtr.Zero);}
}
