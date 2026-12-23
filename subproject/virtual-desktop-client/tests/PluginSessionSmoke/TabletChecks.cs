using System.Text.Json;
using VirtualDesktopClient.Shared;

internal static class TabletChecks
{
    internal static void Run()
    {
        static void Check(bool valid,string step){if(!valid)throw new InvalidOperationException("触点异常 · "+step);}
        const string first="1234567890abcdef1234567890abcdef",second="0123456789abcdef0123456789abcdef";
        var sent=new List<JsonElement>();
        var input=new TabletInput(message=>sent.Add(JsonSerializer.SerializeToElement(message)));
        static JsonElement Ready(bool allow,string stream)=>JsonSerializer.SerializeToElement(new{tabletTouch=allow,tabletStream=stream});
        static JsonElement Error(string stream)=>JsonSerializer.SerializeToElement(new{id="tablet-"+stream});
        static string? Kind(JsonElement frame)=>frame.GetProperty("kind").GetString();
        static int[] Points(JsonElement frame)=>frame.GetProperty("contacts").Deserialize<int[]>()!;
        foreach(var invalid in new[]{JsonSerializer.SerializeToElement(new{}),Ready(false,first),Ready(true,new string('z',32)),Ready(true,"")}){
            input.Bind(invalid);
            Check(!input.Enable()&&!input.Down(1,.5,.5)&&sent.Count==0,"不可用时没有触点");
        }
        input.Bind(Ready(true,first));
        Check(!input.Enabled&&input.Enable()&&!input.Down(1,-.01,.2)&&!input.Down(2,double.NaN,0),"打开前和边界");
        for(int i=0;i<10;i++)Check(input.Down(1000+i,.5,i/10d),"十个触点");
        Check(!input.Down(1010,.1,.1)&&!input.Down(1000,.3,.5)&&sent.Count==10,"重复和超限");
        Check(Kind(sent[0])=="start"&&Points(sent[0]).SequenceEqual([1,32768,0]),"屏幕中心与顶部");
        input.Move(1000,-1,2);input.Move(1001,.25,.75);input.Move(1002,.5,double.NaN);
        input.Flush();
        Check(sent.Count==11&&Points(sent[^1]).Take(9).SequenceEqual([1,0,65535,2,16384,49151,3,32768,13107]),"多指合帧");
        input.Move(1003,.5,1);input.Up(1003);
        Check(Points(sent[^2])[11]==65535&&Points(sent[^1]).Length==27&&!input.Holds(1003),"抬起前发送最后位置");
        Check(input.Down(7,1,0),"复用第四个槽");
        var slots=Points(sent[^1]).Chunk(3).ToDictionary(p=>p[0]);
        Check(slots.Count==10&&slots[4].SequenceEqual([4,65535,0])&&slots[2][1]==16384,"其余指槽不动");
        int before=sent.Count;
        input.Bind(Ready(true,second));
        Check(!input.Pressed&&!input.Enabled&&sent.Count==before+1&&Kind(sent[^1])=="cancel"
            &&sent[^1].GetProperty("tabletStream").GetString()==first,"切流只取消旧流");
        Check(input.Enable()&&input.Down(0,0,0)&&!input.Failed(Error(first))&&input.Pressed,"迟到错误");
        Check(input.Failed(Error(second))&&!input.Available&&!input.Pressed&&Kind(sent[^1])=="cancel","操作错误清空手势");
        before=sent.Count;input.Reset(true);input.Up(0);
        Check(before==sent.Count&&!input.Enable(),"重复退出");
        Console.WriteLine("平板触点授权、十指上限、合帧、槽位复用、切流与错误恢复通过");
    }
}
