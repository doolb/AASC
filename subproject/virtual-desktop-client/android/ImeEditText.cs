using Android.Content;
using Android.Text;
using Android.Views;
using Android.Views.InputMethods;
using Android.Widget;

namespace VirtualDesktopClient.Android;

internal sealed class ImeEditText : EditText
{
    public Action<string>? TextCommitted { get; set; }
    public Action? DeleteRequested { get; set; }
    public Action? EnterRequested { get; set; }
    private bool clearingBuffer;

    public ImeEditText(Context context) : base(context)
    {
        SetSingleLine(true);
        InputType = InputTypes.ClassText;
        ImeOptions = (ImeAction)(ImeFlags.NoFullscreen | ImeFlags.NoExtractUi);
        AfterTextChanged += (_, e) =>
        {
            if (clearingBuffer || e.Editable == null || e.Editable.Length() == 0) return;
            // 部分厂商输入法通过 SetComposingText/FinishComposingText 将文本写入 Editable，提交后清空缓冲防止递归。
            if (BaseInputConnection.GetComposingSpanStart(e.Editable) >= 0) return;
            string committed = e.Editable.ToString() ?? "";
            clearingBuffer = true;
            try { e.Editable.Clear(); }
            finally { clearingBuffer = false; }
            if (!string.IsNullOrEmpty(committed)) TextCommitted?.Invoke(committed);
        };
    }

    public override bool DispatchKeyEvent(KeyEvent? e)
    {
        if (e != null && e.Action == KeyEventActions.Multiple && !string.IsNullOrEmpty(e.Characters))
        {
            TextCommitted?.Invoke(e.Characters);
            return true;
        }
        return base.DispatchKeyEvent(e);
    }

    public override IInputConnection? OnCreateInputConnection(EditorInfo? outAttrs)
    {
        if (outAttrs != null) outAttrs.ImeOptions |= ImeFlags.NoFullscreen | ImeFlags.NoExtractUi;
        var original = base.OnCreateInputConnection(outAttrs);
        return original == null ? null : new Connection(original, this);
    }

    private sealed class Connection : InputConnectionWrapper
    {
        private readonly ImeEditText owner;
        public Connection(IInputConnection target, ImeEditText owner) : base(target, true) { this.owner = owner; }
        public override bool CommitText(Java.Lang.ICharSequence? text, int newCursorPosition)
        {
            if (text != null && text.Length() > 0) owner.TextCommitted?.Invoke(text.ToString()!);
            return true;
        }
        public override bool DeleteSurroundingText(int beforeLength, int afterLength)
        {
            if (beforeLength > 0) owner.DeleteRequested?.Invoke();
            return true;
        }
        public override bool SendKeyEvent(KeyEvent? e)
        {
            if (e != null && e.Action == KeyEventActions.Down)
            {
                if (e.KeyCode == Keycode.Enter) { owner.EnterRequested?.Invoke(); return true; }
                if (e.KeyCode == Keycode.Del) { owner.DeleteRequested?.Invoke(); return true; }
            }
            return base.SendKeyEvent(e);
        }
    }
}
