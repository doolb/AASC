using Aasc.Streamer.Plugin.RemoteGamepad;
using System.Net;
using System.Runtime.Serialization.Json;
using System.Text.Json;

internal static class LanDeviceHintChecks
{
    internal static void Run(Action<bool,string> check)
    {
        var a = IPAddress.Parse("192.168.1.61");
        var b = IPAddress.Parse("10.0.0.9");
        const string any = "0.0.0.0";
        check(LanDeviceHint.Choose(any,38960,[(a,true),(b,false)]) == a.ToString(), "局域网提示优先有网关的接口");
        check(LanDeviceHint.Choose(any,38960,[(a,true),(b,true)]) == null, "局域网多网卡歧义时不通告");
        check(LanDeviceHint.Choose(b.ToString(),38960,[(a,true),(b,false)]) == b.ToString() &&
            LanDeviceHint.Choose(b.ToString(),38960,[(a,true)]) == null, "局域网明确监听须已分配");
        check(new[]{"127.0.0.1","169.254.1.1","100.64.0.1","203.0.113.18","::1","fd00::1"}.All(ip =>
            LanDeviceHint.Choose(any,38960,[(IPAddress.Parse(ip),true)]) == null), "局域网通告仅限私网 IPv4");
        check(LanDeviceHint.Choose("127.0.0.1",38960,[(a,true)]) == null &&
            LanDeviceHint.Choose(any,0,[(a,true)]) == null && LanDeviceHint.Choose(any,65536,[(a,true)]) == null,
            "回环或无效插件端口不通告");
        static RemoteAccess Grant(string scope="media",bool consent=false,long expires=253402300799) =>
            RemoteAccess.FromRelayGrant(new string('a',64),[scope],expires,consent);
        check(LanDeviceHint.Allowed(2,Grant()) && !LanDeviceHint.Allowed(1,Grant()) &&
            !LanDeviceHint.Allowed(2,Grant("input")) && !LanDeviceHint.Allowed(2,Grant(consent:true)) &&
            !LanDeviceHint.Allowed(2,Grant(expires:1)), "局域网提示要求有效 v2 桌面授权且非协助");
        check(!LanDeviceHint.Allowed(2,RemoteAccess.Administrator) && !LanDeviceHint.Allowed(2,RemoteAccess.Account)
            && !LanDeviceHint.Allowed(2,RemoteAccess.Local), "普通会话不附带公网地址提示");
        static JsonElement Wire(RemoteReply reply)
        {
            using var output=new MemoryStream();
            new DataContractJsonSerializer(typeof(RemoteReply)).WriteObject(output,reply);
            return JsonSerializer.Deserialize<JsonElement>(output.ToArray());
        }
        var before=Wire(new RemoteReply { Type="session.ready" });
        var after=Wire(new RemoteReply { Type="session.ready",LanAddress=a.ToString(),LanPort=38960 });
        check(!before.TryGetProperty("lanAddress",out _) && !before.TryGetProperty("lanPort",out _) &&
            after.GetProperty("lanAddress").GetString()==a.ToString() && after.GetProperty("lanPort").GetInt32()==38960,
            "旧会话省略新增字段，授权会话使用普通插件地址");
    }
}
