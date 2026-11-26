using Android.Content;
using Android.Views.InputMethods;
using Android.Widget;

namespace VirtualDesktopClient.Android;

internal sealed class ImeEditText : EditText
{
    public Action<string>? TextCommitted { get; set; }
    public Action? DeleteRequested { get; set; }
    public ImeEditText(Context context) : base(context) { SetSingleLine(true); }
    public override IInputConnection? OnCreateInputConnection(EditorInfo? outAttrs)
    {
        var original = base.OnCreateInputConnection(outAttrs);
        return original == null ? null : new Connection(original, this);
    }
    private sealed class Connection : InputConnectionWrapper
    {
        private readonly ImeEditText owner;
        public Connection(IInputConnection target, ImeEditText owner) : base(target, true) { this.owner = owner; }
        public override bool CommitText(Java.Lang.ICharSequence? text, int newCursorPosition)
        { if (text != null) owner.TextCommitted?.Invoke(text.ToString()!); return true; }
        public override bool DeleteSurroundingText(int beforeLength, int afterLength)
        { if (beforeLength > 0) owner.DeleteRequested?.Invoke(); return true; }
    }
}
