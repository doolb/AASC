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
        /// <summary>完整包的只读版本目录；旧单 DLL 插件为空，持久数据仍放 DataDirectory。</summary>
        public string PackageDirectory { get; set; } = "";
        public string PackageVersion { get; set; } = "";
        public int ApiVersion { get; set; } = 1;
        /// <summary>新增能力为可选；旧插件仍可只使用生命周期与数据目录。</summary>
        public IHostMediaServices? HostMedia { get; set; }
    }
}
