using VirtualDesktopClient.Shared;
using VirtualDesktop.Interfaces;
using VirtualDesktop.Mobile;
using VirtualDesktop.Net;

var client = new NetDataClient(); var assembly = typeof(NetDataClient).Assembly;
using var bridge = new InputBridge(client, assembly, assembly, assembly, message => throw new Exception(message));
bridge.Key(30, true);
if (client.PressedCount != 1) throw new Exception("按键首次按下未携带 Pressed 标志");
bridge.Mouse(1, 0, false, false, false);
if (client.Last.InputState.KeyboardState.Value != KeyStateFlags.Down) throw new Exception("按键按住期间应保持 Down 标志");
bridge.Key(30, true);
if (client.PressedCount != 2) throw new Exception("按键长按重复未重新置位 Pressed 标志");
bridge.Key(30, false);
if (client.Last.InputState.KeyboardState.Value != KeyStateFlags.None) throw new Exception("按键释放未发送");
bridge.SetBounds(-1920, 0, 1920, 1080);
bridge.Pointer(0.5f, 1, true, true);
if (!client.Last.InputState.LeftPointerState.LeftDown || client.Last.InputState.LeftPointerState.X != -960 || client.Last.InputState.LeftPointerState.Y != 1079) throw new Exception("指针映射不正确");
bridge.Mouse(0, 0, false, false, false, 15);
if (client.ScrollTotal != 15) throw new Exception("滚轮增量未发送");
bridge.MouseButton(1,true);bridge.MouseButton(4,true);bridge.MouseButton(5,true,true);
bridge.Mouse(1,2,false,true,false);
var mixed=client.Last.InputState.MouseState;
if(!mixed.LeftButton||!mixed.XButton1||!mixed.XButton2||!mixed.RightButton)throw new Exception("不同来源的鼠标按键相互覆盖");
bridge.MouseButton(4,true,true);bridge.MouseButton(4,false);bridge.MappedMotion(8,10,-15);
if(!client.Last.InputState.MouseState.XButton1||!client.Last.InputState.MouseState.LeftButton)throw new Exception("实体侧键或映射左键被提前抬起");
bridge.MouseButton(4,false,true);
if(client.Last.InputState.MouseState.XButton1)throw new Exception("X1 释放失败");
bridge.Gamepad(4096, 20000, 0, 0, 0, 0, 0);
if ((short)client.Last.InputState.GamepadState.Buttons != 4096 || client.Last.InputState.GamepadState.LeftThumbX != 20000) throw new Exception("手柄状态不正确");
bridge.ReleaseAll();
if (client.Last.InputState.LeftPointerState.LeftDown || client.Last.InputState.GamepadState.Buttons != 0 || client.Last.InputState.GamepadState.LeftThumbX != 0) throw new Exception("清除状态失败");
var released=client.Last.InputState.MouseState;
if(released.Active||released.XButton1||released.XButton2||released.LeftButton||released.RightButton)throw new Exception("映射鼠标状态未清空");
Console.WriteLine("InputBridge 按键、指针、手柄和释放验证通过");

namespace VirtualDesktop.Net
{
    public sealed class NetDataClient
    {
        // 发送线程可能在断言前补发常态帧，记录边沿次数，不依赖读到的最后一帧恰好是瞬态帧。
        private readonly System.Collections.Concurrent.ConcurrentQueue<FrameData> frames=new();
        public FrameData Last=>frames.Last();
        public int PressedCount=>frames.Count(f=>f.InputState.KeyboardState.Value==(KeyStateFlags.Down|KeyStateFlags.Pressed));
        public int ScrollTotal=>frames.Sum(f=>(int)f.InputState.MouseState.ScrollY);
        public void InitializeFrameData<T>(bool receive) { }
        public void SerializeFrameData<T>(ref T frame, int size) { frames.Enqueue((FrameData)(object)frame!); }
        public void SendFrameData() { }
    }
}
namespace VirtualDesktop.Mobile
{
    public struct FrameData { public static int BaseFrameDataSize = 312; public int FrameIndex; public RawInputState InputState; }
}
namespace VirtualDesktop.Interfaces
{
    public enum ScanCodes : ushort { None }
    [Flags] public enum KeyStateFlags : byte { None = 0, Down = 1, Pressed = 2 }
    [Flags] public enum GamepadButtonFlags : short { None = 0 }
    public struct RawKeyboardState { public KeyStateFlags Value; public KeyStateFlags this[ScanCodes code] { get => Value; set => Value = value; } }
    public struct RawPointerState { public bool Active { get; set; } public bool LeftDown { get; set; } public bool RightDown { get; set; } public bool MiddleDown { get; set; } public short X; public short Y; }
    public struct RawMouseState { public bool XButton1 {get;set;} public bool XButton2 {get;set;} public bool Active { get; set; } public bool LeftButton { get; set; } public bool RightButton { get; set; } public bool MiddleButton { get; set; } public float X; public float Y; public sbyte ScrollX; public sbyte ScrollY; }
    public struct RawGamepadState { public GamepadButtonFlags Buttons; public short LeftThumbX, LeftThumbY, RightThumbX, RightThumbY; public byte LeftTrigger, RightTrigger; }
    public struct RawInputState { public RawKeyboardState KeyboardState; public RawPointerState LeftPointerState; public RawMouseState MouseState; public RawGamepadState GamepadState; }
}
