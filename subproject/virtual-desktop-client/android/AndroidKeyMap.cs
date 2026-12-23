using Android.Views;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

internal static class AndroidKeyMap
{
    // Virtual Desktop 使用 PC 扫描码，而 Android 的 Keycode 与扫描码并不相同。
    private static readonly ushort[] Letters = { 30, 48, 46, 32, 18, 33, 34, 35, 23, 36, 37, 38, 50, 49, 24, 25, 16, 19, 31, 20, 22, 47, 17, 45, 21, 44 };
    private static readonly ushort[] Digits = { 11, 2, 3, 4, 5, 6, 7, 8, 9, 10 };
    public static ushort Scan(Keycode code)
    {
        if (code >= Keycode.A && code <= Keycode.Z) return Letters[(int)code - (int)Keycode.A];
        if (code >= Keycode.Num0 && code <= Keycode.Num9) return Digits[(int)code - (int)Keycode.Num0];
        if (code >= Keycode.F1 && code <= Keycode.F10) return (ushort)(59 + (int)code - (int)Keycode.F1);
        return code switch
        {
            Keycode.Escape => 1, Keycode.Del => 14, Keycode.Tab => 15, Keycode.Enter => 28,
            Keycode.CtrlLeft => 29, Keycode.CtrlRight => 57373, Keycode.ShiftLeft => 42,
            Keycode.ShiftRight => 54, Keycode.AltLeft => 56, Keycode.AltRight => 57400,
            Keycode.Space => 57, Keycode.CapsLock => 58, Keycode.F11 => 87, Keycode.F12 => 88,
            Keycode.DpadUp => 57416, Keycode.DpadDown => 57424, Keycode.DpadLeft => 57419,
            Keycode.DpadRight => 57421, Keycode.ForwardDel => 57427, Keycode.MoveHome => 57415,
            Keycode.MoveEnd => 57423, Keycode.PageUp => 57417, Keycode.PageDown => 57425,
            Keycode.Minus => 12, Keycode.Equals => 13, Keycode.LeftBracket => 26,
            Keycode.RightBracket => 27, Keycode.Semicolon => 39, Keycode.Apostrophe => 40,
            Keycode.Grave => 41, Keycode.Backslash => 43, Keycode.Comma => 51,
            Keycode.Period => 52, Keycode.Slash => 53, _ => 0
        };
    }

    private static readonly Dictionary<int,int> VirtualKeys=KeyboardShortcut.Rows.SelectMany(row=>row.Split(' '))
        .Select(label=>MappingKeys.Parse(label)[0]).ToDictionary(key=>key.ScanCode,key=>key.VirtualKey);
    public static int Virtual(Keycode code)=>code switch {
        Keycode.CtrlRight=>163,Keycode.ShiftRight=>161,Keycode.AltRight=>165,Keycode.CapsLock=>20,
        Keycode.Minus=>189,Keycode.Equals=>187,Keycode.LeftBracket=>219,Keycode.RightBracket=>221,Keycode.Semicolon=>186,
        Keycode.Apostrophe=>222,Keycode.Grave=>192,Keycode.Backslash=>220,Keycode.Comma=>188,Keycode.Period=>190,Keycode.Slash=>191,
        _=>VirtualKeys.GetValueOrDefault(Scan(code))
    };
    public static (ushort Code, bool Shift) Character(char value)
    {
        if (value is >= 'a' and <= 'z') return (Letters[value - 'a'], false);
        if (value is >= 'A' and <= 'Z') return (Letters[value - 'A'], true);
        if (value is >= '0' and <= '9') return (Digits[value - '0'], false);
        const string plain = " -=[];'`\\,./";
        const string shifted = " _+{}:\"~|<>?";
        ushort[] codes = { 57, 12, 13, 26, 27, 39, 40, 41, 43, 51, 52, 53 };
        var p = plain.IndexOf(value); if (p >= 0) return (codes[p], false);
        p = shifted.IndexOf(value); if (p >= 0) return (codes[p], true);
        const string shiftedDigits = ")!@#$%^&*(";
        p = shiftedDigits.IndexOf(value); if (p >= 0) return (Digits[p], true);
        return value == '\n' ? ((ushort)28, false) : ((ushort)0, false);
    }
}
