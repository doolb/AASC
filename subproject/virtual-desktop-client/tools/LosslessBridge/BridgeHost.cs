using System.Collections.Concurrent;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.Json;

namespace VirtualDesktopClient.Enhancement;

/// <summary>只在独立 STA 子进程执行。输入线程投递消息，所有原生生命周期操作回到同一线程。</summary>
public static class BridgeHost
{
    internal static readonly JsonSerializerOptions Json = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase, PropertyNameCaseInsensitive = true };
    private const uint CommandMessage = 0x8001;
    [StructLayout(LayoutKind.Sequential)] private struct Message { public nint Window; public uint Id; public nuint WParam; public nint LParam; public uint Time; public int X, Y; public uint Private; }
    [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] private static extern bool PeekMessage(out Message message, nint window, uint min, uint max, uint remove);
    [DllImport("user32.dll")] private static extern int GetMessage(out Message message, nint window, uint min, uint max);
    [DllImport("user32.dll")] private static extern bool TranslateMessage(ref Message message);
    [DllImport("user32.dll")] private static extern nint DispatchMessage(ref Message message);
    [DllImport("user32.dll")] private static extern bool PostThreadMessage(uint thread, uint message, nuint wparam, nint lparam);
    [DllImport("user32.dll")] private static extern bool IsWindow(nint hwnd);
    [DllImport("user32.dll")] private static extern nint GetAncestor(nint hwnd, uint flags);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(nint hwnd, out uint process);
    [DllImport("user32.dll")] private static extern nuint SetTimer(nint hwnd, nuint id, uint interval, nint callback);
    [DllImport("user32.dll")] private static extern bool KillTimer(nint hwnd, nuint id);
    private delegate bool WindowCallback(nint hwnd,nint parameter);
    [DllImport("user32.dll")]private static extern bool EnumWindows(WindowCallback callback,nint parameter);
    [DllImport("user32.dll")]private static extern bool IsWindowVisible(nint hwnd);
    [DllImport("user32.dll")]private static extern bool GetWindowDisplayAffinity(nint hwnd,out uint affinity);
    [StructLayout(LayoutKind.Sequential)]private struct Rect{public int Left,Top,Right,Bottom;}
    [DllImport("user32.dll")]private static extern bool GetWindowRect(nint hwnd,out Rect rect);

    public static int Run(string dllPath, long generation, int parentId)
    {
        var writeLock = new object();
        void Emit(BridgeEvent value) { lock (writeLock) { Console.Out.WriteLine(JsonSerializer.Serialize(value, Json)); Console.Out.Flush(); } }
        LosslessNative? native = null;
        nuint timer = 0;
        try
        {
            if (!OperatingSystem.IsWindows() || Thread.CurrentThread.GetApartmentState() != ApartmentState.STA) throw new InvalidOperationException("桥接需要 Windows STA");
            var commands = new ConcurrentQueue<string>();
            uint thread = GetCurrentThreadId();
            PeekMessage(out _, 0, 0, 0, 0);
            _ = Task.Run(async () => {
                try { while (await Console.In.ReadLineAsync() is { } line) { commands.Enqueue(line); PostThreadMessage(thread, CommandMessage, 0, 0); } }
                catch (IOException) { }
                finally { commands.Enqueue("EOF"); PostThreadMessage(thread, CommandMessage, 0, 0); }
            });
            // 在加载前二次校验，防止父进程检查后路径内容已变。
            new EnhancementOptions { DllPath = dllPath, FrameGeneration = true }.Validate();
            nint target = 0;
            native = new LosslessNative(dllPath, (status, hwnd, iw, ih, ow, oh, resized, scale, error) => {
                string state = error > 0 ? "failed" : status switch { 0 => "disabled", 1 => "suspended", 2 => "active", _ => "unknown" };
                Emit(new("state", generation, state, error > 0 ? $"原生错误 {error}" : null, iw, ih, ow, oh, status, error, scale));
            });
            Emit(new("ready", generation));
            timer = SetTimer(0, 0, 500, 0);
            var knownWindows=new HashSet<nint>();
            bool running = true, started = false;
            while (running && GetMessage(out var message, 0, 0, 0) > 0)
            {
                if (message.Id == CommandMessage)
                {
                    while (commands.TryDequeue(out string? line))
                    {
                        if (line == "EOF") { running = false; break; }
                        var command = JsonSerializer.Deserialize<BridgeCommand>(line, Json) ?? throw new InvalidDataException("桥接命令为空");
                        if (command.Generation != generation) continue;
                        if (command.Type == "stop") { running = false; break; }
                        if (command.Type != "start" || started || command.Options == null) throw new InvalidDataException("桥接命令顺序无效");
                        command.Options.Validate();
                        if (!Path.GetFullPath(command.Options.DllPath).Equals(Path.GetFullPath(dllPath), StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("DLL 路径不一致");
                        if (!long.TryParse(command.Window, out long handle)) throw new InvalidDataException("窗口句柄无效");
                        target = (nint)handle;
                        GetWindowThreadProcessId(target, out uint owner);
                        if (!IsWindow(target) || GetAncestor(target, 2) != target || owner != parentId) throw new InvalidDataException("目标必须是父客户端拥有的顶层窗口");
                        started = true;
                        native.Start(target, command.Options);
                        Emit(new("activated", generation, "starting"));
                    }
                }
                if (message.Id == 0x113)
                {
                    if(started)EnumWindows((window,_)=>{
                        GetWindowThreadProcessId(window,out uint owner);
                        if(owner!=Environment.ProcessId||!IsWindowVisible(window)||!knownWindows.Add(window))return true;
                        GetWindowRect(window,out var rect);GetWindowDisplayAffinity(window,out uint affinity);
                        Emit(new("output.window",generation,OutputWidth:rect.Right-rect.Left,OutputHeight:rect.Bottom-rect.Top,OutputWindow:(long)window,CaptureAffinity:affinity));return true;
                    },0);
                    using var parent = Process.GetProcessById(parentId);
                    if (parent.HasExited || (target != 0 && !IsWindow(target))) running = false;
                }
                TranslateMessage(ref message); DispatchMessage(ref message);
            }
            return 0;
        }
        catch (Exception error) { Emit(new("error", generation, "failed", error.GetBaseException().Message)); return 1; }
        finally
        {
            if (timer != 0) KillTimer(0, timer);
            try { native?.Dispose(); } catch (Exception error) { Emit(new("error", generation, "failed", error.Message)); }
            Emit(new("stopped", generation, "disabled"));
        }
    }
}
