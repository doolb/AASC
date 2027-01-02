using System.Diagnostics;
using VirtualDesktopClient.Native;

// 仅主动验收时运行。每次输入前在设备本地复核全局焦点和独立测试页，不回传其他应用的信息。
internal static class InputProbe
{
    private static async Task<int[]> Read(CancellationToken token)
    {
        int display=int.Parse(Environment.GetEnvironmentVariable("VD_PROBE_DISPLAY")!);
        if(display<0)throw new InvalidOperationException();
        string serial=Environment.GetEnvironmentVariable("VD_PROBE_SERIAL")!;
        var start=new ProcessStartInfo("adb"){UseShellExecute=false,RedirectStandardOutput=true,RedirectStandardError=true};
        foreach(string part in new[]{"-s",serial,"shell",
            "dumpsys window windows | grep '^  mCurrentFocus=Window' | grep -q 'com.aasc.vd.inputcheck/' && "+
            "run-as com.aasc.vd.inputcheck cat files/state-"+display})start.ArgumentList.Add(part);
        using var p=Process.Start(start)!;
        string result=await p.StandardOutput.ReadToEndAsync(token);
        await p.WaitForExitAsync(token);
        if(p.ExitCode!=0)throw new InvalidOperationException("专用页不在全局前台，未发送输入");
        var values=result.Trim().Split(' ',StringSplitOptions.RemoveEmptyEntries).Select(int.Parse).ToArray();
        if(values.Length!=10 || values[0]!=display || values[1]!=1 || values[5]<=0 || values[6]<=0 ||
            values[5]>=values[7] || values[6]>=values[8])throw new InvalidOperationException("专用页位置未确认，未发送输入");
        return values;
    }

    internal static async Task Verify(ScrcpyClient phone,string mode,PhoneSample sample,CancellationToken token)
    {
        if(PhoneModes.Relative(mode))
        {
            while(!phone.Calibrating)await Task.Delay(50,token);
            var start=await Read(token);
            // 校准仅作微小相对移动，不跨屏点击。测试页没有收到移动时保持锁定。
            phone.Relative(4,2,0,0);
            await Task.Delay(500,token);
            var end=await Read(token);
            if(end[4]<=start[4])throw new InvalidOperationException("测试页未收到相对移动");
            phone.Calibrate();
            while(!phone.Enabled)await Task.Delay(50,token);
            Console.WriteLine("PASS probe calibrated movement");
            if(PhoneModes.Keys(mode))
            {
                await Task.Delay(1100,token);
                var before=await Read(token);
                if(mode=="uhid-keyboard" && before[9]!=2)throw new InvalidOperationException("测试页未识别支持 A 键的系统键盘，未发送按键");
                if(!phone.Keyboard || before[4]<=start[4])throw new InvalidOperationException("系统键盘焦点未确认，未发送按键");
                long pressed=Environment.TickCount64;
                phone.Key(29,true);await Task.Delay(120,token);phone.Key(29,false);
                // 等待网络与网关焦点检查，绝不重复发送。
                int[] after;
                do
                {
                    await Task.Delay(300,token);
                    after=await Read(token);
                }while(phone.Keyboard && after[3]==before[3] && Environment.TickCount64-pressed<6000);
                if(after[3]!=before[3]+1)throw new InvalidOperationException(phone.Keyboard?"测试页未收到系统按键":"焦点已改变，系统键盘已停用");
                Console.WriteLine("PASS probe "+mode+" keyboard, receipt in "+(Environment.TickCount64-pressed)+" ms");
            }
            return;
        }
        while(!phone.Enabled)await Task.Delay(50,token);
        var state=await Read(token);
        int x=state[5]*sample.Width/state[7],y=state[6]*sample.Height/state[8];
        phone.Pointer(x,y,1,0);phone.Pointer(x,y,0,0);
        await Task.Delay(1100,token);
        var next=await Read(token);
        if(next[2]!=state[2]+1)throw new InvalidOperationException("测试页未收到点按");
        Console.WriteLine("PASS probe "+mode+" tap");
        if(mode is "sdk" or "dex-keys")
        {
            if(!phone.Keyboard)throw new InvalidOperationException("未取得键盘焦点，未发送按键");
            await Read(token);
            phone.Key(29,true);phone.Key(29,false);
            await Task.Delay(2000,token);
            var last=await Read(token);
            if(last[3]!=next[3]+1)throw new InvalidOperationException("测试页未收到按键");
            Console.WriteLine("PASS probe keyboard");
        }
    }
}
