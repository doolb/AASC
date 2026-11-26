using System;

namespace Aasc.Streamer.Plugin.Sdk
{
    /// <summary>可选的静态网页能力。资源公开可读，敏感数据必须从 Host 的认证 API 查询。</summary>
    public interface IPluginWebProvider
    {
        // 相对路径以 / 开始；不存在时返回 null。不能在这里返回令牌或用户数据。
        PluginWebPage? GetPage(string relativePath);
    }

    /// <summary>跨独立域传递值，不向插件传入主域 HttpListener 或管理员凭据。</summary>
    [Serializable]
    public sealed class PluginWebPage
    {
        public string ContentType { get; set; } = "text/html";
        public string Content { get; set; } = "";
    }
}
