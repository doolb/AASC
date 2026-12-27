using System;
using System.Diagnostics;
using System.Linq;
using System.Threading;
using Aasc.Streamer.Plugin.Sdk;
#if NETFRAMEWORK || VD_SERVER
using System.ServiceModel;
#endif

namespace Aasc.Streamer.Plugin.Host
{
#if NETFRAMEWORK || VD_SERVER
    [ServiceContract(Name="IVirtualMonitor", Namespace="http://tempuri.org/")]
    internal interface IVendorVirtualMonitor
    {
        [OperationContract] bool Add();
        [OperationContract] bool Remove();
    }
    [ServiceContract(Name="IServiceManager", Namespace="http://tempuri.org/")]
    internal interface IVendorServiceManager
    {
        [OperationContract(IsOneWay=true)] void Connect(int processID);
    }
#endif
    /// <summary>通过已有原厂服务创建交互Server；不直接启动SYSTEM程序，不安装或修改驱动。</summary>
    internal sealed class VendorMonitorBackend : IVirtualMonitorBackend
    {
        public bool Supported {
            get {
#if NETFRAMEWORK || VD_SERVER
                return Environment.OSVersion.Platform == PlatformID.Win32NT;
#else
                return false;
#endif
            }
        }
        private static int FindProcess(string name)
        {
            using (var self = Process.GetCurrentProcess())
            {
                foreach (var process in Process.GetProcessesByName(name))
                    using (process) if (process.SessionId == self.SessionId) return process.Id;
            }
            return 0;
        }
        public bool ServiceReady => Supported && FindProcess("VirtualDesktop.Server") != 0;
        public VirtualMonitorOutput[] Read() => DisplayTopology.Read();
        public void SetMode(VirtualMonitorOutput output, int width, int height) => DisplayTopology.SetMode(output, width, height);
        public void EnsureService()
        {
#if VD_SERVER
            // 独立宿主只使用当前交互会话已有的显示端点，不负责拉起原厂 Streamer 或后台服务。
            if (!Environment.UserInteractive || !ServiceReady) throw new InvalidOperationException("vendor_service_unavailable");
#elif NETFRAMEWORK
            using (var self = Process.GetCurrentProcess())
                if (self.SessionId == 0) throw new InvalidOperationException("interactive_session_required");
            if (ServiceReady) return;
            int streamer = FindProcess("VirtualDesktop.Streamer");
            if (streamer == 0) throw new InvalidOperationException("streamer_not_running");
            Call<IVendorServiceManager, bool>("IServiceManager", channel => { channel.Connect(streamer); return true; });
            for (int retry = 0; retry < 30; retry++) { if (ServiceReady) return; Thread.Sleep(100); }
            throw new InvalidOperationException("vendor_service_unavailable");
#else
            throw new NotSupportedException("unsupported");
#endif
        }
        public void Add()
        {
#if NETFRAMEWORK || VD_SERVER
            if (!Call<IVendorVirtualMonitor, bool>("IVirtualMonitor", channel => channel.Add())) throw new InvalidOperationException("vendor_add_rejected");
#else
            throw new NotSupportedException("unsupported");
#endif
        }
        public void Remove()
        {
#if NETFRAMEWORK || VD_SERVER
            if (!Call<IVendorVirtualMonitor, bool>("IVirtualMonitor", channel => channel.Remove())) throw new InvalidOperationException("vendor_remove_rejected");
#else
            throw new NotSupportedException("unsupported");
#endif
        }
#if NETFRAMEWORK || VD_SERVER
        private static TResult Call<T, TResult>(string endpoint, Func<T, TResult> action) where T : class
        {
#if VD_SERVER
            if (!OperatingSystem.IsWindows() || !Environment.UserInteractive) throw new NotSupportedException("unsupported");
#endif
            var binding = new NetNamedPipeBinding(NetNamedPipeSecurityMode.None) {
                OpenTimeout = TimeSpan.FromSeconds(3), SendTimeout = TimeSpan.FromSeconds(5), CloseTimeout = TimeSpan.FromSeconds(1)
            };
            var factory = new ChannelFactory<T>(binding, new EndpointAddress("net.pipe://localhost/VirtualDesktop/" + endpoint));
            T channel = factory.CreateChannel();
            try
            {
                TResult result = action(channel);
                ((IClientChannel)channel).Close(); factory.Close();
                return result;
            }
            catch { ((IClientChannel)channel).Abort(); factory.Abort(); throw; }
        }
#endif
    }
}
