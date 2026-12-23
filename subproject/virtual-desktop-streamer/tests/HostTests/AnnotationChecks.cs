using Aasc.Streamer.Plugin.RemoteGamepad;

internal static partial class MediaChecks
{
    private static async Task CheckAnnotations(Action<bool,string> check)
    {
        RemoteAccess Role(params string[] scopes)=>new(new RemoteAccessProfile{Allow=scopes,ExpiresAt=long.MaxValue});
        foreach(var grant in new[]{RemoteAccess.Administrator,RemoteAccess.Local,RemoteAccess.Account,Role("media"),Role("annotate")})
            check(!grant.HasAnnotations&&!grant.Allows(new RemoteRequest{Type="annotation.join"}),"批注要求显式双授权");
        var valid=Role("media","annotate");
        check(valid.HasAnnotations&&valid.Allows(new RemoteRequest{Type="annotation.stroke"})&&
              !valid.Allows(new RemoteRequest{Type="input.send"}),"批注本身不能获得控制");
        long stamp=0;
        var rooms=new AnnotationRooms(()=>stamp);
        var messages=new List<RemoteReply>();
        bool alive=true;
        var a=new AnnotationRooms.Peer(()=>true,m=>Task.CompletedTask);
        var b=new AnnotationRooms.Peer(()=>alive,m=>{messages.Add(m);return Task.CompletedTask;});
        var outside=new AnnotationRooms.Peer(()=>true,m=>throw new IOException("越房"));
        async Task<RemoteReply?> Request(AnnotationRooms.Peer who,string type,string? code=null,int[]? points=null)=>
            await rooms.ExecuteAsync(who,new RemoteRequest{Type="annotation."+type,InkRoom=code,InkPen=who.Pen,Ink=points});
        string room=(await Request(a,"open"))!.InkRoom!;
        string other=(await Request(outside,"open"))!.InkRoom!;
        check(room.Length==12&&room!=other&&b.Pen==0,"批注服务分配随机房间");
        check((await Request(b,"join","bad"))?.Error=="annotation_unknown","未知批注码不允许加入");
        check((await Request(b,"join",room))?.InkPen>0&&a.Pen%4!=b.Pen%4,"按连接分配笔号及颜色");
        var guests=Enumerable.Range(0,3).Select(_=>new AnnotationRooms.Peer(()=>true,m=>Task.CompletedTask)).ToArray();
        foreach(var guest in guests.Take(2))await Request(guest,"join",room);
        check((await Request(guests[2],"join",room))?.Error=="annotation_full","同房最多四人");
        foreach(int[] invalid in new int[][]{[],[0],[-1,0],[10001,1],new int[34]})
            check((await Request(a,"stroke",points:invalid))?.Error=="annotation_points","拒绝越界、超长及不成对的坐标");
        await Request(a,"stroke",points:[0,10000,5000,0]);
        check(messages.Count==1&&messages[0].InkFor==b.Pen&&messages[0].InkPen==a.Pen&&messages[0].Ink!.Length==4&&
            outside.Room==other,"同房转发真实笔号，不含其他房间");
        await Request(a,"clear");
        check(messages[^1].Type=="annotation.clear"&&messages[^1].InkPen==a.Pen,"清除只能作用于当前作者");
        int old=b.Pen;
        await Request(b,"leave");await Request(b,"join",room);
        check(old!=b.Pen&&(await rooms.ExecuteAsync(b,new RemoteRequest{Type="annotation.clear",InkPen=old}))?.Error=="annotation_stale",
            "重进后的旧成员号被拒绝");
        alive=false;
        await Request(a,"stroke",points:[10,20]);
        check(messages.Count==2,"接收成员停用后不再推送");
        stamp=1000;
        for(int i=0;i<30;i++)await Request(a,"stroke",points:[10,20]);
        check((await Request(a,"stroke",points:[10,20]))?.Error=="annotation_rate","批注频率封顶");
        stamp=2000;
        check(await Request(a,"stroke",points:[10,20])==null,"下一秒恢复批注额度");
        foreach(var item in guests.Append(a).Append(b))rooms.Leave(item);
        check((await Request(guests[0],"join",room))?.Error=="annotation_unknown","最后成员退出后旧房间码立即失效");
    }
}
