using System;
using System.Diagnostics;
using System.IO.Pipes;
using System.ServiceProcess;
using System.Threading;
using TimeoutException = System.TimeoutException;
using Aasc.Streamer.Plugin.RemoteGamepad;

namespace Aasc.SecureCapture
{
    internal static class Program
    {
        private static int Main(string[] args)
        {
            if (args.Length == 2 && args[0] == "--worker") return Worker(args[1]);
            if (args.Length != 0) return 2;
            ServiceBase.Run(new CaptureService());
            return 0;
        }

        private static int Worker(string pipeName)
        {
            if (!pipeName.StartsWith("aasc-secure-worker-", StringComparison.Ordinal) || pipeName.Length > 128) return 2;
            using (NamedPipeClientStream pipe = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut, PipeOptions.None))
            {
                try
                {
                    pipe.Connect(5000);
                    var request = SecureCaptureWire.ReadRequest(pipe);
                    // 子进程退出时 Windows 关闭桌面句柄；绑定后不创建用户可交互窗口。
                    InputDesktop.BindCurrentThreadToInputDesktop();
                    using (DirectScreenCapture capture = new DirectScreenCapture())
                    {
                        Stopwatch timer = Stopwatch.StartNew();
                        while (true)
                        {
                            try { SecureCaptureWire.WriteFrame(pipe, capture.Capture(request.mode, request.quality)); break; }
                            catch (TimeoutException) when (timer.ElapsedMilliseconds < 2500) { Thread.Sleep(50); }
                        }
                    }
                    return 0;
                }
                catch (Exception ex) { try { if (pipe.IsConnected) SecureCaptureWire.WriteError(pipe, ex.Message); } catch { } return 1; }
            }
        }
    }
}
