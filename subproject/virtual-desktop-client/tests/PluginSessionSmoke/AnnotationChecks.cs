using System.Text.Json;
using VirtualDesktopClient.Shared;

internal static class AnnotationChecks
{
    internal static async Task Interop()
    {
        if(!Console.IsInputRedirected)throw new InvalidOperationException();
        using var doc=JsonDocument.Parse((await Console.In.ReadLineAsync())!);
        var data=doc.RootElement;
        using var limit=new CancellationTokenSource(32000);
        var inbox=System.Threading.Channels.Channel.CreateUnbounded<JsonElement>();
        await using var session=new PluginSessionClient();
        session.Message=element=>inbox.Writer.TryWrite(element);
        await session.ConnectAsync("127.0.0.1",data.GetProperty("port").GetInt32(),data.GetProperty("ticket").GetString()!,false);
        var outgoing=new Queue<object>();
        var group=new AnnotationSession(outgoing.Enqueue,()=>{},()=>{});
        async Task Flush(){while(outgoing.TryDequeue(out object? item))await session.SendAsync(item);}
        async Task Until(Func<bool> done)
        {
            while(!done()){
                var incoming=await inbox.Reader.ReadAsync(limit.Token);
                if(incoming.GetProperty("type").GetString()=="operation.error")throw new InvalidDataException("批注请求失败");
                group.Receive(incoming);
            }
        }
        group.Bind(ClientUi.Capability(session.Capabilities,"annotations"));
        if(!group.Supported)throw new IOException("缺少临时批注授权");
        group.Join(data.GetProperty("room").GetString());await Flush();await Until(()=>group.Joined);
        group.SetDrawing(true,true);
        group.Point(1,.25,.25,true,true);await Flush();await Until(()=>group.Marks.Count==1);
        int sender=group.Marks[0].Author;
        Console.WriteLine("VD_INK_READY 1");await Console.Out.FlushAsync();
        await Until(()=>group.Marks.Any(m=>m.Author!=sender&&m.Points[0] is >2200 and <2800));
        group.Leave();await Flush();
    }

    internal static void Run()
    {
        long now=0;int releases=0;
        var sent=new List<JsonElement>();
        var group=new AnnotationSession(o=>sent.Add(JsonSerializer.SerializeToElement(o)),()=>releases++,()=>{},()=>now);
        void Verify(bool result){if(!result)throw new Exception("临时批注断言失败");}
        void Reply(object message)=>Verify(group.Receive(JsonSerializer.SerializeToElement(message)));
        group.Join(null);Verify(sent.Count==0);
        group.Bind(true);group.Join("bad");Verify(sent.Count==0);
        group.Join(" 012345abcdef ");
        string? id=sent[^1].GetProperty("id").GetString();
        Verify(sent[^1].GetProperty("inkRoom").GetString()=="012345ABCDEF");
        Reply(new{type="annotation.joined",id,inkPen=13,inkRoom="012345ABCDEF"});
        group.SetDrawing(true,false);Verify(!group.Drawing);
        group.SetDrawing(true,true);Verify(group.Drawing&&releases==1);
        group.Point(1,double.NaN,.2,true,false);
        group.Point(1,-.1,.2,true,false);Verify(sent.Count==1);
        group.Point(1,0,.5,true,false);group.Point(2,1,.5,true,true);
        group.Point(1,.1,.6,false,false);Verify(sent.Count==2);
        group.Point(1,1,.75,false,true);
        Verify(sent[^1].GetProperty("ink").EnumerateArray().Select(v=>v.GetInt32()).SequenceEqual([0,5000,10000,7500]));
        foreach(var coords in new int[][]{[1],[2,-1],[2,10001],new int[34]})
            Reply(new{type="annotation.stroke",inkPen=7,inkFor=13,ink=coords});
        Reply(new{type="annotation.stroke",inkPen=7,inkFor=12,ink=new[]{0,0}});
        Verify(group.Marks.Count==0);
        for(int i=0;i<300;i++)Reply(new{type="annotation.stroke",inkPen=i%2+2,inkFor=13,ink=new[]{i,0}});
        Verify(group.Marks.Count==256&&group.Marks[0].Points[0]==44);
        Reply(new{type="annotation.clear",inkPen=2,inkFor=13});
        Verify(group.Marks.Count==128&&group.Marks.All(line=>line.Author==3));
        now=4999;group.Tick();Verify(group.Marks.Count==128);
        now=5000;group.Tick();Verify(group.Marks.Count==0);
        group.Leave();Verify(!group.Drawing&&!group.Joined&&group.Room==""&&releases==2);
        group.Join(null);id=sent[^1].GetProperty("id").GetString();now+=8000;group.Tick();
        Reply(new{type="annotation.joined",id,inkPen=15,inkRoom="012345ABCDEF"});
        Verify(!group.Joined&&!group.Waiting&&sent[^1].GetProperty("type").GetString()=="annotation.leave");
        Console.WriteLine("原生批注坐标、边界、节流、唯一触点、容量、清除、退组、过期和迟到回包通过");
    }
}
