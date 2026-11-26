using System;

namespace Aasc.Streamer.Plugin.Sdk
{
    /// <summary>插件只依赖此契约；协议扩展以后通过明确版本的能力接口加入。</summary>
    public interface IStreamerPlugin
    {
        void Start(PluginContext context);
        void Stop();
    }

    [Serializable]
    public sealed class PluginContext
    {
        public string Id { get; set; } = "";
        public string DataDirectory { get; set; } = "";
        public int ApiVersion { get; set; } = 1;
    }
}
