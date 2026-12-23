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
    private int generation;

    // 清除预编辑时同步移除组合标记。不能让下一次 FinishComposingText 重新提交旧候选。
    private void ClearBuffer()
    {
        var buffer=EditableText;
        if(buffer==null)return;
        bool previous=clearingBuffer;
        clearingBuffer=true;
        try{
            BaseInputConnection.RemoveComposingSpans(buffer);
            buffer.Clear();
        }finally{clearingBuffer=previous;}
    }

    // 仅观看、失焦和断连后，系统输入法队列可能仍持有旧连接。
    // 先使其失效再移动焦点，防止在重新启用控制后跨会话发出残留输入。
    internal void CancelInput()
    {
        generation++;
        ClearBuffer();
        if(HasFocus)ClearFocus();
    }

    private void Commit(string? value)
    {
        ClearBuffer();
        if(!string.IsNullOrEmpty(value))TextCommitted?.Invoke(value);
    }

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
            Commit(e.Editable.ToString());
        };
    }

    public override bool DispatchKeyEvent(KeyEvent? e)
    {
        if (e?.Action == KeyEventActions.Multiple && e.Characters is { Length: >0 } value)
        {
            Commit(value);
            return true;
        }
        return base.DispatchKeyEvent(e);
    }

    public override IInputConnection? OnCreateInputConnection(EditorInfo? outAttrs)
    {
        if (outAttrs != null) outAttrs.ImeOptions |= ImeFlags.NoFullscreen | ImeFlags.NoExtractUi;
        generation++;
        ClearBuffer();
        var original = base.OnCreateInputConnection(outAttrs);
        return original == null ? null : new Connection(original, this);
    }

    private sealed class Connection : InputConnectionWrapper
    {
        private readonly ImeEditText owner;
        private readonly int generation;
        private bool Current=>generation==owner.generation;
        private bool Composing=>owner.EditableText is {} buffer&&BaseInputConnection.GetComposingSpanStart(buffer)>=0;
        public Connection(IInputConnection target, ImeEditText owner) : base(target, true)
        {this.owner=owner;generation=owner.generation;}

        public override bool SetComposingText(Java.Lang.ICharSequence? text,int newCursorPosition)
        {
            if(!Current)return false;
            // 平台写入文本与设置 span 的次序因输入法而异，中间的文字变化不能直接投递。
            owner.clearingBuffer=true;
            try{return base.SetComposingText(text,newCursorPosition);}
            finally{owner.clearingBuffer=false;}
        }
        public override bool SetComposingRegion(int start,int end)=>Current&&base.SetComposingRegion(start,end);

        public override bool FinishComposingText()
        {
            if(!Current)return false;
            // 只结束组合时文本没有变化，AfterTextChanged 不一定触发，必须单独消费这一轮候选。
            string? value=Composing?owner.EditableText?.ToString():null;
            owner.clearingBuffer=true;
            bool complete;
            try{complete=base.FinishComposingText();}
            finally{owner.clearingBuffer=false;}
            if(complete)owner.Commit(value);
            return complete;
        }
        public override bool CommitText(Java.Lang.ICharSequence? text, int newCursorPosition)
        {
            if(!Current)return false;
            owner.Commit(text?.ToString());
            return true;
        }
        public override bool DeleteSurroundingText(int beforeLength, int afterLength)
        {
            if(!Current)return false;
            if(Composing)return base.DeleteSurroundingText(beforeLength,afterLength);
            if (beforeLength > 0) owner.DeleteRequested?.Invoke();
            return true;
        }
        public override bool SendKeyEvent(KeyEvent? e)
        {
            if(!Current)return false;
            if(e?.Action==KeyEventActions.Multiple)return owner.DispatchKeyEvent(e);
            if (e != null && e.Action == KeyEventActions.Down)
            {
                if (e.KeyCode == Keycode.Enter) { owner.EnterRequested?.Invoke(); return true; }
                if (e.KeyCode == Keycode.Del) { owner.DeleteRequested?.Invoke(); return true; }
            }
            return base.SendKeyEvent(e);
        }
    }
}
