using System;
using System.Runtime.InteropServices;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    /// <summary>
    /// 图标在宿主端栅格化为固定的 24×24 预乘 BGRA。避免把任意 ICO、文件路径和跨进程资源
    /// 交给客户端。黑白两次绘制可以同时兼容现代透明图标与仍在使用 AND 掩码的老应用。
    /// </summary>
    internal static class WindowIcon
    {
        private const int Size=WindowCatalog.IconSize, Bytes=Size*Size*4;
        private const uint GetIcon=0x7f, AbortIfHung=2, Block=1, DrawNormal=3;
        private const int ClassIcon=-14, ClassIconSmall=-34;

        internal static string? Read(IntPtr window)
        {
            IntPtr borrowed=IntPtr.Zero;
            if (SendMessageTimeoutW(window,GetIcon,new IntPtr(1),IntPtr.Zero,AbortIfHung|Block,12,out IntPtr reply)!=IntPtr.Zero)
                borrowed=reply;
            if (borrowed==IntPtr.Zero) borrowed=ClassImage(window,ClassIcon);
            if (borrowed==IntPtr.Zero) borrowed=ClassImage(window,ClassIconSmall);
            if (borrowed==IntPtr.Zero) return null;

            // 窗口拥有原始 HICON。只销毁自己的副本。还原 DC 选入的旧位图后才能删除 DIB。
            IntPtr icon=CopyIcon(borrowed);
            if (icon==IntPtr.Zero) return null;
            IntPtr dc=IntPtr.Zero, bitmap=IntPtr.Zero, original=IntPtr.Zero;
            try
            {
                dc=CreateCompatibleDC(IntPtr.Zero);
                if (dc==IntPtr.Zero) return null;
                BitmapInfo info=new BitmapInfo { Size=40, Width=Size, Height=-Size, Planes=1, Bits=32 };
                bitmap=CreateDIBSection(dc,ref info,0,out IntPtr bits,IntPtr.Zero,0);
                if (bitmap==IntPtr.Zero || bits==IntPtr.Zero) return null;
                original=SelectObject(dc,bitmap);
                if (original==IntPtr.Zero) return null;
                byte[] black=new byte[Bytes], white=new byte[Bytes];
                for(int i=0;i<white.Length;i++) white[i]=255;
                if (!Paint(black) || !Paint(white)) return null;
                for(int i=0;i<Bytes;i+=4)
                {
                    int change=Math.Max(0,white[i]-black[i]);
                    int alpha=255-change;
                    // 对异或掩码保持合法的预乘范围。
                    black[i+3]=(byte)Math.Max(alpha,Math.Max(black[i],Math.Max(black[i+1],black[i+2])));
                }
                return Convert.ToBase64String(black);

                bool Paint(byte[] pixels)
                {
                    Marshal.Copy(pixels,0,bits,Bytes);
                    if (!DrawIconEx(dc,0,0,icon,Size,Size,0,IntPtr.Zero,DrawNormal)) return false;
                    GdiFlush();
                    Marshal.Copy(bits,pixels,0,Bytes);
                    return true;
                }
            }
            finally
            {
                if (original!=IntPtr.Zero) SelectObject(dc,original);
                if (bitmap!=IntPtr.Zero) DeleteObject(bitmap);
                if (dc!=IntPtr.Zero) DeleteDC(dc);
                DestroyIcon(icon);
            }
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct BitmapInfo
        {
            public uint Size;
            public int Width, Height;
            public ushort Planes, Bits;
            public uint Compression, ImageBytes, XScale, YScale, Colors, Important;
        }

        private static IntPtr ClassImage(IntPtr window,int index)=>IntPtr.Size==8?
            GetClassLongPtrW(window,index):new IntPtr(GetClassLongW(window,index));
        [DllImport("user32.dll")] private static extern IntPtr GetClassLongPtrW(IntPtr window,int index);
        [DllImport("user32.dll")] private static extern int GetClassLongW(IntPtr window,int index);
        [DllImport("user32.dll")] private static extern IntPtr SendMessageTimeoutW(IntPtr window,uint message,
            IntPtr wparam,IntPtr lparam,uint flags,uint timeout,out IntPtr result);
        [DllImport("user32.dll")] private static extern IntPtr CopyIcon(IntPtr icon);
        [DllImport("user32.dll")] private static extern bool DestroyIcon(IntPtr icon);
        [DllImport("user32.dll")] private static extern bool DrawIconEx(IntPtr dc,int x,int y,IntPtr icon,int width,
            int height,uint step,IntPtr background,uint flags);
        [DllImport("gdi32.dll")] private static extern IntPtr CreateCompatibleDC(IntPtr dc);
        [DllImport("gdi32.dll")] private static extern bool DeleteDC(IntPtr dc);
        [DllImport("gdi32.dll")] private static extern IntPtr CreateDIBSection(IntPtr dc,ref BitmapInfo info,uint colors,
            out IntPtr bits,IntPtr source,uint offset);
        [DllImport("gdi32.dll")] private static extern bool GdiFlush();
        [DllImport("gdi32.dll")] private static extern IntPtr SelectObject(IntPtr dc,IntPtr item);
        [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr item);
    }
}
