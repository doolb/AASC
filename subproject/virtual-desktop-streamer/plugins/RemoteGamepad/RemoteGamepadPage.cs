using System;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    /// <summary>只读取随插件发布的页面资源，URL、查询串和消息内容均不参与片段选择。</summary>
    internal static class RemoteGamepadPage
    {
        internal static readonly Lazy<string> Content = new Lazy<string>(Compose);

        private static string Read(string name)
        {
            using (var stream = typeof(RemoteGamepadPage).Assembly.GetManifestResourceStream(name)
                ?? throw new InvalidDataException("内嵌页面缺少资源 " + name))
            using (var reader = new StreamReader(stream, Encoding.UTF8)) return reader.ReadToEnd();
        }

        private static string Compose()
        {
            string template = Read("remote-gamepad.html");
            string html = Regex.Replace(template, @"/\* @inline ([a-z-]+\.(?:js|css|html)) \*/",
                match => Read("remote-gamepad." + match.Groups[1].Value));
            if (html.Contains("/* @inline")) throw new InvalidDataException("页面模板未完成组装");
            return html;
        }
    }
}
