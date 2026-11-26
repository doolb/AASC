using System.Text.Json;

// 无监听端口的监控工作进程。插件关闭标准输入时退出，驱动与 ETW 生命周期随进程结束。
if (!OperatingSystem.IsWindows()) return 2;
using var stop = new CancellationTokenSource();
_ = Task.Run(async () => { while (await Console.In.ReadLineAsync() is not null) { } stop.Cancel(); });
using var sampler = new PerformanceSampler();
try
{
    while (!stop.IsCancellationRequested)
    {
        var sample = await sampler.ReadAsync(stop.Token);
        Console.WriteLine(JsonSerializer.Serialize(sample, new JsonSerializerOptions { PropertyNamingPolicy = JsonNamingPolicy.CamelCase }));
        await Task.Delay(1000, stop.Token);
    }
}
catch (OperationCanceledException) { }
return 0;
