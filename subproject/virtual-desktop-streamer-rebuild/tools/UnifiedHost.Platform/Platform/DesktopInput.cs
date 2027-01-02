using Aasc.Streamer.Plugin.RemoteGamepad;
using System.Text;

namespace VirtualDesktop.Server.Platform;

internal abstract class DesktopInput(DesktopScreen screen) : IDisposable
{
    /// <summary>可选 X11 剪贴板写入回调（由同进程插件注册），用于中文输入写入剪贴板时同步抑制回传回声。</summary>
    internal static Func<string, bool>? X11TextClipboardWriter { get; set; }
    private readonly HashSet<int> keys = [], buttons = [];
    private readonly (bool Available, bool Feedback) gamepadSupport = GamepadDevice.Probe();
    private GamepadDevice? gamepad;
    protected DesktopScreen Screen { get; private set; } = screen;
    internal void SelectScreen(DesktopScreen screen) => Screen = screen;
    internal bool GamepadAvailable => gamepadSupport.Available;
    internal bool Rumble => gamepadSupport.Feedback;
    internal int Feedback => gamepad?.Feedback ?? 0;
    internal bool Holding => keys.Count > 0 || buttons.Count > 0 || gamepad != null;

    internal static DesktopInput? TryOpen(DesktopScreen screen)
    {
        try { return OperatingSystem.IsWindows() ? new WindowsInput(screen) : new X11Input(screen); }
        catch (Exception ex) when (ex is IOException or DllNotFoundException or EntryPointNotFoundException)
        { return null; }
    }

    protected abstract void Key(int code, bool down);
    protected abstract void Button(int code, bool down);
    protected abstract void Move(int x, int y, bool relative);
    protected abstract void Wheel(float x, float y);
    protected abstract void Text(string text);
    protected abstract void Close();

    internal void Apply(RemoteRequest r)
    {
        if (!float.IsFinite(r.X) || !float.IsFinite(r.Y)) throw new InvalidDataException("invalid_input");
        switch (r.Kind)
        {
            case "KeyDown" when r.Code is >= 8 and <= 254: keys.Add(r.Code); Key(r.Code, true); return;
            case "KeyUp" when r.Code is >= 8 and <= 254:
                if (keys.Contains(r.Code)) { Key(r.Code, false); keys.Remove(r.Code); }
                return;
            case "MouseDown" when r.Code is >= 1 and <= 5:
                if (buttons.Add(r.Code)) Button(r.Code, true);
                return;
            case "MouseUp" when r.Code is >= 1 and <= 5:
                if (buttons.Contains(r.Code)) { Button(r.Code, false); buttons.Remove(r.Code); }
                return;
            case "MouseMove" or "MouseAbs" when r.X is >= 0 and <= 1 && r.Y is >= 0 and <= 1:
                (int x, int y) = Screen.Point(r.X, r.Y);
                Move(x, y, false);
                return;
            case "MouseRelative" when Math.Abs(r.X) <= 16384 && Math.Abs(r.Y) <= 16384:
                Move((int)Math.Round(r.X), (int)Math.Round(r.Y), true);
                return;
            case "Scroll" when Math.Abs(r.X) <= 120 && Math.Abs(r.Y) <= 120: Wheel(r.X, r.Y); return;
            case "TextInput" when r.Data is { Length: > 0 and <= 4096 } text && !text.Contains('\0'):
                if (keys.Count > 0) throw new InvalidDataException("text_input_busy");
                Text(text);
                return;
            case "Gamepad" when GamepadAvailable:
                GamepadDevice.Validate(r);
                gamepad ??= GamepadDevice.Open(Rumble);
                gamepad.Send(r);
                return;
            case "ReleaseAll": Release(); return;
            default: throw new InvalidDataException("invalid_input");
        }
    }

    internal bool Release()
    {
        // 单个失效键或已拔出的手柄不能阻止其余按键释放。只松开本会话按下的键。
        bool released = true;
        foreach (int code in buttons) try { Button(code, false); } catch (Exception) { released = false; }
        foreach (int code in keys) try { Key(code, false); } catch (Exception) { released = false; }
        keys.Clear();
        buttons.Clear();
        return ReleaseGamepad() && released;
    }

    // 原协议可以独立结束手柄仿真。此时仍在按下的键鼠须由后续输入帧或断开流程松开。
    internal bool ReleaseGamepad()
    {
        GamepadDevice? previous = gamepad;
        gamepad = null;
        try { previous?.Dispose(); return true; }
        catch (Exception) { return false; }
    }
    public void Dispose() { Release(); Close(); }
}

internal sealed class X11Input(DesktopScreen screen) : DesktopInput(screen)
{
    private readonly X11Connection x11 = new(true);
    private readonly Dictionary<int, byte> held = [];
    private static uint KeySymbol(int key) => key switch
    {
        >= 0x41 and <= 0x5a => (uint)(key + 32),
        >= 0x30 and <= 0x39 or 0x20 => (uint)key,
        >= 0x70 and <= 0x87 => (uint)(0xffbe + key - 0x70),
        >= 0x60 and <= 0x69 => (uint)(0xffb0 + key - 0x60),
        8 => 0xff08, 9 => 0xff09, 13 => 0xff0d, 19 => 0xff13, 20 => 0xffe5, 27 => 0xff1b,
        16 or 160 => 0xffe1, 161 => 0xffe2, 17 or 162 => 0xffe3, 163 => 0xffe4,
        18 or 164 => 0xffe9, 165 => 0xffea, 91 => 0xffeb, 92 => 0xffec, 93 => 0xff67,
        33 => 0xff55, 34 => 0xff56, 35 => 0xff57, 36 => 0xff50, 37 => 0xff51, 38 => 0xff52,
        39 => 0xff53, 40 => 0xff54, 44 => 0xff61, 45 => 0xff63, 46 => 0xffff,
        106 => 0xffaa, 107 => 0xffab, 109 => 0xffad, 110 => 0xffae, 111 => 0xffaf,
        144 => 0xff7f, 145 => 0xff14, 186 => 59, 187 => 61, 188 => 44, 189 => 45, 190 => 46,
        191 => 47, 192 => 96, 219 => 91, 220 => 92, 221 => 93, 222 => 39,
        173 => 0x1008ff12, 174 => 0x1008ff11, 175 => 0x1008ff13, 176 => 0x1008ff17,
        177 => 0x1008ff16, 178 => 0x1008ff15, 179 => 0x1008ff14,
        _ => throw new InvalidDataException("unsupported_key")
    };

    protected override void Key(int code, bool down)
    {
        if (down)
        {
            byte mapped = x11.Keycode(KeySymbol(code));
            held[code] = mapped;
            x11.Event(2, mapped);
        }
        else if (held.Remove(code, out byte key)) x11.Event(3, key);
    }

    protected override void Button(int code, bool down) =>
        x11.Event(down ? (byte)4 : (byte)5, code switch { 1 => 1, 2 => 3, 3 => 2, 4 => 8, _ => 9 });
    protected override void Move(int x, int y, bool relative) => x11.Event(6, relative ? (byte)1 : (byte)0, x, y);
    protected override void Wheel(float x, float y)
    {
        void Steps(float amount, byte positive, byte negative)
        {
            int steps = amount == 0 ? 0 : Math.Max(1, (int)Math.Round(Math.Abs(amount) / 15));
            for (int i = 0; i < steps; i++)
            {
                byte detail = amount > 0 ? positive : negative;
                x11.Event(4, detail);
                x11.Event(5, detail);
            }
        }
        Steps(x, 7, 6);
        Steps(y, 4, 5);
    }

    private static readonly string[] TerminalClasses =
    [
        "terminal", "xterm", "rxvt", "urxvt", "konsole", "qterminal", "alacritty",
        "kitty", "wezterm", "tilix", "sakura", "terminator", "guake", "yakuake", "tilda", "foot"
    ];

    private static bool IsTerminalWindow(string wmClass)
    {
        if (string.IsNullOrEmpty(wmClass)) return false;
        foreach (string token in TerminalClasses)
            if (wmClass.Contains(token, StringComparison.Ordinal)) return true;
        return false;
    }

    protected override void Text(string text)
    {
        if (text.Length > 4096) throw new InvalidDataException("text_too_long");
        // 优先经由 X11 CLIPBOARD + Ctrl+V（终端自动改用 Ctrl+Shift+V）粘贴任意中英文/Unicode，
        // 兼容未启动 IBus/Fcitx5 的 Openbox 等桌面及浏览器/编辑器/终端；无 xclip 时回退 Ctrl+Shift+U。
        if (TryPasteViaClipboard(text)) return;
        if (text.Length > 256) throw new InvalidDataException("text_too_long");
        foreach (Rune rune in text.EnumerateRunes())
        {
            try
            {
                Key(162, true); Key(160, true); Key(85, true);
            }
            finally { Key(85, false); Key(160, false); Key(162, false); }
            foreach (char digit in rune.Value.ToString("X"))
            {
                Key(digit, true);
                Key(digit, false);
            }
            Key(13, true); Key(13, false);
        }
    }

    private bool TryPasteViaClipboard(string text)
    {
        bool written = false;
        Func<string, bool>? writer = X11TextClipboardWriter;
        if (writer != null)
        {
            try { written = writer(text); } catch (Exception) { written = false; }
        }
        else if (File.Exists("/usr/bin/xclip"))
        {
            try
            {
                using DesktopClipboard? cb = DesktopClipboard.TryOpen();
                if (cb != null)
                {
                    cb.WriteAsync(Encoding.UTF8.GetBytes(text), false, CancellationToken.None).GetAwaiter().GetResult();
                    written = true;
                }
            }
            catch (Exception) { written = false; }
        }
        if (!written) return false;

        bool terminal = IsTerminalWindow(x11.ForegroundWindowClass());
        try
        {
            Key(162, true); // Left Ctrl
            if (terminal) Key(160, true); // Left Shift
            Key(86, true); // V
        }
        finally
        {
            Key(86, false);
            if (terminal) Key(160, false);
            Key(162, false);
        }
        Thread.Sleep(40);
        return true;
    }

    protected override void Close() => x11.Dispose();
}
