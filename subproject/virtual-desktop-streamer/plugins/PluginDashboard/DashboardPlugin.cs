using System;
using System.IO;
using Aasc.Streamer.Plugin.Sdk;

namespace Aasc.Streamer.Plugin.Dashboard
{
    /// <summary>只读管理页，与普通插件使用相同的加载、启停和恢复流程。</summary>
    public sealed class DashboardPlugin : IStreamerPlugin, IPluginWebProvider
    {
        private string? html;
        public void Start(PluginContext context)
        {
            using (Stream stream = typeof(DashboardPlugin).Assembly.GetManifestResourceStream("Dashboard.html")!)
            using (StreamReader reader = new StreamReader(stream)) html = reader.ReadToEnd();
        }
        public void Stop() => html = null;
        public PluginWebPage? GetPage(string relativePath) => relativePath == "/" && html != null
            ? new PluginWebPage { ContentType = "text/html", Content = html } : null;
    }
}
