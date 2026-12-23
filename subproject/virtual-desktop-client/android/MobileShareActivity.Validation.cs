#if VD_TEST_PROFILE
using Android.Content;
using Android.Graphics;
using Android.Views;
using Android.Widget;
using System.Net;
using System.Net.Sockets;
using System.Text;

namespace VirtualDesktopClient.Android;

// 以下私有验收入口仅编入独立包，不能用外部 Intent 启动共享或指定服务地址。
public sealed partial class UnifiedActivity
{
    private bool OpenShareProbe()
    {
        if(PackageName!="com.aasc.virtualdesktopclient.validation"||
            !File.Exists(System.IO.Path.Combine(FilesDir!.AbsolutePath,"vd-share-probe")))return false;
        StartActivity(new Intent(this,typeof(MobileShareActivity)));
        return true;
    }
}

public sealed partial class MobileShareActivity
{
    private bool probeRunning;
    private static void MarkProbe(string phase)=>global::Android.Util.Log.Info("VDShareProbe",phase);
    private async void BeginShareProbe()
    {
        if(PackageName!="com.aasc.virtualdesktopclient.validation")return;
        string path=System.IO.Path.Combine(FilesDir!.AbsolutePath,"vd-share-probe");
        if(!File.Exists(path))return;
        string phase="start";
        try{
            var args=File.ReadAllText(path).Trim().Split(' ');File.Delete(path);
            if(args.Length!=2||!int.TryParse(args[0],out int testPort)||testPort is <1024 or >65535||
                args[1].Length!=32||!args[1].All(char.IsAsciiHexDigitLower))return;
            probeRunning=true;
            using var timeout=new CancellationTokenSource(75000);
            using var bridge=new TcpClient();
            await bridge.ConnectAsync(IPAddress.Loopback,testPort,timeout.Token);
            using var stream=bridge.GetStream();
            async Task Notify(string text)=>await stream.WriteAsync(Encoding.ASCII.GetBytes(text+"\n"),timeout.Token);
            using var reader=new StreamReader(stream,Encoding.ASCII,false,1024,true);
            await Notify(args[1]);
            while(!active||!HasWindowFocus)await Task.Delay(100,timeout.Token);
            phase="join";
            var values=(await reader.ReadLineAsync(timeout.Token))?.Split(' ');
            if(values?.Length!=2||!int.TryParse(values[0],out int number)||number is <1024 or >65535)throw new InvalidDataException();
            host.Text="127.0.0.1";port.Text=number.ToString();invite.Text=values[1];
            mic.Checked=overlay.Checked=false;
            var connecting=ConnectAsync();
            var guest=link??throw new InvalidOperationException();
            guest.ValidationPattern=true;
            while(!connecting.IsCompleted&&guest.Code.Length==0)await Task.Delay(100,timeout.Token);
            if(guest.Code.Length!=6)throw new InvalidDataException();
            await Notify("compare "+guest.Code);
            await connecting;
            if(link!=guest||!guest.Active||!active||!HasWindowFocus)throw new InvalidOperationException();
            phase="approve";
            if(await reader.ReadLineAsync(timeout.Token)!="ask"||!HasWindowFocus||!active||mic.Checked||overlay.Checked)
                throw new InvalidOperationException();
            await Notify("prompt");
            approve.PerformClick();
            while(asking&&link==guest)await Task.Delay(100,timeout.Token);
            if(!started||link!=guest)throw new InvalidDataException();
            phase="sharing";
            await Notify("sharing");
            long end=Environment.TickCount64+18000;
            while(link==guest&&Environment.TickCount64<end)await Task.Delay(150,timeout.Token);
            if(link==guest){FinishSession("验收限时结束");throw new TimeoutException();}
            await Notify("stopped");
            MarkProbe("stopped");
        }catch(Exception ex){
            MarkProbe("failed "+phase+" "+ex.GetType().Name);
            if(!destroyed)FinishSession("独立验收已结束");
        }finally{probeRunning=false;}
    }
    public override bool DispatchTouchEvent(MotionEvent? ev)
    {
        if(probeRunning&&!destroyed&&link!=null&&ev?.ActionMasked==MotionEventActions.Down){
            FinishSession("本机用户已停止验收");return true;
        }
        return base.DispatchTouchEvent(ev);
    }
    private void ShowValidationPattern()
    {
        var layer=new FrameLayout(this);
        var panel=ui.Column();
        for(int row=0;row<2;row++){
            var strip=ui.Row();
            for(int i=0;i<2;i++){
                var box=new View(this);box.SetBackgroundColor(SharePattern.ColorAt(row*2+i));
                strip.AddView(box,new LinearLayout.LayoutParams(0,-1,1));
            }
            panel.AddView(strip,new LinearLayout.LayoutParams(-1,0,1));
        }
        layer.AddView(panel,new FrameLayout.LayoutParams(-1,-1));
        var end=ui.Button("仅共享验收色块 · 点按停止",()=>FinishSession("已停止验收"));
        layer.AddView(end,new FrameLayout.LayoutParams(-1,-2,GravityFlags.Top));
        SetContentView(layer);
    }
}
internal static class SharePattern
{
    internal static Color ColorAt(int index)=>index switch{
        0=>Color.Red,1=>Color.Lime,2=>Color.Blue,_=>Color.Yellow
    };
    internal static bool TrySelect(ref byte[] pixels,ref int width,ref int height)
    {
        // 样本只取各象限内侧 1/8 宽高。原始帧留在进程内，不复制身份栏、文字或边缘。
        int w=width/8,h=height/8;
        if(w<10||h<10||pixels.Length<width*height*4)return false;
        var selected=new byte[w*h*16];
        for(int q=0;q<4;q++){
            int col=q%2,row=q/2;
            var expected=ColorAt(q);
            int sx=(col==0?2:5)*w,sy=(row==0?2:5)*h;
            for(int y=0;y<h;y++){
                int source=((sy+y)*width+sx)*4;
                for(int x=0;x<w;x++){
                    int p=source+x*4;
                    if(pixels[p]!=expected.R||pixels[p+1]!=expected.G||pixels[p+2]!=expected.B||pixels[p+3]!=255)
                        return false;
                }
                Buffer.BlockCopy(pixels,source,selected,((row*h+y)*2*w+col*w)*4,w*4);
            }
        }
        pixels=selected;width=w*2;height=h*2;return true;
    }
}
#endif
