using System;
using System.Diagnostics;
using System.IO;
using Aasc.Streamer.Plugin.Sdk;

namespace Aasc.Streamer.Test
{
    /// <summary>仅供61实机测试，在已登录的Streamer进程会话启动固定探测脚本；不随生产包发布。</summary>
    public sealed class ProbePlugin : IStreamerPlugin
    {
        private Process? child;
        public void Start(PluginContext context)
        {
            const string script="D:/msys64/tmp/aasc-native-codec-20261202/native-interactive.ps1";
            if(!File.Exists(script)) throw new FileNotFoundException("缺少固定实机探测脚本",script);
            child=Process.Start(new ProcessStartInfo {
                FileName=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System),"WindowsPowerShell/v1.0/powershell.exe"),
                Arguments="-NoProfile -ExecutionPolicy Bypass -File \""+script+"\"",UseShellExecute=false,CreateNoWindow=true
            });
        }
        public void Stop()
        {
            if(child==null) return;
            if(!child.HasExited) throw new InvalidOperationException("探测尚未完成，请先等待结果");
            child.Dispose(); child=null;
        }
    }
}
