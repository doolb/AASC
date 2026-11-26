using System;
using System.IO;
using Aasc.Streamer.Plugin.Sdk;

namespace Aasc.Streamer.Example
{
    /// <summary>只写生命周期记录，验证宿主启停，不更改厂商协议或媒体行为。</summary>
    public sealed class DiagnosticPlugin : IStreamerPlugin
    {
        private string? logPath;
        public void Start(PluginContext context)
        {
            logPath = Path.Combine(context.DataDirectory, "lifecycle.log");
            File.AppendAllText(logPath, DateTime.UtcNow.ToString("O") + " Start API=" + context.ApiVersion + Environment.NewLine);
        }
        public void Stop()
        {
            if (logPath != null) File.AppendAllText(logPath, DateTime.UtcNow.ToString("O") + " Stop" + Environment.NewLine);
        }
    }
}
