using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Aasc.Streamer.Plugin.RemoteGamepad;

internal static partial class MediaChecks
{
    private static async Task CheckFiles(string data,int port,Action<bool,string> check)
    {
        using var deadline=new CancellationTokenSource(TimeSpan.FromSeconds(24));
        var cancel=deadline.Token;
        string ticket="vda1."+Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)).TrimEnd('=').Replace('+','-').Replace('/','_');
        static string Hash(byte[] bytes)=>Convert.ToHexStringLower(SHA256.HashData(bytes));
        string digest=Hash(Encoding.UTF8.GetBytes(ticket));
        string root=Path.Combine(data,"transfer","user-transfer-"+digest[..16]);
        string inbox=Path.Combine(root,"inbox"),outbox=Path.Combine(root,"outbox"),staging=Path.Combine(root,"staging");
        string config=Path.Combine(data,"remote-access.json");
        var expiresAt=DateTimeOffset.UtcNow.ToUnixTimeSeconds()+120;
        void SetPolicy(params string[] allow)=>File.WriteAllText(config,JsonSerializer.Serialize(new{version=1,profiles=new[]{
            new{id="transfer",tokenSha256=digest,expiresAt,allow}}}));
        async Task<ClientWebSocket> Connect(bool read,bool write)
        {
            var socket=new ClientWebSocket();
            await socket.ConnectAsync(new Uri("ws://127.0.0.1:"+port+"/session"),cancel);
            await Send(socket,new {type="session.authenticate",protocol=2,token=ticket},cancel);
            var ready=await Receive(socket,cancel);
            check(ready.GetProperty("type").GetString()=="session.ready"&&ready.TryGetProperty("fileRead",out _)==read&&
                ready.TryGetProperty("fileWrite",out _)==write&&!ready.GetProperty("input").GetBoolean(),"只披露授权的文件方向");
            return socket;
        }
        async Task<JsonElement> Ask(ClientWebSocket socket,string type,string? key=null,long? position=null,string? name=null,
            long? size=null,string? hash=null,string? block=null,long? stamp=null,string? error=null)
        {
            string id="file-"+Guid.NewGuid().ToString("N");
            await Send(socket,new {type,id,transfer=key,fileOffset=position,fileName=name,fileSize=size,fileHash=hash,data=block,fileStamp=stamp},cancel);
            using var payload=new MemoryStream();
            var buffer=new byte[16384];
            while(payload.Length<512*1024){
                var frame=await socket.ReceiveAsync(new ArraySegment<byte>(buffer),cancel);
                if(frame.MessageType!=WebSocketMessageType.Text)throw new InvalidDataException(type+" 提前断开");
                payload.Write(buffer,0,frame.Count);
                if(frame.EndOfMessage)break;
            }
            using var doc=JsonDocument.Parse(payload.ToArray());
            var reply=doc.RootElement.Clone();
            var reason=reply.TryGetProperty("error",out var rejected)?rejected.GetString():null;
            check(reply.GetProperty("id").GetString()==id&&reason==error&&(error!=null||reply.GetProperty("type").GetString()=="file.result"),
                type+" 校验响应 "+(error??"成功")+"，实际 "+(reason??"成功"));
            return reply;
        }
        static string Key(JsonElement reply)=>reply.GetProperty("file").GetProperty("transfer").GetString()!;
        try{
            check(!FileTransferSession.HasSpace(16*1024*1024,1)&&FileTransferSession.HasSpace(16*1024*1024+1,1),"文件预留空间精确边界");
            foreach(var account in new[]{RemoteAccess.Account,RemoteAccess.Administrator,RemoteAccess.Local})
                check(!account.Allows(new RemoteRequest{Type="file.list"})&&!account.Allows(new RemoteRequest{Type="file.put"}),"普通会话不能读取或上传文件");
            SetPolicy("files.read","files.write");
            using var first=await Connect(true,true);
            using var second=await Connect(true,true);
            check((await Ask(first,"file.list")).GetProperty("fileEntries").GetArrayLength()==0,"新授权目录为空");
            const string name="示例.二进制";
            byte[] dataBytes=RandomNumberGenerator.GetBytes(65536*2+1);
            var hash=Hash(dataBytes);
            File.WriteAllBytes(Path.Combine(outbox,name),dataBytes);
            if(!OperatingSystem.IsWindows())File.CreateSymbolicLink(Path.Combine(outbox,"link.dat"),config);
            foreach(string invalid in new[]{"../a","f\\b","x:y","NUL.txt","COM1","尾空格 ",".开头","..","x\u202Ey",new string('x',129)})
                await Ask(first,"file.put",name:invalid,size:0,error:"file_name");
            await Ask(first,"file.put",name:name,size:FileTransferSession.Limit+1,error:"file_size");
            var list=(await Ask(first,"file.list")).GetProperty("fileEntries");
            check(list.GetArrayLength()==1&&list[0].GetProperty("name").GetString()==name,"只展示个人可读的非链接普通文件");
            var stamp=list[0].GetProperty("stamp").GetInt64();
            await Ask(first,"file.get",name:name,size:dataBytes.Length,stamp:stamp-1,error:"file_changed");
            string download=Key(await Ask(first,"file.get",name:name,size:dataBytes.Length,stamp:stamp));
            await Ask(second,"file.read",download,0,error:"file_missing");
            await Ask(first,"file.write",download,0,error:"file_direction");
            await Ask(first,"file.put",name:"空白",size:0,error:"transfer_busy");
            await Ask(first,"file.pause",download,0);
            await Ask(first,"file.read",download,0,error:"file_paused");
            string upload=Key(await Ask(first,"file.put",name:name,size:dataBytes.Length));
            await Ask(first,"file.resume",download,0,error:"transfer_busy");
            await Ask(second,"file.put",name:name,size:2,error:"file_exists");
            await Ask(first,"file.write",upload,1,block:"YQ==",error:"file_offset");
            await Ask(first,"file.write",upload,0,block:"@@",error:"file_chunk");
            await Ask(first,"file.write",upload,0,block:Convert.ToBase64String(dataBytes,0,65537),error:"file_chunk");
            using var received=new MemoryStream();
            for(int i=0;i<dataBytes.Length;i+=65536){
                int count=Math.Min(65536,dataBytes.Length-i);
                var reply=await Ask(first,"file.write",upload,i,block:Convert.ToBase64String(dataBytes,i,count));
                check(reply.GetProperty("file").GetProperty("offset").GetInt32()==i+count,"写入块确认真实长度");
                await Ask(first,"file.pause",upload,i+count);
                await Ask(first,"file.resume",download,i);
                received.Write(Convert.FromBase64String((await Ask(first,"file.read",download,i)).GetProperty("data").GetString()!));
                await Ask(first,"file.pause",download,i+count);
                await Ask(first,"file.resume",upload,i+count);
            }
            await Ask(first,"file.finish",upload,dataBytes.Length,hash:hash);
            await Ask(first,"file.resume",download,dataBytes.Length);
            await Ask(first,"file.finish",download,dataBytes.Length,hash:hash);
            check(received.ToArray().SequenceEqual(dataBytes)&&File.ReadAllBytes(Path.Combine(inbox,name)).SequenceEqual(dataBytes),"交替暂停两方向，三块文件 SHA-256 与逐字节一致");
            await Ask(first,"file.put",name:name,size:0,error:"file_exists");
            string empty=Key(await Ask(first,"file.put",name:"空文件",size:0));
            await Ask(first,"file.finish",empty,0,hash:Hash([]));
            string broken=Key(await Ask(first,"file.put",name:"错误摘要",size:0));
            await Ask(first,"file.finish",broken,0,hash:hash,error:"file_hash");
            check(!File.Exists(Path.Combine(inbox,"错误摘要"))&&!Directory.EnumerateFiles(staging).Any(),"摘要失败清理临时文件");
            string incomplete=Key(await Ask(first,"file.put",name:"未完成",size:7));
            await Ask(first,"file.finish",incomplete,0,hash:hash,error:"file_incomplete");
            var paused=new List<string>();
            for(int i=0;i<8;i++){
                string id=Key(await Ask(first,"file.put",name:"暂存"+i,size:i<4?FileTransferSession.Limit-65536:1));
                paused.Add(id);await Ask(first,"file.pause",id,0);
            }
            await Ask(first,"file.put",name:"过多",size:0,error:"file_slots");
            await Ask(second,"file.put",name:"超额",size:FileTransferSession.Limit,error:"file_quota");
            foreach(string id in paused)await Ask(first,"file.cancel",id);
            check(!Directory.EnumerateFiles(staging).Any(),"取消八项任务释放占用");
            await Ask(second,"file.put",name:"断线",size:12);second.Abort();
            async Task Released(){
                for(int i=0;i<60&&Directory.EnumerateFiles(staging).Any();i++)await Task.Delay(50,cancel);
                check(!Directory.EnumerateFiles(staging).Any(),"会话关闭后暂存回收");
            }
            await Released();
            await Ask(first,"file.put",name:"撤回",size:12);
            SetPolicy("files.read");await Released();
            using var reader=await Connect(true,false);
            await Ask(reader,"file.put",name:"拒绝",size:1,error:"access_denied");
            SetPolicy("files.write");
            using var writer=await Connect(false,true);
            await Ask(writer,"file.list",error:"access_denied");
            check(File.ReadAllBytes(Path.Combine(inbox,name)).SequenceEqual(dataBytes),"撤销和清除不影响已完成文件");
            if(!OperatingSystem.IsWindows()){
                Directory.Move(inbox,inbox+".hold");
                Directory.CreateSymbolicLink(inbox,outbox);
                try{await Ask(writer,"file.put",name:"拒绝链接",size:0,error:"file_path");}
                finally{Directory.Delete(inbox);Directory.Move(inbox+".hold",inbox);}
            }
        }finally{File.Delete(config);}
    }
}
