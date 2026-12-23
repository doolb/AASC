using Android.App;
using Android.Content;
using Android.Graphics;
using Android.Hardware.Input;
using Android.OS;
using Android.Views;
using Android.Widget;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

/// <summary>明确选择一个实体手柄，与虚拟手柄汇合。移除设备后等用户重新选择，避免另一台接管。</summary>
internal sealed class GamepadPanel : Java.Lang.Object,InputManager.IInputDeviceListener
{
    private readonly InputManager? manager;
    private readonly Activity owner;
    private readonly TextView notice;
    private readonly Func<bool> allowed;
    private readonly Action release,deviceLost;
    private readonly GamepadRouter router;
    private readonly Java.Lang.Runnable tick;
    private readonly Switch vibrate;
    private int? selected;
    private bool auto=true,ticking;
    private int pressed,hat;
    private PadSample physical;
    private long lastTick;

    internal GamepadPanel(Activity owner,NativeUi ui,LinearLayout panel,VirtualPadView pad,Func<bool> allowed,Action release,Action deviceLost,
        Action<PadSample> send,Action<MappingKey,bool> emit,Action<int,int,int> motion)
    {
        this.owner=owner;this.allowed=allowed;this.release=release;this.deviceLost=deviceLost;
        router=new GamepadRouter(send,emit,motion);
        manager=owner.GetSystemService(Context.InputService) as InputManager;
        notice=ui.Text("",13);panel.AddView(notice);
        panel.AddView(ui.Button("选择实体手柄",SelectDevice));
        var desktop=new Switch(owner){Text="手柄操作桌面"};desktop.SetTextColor(Color.ParseColor(ClientUi.Ink));panel.AddView(desktop);
        desktop.CheckedChange+=(_,e)=>{release();router.SetMode(e.IsChecked);};
        panel.AddView(ui.Text("左摇杆移动鼠标，右摇杆上下滚动，A / B 为左 / 右键，X 为回车，Y 为空格，方向键移动，Start 返回，Back 切换焦点。",12,"#66758C"));
        var prefs=owner.GetSharedPreferences("vd-input",FileCreationMode.Private)!;
        float speed=Math.Clamp(prefs.GetFloat("pad-speed",1),.25f,4);
        var caption=ui.Text("",13);panel.AddView(caption);
        var slider=new SeekBar(owner){Max=15,Progress=(int)(speed*4)-1};panel.AddView(slider);
        void Display(float value){router.Speed=value;caption.Text=$"手柄鼠标灵敏度 {value:0.##}×";}
        Display(speed);
        slider.ProgressChanged+=(_,e)=>{float next=(e.Progress+1)*.25f;Display(next);if(e.FromUser)prefs.Edit()!.PutFloat("pad-speed",next)!.Apply();};
        vibrate=new Switch(owner){Text="所选手柄振动",Checked=prefs.GetBoolean("pad-rumble",true)};
        vibrate.SetTextColor(Color.ParseColor(ClientUi.Ink));panel.AddView(vibrate);
        vibrate.CheckedChange+=(_,e)=>{Vibrate(0,0);prefs.Edit()!.PutBoolean("pad-rumble",e.IsChecked)!.Apply();};
        var mirror=new Switch(owner){Text="交换虚拟手柄左右布局",Checked=prefs.GetBoolean("pad-mirror",false)};
        mirror.SetTextColor(Color.ParseColor(ClientUi.Ink));panel.AddView(mirror);pad.Mirror=mirror.Checked;
        mirror.CheckedChange+=(_,e)=>{release();pad.Mirror=e.IsChecked;prefs.Edit()!.PutBoolean("pad-mirror",e.IsChecked)!.Apply();};
        tick=new Java.Lang.Runnable(Tick);
        pad.Changed=(buttons,lx,ly,rx,ry,lt,rt)=>{
            if(!allowed())return;
            router.Virtual(new PadSample((ushort)buttons,lx,ly,rx,ry,lt,rt));StartTick();
        };
        manager?.RegisterInputDeviceListener(this,null);Label();
    }

    private static bool IsPad(InputSourceType type)=>(type&InputSourceType.Gamepad)==InputSourceType.Gamepad||
        (type&InputSourceType.Joystick)==InputSourceType.Joystick;
    private void Label()
    {
        string source=selected.HasValue?"设备 "+selected.Value:auto?"等待首个实体手柄":"仅虚拟手柄";
        notice.Text=source+" · 当前协议仅有一个远端手柄槽位";
    }
    private void SelectDevice()
    {
        var choices=new List<(int? Id,string Label)>{(null,"仅使用虚拟手柄"),(null,"使用下一个活动手柄")};
        foreach(int id in InputDevice.GetDeviceIds()??[]){
            using var device=InputDevice.GetDevice(id);
            if(device!=null&&IsPad(device.Sources))choices.Add((id,id+" · "+device.Name));
        }
        using var picker=new AlertDialog.Builder(owner);
        picker.SetTitle("选择实体手柄");picker.SetItems(choices.Select(c=>c.Label).ToArray(),(_,e)=>{
            release();selected=choices[e.Which].Id;auto=e.Which==1;Label();
        });picker.Show();
    }
    private bool Accept(int id)
    {
        if(!allowed())return false;
        if(auto&&!selected.HasValue){selected=id;auto=false;Label();}
        return selected==id;
    }
    private void StartTick()
    {
        if(ticking||!router.Moving)return;
        ticking=true;lastTick=System.Environment.TickCount64;notice.PostDelayed(tick,16);
    }
    private void Tick()
    {
        if(!allowed()||!router.Moving){ticking=false;return;}
        long now=System.Environment.TickCount64;router.Advance((int)Math.Clamp(now-lastTick,0L,50L));lastTick=now;
        notice.PostDelayed(tick,16);
    }
    internal bool Key(KeyEvent e)
    {
        if(!IsPad(e.Source))return false;
        int bit=e.KeyCode switch {
            Keycode.ButtonA=>4096,Keycode.ButtonB=>8192,Keycode.ButtonX=>16384,Keycode.ButtonY=>32768,
            Keycode.ButtonL1=>256,Keycode.ButtonR1=>512,Keycode.ButtonStart=>16,Keycode.ButtonSelect=>32,
            Keycode.ButtonThumbl=>64,Keycode.ButtonThumbr=>128,Keycode.DpadUp=>1,Keycode.DpadDown=>2,Keycode.DpadLeft=>4,Keycode.DpadRight=>8,_=>0
        };
        if(bit==0)return false;
        if(!Accept(e.DeviceId))return true;
        pressed=e.Action==KeyEventActions.Down?pressed|bit:pressed&~bit;
        physical=physical with {Buttons=pressed|hat};router.Physical(physical);return true;
    }
    internal bool Motion(MotionEvent e)
    {
        if(e.ActionMasked!=MotionEventActions.Move||!IsPad(e.Source))return false;
        if(!Accept(e.DeviceId))return true;
        int Read(Axis axis){float value=e.GetAxisValue(axis);return Math.Abs(value)<.12f?0:(int)(Math.Clamp(value,-1,1)*32767);}
        int x=Read(Axis.HatX),y=Read(Axis.HatY);
        hat=(x<0?4:x>0?8:0)|(y<0?1:y>0?2:0);
        int Trigger(Axis axis,Axis fallback)=>(int)(Math.Clamp(Math.Max(e.GetAxisValue(axis),e.GetAxisValue(fallback)),0,1)*255);
        physical=new PadSample(pressed|hat,Read(Axis.X),-Read(Axis.Y),Read(Axis.Z),-Read(Axis.Rz),Trigger(Axis.Ltrigger,Axis.Brake),Trigger(Axis.Rtrigger,Axis.Gas));
        router.Physical(physical);StartTick();return true;
    }
    internal void Vibrate(float left,float right)
    {
        if(!selected.HasValue)return;
        int strength=(int)(Math.Clamp(Math.Max(left,right),0,1)*255);
        if(strength>0&&(!allowed()||!vibrate.Checked||router.Desktop))return;
        using var device=InputDevice.GetDevice(selected.Value);
        using var motor=device?.Vibrator;
        if(motor?.HasVibrator!=true)return;
        try{
            if(strength==0)motor.Cancel();
            else motor.Vibrate(VibrationEffect.CreateOneShot(120,strength));
        }catch(Java.Lang.SecurityException){notice.Text="系统未授予手柄振动权限";}
    }
    internal void Reset()
    {
        pressed=hat=0;physical=default;
        notice.RemoveCallbacks(tick);ticking=false;router.Reset();Vibrate(0,0);
    }
    public void OnInputDeviceAdded(int deviceId)=>Label();
    public void OnInputDeviceChanged(int deviceId){if(selected==deviceId)Reset();Label();}
    public void OnInputDeviceRemoved(int deviceId)
    {
        deviceLost();
        if(selected!=deviceId)return;
        Reset();selected=null;auto=false;Label();
    }
    internal void Close(){Reset();manager?.UnregisterInputDeviceListener(this);Dispose();}
}
