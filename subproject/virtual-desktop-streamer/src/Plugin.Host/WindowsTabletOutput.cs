using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace Aasc.Streamer.Plugin.Host
{
    /// <summary>只对本进程所在的单屏交互桌面提供触摸。不会切换桌面、模拟鼠标或更改系统设置。</summary>
    internal sealed class WindowsTabletOutput : ITabletOutput
    {
        private const uint Contact=0x0006,Down=0x10000,Move=0x20000,Up=0x40000,Cancelled=0x8000;
        private bool initialized;
        private int width,height,orientation;

        [StructLayout(LayoutKind.Sequential)]
        internal struct Point { internal int X,Y; }
        [StructLayout(LayoutKind.Sequential)]
        internal struct Pointer
        {
            internal uint Type,Id,Frame,Flags;
            internal IntPtr Device,Window;
            internal Point Position,Himetric,Raw,HimetricRaw;
            internal uint Time,History;
            internal int Input;
            internal uint KeyState;
            internal ulong Counter;
            internal uint Change;
        }
        [StructLayout(LayoutKind.Sequential)]
        internal struct Touch
        {
            internal Pointer Pointer;
            internal uint Flags,Mask;
            internal int Left,Top,Right,Bottom,RawLeft,RawTop,RawRight,RawBottom;
            internal uint Orientation,Pressure;
        }

        [DllImport("user32.dll")] private static extern int GetSystemMetrics(int index);
        [DllImport("user32.dll")] private static extern IntPtr OpenInputDesktop(uint flags,bool inherit,uint access);
        [DllImport("user32.dll")] private static extern bool CloseDesktop(IntPtr desktop);
        [DllImport("user32.dll",CharSet=CharSet.Unicode)]
        private static extern bool GetUserObjectInformation(IntPtr handle,int index,StringBuilder value,int bytes,out int needed);
        [DllImport("user32.dll",SetLastError=true)]
        private static extern bool InitializeTouchInjection(uint count,uint feedback);
        [DllImport("user32.dll",SetLastError=true)]
        private static extern bool InjectTouchInput(uint count,[In] Touch[] contacts);

        public bool Available
        {
            get
            {
                if(Environment.OSVersion.Platform!=PlatformID.Win32NT||!Environment.UserInteractive||
                    Environment.OSVersion.Version<new Version(6,2)||GetSystemMetrics(80)!=1)return false;
                IntPtr desktop=OpenInputDesktop(0,false,1);
                if(desktop==IntPtr.Zero)return false;
                try{
                    var name=new StringBuilder(128);
                    return GetUserObjectInformation(desktop,2,name,name.Capacity*2,out _)&&
                        string.Equals(name.ToString(),"Default",StringComparison.OrdinalIgnoreCase);
                }finally{CloseDesktop(desktop);}
            }
        }

        private static int Find(int[] points,int id)
        {
            for(int i=0;i<points.Length;i+=3)if(points[i]==id)return i;
            return -1;
        }

        // 触点帧包含仍按住的指针及本次离开的指针。UP 必须使用上次实际提交的像素位置。
        internal static Touch[] Frame(int[] before,int[] after,int w,int h,bool cancel)
        {
            int count=after.Length/3;
            for(int i=0;i<before.Length;i+=3)if(Find(after,before[i])<0)count++;
            var result=new Touch[count];
            int index=0;
            for(int id=1;id<=10;id++){
                int previous=Find(before,id),current=Find(after,id);
                if(previous<0&&current<0)continue;
                int[] points=current<0?before:after;
                int offset=current<0?previous:current;
                uint flags=current<0?Up|(cancel?Cancelled:0):Contact|(previous<0?Down:Move);
                result[index++].Pointer=new Pointer{Type=2,Id=(uint)id,Flags=flags,Position=new Point{
                    X=(int)(((long)points[offset+1]*(w-1)+32767)/65535),
                    Y=(int)(((long)points[offset+2]*(h-1)+32767)/65535)}};
            }
            return result;
        }

        public void Send(int[] before,int[] after,bool cancel)
        {
            if(!Available)throw new InvalidOperationException("touch_desktop_unavailable");
            byte[] mode=DisplayTopology.Mode(null,-1)??throw new InvalidOperationException("touch_display_unavailable");
            int w=BitConverter.ToInt32(mode,172),h=BitConverter.ToInt32(mode,176),rotation=BitConverter.ToInt32(mode,84);
            if(w<=0||h<=0||before.Length!=0&&(width!=w||height!=h||orientation!=rotation))
                throw new InvalidOperationException("touch_display_changed");
            width=w;height=h;orientation=rotation;
            if(!initialized){
                if(!InitializeTouchInjection(10,1))throw new InvalidOperationException("touch_init_failed");
                initialized=true;
            }
            var frame=Frame(before,after,w,h,cancel);
            if(InjectTouchInput((uint)frame.Length,frame))return;
            // 系统分配时间戳时，极近的两次调用可能重合。按 API 要求仅重试这一帧一次。
            if(Marshal.GetLastWin32Error()==21){
                Thread.Sleep(1);
                if(Available&&InjectTouchInput((uint)frame.Length,frame))return;
            }
            throw new InvalidOperationException("touch_delivery_failed");
        }
    }
}
