using System.Reflection;

namespace VirtualDesktopClient.Shared;

// 以厂商帧结构传输输入，所有状态更新与发送在同一锁内序列化。
internal sealed class InputBridge : IDisposable
{
    private readonly object gate = new();
    private readonly object client;
    private readonly Type frameType, keyType, flagsType, gamepadFlags;
    private readonly MethodInfo serialize, send;
    private readonly int frameSize;
    private readonly Timer timer;
    private readonly Dictionary<ushort, bool> keys = new();
    private readonly Action<string> error;
    private int frameIndex;
    private bool closed, pointerActive, pointerLeft, pointerRight, pointerMiddle;
    private short pointerX, pointerY;
    private int boundsX, boundsY, boundsWidth, boundsHeight;
    private float mouseX, mouseY;
    private sbyte scrollX, scrollY;
    private bool mouseActive, mouseLeft, mouseRight, mouseMiddle;
    // 映射和实体侧键分别持有状态。普通指针移动或滚轮不会提前释放另一来源按住的鼠标键。
    private int mappingButtons,sideButtons;
    private short buttons, leftX, leftY, rightX, rightY;
    private byte leftTrigger, rightTrigger;

    public InputBridge(object client, Assembly net, Assembly shared, Assembly interfaces, Action<string> error)
    {
        this.client = client; this.error = error;
        frameType = shared.GetType("VirtualDesktop.Mobile.FrameData")!;
        keyType = interfaces.GetType("VirtualDesktop.Interfaces.ScanCodes")!;
        flagsType = interfaces.GetType("VirtualDesktop.Interfaces.KeyStateFlags")!;
        gamepadFlags = interfaces.GetType("VirtualDesktop.Interfaces.GamepadButtonFlags")!;
        frameSize = (int)frameType.GetField("BaseFrameDataSize")!.GetValue(null)!;
        var dataType = net.GetType("VirtualDesktop.Net.NetDataClient")!;
        dataType.GetMethod("InitializeFrameData")!.MakeGenericMethod(frameType).Invoke(client, new object[] { false });
        serialize = dataType.GetMethod("SerializeFrameData")!.MakeGenericMethod(frameType);
        send = dataType.GetMethod("SendFrameData")!;
        timer = new Timer(_ => { lock (gate) { if (!closed) TrySend(); } }, null, 0, 16);
    }

    private static void Set(object target, string name, object value) => target.GetType().GetField(name)!.SetValue(target, value);
    private static void SetProperty(object target, string name, object value) => target.GetType().GetProperty(name)!.SetValue(target, value);

    private void TrySend()
    {
        try { SendState(); }
        catch (Exception ex) { closed = true; error("输入通道错误：" + ex.GetBaseException().Message); }
    }

#if VD_TEST_PROFILE
    internal long ProbeMoves {get;private set;}
#endif
    private void SendState()
    {
        var frame = Activator.CreateInstance(frameType)!; Set(frame, "FrameIndex", frameIndex++);
        var inputField = frameType.GetField("InputState")!; var input = inputField.GetValue(frame)!; var inputType = input.GetType();
        var keyboardField = inputType.GetField("KeyboardState")!; var keyboard = keyboardField.GetValue(input)!;
        var item = keyboard.GetType().GetProperty("Item")!;
        foreach (var pair in keys.Take(8)) item.SetValue(keyboard, Enum.ToObject(flagsType, pair.Value ? 3 : 1), new[] { Enum.ToObject(keyType, pair.Key) });
        foreach (var key in keys.Keys.ToArray()) keys[key] = false;
        keyboardField.SetValue(input, keyboard);
        var pointerField = inputType.GetField("LeftPointerState")!; var pointer = pointerField.GetValue(input)!;
        SetProperty(pointer, "Active", pointerActive); SetProperty(pointer, "LeftDown", pointerLeft); SetProperty(pointer, "RightDown", pointerRight); SetProperty(pointer, "MiddleDown", pointerMiddle);
        Set(pointer, "X", pointerX); Set(pointer, "Y", pointerY); pointerField.SetValue(input, pointer);
        var mouseField = inputType.GetField("MouseState")!; var mouse = mouseField.GetValue(input)!;
        int held=mappingButtons|sideButtons;
        SetProperty(mouse,"Active",mouseActive||held!=0);
        SetProperty(mouse,"LeftButton",mouseLeft||(held&1)!=0);
        SetProperty(mouse,"RightButton",mouseRight||(held&2)!=0);
        SetProperty(mouse,"MiddleButton",mouseMiddle||(held&4)!=0);
        // 老版本协议没有侧键字段，保留三键输入兼容性。
        mouse.GetType().GetProperty("XButton1")?.SetValue(mouse,(held&8)!=0);
        mouse.GetType().GetProperty("XButton2")?.SetValue(mouse,(held&16)!=0);
        Set(mouse, "X", mouseX); Set(mouse, "Y", mouseY); Set(mouse, "ScrollX", scrollX); Set(mouse, "ScrollY", scrollY); mouseField.SetValue(input, mouse);
        var gameField = inputType.GetField("GamepadState")!; var game = gameField.GetValue(input)!;
        Set(game, "Buttons", Enum.ToObject(gamepadFlags, buttons)); Set(game, "LeftThumbX", leftX); Set(game, "LeftThumbY", leftY); Set(game, "RightThumbX", rightX); Set(game, "RightThumbY", rightY);
        Set(game, "LeftTrigger", leftTrigger); Set(game, "RightTrigger", rightTrigger); gameField.SetValue(input, game);
        inputField.SetValue(frame, input);
        serialize.Invoke(client, new object[] { frame, frameSize }); send.Invoke(client, null);
#if VD_TEST_PROFILE
        if(mouseX!=0||mouseY!=0)ProbeMoves++;
#endif
        mouseX = mouseY = 0; scrollX = scrollY = 0;
    }

    public void Key(ushort code, bool down)
    {
        if (code == 0) return;
        // 每次 KeyDown（含长按重复）均重武装 Pressed|Down(3)，SendState 发出后复位为 Down(1)。
        lock (gate) { if (closed) return; if (down) keys[code] = true; else keys.Remove(code); TrySend(); }
    }
    public void SetBounds(int x, int y, int width, int height)
    { lock (gate) { boundsX = x; boundsY = y; boundsWidth = width; boundsHeight = height; } }
    public void Pointer(float x, float y, bool active, bool left, bool right = false, bool middle = false)
    {
        lock (gate)
        {
            if (closed) return;
            if (boundsWidth <= 0 || boundsHeight <= 0) return;
            pointerX = (short)Math.Clamp(Math.Round(boundsX + Math.Clamp(x, 0, 1) * (boundsWidth - 1)), short.MinValue, short.MaxValue);
            pointerY = (short)Math.Clamp(Math.Round(boundsY + Math.Clamp(y, 0, 1) * (boundsHeight - 1)), short.MinValue, short.MaxValue);
            pointerActive = active; pointerLeft = left; pointerRight = right; pointerMiddle = middle; if (active) mouseActive = mouseLeft = mouseRight = mouseMiddle = false; TrySend();
        }
    }
    public void Mouse(float dx, float dy, bool left, bool right, bool middle, int scroll = 0)
    {
        lock (gate) { if (closed) return; pointerActive = pointerLeft = pointerRight = pointerMiddle = false; mouseActive = true; mouseX += dx; mouseY += dy; mouseLeft = left; mouseRight = right; mouseMiddle = middle; scrollY = (sbyte)Math.Clamp(scrollY + scroll, -127, 127); TrySend(); }
    }
    public void MouseButton(int code,bool down,bool physical=false)
    {
        if(code is <1 or >5)return;
        lock(gate){
            if(closed)return;
            ref int flags=ref (physical?ref sideButtons:ref mappingButtons);
            int bit=1<<(code-1),next=down?flags|bit:flags&~bit;
            if(next==flags)return;
            flags=next;
            // 最后一个按钮松开时也需要发出一次有效的全抬起状态。
            mouseActive=true;TrySend();
        }
    }
    public void MappedMotion(int dx,int dy,int scroll=0)
    {
        lock(gate){
            if(closed)return;
            mouseActive=true;mouseX+=dx;mouseY+=dy;
            scrollY=(sbyte)Math.Clamp(scrollY+scroll,-127,127);
            TrySend();
        }
    }
    public void Gamepad(short buttons, short leftX, short leftY, short rightX, short rightY, byte leftTrigger, byte rightTrigger)
    {
        lock (gate) { if (closed) return; this.buttons = buttons; this.leftX = leftX; this.leftY = leftY; this.rightX = rightX; this.rightY = rightY; this.leftTrigger = leftTrigger; this.rightTrigger = rightTrigger; TrySend(); }
    }
    public void ReleaseAll()
    {
        lock (gate)
        {
            if (closed) return;
            mappingButtons=sideButtons=0;keys.Clear(); pointerActive = pointerLeft = pointerRight = pointerMiddle = false;
            mouseActive = mouseLeft = mouseRight = mouseMiddle = false; mouseX = mouseY = scrollX = scrollY = 0;
            buttons = leftX = leftY = rightX = rightY = 0; leftTrigger = rightTrigger = 0;
            TrySend();
        }
    }
    public void Dispose() { timer.Dispose(); ReleaseAll(); lock (gate) closed = true; }
}
