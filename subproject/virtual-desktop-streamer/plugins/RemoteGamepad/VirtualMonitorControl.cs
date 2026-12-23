using System;
using System.Runtime.Serialization;
using System.Threading;
using System.Threading.Tasks;
using Aasc.Streamer.Plugin.Sdk;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    [DataContract]
    public sealed class VirtualMonitorOptions
    {
        [DataMember(Name="mode")] public string Mode { get; set; } = "auto";
        [DataMember(Name="width")] public int Width { get; set; } = 1920;
        [DataMember(Name="height")] public int Height { get; set; } = 1080;
        public static VirtualMonitorOptions Normalize(string mode, int width, int height)
        {
            if (mode != "auto" && mode != "manual") throw new ArgumentException("invalid_monitor_mode");
            if (width < 640 || height < 480 || width > 7680 || height > 4320 || width % 2 != 0 || height % 2 != 0)
                throw new ArgumentException("invalid_monitor_size");
            return new VirtualMonitorOptions { Mode = mode, Width = width, Height = height };
        }
    }

    /// <summary>复用插件认证通道；自动复核和远端命令共用队列，停止后不再执行新操作。</summary>
    internal sealed partial class VirtualMonitorControl : IDisposable
    {
        private readonly IHostVirtualMonitorServices? service;
        private readonly Func<VirtualMonitorOptions> options;
        private readonly SemaphoreSlim gate = new SemaphoreSlim(1, 1);
        private readonly CancellationTokenSource stop = new CancellationTokenSource();
        private readonly Func<VirtualMonitorState, Task> publish;
        private Task? worker;
        private string previous = "";
        public VirtualMonitorControl(IHostVirtualMonitorServices? service, Func<VirtualMonitorOptions> options, Func<VirtualMonitorState, Task> publish)
        { this.service = service; this.options = options; this.publish = publish; }
        public void Start() { worker = Task.Run(WatchAsync); }
        private async Task WatchAsync()
        {
            try
            {
                while (!stop.IsCancellationRequested)
                {
                    try
                    {
                        if ((options().Mode == "auto" || temporary?.Recover==true) && service != null)
                        {
                            var state = await ExecuteAsync("monitor.auto", null, 0, 0, stop.Token).ConfigureAwait(false);
                            // 状态变化才广播；失败仍可在下一轮恢复，不能把异常等同于无屏。
                            string signature = state.ServiceReady + ":" + state.Error + ":" + string.Join("|", Array.ConvertAll(state.Outputs, o => o.Target + ":" + o.Width + "x" + o.Height + ":" + o.Owned));
                            if (signature != previous) { previous = signature; await publish(state).ConfigureAwait(false); }
                        }
                    }
                    catch (Exception ex) when (!(ex is OperationCanceledException))
                    { System.Diagnostics.Trace.TraceError("虚拟屏自动复核失败：{0}", ex.GetType().Name); }
                    await Task.Delay(2000, stop.Token).ConfigureAwait(false);
                }
            }
            catch (OperationCanceledException) when (stop.IsCancellationRequested) { }
        }
        public async Task<VirtualMonitorState> ExecuteAsync(string command, string? target, int width, int height, CancellationToken token)
        {
            using (var cancellation = CancellationTokenSource.CreateLinkedTokenSource(token, stop.Token))
            {
                await gate.WaitAsync(cancellation.Token).ConfigureAwait(false);
                try
                {
                    cancellation.Token.ThrowIfCancellationRequested();
                    if (service == null) return new VirtualMonitorState { Error = "unsupported" };
                    var setting = options();
                    return await Task.Run(() => {
                        try
                        {
                            if(temporary is {} active){
                                if(command=="monitor.auto"&&active.Recover)RestoreTemporary(active);
                                if(command=="monitor.auto"||command=="monitor.status")return ReadSession();
                                return Rejected("monitor_busy");
                            }
                            switch (command)
                            {
                                case "monitor.status": return service.GetVirtualMonitorState();
                                case "monitor.auto": return setting.Mode == "auto" ? service.EnsureVirtualMonitor(setting.Width, setting.Height) : service.GetVirtualMonitorState();
                                case "monitor.ensure": return service.EnsureVirtualMonitor(setting.Width, setting.Height);
                                case "monitor.add": return service.AddVirtualMonitor(width == 0 ? setting.Width : width, height == 0 ? setting.Height : height);
                                case "monitor.remove": return service.RemoveVirtualMonitor(target ?? "");
                                case "monitor.mode": return service.SetVirtualMonitorMode(target ?? "", width, height);
                                default: return new VirtualMonitorState { Error = "unknown_monitor_command" };
                            }
                        }
                        catch (Exception ex) { return new VirtualMonitorState { Error = ex.Message }; }
                    }, cancellation.Token).ConfigureAwait(false);
                }
                finally { gate.Release(); }
            }
        }
        public void Dispose()
        {
            stop.Cancel();
            // 原厂同步WCF自带有限超时，等待正在执行的操作结束后再卸载插件域。
            if (worker != null) try { worker.GetAwaiter().GetResult(); } catch (OperationCanceledException) { }
            gate.Wait();
            try{if(temporary is {} owner)RestoreTemporary(owner);}finally{gate.Release();}
        }
    }
}
