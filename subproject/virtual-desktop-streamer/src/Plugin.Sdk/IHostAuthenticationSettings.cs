using System;
using System.Runtime.Serialization;

namespace Aasc.Streamer.Plugin.Sdk
{
    /// <summary>可选宿主认证配置接口；已有媒体插件无需实现新增必选方法。</summary>
    public interface IHostAuthenticationSettings
    {
        HostAuthenticationState GetAuthenticationState();
        HostAuthenticationState SetAuthenticationToken(string token);
    }

    [Serializable, DataContract]
    public sealed class HostAuthenticationState
    {
        [DataMember(Name = "supported")]
        public bool Supported { get; set; }
        [DataMember(Name = "configured")]
        public bool Configured { get; set; }
        [DataMember(Name = "revision")]
        public long Revision { get; set; }
    }
}
