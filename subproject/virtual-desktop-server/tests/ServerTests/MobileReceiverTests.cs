using System.Diagnostics;
using System.Net;
using System.Net.WebSockets;
using System.Text;
using VirtualDesktop.Server.Config;
using VirtualDesktop.Server.Gateway;
using VirtualDesktop.Server.Platform;
using VirtualDesktopClient.Shared;

namespace ServerTests;

internal static partial class Suite
{
    private static async Task MobileTestsAsync(string root, CancellationToken cancel)
    {
        string path = Path.Combine(root, "receiver");
        await CliAsync(path, ["receive-mobile", "--lan-address", "0.0.0.0"], cancel, fail: true);
        await CliAsync(path, ["receive-mobile", "--lan-address", "8.8.8.8"], cancel, fail: true);
        using PrivateDirectory dir = new(path);
        int port = FreeTcpPort();
        string page = Path.Combine(path, MobileReceiver.Page);
        using CancellationTokenSource running = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        Task service = MobileReceiver.RunAsync(dir,
            new(["receive-mobile", "--lan-address", "127.0.0.1", "--lan-port", port.ToString()]), running.Token);
        if (service.IsCompleted) await service;
        Check(File.Exists(page) && dir.Read(MobileReceiver.Page).Length > 1000, "一次性本地页面权限");
        using (ClientWebSocket rejected = new())
        {
            rejected.Options.Proxy = null;
            await rejected.ConnectAsync(new Uri($"ws://127.0.0.1:{port}/session"), cancel);
            await rejected.SendAsync(Encoding.UTF8.GetBytes("""{"type":"session.authenticate","protocol":2}"""),
                WebSocketMessageType.Text, true, cancel);
            bool denied = false;
            try
            {
                WebSocketReceiveResult result = await rejected.ReceiveAsync(new ArraySegment<byte>(new byte[512]), cancel);
                denied = result.MessageType == WebSocketMessageType.Close;
            }
            catch (WebSocketException) { denied = true; }
            Check(denied, "手机入口拒绝桌面认证");
        }

        string script = Path.GetFullPath("../../../mobile-viewer.cjs", AppContext.BaseDirectory);
        Process viewer = Child("node", root, script, page, Path.Combine(root, "isolated-chromium"));
        Task<string> errors = viewer.StandardError.ReadToEndAsync(cancel);
        try
        {
            string invite = await viewer.StandardOutput.ReadLineAsync(cancel) ?? "";
            Check(invite.StartsWith("vdm1.", StringComparison.Ordinal) && !File.Exists(page), "本机浏览器登录及页面回收");
            await using MobileShareLink phone = new();
            TaskCompletionSource<string> waiting = new(TaskCreationOptions.RunContinuationsAsynchronously);
            TaskCompletionSource ended = new(TaskCreationOptions.RunContinuationsAsynchronously);
            phone.Waiting = code => waiting.TrySetResult(code);
            phone.Ended = _ => ended.TrySetResult();
            Task start = phone.ConnectAsync("127.0.0.1", port, invite);
            string code = await waiting.Task.WaitAsync(TimeSpan.FromSeconds(12), cancel);
            Check(code.Length == 6 && !phone.Active, "手机批准前不能发送内容");
            await viewer.StandardInput.WriteLineAsync(code);
            await viewer.StandardInput.FlushAsync(cancel);
            await start.WaitAsync(TimeSpan.FromSeconds(12), cancel);
            Check(phone.Active, "手机批准后开始共享");

            await using (MobileShareLink replay = new())
            {
                bool rejected = false;
                try { await replay.ConnectAsync("127.0.0.1", port, invite); }
                catch (Exception ex) when (ex is InvalidDataException or IOException or WebSocketException) { rejected = true; }
                Check(rejected, "已用邀请不得复用");
            }
            byte[] jpeg = await LocalProcess.ReadAsync("/usr/bin/ffmpeg", ["-v", "error", "-nostdin", "-f", "lavfi", "-i",
                "color=c=blue:size=160x96", "-frames:v", "1", "-threads", "1", "-c:v", "mjpeg", "-f", "image2pipe", "pipe:1"], 65536, cancel);
            Check(await phone.WriteAsync(1, jpeg), "发送模拟手机画面");
            Check(await phone.WriteAsync(2, new byte[3200]), "发送静音测试块");
            Check(await viewer.StandardOutput.ReadLineAsync(cancel) == "frame-ok", "浏览器绘制与麦克风计数");
            await Task.Delay(8500, cancel);
            Check(phone.Active, "手机与本机页双向续期");
            await viewer.StandardInput.WriteLineAsync("end");
            viewer.StandardInput.Close();
            await ended.Task.WaitAsync(TimeSpan.FromSeconds(6), cancel);
            await service.WaitAsync(TimeSpan.FromSeconds(6), cancel);
            await viewer.WaitForExitAsync(cancel).WaitAsync(TimeSpan.FromSeconds(15), cancel);
            Check(viewer.ExitCode == 0 && !phone.Active && !File.Exists(page), "关闭接收页撤销本次邀请");
            Console.WriteLine("通过  D17 隔离 Chromium 与 Android 共享发送库的双向核对、密文画面与音频、重放拒绝、续期和退出");
        }
        finally
        {
            running.Cancel();
            await StopAsync(viewer);
            await service.WaitAsync(TimeSpan.FromSeconds(8));
            string failure = await errors;
            if (failure.Length != 0) Console.Error.WriteLine(failure);
        }
    }
}
