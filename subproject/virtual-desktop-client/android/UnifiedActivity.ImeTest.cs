#if VD_TEST_PROFILE
using Android.Views;
using Android.Views.InputMethods;
using Android.Widget;
using SystemClock=Android.OS.SystemClock;

namespace VirtualDesktopClient.Android;

public sealed partial class UnifiedActivity
{
    // 只使用已挂载的本应用控件，直接构造输入连接，不请求用户的系统键盘、剪贴板或全局注入。
    private async Task ProbeImeAsync()
    {
        CheckIdle();
        RequireTest(CanControl&&textInputSupported);
        using var meta=new EditorInfo();
        var first=ime.OnCreateInputConnection(meta)??throw new InvalidOperationException();
        Record("workflow composing");
        first.SetComposingText("zhong",1);
        first.SetComposingText("zhongwen",1);
        first.CommitText("中文",1);
        first.FinishComposingText();
        first.SetComposingText("测试",1);
        first.FinishComposingText();first.FinishComposingText();
        first.SetComposingText("取消",1);first.CommitText("",1);first.FinishComposingText();
        first.CommitText("重",1);first.CommitText("重",1);
        using(var multiple=new KeyEvent(SystemClock.UptimeMillis(),"输入",0,default))
            RequireTest(ime.DispatchKeyEvent(multiple));
        first.SetComposingText("待选",1);first.DeleteSurroundingText(1,0);
        first.CommitText("",1);first.FinishComposingText();
        await Task.Delay(160);
        first.DeleteSurroundingText(1,0);await Task.Delay(165);
        using(var enter=new KeyEvent(KeyEventActions.Down,Keycode.Enter))first.SendKeyEvent(enter);
        await Task.Delay(155);
        CheckIdle();Record("workflow release");
        first.SetComposingText("旧候选",1);
        viewOnly.PerformClick();first.CommitText("观看",1);viewOnly.PerformClick();
        // 重新获得输入许可也不能接受以前输入连接排队的提交。
        first.CommitText("迟到",1);first.FinishComposingText();
        var second=ime.OnCreateInputConnection(meta)??throw new InvalidOperationException();
        second.CommitText("恢复",1);
        await Task.Delay(150);CheckIdle();
        Button? FindTab(View? item)
        {
            if(item is Button b&&b.Text=="Tab")return b;
            if(item is not ViewGroup group)return null;
            for(int i=0;i<group.ChildCount;i++)if(FindTab(group.GetChildAt(i)) is {} found)return found;
            return null;
        }
        var key=FindTab(ime.Parent as View)??throw new InvalidOperationException();
        long down=SystemClock.UptimeMillis();
        void Press(MotionEventActions action){
            using var motion=MotionEvent.Obtain(down,SystemClock.UptimeMillis(),action,1,1,0)!;
            RequireTest(key.DispatchTouchEvent(motion));
        }
        Press(MotionEventActions.Down);
        try{await Task.Delay(735);CheckIdle();}
        finally{Press(MotionEventActions.Cancel);}
        await Task.Delay(230);CheckIdle();
        Record("workflow typing");
    }
}
#endif
