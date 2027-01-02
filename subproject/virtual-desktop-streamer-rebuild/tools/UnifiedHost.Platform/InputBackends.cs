using System.Buffers.Binary;
using System.Runtime.InteropServices;
using System.Text;
using Aasc.Streamer.Plugin.Host;
using Aasc.Streamer.Plugin.RemoteGamepad;
using ObfN_C284;
using ObfN_C28B;
using ObfN_C29202;
using VirtualDesktop.Server.Platform;
using VirtualDesktopClient.Shared;

namespace Aasc.VirtualDesktop.Host;

/// <summary>客户端每帧发出完整持有状态。既要补发帧里消失的松开事件，也要保留长按产生的重复 KeyDown。</summary>
internal sealed class OriginalInputState(Action<RemoteRequest> send)
{
    private static readonly IReadOnlyDictionary<int, int> KeyMap = ScanCodes();
    private HashSet<int> keys = [], nextKeys = [];
    private int buttons;
    private (short X, short Y)? pointer;
    private ObfT_3DA0 gamepad;

    private static Dictionary<int, int> ScanCodes()
    {
        Dictionary<int, int> table = KeyboardShortcut.Rows.SelectMany(row => row.Split(' '))
            .Select(label => MappingKeys.Parse(label)[0]).ToDictionary(key => key.ScanCode, key => key.VirtualKey);
        // 补充实体键盘才有的扩展扫描码。保留 E0 前缀，避免数字区和方向键冲突。
        (int Scan, int Code)[] extra = [
            (0xe01d, 163), (54, 161), (0xe038, 165), (58, 20), (12, 189), (13, 187),
            (26, 219), (27, 221), (39, 186), (40, 222), (41, 192), (43, 220), (51, 188),
            (52, 190), (53, 191), (0xe05c, 92), (0xe05d, 93), (0xe037, 44), (69, 144),
            (70, 145), (0xe01c, 13), (0xe035, 111), (55, 106), (74, 109), (78, 107),
            (83, 110), (82, 96), (79, 97), (80, 98), (81, 99), (75, 100), (76, 101),
            (77, 102), (71, 103), (72, 104), (73, 105), (0xe020, 173), (0xe02e, 174),
            (0xe030, 175), (0xe019, 176), (0xe010, 177), (0xe024, 178), (0xe022, 179)
        ];
        foreach ((int scan, int code) in extra) table[scan] = code;
        return table;
    }

    internal void Clear()
    {
        pointer = null;
        buttons = 0;
        keys.Clear();
        ClearGamepad();
    }

    internal void ClearGamepad() => gamepad = default;

    private static ReadOnlySpan<byte> Bytes<T>(in T input) where T : unmanaged =>
        MemoryMarshal.AsBytes(MemoryMarshal.CreateReadOnlySpan(in input, 1));

    internal void Apply(ObfT_3DA1 state, DesktopScreen screen)
    {
        ApplyKeyboard(Bytes(state.ObfF_14AC8));
        // 左右指针共享宿主光标，叠加层内的操作不注入桌面。鼠标侧键可与触控同时出现。
        int held = ApplyPointer(state.ObfF_14AC6, screen) ?? ApplyPointer(state.ObfF_14AC7, screen) ?? -1;
        if (held < 0) { pointer = null; held = 0; }
        ReadOnlySpan<byte> mouse = Bytes(state.ObfF_14AC9);
        if (mouse[0] != 0)
        {
            held |= Bit(mouse[1], 1) | Bit(mouse[3], 2) | Bit(mouse[2], 4) | Bit(mouse[4], 8) | Bit(mouse[5], 16);
            float x = state.ObfF_14AC9.ObfF_14ADD, y = state.ObfF_14AC9.ObfF_14ADE;
            if (x != 0 || y != 0) send(new() { Kind = "MouseRelative", X = x, Y = y });
            int dx = state.ObfF_14AC9.ObfF_14ADF, dy = state.ObfF_14AC9.ObfF_14AE0;
            if (dx != 0 || dy != 0) send(new() { Kind = "Scroll", X = Math.Clamp(dx, -120, 120), Y = Math.Clamp(dy, -120, 120) });
        }
        for (int i = 0; i < 5; i++)
        {
            int mask = 1 << i;
            if (((held ^ buttons) & mask) != 0)
                send(new() { Kind = (held & mask) != 0 ? "MouseDown" : "MouseUp", Code = i + 1 });
        }
        buttons = held;
        ApplyGamepad(state.ObfF_14ACA);
    }

    private static int Bit(byte flag, int value) => flag == 0 ? 0 : value;

    internal static RemoteRequest Absolute(int x, int y, DesktopScreen screen) => new()
    {
        Kind = "MouseMove", X = Math.Clamp((x - screen.Left) / (screen.Width - 1f), 0, 1),
        Y = Math.Clamp((y - screen.Top) / (screen.Height - 1f), 0, 1)
    };

    private int? ApplyPointer(ObfT_3DA5 input, DesktopScreen screen)
    {
        ReadOnlySpan<byte> fields = Bytes(input);
        if (fields[0] == 0 || fields[1] != 0) return null;
        (short x, short y) = (input.ObfF_14AE6, input.ObfF_14AE7);
        if (pointer != (x, y)) send(Absolute(x, y, screen));
        pointer = (x, y);
        return Bit(fields[2], 1) | Bit(fields[3], 2) | Bit(fields[4], 4);
    }

    private void ApplyKeyboard(ReadOnlySpan<byte> data)
    {
        nextKeys.Clear();
        Span<int> down = stackalloc int[8];
        int count = 0;
        for (int i = 0; i < 24; i += 3)
        {
            int flags = data[i + 2];
            if ((flags & 1) == 0 || !KeyMap.TryGetValue(BinaryPrimitives.ReadUInt16LittleEndian(data[i..]), out int key)) continue;
            if (nextKeys.Add(key) && (!keys.Contains(key) || (flags & 2) != 0)) down[count++] = key;
        }
        foreach (int key in keys)
            if (!nextKeys.Contains(key)) send(new() { Kind = "KeyUp", Code = key });
        foreach (int key in down[..count]) send(new() { Kind = "KeyDown", Code = key });
        (keys, nextKeys) = (nextKeys, keys);
    }

    private void ApplyGamepad(ObfT_3DA0 value)
    {
        if (Bytes(value).SequenceEqual(Bytes(gamepad))) return;
        send(new()
        {
            Kind = "Gamepad", Buttons = (ushort)value.ObfF_14ABE, LeftTrigger = value.ObfF_14ABF,
            RightTrigger = value.ObfF_14AC0, LeftX = value.ObfF_14AC1, LeftY = value.ObfF_14AC2,
            RightX = value.ObfF_14AC3, RightY = value.ObfF_14AC4
        });
        gamepad = value;
    }
}

/// <summary>共享 DesktopInput 的键鼠、ViGEm/uinput 和反馈。锁覆盖切屏和释放，避免旧屏坐标与新屏输入混用。</summary>
public class PlatformInputInjectionBackend : IOriginalInputBackend
{
    private readonly object sync = new();
    private DesktopInput device;
    private readonly DesktopClipboard? clipboard;
    private readonly OriginalInputState decoder;
    private readonly Action<string> report;
    private DesktopScreen screen;
    private bool closed, gamepadBlocked;
    private int keyEvents, pointerEvents, padEvents;

    private readonly Action<DisplayDescriptor>? selectedDisplay;

    public PlatformInputInjectionBackend(PlatformOptions options, Action<string> report)
    {
        selectedDisplay = options.SelectedDisplay;
        this.report = report;
        DesktopScreen[] screens = DesktopScreen.List();
        if ((uint)options.Monitor >= screens.Length) throw new IOException("no_desktop");
        screen = screens[options.Monitor];
        device = DesktopInput.TryOpen(screen) ?? throw new IOException("input_unavailable");
        clipboard = options.Clipboard ? DesktopClipboard.TryOpen() : null;
        decoder = new(Apply);
        report($"input ready gamepad={device.GamepadAvailable} rumble={device.Rumble} clipboard={clipboard != null}");
    }

    public bool ClipboardAvailable => clipboard != null;
    public bool RumbleAvailable => device.Rumble && GamepadAvailable;
    public int Feedback { get { lock (sync) return device.Feedback; } }
    public bool GamepadAvailable => device.GamepadAvailable && !gamepadBlocked;

    public void SelectDisplay(DisplayDescriptor display)
    {
        lock (sync)
        {
            DesktopScreen next = new(display.Left, display.Top, display.Width, display.Height, display.IsPrimary);
            selectedDisplay?.Invoke(display);
            if (screen == next) return;
            ReleaseAll();
            device.SelectScreen(screen = next);
        }
    }

    /// <summary>切换 Linux X11 DISPLAY 后在锁内安全释放旧按键并按新 DISPLAY 重建 XTEST 与 uinput 输入设备。</summary>
    public void ReloadDisplay()
    {
        lock (sync)
        {
            if (closed) return;
            ReleaseAll();
            DesktopScreen[] screens = DesktopScreen.List();
            if (screens.Length == 0) return;
            DesktopScreen next = screens[0];
            DesktopInput? reopened = DesktopInput.TryOpen(next);
            if (reopened == null) return;
            device.Dispose();
            device = reopened;
            screen = next;
            gamepadBlocked = false;
            report($"input reloaded display={X11Connection.TryReadCurrentDisplay() ?? "default"} gamepad={device.GamepadAvailable} rumble={device.Rumble}");
        }
    }

    private void Apply(RemoteRequest request)
    {
        switch (request.Kind)
        {
            case "Gamepad":
                if (!GamepadAvailable) return;
                try { device.Apply(request); padEvents++; }
                catch (Exception error) when (error is IOException or InvalidOperationException or UnauthorizedAccessException)
                {
                    device.ReleaseGamepad();
                    gamepadBlocked = true;
                    report($"gamepad disabled reason={error.GetType().Name}");
                }
                return;
            case "KeyDown" or "KeyUp": keyEvents++; break;
            default: pointerEvents++; break;
        }
        device.Apply(request);
    }

    public ValueTask ApplyTrackingAndGamepadStateAsync(ObfT_3DA1 state, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        lock (sync)
        {
            ObjectDisposedException.ThrowIf(closed, this);
            decoder.Apply(state, screen);
        }
        return ValueTask.CompletedTask;
    }

    public void Inject(RemoteRequest request)
    {
        lock (sync)
        {
            ObjectDisposedException.ThrowIf(closed, this);
            if (request.Kind == "ReleaseAll") ReleaseAll();
            else Apply(request);
        }
    }

    public ValueTask InjectMouseMoveAsync(int x, int y, bool absolute, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        lock (sync) Inject(absolute ? OriginalInputState.Absolute(x, y, screen) : new() { Kind = "MouseRelative", X = x, Y = y });
        return ValueTask.CompletedTask;
    }

    public ValueTask InjectMouseButtonAsync(int button, bool pressed, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        Inject(new() { Kind = pressed ? "MouseDown" : "MouseUp", Code = button });
        return ValueTask.CompletedTask;
    }

    public ValueTask InjectKeyAsync(int keyCode, bool pressed, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        Inject(new() { Kind = pressed ? "KeyDown" : "KeyUp", Code = keyCode });
        return ValueTask.CompletedTask;
    }

    public void ReleaseGamepad()
    {
        lock (sync)
        {
            if (!device.ReleaseGamepad()) report("gamepad release failed");
            decoder.ClearGamepad();
        }
    }

    public void ReleaseAll()
    {
        lock (sync)
        {
            if (!device.Release()) report("input release failed");
            decoder.Clear();
        }
    }

    private static void ValidateClipboard(byte[] bytes, bool image)
    {
        if (image && !ClipboardImageCodec.IsValidPng(bytes)) throw new InvalidDataException("clipboard_png");
        if (!image && (bytes.Length > DesktopClipboard.TextLimit * 4 || bytes.Contains((byte)0) ||
            Encoding.UTF8.GetCharCount(bytes) > DesktopClipboard.TextLimit)) throw new InvalidDataException("clipboard_text");
    }

    public async Task<byte[]> ReadClipboardAsync(bool image, CancellationToken token)
    {
        if (clipboard == null) throw new NotSupportedException("clipboard_disabled");
        byte[] bytes = await clipboard.ReadAsync(image, token).ConfigureAwait(false);
        if (bytes.Length > 0) ValidateClipboard(bytes, image);
        return bytes;
    }

    public Task WriteClipboardAsync(byte[] bytes, bool image, CancellationToken token)
    {
        if (clipboard == null) throw new NotSupportedException("clipboard_disabled");
        ValidateClipboard(bytes, image);
        return clipboard.WriteAsync(bytes, image, token);
    }

    public ValueTask DisposeAsync()
    {
        lock (sync)
        {
            if (closed) return ValueTask.CompletedTask;
            closed = true;
            device.Dispose();
            clipboard?.Dispose();
            report($"input released keys={keyEvents} pointer={pointerEvents} gamepad={padEvents}");
        }
        return ValueTask.CompletedTask;
    }
}

public sealed class LinuxInputInjectionBackend(PlatformOptions options, Action<string> report)
    : PlatformInputInjectionBackend(options, report);
public sealed class WindowsInputInjectionBackend(PlatformOptions options, Action<string> report)
    : PlatformInputInjectionBackend(options, report);
