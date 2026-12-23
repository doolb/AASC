using System;
using System.Linq;
using System.Threading;
using Aasc.Streamer.Plugin.Sdk;

namespace Aasc.Streamer.Plugin.Host
{
    /// <summary>可替换的原厂边界；规则测试不需要创建真实屏幕或访问交互桌面。</summary>
    public interface IVirtualMonitorBackend
    {
        bool Supported { get; }
        bool ServiceReady { get; }
        VirtualMonitorOutput[] Read();
        void EnsureService();
        void Add();
        void Remove();
        void SetMode(VirtualMonitorOutput output, int width, int height);
    }

    /// <summary>所有显示操作串行；只有本控制器确认新建的唯一原厂屏才允许移除。</summary>
    public sealed class HostVirtualMonitors : IHostVirtualMonitorServices, IHostSessionDisplayServices
    {
        private readonly object gate = new object();
        private readonly IVirtualMonitorBackend backend;
        private readonly Action<int> delay;
        private string? owned;
        private bool fallback;
        public HostVirtualMonitors(IVirtualMonitorBackend? backend = null, Action<int>? delay = null)
        { this.backend = backend ?? new VendorMonitorBackend(); this.delay = delay ?? Thread.Sleep; }

        public static void ValidateSize(int width, int height)
        {
            if (width < 640 || height < 480 || width > 7680 || height > 4320 || width % 2 != 0 || height % 2 != 0)
                throw new ArgumentException("invalid_monitor_size");
        }
        private VirtualMonitorState Read()
        {
            if (!backend.Supported) return new VirtualMonitorState { Error = "unsupported" };
            var outputs = backend.Read();
            // 身份消失后撤销归属，不能把之后碰巧复用相同名字的屏幕当作自建屏。
            if (owned != null && !outputs.Any(o => o.Target == owned)) { owned = null; fallback = false; }
            foreach (var output in outputs) output.Owned = owned != null && output.Target == owned;
            return new VirtualMonitorState { Supported = true, ServiceReady = backend.ServiceReady, Outputs = outputs };
        }
        private static string Signature(VirtualMonitorState state) => string.Join("|", state.Outputs
            .OrderBy(o => o.Target, StringComparer.Ordinal).Select(o => o.Target + ":" + o.Source + ":" + o.Valid + ":" + o.Width + "x" + o.Height));
        private VirtualMonitorState Stable()
        {
            var first = Read();
            if (!first.Supported) throw new NotSupportedException("unsupported");
            delay(500);
            var second = Read();
            if (Signature(first) != Signature(second)) throw new InvalidOperationException("display_topology_changing");
            return second;
        }
        private VirtualMonitorState Run(Func<VirtualMonitorState> action)
        {
            lock (gate)
            {
                try { return action(); }
                catch (Exception ex)
                {
                    // 不返回上次成功拓扑；枚举失败必须明确表示未知，不能触发无屏兜底。
                    return new VirtualMonitorState { Supported = backend.Supported, Error = ex.Message };
                }
            }
        }
        public VirtualMonitorState GetVirtualMonitorState() => Run(Read);
        public VirtualMonitorState EnsureVirtualMonitor(int width, int height) => Run(() =>
        {
            ValidateSize(width, height);
            var state = Stable();
            var external = state.Outputs.Any(o => o.Valid && !o.VendorMonitor);
            if (external && fallback && owned != null) return RemoveOwned(state, owned);
            if (state.Outputs.Any(o => o.Valid)) return state;
            // 已有原厂路径但暂未有效时不能重复添加，等待驱动恢复并向调用方报告。
            if (state.Outputs.Any(o => o.VendorMonitor)) throw new InvalidOperationException("vendor_monitor_not_ready");
            return Create(width, height, true);
        });
        // 插件预检和驱动执行之间可能发生热插拔。普通手动命令的历史行为不变，
        // 临时屏则必须在持有驱动锁的稳定快照中再次确认，尤其不能把最后一屏移走。
        private static void RequireExternal(VirtualMonitorState state)
        {
            if(!state.Outputs.Any(o=>o.Valid&&!o.VendorMonitor))throw new InvalidOperationException("monitor_last_output");
        }
        public VirtualMonitorState AddSessionDisplay(int width,int height)=>Run(()=>{
            ValidateSize(width,height);
            var state=Stable();RequireExternal(state);
            if(state.Outputs.Any(o=>o.VendorMonitor))throw new InvalidOperationException("vendor_monitor_exists");
            return Create(width,height,false,true);
        });
        public VirtualMonitorState SetSessionDisplay(string target,int width,int height)=>Run(()=>{
            ValidateSize(width,height);
            var state=Stable();RequireExternal(state);
            var vendors=state.Outputs.Where(o=>o.VendorMonitor).ToArray();
            if(vendors.Length!=1||vendors[0].Target!=target||!vendors[0].Owned||!vendors[0].Valid)
                throw new InvalidOperationException("monitor_ownership_conflict");
            backend.SetMode(vendors[0],width,height);
            return VerifyMode(target,width,height);
        });
        public VirtualMonitorState RemoveSessionDisplay(string target)=>Run(()=>{
            var state=Stable();RequireExternal(state);
            return RemoveOwned(state,target);
        });
        public VirtualMonitorState AddVirtualMonitor(int width, int height) => Run(() =>
        {
            ValidateSize(width, height);
            var state = Stable();
            if (state.Outputs.Any(o => o.VendorMonitor)) throw new InvalidOperationException("vendor_monitor_exists");
            return Create(width, height, false);
        });
        private VirtualMonitorState Create(int width, int height, bool automatic, bool session=false)
        {
            var initial = Read();
            if(session)RequireExternal(initial);
            backend.EnsureService();
            // 原厂Server启动自身也可能创建兜底屏；只认领操作前后唯一新增的输出。
            var before = Read();
            if (automatic && before.Outputs.Any(o => o.Valid && !o.VendorMonitor)) return before;
            var serviceCreated = before.Outputs.Where(o => o.VendorMonitor && o.Valid && !initial.Outputs.Any(p => p.Target == o.Target)).ToArray();
            if (serviceCreated.Length == 1 && before.Outputs.Count(o => o.VendorMonitor) == 1)
            {
                owned = serviceCreated[0].Target; fallback = automatic;
                if(session)RequireExternal(before);
                backend.SetMode(serviceCreated[0], width, height);
                return VerifyMode(owned, width, height);
            }
            if (before.Outputs.Any(o => o.VendorMonitor)) throw new InvalidOperationException("vendor_monitor_not_ready");
            if(session)RequireExternal(before);
            backend.Add();
            VirtualMonitorState after = before;
            for (int retry = 0; retry < 20; retry++)
            {
                delay(100); after = Read();
                var added = after.Outputs.Where(o => o.VendorMonitor && o.Valid && !before.Outputs.Any(p => p.Target == o.Target)).ToArray();
                if (added.Length != 1 || after.Outputs.Count(o => o.VendorMonitor) != 1) continue;
                owned = added[0].Target; fallback = automatic;
                if(session)RequireExternal(after);
                backend.SetMode(added[0], width, height);
                return VerifyMode(owned, width, height);
            }
            throw new InvalidOperationException("monitor_create_unconfirmed");
        }
        public VirtualMonitorState RemoveVirtualMonitor(string target) => Run(() => RemoveOwned(Stable(), target));
        private VirtualMonitorState RemoveOwned(VirtualMonitorState state, string target)
        {
            var vendors = state.Outputs.Where(o => o.VendorMonitor).ToArray();
            if (string.IsNullOrEmpty(target) || owned != target || vendors.Length != 1 || vendors[0].Target != target)
                throw new InvalidOperationException("monitor_ownership_conflict");
            backend.Remove();
            for (int retry = 0; retry < 20; retry++)
            {
                delay(100); var current = Read();
                if (!current.Outputs.Any(o => o.Target == target)) { owned = null; fallback = false; return current; }
            }
            throw new InvalidOperationException("monitor_remove_unconfirmed");
        }
        public VirtualMonitorState SetVirtualMonitorMode(string target, int width, int height) => Run(() =>
        {
            ValidateSize(width, height);
            var state = Stable();
            var output = state.Outputs.SingleOrDefault(o => o.Target == target && o.VendorMonitor && o.Valid)
                ?? throw new InvalidOperationException("vendor_monitor_not_found");
            backend.SetMode(output, width, height);
            return VerifyMode(target, width, height);
        });
        private VirtualMonitorState VerifyMode(string target, int width, int height)
        {
            var state = Read();
            if (!state.Outputs.Any(o => o.Target == target && o.Valid && o.Width == width && o.Height == height))
                throw new InvalidOperationException("monitor_mode_unconfirmed");
            return state;
        }
    }
}
