using Android.App;
using Android.Content;
using Android.Graphics;
using Android.Views;
using Android.Widget;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

/// <summary>两个工作台共用本地键盘和快捷组合，既有 IME 编辑框继续处理中文，不拦截系统键。</summary>
internal sealed class ComputerKeyboard
{
    private readonly KeyboardComposer composer;
    private readonly Activity owner;
    private readonly NativeUi ui;
    private readonly Action reset;
    private Action? redraw;
    internal ComputerKeyboard(Activity owner,NativeUi ui,LinearLayout panel,Action reset,Func<bool> allowed,Action<string,MappingKey,bool> send)
    {
        this.owner=owner;this.ui=ui;this.reset=reset;
        composer=new KeyboardComposer(send,allowed);
        panel.AddView(ui.Button("电脑键盘 · 组合与快捷键",Show));
    }

    internal void Cancel(){composer.Cancel();redraw?.Invoke();}
    private void Show()
    {
        reset();
        var prefs=owner.GetSharedPreferences("vd-input",FileCreationMode.Private)!;
        string saved=prefs.GetString("shortcuts",KeyboardShortcut.Defaults)??KeyboardShortcut.Defaults;
        var body=ui.Column();body.SetPadding(ui.Dp(12),0,ui.Dp(12),ui.Dp(16));
        var scroll=new ScrollView(owner);scroll.AddView(body);
        var prompt=ui.Text("按住按键进行输入。组合模式下点选 1–4 键，再按发送。",13);body.AddView(prompt);
        var combo=new Switch(owner){Text="组合模式"};combo.SetTextColor(Color.ParseColor(ClientUi.Ink));body.AddView(combo);
        var send=ui.Button("发送组合",()=>{},true);body.AddView(send);
        var clear=ui.Button("清空选择",Cancel);body.AddView(clear);
        void Refresh(){
            send.Text=composer.Pending==""?"发送组合":"发送 "+composer.Pending;
            send.Enabled=composer.Pending!="";send.Visibility=clear.Visibility=combo.Checked?ViewStates.Visible:ViewStates.Gone;
        }
        redraw=Refresh;combo.CheckedChange+=(_,_)=>Cancel();Refresh();
        send.Click+=async(_,_)=>{try{await composer.CommitAsync();Refresh();}catch(Exception e){prompt.Text=e.Message;}};
        var shortcuts=ui.Column();body.AddView(shortcuts);
        void Render(string text){
            var items=KeyboardShortcut.Parse(text);
            shortcuts.RemoveAllViews();
            var grid=ui.Grid(shortcuts,2);
            foreach(var item in items) {
                var button=ui.Button(item.Name,()=>{});button.ContentDescription=item.Name+" "+string.Join("+",item.Keys.Select(k=>k.Label));
                button.Click+=async(_,_)=>{try{await composer.PulseAsync(item.Keys);}catch(Exception e){prompt.Text=e.Message;}};
                ui.Cell(grid,button,116);
            }
        }
        try{Render(saved);}catch(ArgumentException){Render(KeyboardShortcut.Defaults);prompt.Text="快捷键格式异常，先使用默认配置，原文件保留";}
        body.AddView(ui.Text("电脑键盘",16));
        var rowGrid=ui.Grid(body,4);
        foreach(string label in KeyboardShortcut.Rows.SelectMany(row=>row.Split(' '))){
            var key=MappingKeys.Parse(label)[0];
            var button=ui.Button(label,()=>{});button.TextSize=label.Length>5?9:12;button.SetPadding(0,0,0,0);
            string source="computer-"+label;
            NativeUi.Hold(button,()=>{
                try{if(combo.Checked){composer.Toggle(key);Refresh();return;}composer.Hold(source,key,true);}
                catch(Exception e){prompt.Text=e.Message;}
            },()=>composer.Hold(source,key,false));
            ui.Cell(rowGrid,button,56);
        }
        var field=ui.Field(body,"编辑快捷键，名称=组合，使用分号分隔",saved);
        field.SetSingleLine(false);field.SetMinLines(3);
        var result=ui.Text("",13);body.AddView(result);
        body.AddView(ui.Button("保存快捷键",()=>{
            try{
                string next=field.Text??"";
                KeyboardShortcut.Parse(next);
                if(!prefs.Edit()!.PutString("shortcuts",next)!.Commit())throw new IOException("本机保存失败");
                Cancel();Render(next);result.Text="快捷键已保存在本机";
            }catch(Exception e){result.Text=e.Message;}
        }));
        body.AddView(ui.Button("填入默认组合",()=>field.Text=KeyboardShortcut.Defaults));
        using var builder=new AlertDialog.Builder(owner);
        builder.SetTitle("电脑键盘与快捷键");builder.SetView(scroll);builder.SetNegativeButton("收起",(_,_)=>Cancel());
        var dialog=builder.Create()!;
        dialog.DismissEvent+=(_,_)=>{redraw=null;Cancel();};
        dialog.Show();
    }
}
