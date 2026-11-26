using System.Buffers.Binary;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Runtime.Loader;
using VirtualDesktopClient.Shared;

if (args.Length != 1) throw new ArgumentException("请提供 Virtual Desktop 程序集目录");
var directory = Path.GetFullPath(args[0]);
AssemblyLoadContext.Default.Resolving += (_, name) => { var path = Path.Combine(directory, name.Name + ".dll"); return File.Exists(path) ? AssemblyLoadContext.Default.LoadFromAssemblyPath(path) : null; };
var net = Assembly.LoadFrom(Path.Combine(directory, "VirtualDesktop.Net.dll"));
var shared = Assembly.LoadFrom(Path.Combine(directory, "VirtualDesktop.Mobile.Shared.dll"));
var interfaces = Assembly.LoadFrom(Path.Combine(directory, "VirtualDesktop.Interfaces.dll"));
var listener = new TcpListener(IPAddress.Loopback, 0); listener.Start();
using var socket = new TcpClient(); var connecting = socket.ConnectAsync((IPEndPoint)listener.LocalEndpoint); using var peer = await listener.AcceptTcpClientAsync(); await connecting; listener.Stop();
var type = net.GetType("VirtualDesktop.Net.NetDataClient")!;
using var data = (IDisposable)Activator.CreateInstance(type, new IPEndPoint(IPAddress.IPv6Any, 0))!;
var parent = type.BaseType!;
parent.GetField("_client", BindingFlags.NonPublic | BindingFlags.Instance)!.SetValue(data, socket);
using var stream = new MemoryStream(); parent.GetField("_stream", BindingFlags.NonPublic | BindingFlags.Instance)!.SetValue(data, stream);
parent.GetField("_status", BindingFlags.NonPublic | BindingFlags.Instance)!.SetValue(data, Enum.Parse(net.GetType("VirtualDesktop.Net.ConnectionStatus")!, "ConnectedToPeer"));
string? error = null;
using var bridge = new InputBridge(data, net, shared, interfaces, message => error = message);
((Timer)typeof(InputBridge).GetField("timer", BindingFlags.NonPublic | BindingFlags.Instance)!.GetValue(bridge)!).Change(Timeout.Infinite, Timeout.Infinite);
var lz4 = Assembly.Load("K4os.Compression.LZ4").GetType("K4os.Compression.LZ4.LZ4Codec")!;
var decode = lz4.GetMethod("Decode", new[] { typeof(byte[]), typeof(int), typeof(int), typeof(byte[]), typeof(int), typeof(int) })!;
var frameType = shared.GetType("VirtualDesktop.Mobile.FrameData")!;
object ReadInput()
{
    if (error != null) throw new Exception(error);
    var packet = stream.ToArray(); if (packet.Length < 13) throw new Exception("未输出有效的厂商数据包");
    var compressed = BinaryPrimitives.ReadInt32LittleEndian(packet); if (compressed + 12 != packet.Length) throw new Exception("厂商帧包长度无效");
    var bytes = new byte[Marshal.SizeOf(frameType)];
    var length = (int)decode.Invoke(null, new object[] { packet, 12, compressed, bytes, 0, bytes.Length })!;
    if (length != (int)frameType.GetField("BaseFrameDataSize")!.GetValue(null)!) throw new Exception("解压帧长度不正确");
    var ptr = Marshal.AllocHGlobal(bytes.Length);
    try { Marshal.Copy(bytes, 0, ptr, bytes.Length); var frame = Marshal.PtrToStructure(ptr, frameType)!; return frameType.GetField("InputState")!.GetValue(frame)!; }
    finally { Marshal.FreeHGlobal(ptr); }
}
bridge.SetBounds(0, 0, 1920, 1080); stream.SetLength(0); bridge.Pointer(.5f, 1, true, true);
var input = ReadInput(); var pointer = input.GetType().GetField("LeftPointerState")!.GetValue(input)!;
var left = (byte)pointer.GetType().GetField("_leftDown", BindingFlags.NonPublic | BindingFlags.Instance)!.GetValue(pointer)!;
if (!(bool)pointer.GetType().GetProperty("Active")!.GetValue(pointer)! || left == 0 || (short)pointer.GetType().GetField("X")!.GetValue(pointer)! != 960 || (short)pointer.GetType().GetField("Y")!.GetValue(pointer)! != 1079) throw new Exception("厂商指针帧内容不正确");
stream.SetLength(0); bridge.Key(30, true); input = ReadInput();
var keyboard = input.GetType().GetField("KeyboardState")!.GetValue(input)!;
var scancode = Enum.ToObject(interfaces.GetType("VirtualDesktop.Interfaces.ScanCodes")!, 30);
if ((Convert.ToInt32(keyboard.GetType().GetProperty("Item")!.GetValue(keyboard, new[] { scancode })) & 1) == 0) throw new Exception("厂商按键帧内容不正确");
stream.SetLength(0); bridge.Gamepad(4096, 20000, 0, 0, 0, 0, 0); input = ReadInput();
var gamepad = input.GetType().GetField("GamepadState")!.GetValue(input)!;
if (Convert.ToInt32(gamepad.GetType().GetField("Buttons")!.GetValue(gamepad)) != 4096 || (short)gamepad.GetType().GetField("LeftThumbX")!.GetValue(gamepad)! != 20000) throw new Exception("厂商手柄帧内容不正确");
stream.SetLength(0); bridge.ReleaseAll(); input = ReadInput();
pointer = input.GetType().GetField("LeftPointerState")!.GetValue(input)!; gamepad = input.GetType().GetField("GamepadState")!.GetValue(input)!;
if ((bool)pointer.GetType().GetProperty("Active")!.GetValue(pointer)! || Convert.ToInt32(gamepad.GetType().GetField("Buttons")!.GetValue(gamepad)) != 0) throw new Exception("厂商释放帧内容不正确");
Console.WriteLine("真实厂商程序集：输入帧压缩、键鼠、手柄及释放状态验证通过");
