using System.Windows;
using System.Windows.Controls;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient;

public partial class NativeVideoWindow
{
    private ShortcutEditor quick=null!;
    private void InitializeShortcuts()
    {
        var body=new StackPanel();
        var fold=new Expander{Header="快捷应用与辅助唤醒",Content=body,Margin=new Thickness(0,4,0,8)};
        PluginDeviceTools.Children.Insert(0,fold);
        var entry=new Button{Content="当前设备的快捷操作",Visibility=Visibility.Collapsed};
        ((StackPanel)ConnectButton.Parent).Children.Add(entry);
        entry.Click+=(_,_)=>{ShowWorkspace();SetDrawer(true);ShowTool("device");fold.IsExpanded=true;fold.BringIntoView();};
        var hint=new TextBlock{TextWrapping=TextWrapping.Wrap};body.Children.Add(hint);
        var commands=new WrapPanel();body.Children.Add(commands);
        var selected=new StackPanel();body.Children.Add(selected);
        var search=new TextBox{MaxLength=64,ToolTip="搜索可添加目标"};body.Children.Add(search);
        var matches=new StackPanel();body.Children.Add(matches);
        static void ButtonIn(Panel parent,string name,Action click,bool enabled=true)
        {
            var b=new Button{Content=new TextBlock{Text=name,TextWrapping=TextWrapping.Wrap},IsEnabled=enabled};
            b.Click+=(_,_)=>click();parent.Children.Add(b);
        }
        bool Confirm(string prompt)=>MessageBox.Show(this,prompt,"当前设备",MessageBoxButton.OKCancel,MessageBoxImage.Question,
            MessageBoxResult.Cancel)==MessageBoxResult.OK;
        void Start(QuickChoice item)
        {
            if(Confirm(item.Kind=="wake"?"由当前宿主发出唤醒包给「"+item.Title+"」？":"在当前宿主启动「"+item.Title+"」？"))quick.Start(item);
        }
        void Results()
        {
            matches.Children.Clear();
            foreach(var item in quick.Search(search.Text))ButtonIn(matches,"添加 "+item.Label,()=>quick.Change(item.Id,int.MaxValue),quick.CanEdit);
            if(quick.Editing&&matches.Children.Count==0)matches.Children.Add(new TextBlock{Text="没有匹配的可添加目标"});
        }
        void Render()
        {
            selected.Children.Clear();commands.Children.Clear();
            entry.Visibility=quick.Enabled?Visibility.Visible:Visibility.Collapsed;
            hint.Text=quick.Hint;
            search.Visibility=quick.Editing?Visibility.Visible:Visibility.Collapsed;
            if(quick.Enabled){
                if(quick.Editing){
                    ButtonIn(commands,"保存顺序",quick.Save,quick.CanSave);
                    ButtonIn(commands,"放弃编辑",()=>{if(!quick.Dirty||Confirm("放弃未保存的快捷列表更改？"))quick.Discard();},!quick.Waiting);
                }else{
                    ButtonIn(commands,"编辑快捷列表",quick.Edit,quick.CanEdit);
                    ButtonIn(commands,"刷新",quick.Discard,!quick.Waiting);
                }
            }
            var items=quick.Selected;
            for(int index=0;index<items.Length;index++){
                var item=items[index];int position=index;
                if(!quick.Editing){
                    ButtonIn(selected,item.Label,()=>Start(item),item.Available&&!quick.Waiting);continue;
                }
                selected.Children.Add(new TextBlock{Text=item.Label,TextWrapping=TextWrapping.Wrap});
                var row=new WrapPanel();selected.Children.Add(row);
                ButtonIn(row,"上移",()=>quick.Change(item.Id,position-1),position>0&&quick.CanEdit);
                ButtonIn(row,"下移",()=>quick.Change(item.Id,position+1),position+1<items.Length&&quick.CanEdit);
                ButtonIn(row,"移除",()=>quick.Change(item.Id,-1),quick.CanEdit);
            }
            if(!quick.Editing)search.Clear();
            Results();
        }
        quick=new ShortcutEditor(message=>Send(message),Render);
        search.TextChanged+=(_,_)=>Results();
        quick.Reset(false);
    }
}
