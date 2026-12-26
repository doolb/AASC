using System.Diagnostics;
using System.Net.NetworkInformation;
using System.Text.Json;
using VirtualDesktopClient.Shared;

namespace ServerTests;

internal static partial class Suite
{
    private static async Task PublishedAsync(string root, string binary, bool warmup, CancellationToken cancel)
    {
        string dir = Path.Combine(root, "installed");
        Task<string> Run(params string[] args) => CliAsync(dir, args, cancel, binary: binary);
        string port = FreeTcpPort().ToString();
        await Run("setup", "--lan-address", Lan.ToString(), "--lan-port", port, "--loopback-only", "true");
        RelayAccountStore offline = new(Path.Combine(root, "offline"));
        string fingerprint = ForwardOnlyRequest.OfflineFingerprint(offline);
        await Run("lan-trust", "add", "--pin", fingerprint);
        Check((await Run("lan-trust", "list")).Trim() == fingerprint, "发布版信任列表");
        Process process = Child(binary, root, "run", "--dir", dir);
        try
        {
            // 仿真器可把文件映射到独立根目录，先以实际监听为准，再通过同一 CLI 读取运行快照。
            int listenerPort = int.Parse(port);
            await UntilAsync(() => process.HasExited || IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpListeners()
                .Any(endpoint => endpoint.Address.Equals(Lan) && endpoint.Port == listenerPort), cancel, 60);
            if (process.HasExited) throw new IOException("发布版启动失败  " + await process.StandardError.ReadToEndAsync(cancel));
            using JsonDocument status = JsonDocument.Parse(await Run("status"));
            Check(status.RootElement.GetProperty("running").GetBoolean() &&
                status.RootElement.GetProperty("status").GetProperty("lanListening").GetBoolean(), "发布版监听状态");
            string pin = status.RootElement.GetProperty("gatewayFingerprint").GetString()!;
            ForwardOnlyRequest request = ForwardOnlyRequest.Lan(Lan.ToString(), port, pin, offline, new(root), false, null);
            if (warmup)
            {
                // QEMU 用户态仿真下冷 JIT 可能超过协议握手时限。只在显式选中的仿真回归中单独记录预热。
                for (int i = 1; i <= 8; i++)
                {
                    if (process.HasExited) throw new IOException("预热时宿主退出");
                    Stopwatch elapsed = Stopwatch.StartNew();
                    string stage = "连接网关";
                    try
                    {
                        await using ForwardOnlyConnection initial = await ForwardOnlyConnection.ConnectAsync(
                            request, message => stage = message, _ => { }, cancel);
                        Console.WriteLine($"仿真预热 {i} 已建立连接  {elapsed.ElapsedMilliseconds} ms");
                        break;
                    }
                    catch (Exception error) when (!cancel.IsCancellationRequested && error is IOException or TimeoutException
                        or System.Net.WebSockets.WebSocketException or OperationCanceledException)
                    {
                        Console.WriteLine($"仿真预热 {i}  {stage}  {error.GetType().Name}  {elapsed.ElapsedMilliseconds} ms");
                        await Task.Delay(TimeSpan.FromSeconds(6), cancel);
                    }
                }
                await Task.Delay(1000, cancel);
            }
            TaskCompletionSource stopped = new(TaskCreationOptions.RunContinuationsAsynchronously);
            await using ForwardOnlyConnection session = await ForwardOnlyConnection.ConnectAsync(request, _ => { },
                _ => stopped.TrySetResult(), cancel);
            await EchoAsync(session.Tunnel, cancel);
            Check(kill(process.Id, 15) == 0, "向测试宿主发送 SIGTERM");
            await process.WaitForExitAsync(cancel).WaitAsync(TimeSpan.FromSeconds(20), cancel);
            await stopped.Task.WaitAsync(TimeSpan.FromSeconds(10), cancel);
            Check(process.ExitCode == 0, "停止时回收活动连接");
            Check((await Run("status")).Contains("\"running\": false"), "运行锁已释放");
            Console.WriteLine("通过  发布版初始化、CLI 配对、活动转发和 SIGTERM 停止");
        }
        finally { await StopAsync(process); }
    }
}
