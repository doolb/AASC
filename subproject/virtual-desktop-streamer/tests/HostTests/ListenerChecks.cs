using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using Aasc.Streamer.Plugin.Host;
using Aasc.Streamer.Plugin.Sdk;

internal static class ListenerChecks
{
    public static async Task RunAsync(string root, Action<bool,string> check)
    {
        const string token = "listener-test";
        string hash = Storage.Hash(Encoding.UTF8.GetBytes(token));
        HostConfig New() => new() { Enabled=true, ListenAddress="0.0.0.0",Port=38890,AllowLanHttp=true,TokenSha256=hash };
        void Reject(Action action,string label) { bool rejected=false;try{action();}catch(ArgumentException){rejected=true;}check(rejected,label); }
        HostConfig config=New();config.Validate();
        check(config.GetPrefixes().SequenceEqual(new[]{"http://+:38890/"}),"全网卡映射 HTTP.sys 通配前缀");
        foreach(int port in new[]{0,-1,65536}) { HostConfig bad=New();bad.Port=port;Reject(bad.Validate,"非法端口拒绝 "+port); }
        foreach(string address in new[]{"*","+","localhost","::","::ffff:192.168.1.101"," 0.0.0.0","127.1"}) { HostConfig bad=New();bad.ListenAddress=address;Reject(bad.Validate,"非法监听地址拒绝 "+address); }
        HostConfig partial=New();partial.Port=null;Reject(partial.Validate,"缺少端口拒绝");partial=New();partial.ListenAddress=null;Reject(partial.Validate,"缺少地址拒绝");
        HostConfig noLan=New();noLan.AllowLanHttp=false;Reject(noLan.Validate,"全网卡 HTTP 要求明确允许 LAN");
        config.Prefix="http://10.0.0.1:9999/";check(config.EffectiveAddress=="0.0.0.0"&&config.EffectivePort==38890,"完整新字段优先于旧 prefix");
        string directory=Path.Combine(root,"listener");Directory.CreateDirectory(directory);
        string path=Path.Combine(directory,"host.json"),tokenPath=Path.Combine(directory,"token.txt");
        Storage.Save(path,Storage.Json(config));
        using(JsonDocument json=JsonDocument.Parse(File.ReadAllText(path)))check(!json.RootElement.TryGetProperty("prefix",out _)&&json.RootElement.GetProperty("listen-address").GetString()=="0.0.0.0"&&json.RootElement.GetProperty("port").GetInt32()==38890,"新配置不写 prefix");
        HostConfig read=Storage.Read<HostConfig>(path);read.Validate();check(read.ListenOnAny,"新配置反序列化保留全网卡");
        Storage.Save(tokenPath,Encoding.UTF8.GetBytes(token));new HostAuthenticationSettings(read,path,tokenPath).Set("changed");
        HostConfig reopened=Storage.Read<HostConfig>(path);check(reopened.ListenOnAny&&reopened.EffectivePort==38890&&reopened.Authenticate("Bearer changed"),"修改令牌不丢失监听配置");
        HostConfig legacy=new(){Enabled=true,Prefix="http://192.168.1.101:38891/",AllowLanHttp=true,TokenSha256=hash};legacy.Validate();Storage.Save(path,Storage.Json(legacy));
        reopened=Storage.Read<HostConfig>(path);check(reopened.ListenAddress=="192.168.1.101"&&reopened.Port==38891&&!File.ReadAllText(path).Contains("prefix"),"旧 HTTP 保存迁移新字段");
        HostConfig https=new(){Enabled=true,Prefix="https://example.com:38890/",TokenSha256=hash};Storage.Save(path,Storage.Json(https));check(Storage.Read<HostConfig>(path).Prefix==https.Prefix,"旧 HTTPS 保存不降级");
        foreach(string ip in new[]{"127.0.0.1","192.168.1.101","10.0.0.2"})check(ListenerAddress.MediaAddress("0.0.0.0",IPAddress.Parse(ip))==ip,"全网卡媒体采用实际本地端点 "+ip);
        check(ListenerAddress.MediaAddress("0.0.0.0",IPAddress.Parse("::ffff:192.168.1.101"))=="192.168.1.101","映射地址规范化");
        check(ListenerAddress.MediaAddress("192.168.1.101",IPAddress.Loopback)=="192.168.1.101","显式 IP 媒体路径保持");
        bool noTarget=false;try{ListenerAddress.MediaAddress("0.0.0.0",IPAddress.Any);}catch(InvalidOperationException){noTarget=true;}check(noTarget,"拒绝把通配地址传入媒体工作进程");
        using var probe=new TcpListener(IPAddress.Loopback,0);probe.Start();int free=((IPEndPoint)probe.LocalEndpoint).Port;probe.Stop();
        config=New();config.Port=free;
        using var manager=new PluginManager(Path.Combine(directory,"manager"),()=>throw new InvalidOperationException("不应启动插件"));
        using var server=new ManagementServer(config,manager,tokenPath);server.Start();
        using var client=new HttpClient(new HttpClientHandler{UseProxy=false});
        client.DefaultRequestHeaders.Authorization=new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer",token);
        foreach(string ip in new[]{"127.0.0.1","127.0.0.2"}) { using var response=await client.GetAsync($"http://{ip}:{free}/plugins");check(response.IsSuccessStatusCode,"实际通配监听接受不同本地地址 "+ip); }
        client.DefaultRequestHeaders.Authorization=null;
        using var request=new HttpRequestMessage(HttpMethod.Get,$"http://127.0.0.1:{free}/plugins");request.Headers.Host=$"evil.example:{free}";
        using var denied=await client.SendAsync(request);check(denied.StatusCode==HttpStatusCode.Unauthorized,"通配监听不因伪造 Host 获得回环免令牌");
    }
}
