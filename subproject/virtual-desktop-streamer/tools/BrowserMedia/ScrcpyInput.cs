using VirtualDesktopClient.Native;
using static System.Buffers.Binary.BinaryPrimitives;

namespace Aasc.Streamer.BrowserMedia;

// 客户端无法发送 ADB 命令、创建任意 HID 设备或访问系统剪贴板。输入和切代在同一把锁内处理。
internal sealed class ScrcpyInput(IPhoneSource device,NativeLink link,Guid streamId,CaptureDisplay display,
    string mode,Stream? control):IAsyncDisposable
{
    private readonly SemaphoreSlim gate=new(1,1);
    private readonly HashSet<int> pressed=[];
    private readonly ushort mouseId=(ushort)System.Security.Cryptography.RandomNumberGenerator.GetInt32(16,32767);
    private int width,height,generation,x,y;
    private bool mouse,moved,calibrated,down,active,paused,waiting;
    private CaptureDisplay videoDisplay=display;
    private long formatAt;
    private bool IsMouse=>PhoneModes.Relative(mode);
    private readonly IPhoneKeys? samsung=PhoneModes.SamsungKeys(mode)?device.CreateKeys(display.DisplayId):null;
    private bool Allowed(CaptureDisplay current)=>mode=="sdk"?current.Keyboard:
        PhoneModes.Keys(mode) && current.Screen.Modes.Contains(mode);
    private readonly ScrcpyKeyboard? hid=mode=="uhid-keyboard"?new(control!):null;
    private volatile bool keyboard=PhoneModes.Keys(mode) && (mode!="sdk" || display.Keyboard);
    private volatile bool acknowledged;
    internal bool Active=>acknowledged;
    private long lastCheck=Environment.TickCount64;
    private int recent;
    private long interval=Environment.TickCount64;

    internal async Task Resize(MediaHeader packet,CancellationToken token)
    {
        await gate.WaitAsync(token);
        try
        {
            await Release(token);
            active=false;
            if(generation>0 || waiting)
            {
                var current=(await device.Inspect(token)).Find(videoDisplay.Id,PhoneModes.Pointer(mode));
                if(!videoDisplay.SameRoute(current))throw new NativeFailure("topology");
                videoDisplay=current;
                keyboard&=Allowed(current);
                formatAt=lastCheck=Environment.TickCount64;
            }
            width=packet.Width;height=packet.Height;
            if(mode!="view" && Math.Abs((long)width*videoDisplay.Screen.Height-(long)height*videoDisplay.Screen.Width)>
                Math.Max(videoDisplay.Screen.Width,videoDisplay.Screen.Height)*16)throw new NativeFailure("focus");
            generation=checked(generation+1);
            waiting=false;
        }
        finally{gate.Release();}
    }
    internal async Task Update(CaptureDisplay current,long started,CancellationToken token)
    {
        await gate.WaitAsync(token);
        try
        {
            if(started<formatAt)return;
            if(!videoDisplay.SameRoute(current))throw new NativeFailure("topology");
            if(mode!="view" && !waiting && !videoDisplay.SameGeometry(current))
            {
                // 先看到系统方向变化的情况，在新 session 包和首帧确认之前冻结输入。
                await Release(token);
                active=false;waiting=true;
                await State(token);
            }
            if(keyboard && !Allowed(current))
            {
                await ReleaseKeys(token);
                keyboard=false;
                if(active)await State(token);
            }
            lastCheck=Environment.TickCount64;
        }
        finally{gate.Release();}
    }
    internal async Task Listen(CancellationToken token)
    {
        while(true)
        {
            PhoneInput input=await PhoneInput.Read(link.Input,token);
            await gate.WaitAsync(token);
            try
            {
                long now=Environment.TickCount64;
                if(now-interval>=1000){recent=0;interval=now;}
                if(++recent>600)throw new NativeFailure("congestion");
                if(input.StreamId!=streamId || input.Generation!=generation || generation<1)continue;
                switch(input.Action)
                {
                    case PhoneAction.Pause:
                    case PhoneAction.Release:
                        paused=true;active=false;
                        await Release(token);
                        break;
                    case PhoneAction.Frame:
                    case PhoneAction.Resume:
                        if(waiting || active || (paused && input.Action!=PhoneAction.Resume))break;
                        if(now-lastCheck>3000)throw new NativeFailure("focus");
                        if(IsMouse && !mouse)await CreateMouse(token);
                        if(!IsMouse && samsung!=null)await OpenKeyboard(token);
                        paused=false;active=true;acknowledged=true;
                        await State(token);
                        break;
                    case PhoneAction.Calibrate:
                        if(!IsMouse || !active || !mouse || !moved || calibrated)break;
                        await OpenKeyboard(token);
                        calibrated=true;
                        await State(token);
                        break;
                    case PhoneAction.Event:
                        if(!active || paused || mode=="view")continue;
                        if(now-lastCheck>3000)throw new NativeFailure("focus");
                        await Event(input.Payload,token);
                        break;
                }
            }
            finally{gate.Release();}
        }
    }
    private Task State(CancellationToken token)=>link.SendAsync(new("input",Mode:mode,Stream:streamId.ToString("N"),
        Code:waiting?"rotating":mode=="view"?"view":IsMouse && !calibrated?"calibrate":"ready",
        Generation:generation,Keyboard:keyboard && (mode=="sdk" || hid?.Active==true || samsung?.Active==true)),token);

    private async Task OpenKeyboard(CancellationToken token)
    {
        if(!keyboard)return;
        try
        {
            keyboard=await HasKeyboardFocus(token);
            if(!keyboard)return;
            if(hid!=null)await hid.Open(token);
            if(samsung!=null)await samsung.Open(token);
            lastCheck=Environment.TickCount64;
        }
        catch(Exception)when(!token.IsCancellationRequested)
        {
            keyboard=false;
            await ReleaseKeys(token);
        }
    }
    private async Task<bool> HasKeyboardFocus(CancellationToken token)
    {
        // 键盘是系统设备。校准及每次按下前均重新确认目标屏的焦点，抬起不依赖焦点。
        var snapshot=await device.Inspect(token);
        var current=snapshot.Displays.SingleOrDefault(d=>d.Id==videoDisplay.Id);
        return current!=null && Allowed(current) && videoDisplay.SameRoute(current) && videoDisplay.SameGeometry(current);
    }
    private async Task Event(byte[] data,CancellationToken token)
    {
        switch(mode)
        {
            case "sdk":
                await Sdk(data,token);
                break;
            case "dex-keys":
            case "uhid-dex":
            case "uhid-keyboard":
                if(IsMouse && data.Length==5)goto case "uhid";
                if(!IsMouse && data.Length==13)goto case "dex";
                if(data.Length!=14 || data[0]!=0 || data[1]>1 || ReadUInt64BigEndian(data.AsSpan(6))!=0)
                    throw new InvalidDataException();
                int key=ReadInt32BigEndian(data.AsSpan(2));
                if(!ScrcpyWire.ValidKey(key))throw new UnauthorizedAccessException();
                if((IsMouse && !calibrated) || !keyboard || key is 3 or 4 or 187)return;
                if(data[1]==0 && !await HasKeyboardFocus(token))
                {
                    keyboard=false;
                    await ReleaseKeys(token);
                    await State(token);
                    return;
                }
                try
                {
                    if(hid!=null)await hid.Key(key,data[1]==0,token);
                    if(samsung!=null)await samsung.Key(key,data[1]==0,token);
                }
                catch(Exception)when(!token.IsCancellationRequested)
                {
                    keyboard=false;
                    await ReleaseKeys(token);
                    await State(token);
                }
                break;
            case "uhid":
                if(data.Length!=5 || data[0]>7 || data.Skip(1).Contains((byte)128) || !mouse)throw new InvalidDataException();
                if(!calibrated && (data[0]!=0 || data[3]!=0 || data[4]!=0))return;
                if(data[1]!=0 || data[2]!=0)moved=true;
                await Mouse(data,token);
                break;
            case "dex":
                if(data.Length!=13 || data[0]>1)throw new InvalidDataException();
                var point=ScrcpyWire.Position(data.AsSpan(1),width,height);
                int w=videoDisplay.Screen.Width,h=videoDisplay.Screen.Height;
                if(Math.Abs((long)width*h-(long)height*w)>Math.Max(w,h)*16 || videoDisplay.Screen.Rotation!=0)
                    throw new NativeFailure("focus");
                await device.Dex(videoDisplay.DisplayId,data[0]==1,
                    (point.X*(w-1))/Math.Max(1,width-1),(point.Y*(h-1))/Math.Max(1,height-1),token);
                break;
            default:throw new UnauthorizedAccessException();
        }
    }
    private async Task Sdk(byte[] b,CancellationToken token)
    {
        switch(b.Length==0?-1:b[0])
        {
            case 0 when b.Length==14 && b[1]<=1:
                int key=ReadInt32BigEndian(b.AsSpan(2));
                if(!keyboard)return;
                if(!ScrcpyWire.ValidKey(key) || ReadUInt64BigEndian(b.AsSpan(6))!=0)throw new UnauthorizedAccessException();
                if(b[1]==0)pressed.Add(key);
                else if(!pressed.Remove(key))return;
                break;
            case 2 when b.Length==32 && b[1]<=2:
                if(ReadUInt64BigEndian(b.AsSpan(2))!=ulong.MaxValue-1 || ReadUInt64BigEndian(b.AsSpan(24))!=0 ||
                    ReadUInt16BigEndian(b.AsSpan(22))!=(b[1]==1?0:65535))throw new InvalidDataException();
                (x,y)=ScrcpyWire.Position(b.AsSpan(10),width,height);
                if((b[1]==0)==down)return;
                down=b[1]!=1;
                break;
            case 3 when b.Length==21:
                ScrcpyWire.Position(b.AsSpan(1),width,height);
                if(ReadUInt32BigEndian(b.AsSpan(17))!=0)throw new InvalidDataException();
                break;
            default:throw new UnauthorizedAccessException();
        }
        await control!.WriteAsync(b,token);
    }

    private async Task CreateMouse(CancellationToken token)
    {
        // 固定 HID 鼠标描述符。5 个按钮，X/Y 与纵横两个滚轮均为相对量，和上游 4.1 的五字节报告一致。
        byte[] descriptor=Convert.FromHexString("05010902A1010901A10005091901290515002501950575018102"+
            "95017503810105010930093109381581257F750895038106050C0A38021581257F750895018106C0C0");
        await control!.WriteAsync(ScrcpyKeyboard.Create(mouseId,"VD Mouse",descriptor),token);
        mouse=true;calibrated=false;moved=false;
    }
    private ValueTask Mouse(byte[] report,CancellationToken token)
    {
        byte[] msg=[13,0,0,0,5,..report];
        WriteUInt16BigEndian(msg.AsSpan(1),mouseId);
        return control!.WriteAsync(msg,token);
    }

    private async Task ReleaseKeys(CancellationToken token)
    {
        foreach(int key in pressed)await control!.WriteAsync(ScrcpyWire.Key(key,false),token);
        pressed.Clear();
        if(samsung!=null)await samsung.Close();
        if(hid!=null)await hid.Close(token);
    }
    private async Task Release(CancellationToken token)
    {
        if(down){await control!.WriteAsync(ScrcpyWire.Touch(1,x,y,width,height),token);down=false;}
        await ReleaseKeys(token);
        if(mouse)
        {
            await Mouse(new byte[5],token);
            byte[] message=[14,0,0];
            WriteUInt16BigEndian(message.AsSpan(1),mouseId);
            await control!.WriteAsync(message,token);
            mouse=moved=calibrated=false;
        }
    }
    private int disposed;
    public async ValueTask DisposeAsync()
    {
        if(Interlocked.Exchange(ref disposed,1)!=0)return;
        using var timeout=new CancellationTokenSource(3500);
        try{await Release(timeout.Token);}catch(Exception){}
        gate.Dispose();
    }
}
