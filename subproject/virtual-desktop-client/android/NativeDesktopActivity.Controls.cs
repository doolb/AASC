using Android.Content;
using Android.Graphics;
using Android.Views;
using Android.Views.InputMethods;
using Android.Widget;
using VirtualDesktopClient.Native;
using Button=Android.Widget.Button;
using View=Android.Views.View;

namespace VirtualDesktopClient.Android;

public sealed partial class NativeDesktopActivity
{
    private ImeEditText? ime;
    private ClipboardManager? board;
    private string? clipboardBaseline;
    private AlertDialog? sensitiveDialog;
    private int sync;
    private Button? syncButton;
    private void BuildTools(LinearLayout parent,NativeSession item,PhoneRequest? choice)
    {
        var row=ui.Row();
        var scroll=new HorizontalScrollView(this){HorizontalScrollBarEnabled=true};
        scroll.AddView(row);parent.AddView(scroll,new LinearLayout.LayoutParams(-1,-2));
        Button Tool(string title,Action action,bool primary=false)
        {
            var button=ui.Button(title,()=>{if(session==item)action();},primary);
            row.AddView(button,new LinearLayout.LayoutParams(-2,-2){RightMargin=ui.Dp(4)});
            return button;
        }
        Tool("断开",StopViewer);
        expand=Tool("全屏",ToggleBars);
        if(choice==null)
        {
            zoom=Tool("原始大小",()=>{
                item.ReleaseInput();ResetPointer();oneToOne=!oneToOne;
                panX=panY=0;UpdateScale();
                zoom.Text=oneToOne?"适应窗口":"原始大小";
                if(oneToOne)line.Text="原始像素 · 双指拖动画面";
            });
        }
        if(choice!=null)Tool("切换屏幕",()=>ChooseDisplay(item,choice));
        calibration=Tool("确认校准",()=>item.Phone?.Calibrate(),true);
        Visible(calibration,false);
        if(choice?.Mode=="view")return;
        pauseButton=Tool("暂停控制",()=>{
            if(!item.Paused)ClearInteraction();
            item.Pause(!item.Paused);
            pauseButton.Text=item.Paused?"恢复控制":"暂停控制";
            line.Text=item.Paused?"已暂停输入和自动发送":"控制状态已更新";
        });
        if(!PhoneModes.Relative(choice?.Mode))
        {
            Button style=null!;
            style=Tool("直接点击",()=>{
                item.ReleaseInput();ResetPointer();pad=!pad;
                style.Text=pad?"触控板":"直接点击";
                line.Text=pad?"滑动移动 · 轻点单击 · 长按后拖动 · 双指滚动":"直接在画面上点按和拖动";
            });
        }
        if(choice?.Mode=="dex")return;
        if(choice==null || PhoneModes.Relative(choice.Mode))
        {
            Tool("右键",()=>ClickPointer(item,4));
            Tool("中键",()=>ClickPointer(item,2));
            Tool("滚轮 ↑",()=>SendPointer(item,0,1));
            Tool("滚轮 ↓",()=>SendPointer(item,0,-1));
        }
        if(choice?.Mode=="uhid")return;
        ime=new ImeEditText(this){Hint="输入后直接发送",TextSize=15,Visibility=ViewStates.Gone,
            TextCommitted=t=>{if(session==item)item.Text(t);},
            EnterRequested=()=>{if(session==item)item.Chord(13);},
            DeleteRequested=()=>{if(session==item)item.Chord(8);}};
        ime.SetTextColor(Color.White);ime.SetHintTextColor(Color.LightGray);
        parent.AddView(ime);
        Tool("键盘",()=>{
            if(!item.Active || !item.Connected || (choice!=null && item.Phone?.Keyboard!=true))
            {Notice("尚未获得键盘控制权");return;}
            if(ime.HasFocus){HideIme();return;}
            Visible(ime,true);ime.RequestFocus();
            (GetSystemService(InputMethodService) as InputMethodManager)?.ShowSoftInput(ime,ShowFlags.Implicit);
        },true);
        if(choice!=null)
        {
            if(choice.Mode!="sdk")return;
            Tool("返回",()=>PhoneKey(item,4));
            Tool("主页",()=>PhoneKey(item,3));
            Tool("最近任务",()=>PhoneKey(item,187));
            return;
        }
        if(item.Profile.Protocol=="vnc")
        {
            sync=3;
            item.ClipboardMode(true,true);
            syncButton=Tool("剪贴板 · 双向",()=>ChooseSync(item));
#if VD_TEST_PROFILE
            if(validationText is {} sink)
            {
                item.ClipboardText+=value=>sink.TrySetResult(value);
                return;
            }
#endif
            board=GetSystemService(ClipboardService) as ClipboardManager;
            CaptureAndroidClipboardBaseline();
            if(board!=null)board.PrimaryClipChanged+=ClipboardChanged;
            item.ClipboardSensitive+=req=>RunOnUiThread(()=>PromptSensitiveClipboard(item,req));
            item.ClipboardText+=text=>{
                var clip=item.Clipboard;
                if(clip==null)return;
                int rev=clip.Revision;
                RunOnUiThread(()=>{
                    if(session!=item || !item.Active || !clip.IsCurrent(rev) || board==null)return;
                    try
                    {
                        clip.Written(rev,text);
                        board.PrimaryClip=ClipData.NewPlainText("Virtual Desktop",text);
                        clipboardBaseline=RfbClipboard.Normalize(text);
                        line.Text="已写入本机剪贴板";
                    }
                    catch(Exception){line.Text="无法写入本机剪贴板，请确认应用在前台";}
                });
            };
        }
        foreach(var pair in new (string Label,int Key)[]{("Ctrl",17),("Alt",18),("Shift",16)})
        {
            Button modifier=null!;
            modifier=Tool(pair.Label,()=>{
                if(!item.Connected || !item.Active)return;
                bool down=!modifiers.Remove(pair.Key);
                if(down)modifiers.Add(pair.Key,modifier);
                modifier.Text=pair.Label+(down?" ✓":"");
                item.Key(pair.Key,down);
            });
        }
        Tool("Esc",()=>item.Chord(27));Tool("Tab",()=>item.Chord(9));
        Tool("Ctrl+C",()=>item.Chord(17,67));Tool("Ctrl+V",()=>item.Chord(17,86));
        Tool("Ctrl+A",()=>item.Chord(17,65));Tool("Alt+Tab",()=>item.Chord(18,9));
        Tool("Ctrl+Alt+Del",()=>item.Chord(17,18,46));
    }
    private void ChooseDisplay(NativeSession item,PhoneRequest selected)
    {
        var screens=topology?.Screens?.Where(s=>s.Available).ToArray()??[];
        ShowOptions("屏幕 · 切换后重新验证",screens.Select(NativeChoices.DisplayName).ToArray(),i=>{
            if(session!=item)return;
            var screen=screens[i];
            ShowOptions(screen.Name+" · 控制方式",screen.Modes.Select(NativeChoices.ModeName).ToArray(),m=>{
                if(session!=item)return;
                string? second=selected.Preview==screen.Id?selected.Screen:selected.Preview;
                nextScreen=selected with{Screen=screen.Id,Mode=screen.Modes[m],Preview=second};
                line.Text="正在释放旧屏输入，重新验证网关";
                item.Phone?.RequestSwitch();
                item.Dispose();
            });
        });
    }
    private void ChooseSync(NativeSession item)
    {
        string[] labels=["手动","仅发送","仅接收","双向","发送本地文本","取回远端文本"];
        ShowOptions("前台复制的纯文本 · 当前"+labels[sync],labels,async index=>{
            if(session!=item)return;
            if(index>=4)
            {
                // 选择框关闭后 Android 才把剪贴板访问权还给本窗口。只等当前会话恢复焦点。
                for(int i=0;i<15 && session==item && (!HasWindowFocus || !item.Active);i++)await Task.Delay(32);
                if(session!=item || !HasWindowFocus || !item.Active)return;
                try{if(index==4)SendClipboard(item,true);else item.Clipboard?.Fetch();}
                catch(Exception e){line.Text=e.Message;}
                return;
            }
            sync=index;
            syncButton!.Text="剪贴板 · "+labels[index];
            item.ClipboardMode((sync&1)!=0,(sync&2)!=0);
        });
    }
    private void CaptureAndroidClipboardBaseline()
    {
        try
        {
            var clip=board?.PrimaryClip;
            if(clip!=null && clip.ItemCount==1 && clip.GetItemAt(0)?.Text is string text)
                clipboardBaseline=RfbClipboard.Normalize(text);
            else clipboardBaseline=null;
        }
        catch(Exception){clipboardBaseline=null;}
    }
    private void PromptSensitiveClipboard(NativeSession item,SensitiveClipboardRequest req)
    {
        if(session!=item || !HasWindowFocus || item.Clipboard is not {} clip)return;
        sensitiveDialog?.Dismiss();
        string direction=req.Outgoing?"发送本机敏感文本到远端":"将远端敏感文本写入本机剪贴板";
        bool decided=false;
        var builder=new AlertDialog.Builder(this);
        builder.SetTitle("敏感文本一次性确认");
        builder.SetMessage($"设备：{item.Profile.Label}\n方向：{direction}\n命中规则：{req.Reason}\n\n为保护隐私已隐藏正文，仅对本次复制生效。");
        builder.SetPositiveButton("仅本次复制",(_,_)=>{decided=true;if(session==item)clip.ApproveSensitive(req.Revision,true);});
        builder.SetNegativeButton("取消",(_,_)=>{decided=true;if(session==item)clip.ApproveSensitive(req.Revision,false);});
        builder.SetOnDismissListener(new DismissAction(()=>{if(!decided && session==item)clip.ApproveSensitive(req.Revision,false);}));
        sensitiveDialog=builder.Show();
    }
    private sealed class DismissAction(Action onDismiss):Java.Lang.Object,IDialogInterfaceOnDismissListener
    {
        public void OnDismiss(IDialogInterface? dialog)=>onDismiss();
    }
    private void ClipboardChanged(object? sender,EventArgs e)
    {
        if((sync&1)!=0 && session is {} item)SendClipboard(item,false);
    }
    private void SyncAndroidClipboardOnResume(NativeSession item)
    {
        if(item.Profile.Protocol!="vnc" || (sync&1)==0 || !item.Active || !item.Connected || board==null)return;
        try
        {
            var clip=board.PrimaryClip;
            if(clip==null || clip.ItemCount!=1)return;
            if(clip.GetItemAt(0)?.Text is not string text)return;
            string normalized=RfbClipboard.Normalize(text);
            if(normalized==clipboardBaseline)return;
            SendClipboard(item,false);
        }
        catch(Exception){}
    }
    private void SendClipboard(NativeSession item,bool manual)
    {
        if(!item.Active || !item.Connected || item.Clipboard is not {} clipboard || !HasWindowFocus)return;
        try
        {
            var clip=board?.PrimaryClip;
            if(clip==null || clip.ItemCount!=1 || clip.Description?.Extras?.GetBoolean("android.content.extra.IS_SENSITIVE",false)==true)
            {
                clipboard.Retire();
                if(manual)line.Text="仅发送单项普通文本，已忽略空内容或敏感条目";
                return;
            }
            var entry=clip.GetItemAt(0);
            if(entry?.Uri!=null || entry?.Intent!=null || entry?.Text is not string text)
            {
                clipboard.Retire();
                if(manual)line.Text="剪贴板中没有可发送的纯文本";
                return;
            }
            clipboardBaseline=RfbClipboard.Normalize(text);
            clipboard.Offer(text,manual);
        }
        catch(Exception e){line.Text=e is IOException or NotSupportedException or InvalidDataException?e.Message:"无法读取剪贴板";}
    }
    private void HideIme()
    {
        if(ime==null)return;
        if(ime.HasFocus)(GetSystemService(InputMethodService) as InputMethodManager)?.HideSoftInputFromWindow(ime.WindowToken,0);
        ime.CancelInput();Visible(ime,false);
    }
    private readonly Dictionary<int,Button> modifiers=[];
    private void ClearInteraction()
    {
        HideIme();ResetPointer();
        foreach(var pair in modifiers)
        {
            session?.Key(pair.Key,false);
            pair.Value.Text=pair.Value.Text?.Replace(" ✓","");
        }
        modifiers.Clear();
    }
    private void StopInput()
    {
        sensitiveDialog?.Dismiss();sensitiveDialog=null;clipboardBaseline=null;
        ClearInteraction();ime=null;sync=0;syncButton=null;
        if(board!=null)board.PrimaryClipChanged-=ClipboardChanged;
        board=null;pad=false;relative=oneToOne=pan=false;panX=panY=0;
    }
    private void PhoneKey(NativeSession item,int code)
    {
        if(!item.Active || item.Phone is not {Keyboard:true} phone){Notice("手机键盘焦点未确认，未发送");return;}
        phone.Key(code,true);phone.Key(code,false);
    }
    public override bool DispatchKeyEvent(KeyEvent? e)
    {
        // 编辑框聚焦时让系统输入法先消费拼音、选词和编辑键，只通过 TextCommitted 提交结果。
        if(ime?.HasFocus==true && e!=null && !e.IsCtrlPressed && !e.IsAltPressed)return base.DispatchKeyEvent(e);
        if(session is {Active:true,Connected:true} item && e!=null &&
           e.Action is KeyEventActions.Down or KeyEventActions.Up && e.DeviceId>=0)
        {
            int vk=NativeKeys.FromAndroid((int)e.KeyCode);
            if(vk!=0 && (item.Phone==null || item.Phone.Keyboard))
            {
                item.Key(vk,e.Action==KeyEventActions.Down);
                return true;
            }
        }
        return base.DispatchKeyEvent(e);
    }
}
