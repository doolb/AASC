using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using Aasc.Streamer.Plugin.Sdk;

namespace Aasc.Streamer.Plugin.Host
{
    public interface IPluginRuntime : IDisposable
    {
        void Start(string assemblyPath, PluginContext context);
    }

    public interface IWebPluginRuntime
    {
        PluginWebPage? GetPage(string relativePath);
    }

    public sealed class PluginRuntime : IPluginRuntime, IWebPluginRuntime
    {
        private readonly HostMediaHub? media;
        private HostPluginMediaServices? services = null;
        private IDisposable? encoderRegistration;
        public PluginRuntime(HostMediaHub? media = null) { this.media = media; }
#if NETFRAMEWORK
        private AppDomain? domain;
        public void Start(string assemblyPath, PluginContext context)
        {
            services = media?.CreateServices();
            context.HostMedia = services;
            AppDomainSetup setup = new AppDomainSetup
            {
                ApplicationBase = Path.GetDirectoryName(typeof(PluginRuntime).Assembly.Location),
                ShadowCopyFiles = "true"
            };
            domain = AppDomain.CreateDomain("Aasc.Streamer.Plugin." + context.Id, null, setup);
            PluginDomain runner = (PluginDomain)domain.CreateInstanceAndUnwrap(
                typeof(PluginDomain).Assembly.FullName, typeof(PluginDomain).FullName);
            runner.Start(assemblyPath, context);
            IPluginVideoEncoder? provider=runner.GetEncoderProvider();
            if(provider!=null) encoderRegistration=HostVideoEncoders.Register(provider);
        }
        public void Dispose()
        {
            // 先撤销宿主资源，即使插件 Stop 或 AppDomain 卸载失败也不能遗留控制状态。
            services?.Dispose();
            try { encoderRegistration?.Dispose(); }
            catch(Exception ex) { Trace.TraceError("撤销编码会话失败：{0}",ex.GetType().Name); }
            encoderRegistration=null;
            if (domain == null) return;
            try
            {
                PluginDomain runner = (PluginDomain)domain.GetData("runner");
                runner?.Stop();
            }
            catch (Exception ex) { Trace.TraceError("插件 Stop 失败：{0}", ex.GetType().Name); }
            finally
            {
                // Stop 失败仍卸载；卸载失败则保留引用，允许以后再次停用。
                AppDomain.Unload(domain);
                domain = null;
            }
        }
        public PluginWebPage? GetPage(string relativePath)
        {
            if (domain == null) return null;
            PluginDomain runner = (PluginDomain)domain.GetData("runner");
            return runner?.GetPage(relativePath);
        }
#else
        // .NET 10 只用于 Linux 自测共享逻辑；生产生命周期必须在 Framework 上验证。
        public void Start(string assemblyPath, PluginContext context) => throw new PlatformNotSupportedException("插件域要求 Windows .NET Framework 4.7.1");
        public void Dispose() { encoderRegistration?.Dispose(); encoderRegistration=null; services?.Dispose(); }
        public PluginWebPage? GetPage(string relativePath) => null;
#endif
    }

#if NETFRAMEWORK
    public sealed class PluginDomain : MarshalByRefObject
    {
        private IStreamerPlugin? plugin;
        public override object InitializeLifetimeService() => null!;

        public void Start(string assemblyPath, PluginContext context)
        {
            AppDomain.CurrentDomain.SetData("runner", this);
            Assembly assembly = Assembly.LoadFrom(assemblyPath);
            Type[] implementations = assembly.GetExportedTypes().Where(type =>
                typeof(IStreamerPlugin).IsAssignableFrom(type) && !type.IsAbstract && !type.IsInterface &&
                type.GetConstructor(Type.EmptyTypes) != null).ToArray();
            if (implementations.Length != 1) throw new InvalidDataException("DLL 必须包含唯一可公开构造的插件实现");
            plugin = (IStreamerPlugin)Activator.CreateInstance(implementations[0]);
            plugin.Start(context);
        }

        public void Stop() => plugin?.Stop();
        public IPluginVideoEncoder? GetEncoderProvider() => plugin as IPluginVideoEncoder;
        public PluginWebPage? GetPage(string relativePath) => (plugin as IPluginWebProvider)?.GetPage(relativePath);
    }
#endif
}
