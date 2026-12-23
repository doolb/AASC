using System;
using System.Runtime.Serialization;
using System.Text.RegularExpressions;

namespace VirtualDesktopClient.Shared
{
    /// <summary>仅在协商期间驻留内存。故意不用 record 自动生成的 ToString，避免诊断输出包含凭据。</summary>
    [DataContract]
    internal sealed class MediaRelayInfo
    {
        [DataMember] public string urls {get;set;}="";
        [DataMember] public string username {get;set;}="";
        [DataMember] public string credential {get;set;}="";
        [DataMember] public string ticket {get;set;}="";
        [DataMember] public long expiresAt {get;set;}
        internal static bool Server(string? server)
        {
            if(string.IsNullOrEmpty(server)||server!.Length>260||!Regex.IsMatch(server,@"\Aturn:[A-Za-z0-9.-]+:[0-9]{1,5}\z"))return false;
            int colon=server.LastIndexOf(':');
            string host=server.Substring(5,colon-5);
            return Uri.CheckHostName(host)!=UriHostNameType.Unknown&&int.TryParse(server.Substring(colon+1),out int port)&&port>0&&port<=65535;
        }
        internal bool Valid(string mode)
        {
            string tail="?transport="+mode;
            long now=DateTimeOffset.UtcNow.ToUnixTimeSeconds();
            if(mode is not ("udp" or "tcp")||string.IsNullOrEmpty(urls)||!urls.EndsWith(tail,StringComparison.Ordinal)||
               !Server(urls.Substring(0,urls.Length-tail.Length))||!Guid.TryParseExact(ticket,"N",out _)||
               expiresAt<=now||expiresAt-now>86520||string.IsNullOrEmpty(username)||username.Length>96||
               !username.StartsWith(expiresAt.ToString(System.Globalization.CultureInfo.InvariantCulture)+":",StringComparison.Ordinal)||
               credential==null||credential.Length!=28)return false;
            try{return Convert.FromBase64String(credential).Length==20;}catch(FormatException){return false;}
        }
    }
}
