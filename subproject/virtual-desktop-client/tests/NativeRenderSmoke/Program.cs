using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows;
using VirtualDesktopClient.Media;
using Vortice.Direct3D11;
using Vortice.DXGI;
using static Vortice.MediaFoundation.MediaFactory;

internal static class Program
{
    [DllImport("user32.dll")] private static extern nint GetDC(nint window);
    [DllImport("user32.dll")] private static extern int ReleaseDC(nint window,nint dc);
    [DllImport("gdi32.dll")] private static extern uint GetPixel(nint dc,int x,int y);
    [DllImport("user32.dll")] private static extern bool GetClientRect(nint window,out Vortice.RawRect rect);
    [DllImport("user32.dll")] private static extern bool ClientToScreen(nint window,ref PointI point);
    [StructLayout(LayoutKind.Sequential)] private struct PointI {public int X,Y;}
    [STAThread] public static void Main(string[] args)
    {
        var app=new Application();var host=new D3D11VideoHost();
        var window=new Window{Content=host,Width=800,Height=620,Left=20,Top=20,Topmost=true,Title="AASC 画面边界验证"};
        window.Loaded+=async(_,_)=>{
            object result;
            try{var checks=await Task.Run(()=>Run(host.VideoHandle));result=new{passed=true,checks};}
            catch(Exception error){result=new{passed=false,error=error.ToString()};Environment.ExitCode=1;}
            File.WriteAllText(args[0],JsonSerializer.Serialize(result));window.Close();
        };
        app.Run(window);
    }
    private static List<object> Run(nint hwnd)
    {
        var checks=new List<object>();MFStartup(false).CheckError();
        try {
            using var renderer=new D3D11VideoPresenter(hwnd);
            // 小尺寸使用手机专用页的可见宽高，同样检查编码填充不进入画面。
            foreach(var size in new[]{(384,216,224),(960,540,544),(1920,1080,1088)})foreach(bool gpu in new[]{false,true}) {
                int width=size.Item1,visibleHeight=size.Item2,codedHeight=size.Item3,pitch=width+32;
                var pixels=new byte[pitch*codedHeight*3/2];
                // 有效画面六条灰阶带；填充行和每行尾部用不同值，错误跨度不能蒙混过关。
                Array.Fill(pixels,(byte)128,pitch*codedHeight,pitch*codedHeight/2);
                for(int y=0;y<codedHeight;y++)for(int x=0;x<pitch;x++)pixels[y*pitch+x]=x>=width?(byte)238:y>=visibleHeight?(byte)16:(byte)(16+40*Math.Min(5,y*6/visibleHeight));
                using var sample=MFCreateSample();using var memory=MFCreateMemoryBuffer(pixels.Length);
                memory.Lock(out nint pointer,out _,out _);try{Marshal.Copy(pixels,0,pointer,pixels.Length);}finally{memory.Unlock();}memory.CurrentLength=pixels.Length;
                using var texture=gpu?renderer.Device.CreateTexture2D(new Texture2DDescription{Width=(uint)width,Height=(uint)codedHeight,MipLevels=1,ArraySize=1,Format=Format.NV12,SampleDescription=new SampleDescription(1,0),Usage=ResourceUsage.Default,BindFlags=BindFlags.None}):null;
                using var surface=texture==null?null:MFCreateDXGISurfaceBuffer(typeof(ID3D11Texture2D).GUID,texture,0,false);
                if(texture!=null){var context=(ID3D11DeviceContext)typeof(D3D11VideoPresenter).GetField("context",System.Reflection.BindingFlags.Instance|System.Reflection.BindingFlags.NonPublic)!.GetValue(renderer)!;memory.Lock(out pointer,out _,out _);try{context.UpdateSubresource(texture,0,null,pointer,(uint)pitch,0);}finally{memory.Unlock();}}
                sample.AddBuffer(surface??memory);
                var layout=VideoFrameLayout.Create(width,codedHeight,width,visibleHeight,pitch);
                for(int frame=0;frame<10;frame++)
                {
                    renderer.Present(sample,layout,request:null,timestamp:frame*333333L,
                        keepProcessing:()=>true,backlogFull:()=>false);
                    Thread.Sleep(35);
                }
                if(renderer.DxgiDecoded!=gpu)throw new Exception("呈现路径与测试输入不一致");
                GetClientRect(hwnd,out var rect);var viewport=VideoViewport.Fit(rect.Right,rect.Bottom,width,visibleHeight);var origin=new PointI();ClientToScreen(hwnd,ref origin);
                nint dc=GetDC(0);var bands=new List<int>();
                try {for(int band=0;band<6;band++){
                    uint color=GetPixel(dc,origin.X+viewport.Left+viewport.Width/2,origin.Y+viewport.Top+(2*band+1)*viewport.Height/12);
                    int red=(int)(color&255),green=(int)((color>>8)&255),blue=(int)((color>>16)&255);
                    if(color==uint.MaxValue||Math.Abs(red-green)>10||Math.Abs(red-blue)>10)throw new Exception("NV12 色度平面错位或取样失败");bands.Add(red);
                }}finally{ReleaseDC(0,dc);}
                if(bands[0]>45||bands[5]<185||bands.Skip(1).Where((v,i)=>v-bands[i]<24).Any())throw new Exception("灰阶带比例或底部区域异常："+string.Join(",",bands));
                checks.Add(new{width,visibleHeight,codedHeight,pitch,gpu,bands,layout=renderer.LayoutDescription});
            }
        }finally{MFShutdown();}
        return checks;
    }
}
