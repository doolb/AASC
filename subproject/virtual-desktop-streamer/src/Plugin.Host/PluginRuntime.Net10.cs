#if NET10_0_OR_GREATER
using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.Loader;
using Aasc.Streamer.Plugin.Sdk;

namespace Aasc.Streamer.Plugin.Host;

/// <summary>每个插件版本有自己的可回收上下文。读取完毕立即关文件，允许停用后替换包。</summary>
public sealed partial class PluginRuntime
{
    private sealed class PluginLoadContext(string entry) : AssemblyLoadContext(Path.GetFileName(entry), true)
    {
        private readonly string directory = Path.GetDirectoryName(Path.GetFullPath(entry))!;

        internal Assembly Read(string path)
        {
            Storage.RejectLinks(path);
            using FileStream input = File.OpenRead(path);
            return LoadFromStream(input);
        }

        protected override Assembly? Load(AssemblyName name)
        {
            // SDK 类型标识必须与宿主一致。依赖只能从已校验入口同目录或默认运行时获取。
            Assembly sdk = typeof(IStreamerPlugin).Assembly;
            if (string.Equals(name.Name, sdk.GetName().Name, StringComparison.OrdinalIgnoreCase)) return sdk;
            string file = name.Name ?? throw new InvalidDataException("依赖缺少名称");
            if (file != Path.GetFileName(file) || file.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0)
                throw new InvalidDataException("插件依赖路径无效");
            string sibling = Path.Combine(directory, file + ".dll");
            return File.Exists(sibling) ? Read(sibling) : null;
        }
    }

    private readonly object gate = new();
    private PluginLoadContext? loading;
    private IStreamerPlugin? plugin;
    private bool closing;

    public void Start(string assemblyPath, PluginContext context)
    {
        lock (gate)
        {
            if (loading != null || closing) throw new InvalidOperationException("插件已启动或已关闭");
            loading = new(assemblyPath);
            try
            {
                Assembly entry = loading.Read(assemblyPath);
                Type[] implementations = entry.GetExportedTypes().Where(type =>
                    typeof(IStreamerPlugin).IsAssignableFrom(type) && !type.IsAbstract && !type.ContainsGenericParameters &&
                    type.GetConstructor(Type.EmptyTypes) != null).ToArray();
                if (implementations.Length != 1) throw new InvalidDataException("DLL 必须包含唯一可公开构造的插件实现");
                services = media?.CreateServices();
                context.HostMedia = services;
                plugin = (IStreamerPlugin)Activator.CreateInstance(implementations[0])!;
                plugin.Start(context);
                if (plugin is IPluginVideoEncoder encoder) encoderRegistration = HostVideoEncoders.Register(encoder);
            }
            catch
            {
                Dispose();
                throw;
            }
        }
    }

    public PluginWebPage? GetPage(string relativePath)
    {
        lock (gate) return (plugin as IPluginWebProvider)?.GetPage(relativePath);
    }

    public void Dispose()
    {
        lock (gate)
        {
            if (closing) return;
            closing = true;
            // 即使某个清理步骤失败，其余对象也必须取消采集、释放输入并卸载。
            static void Close(Action action)
            {
                try { action(); }
                catch (Exception error) { Trace.TraceError("插件资源回收异常 {0}", error.GetType().Name); }
            }
            Close(() => encoderRegistration?.Dispose());
            Close(() => services?.Dispose());
            Close(() => plugin?.Stop());
            if (plugin is IDisposable owned) Close(owned.Dispose);
            encoderRegistration = null;
            services = null;
            plugin = null;
            loading?.Unload();
            loading = null;
        }
    }
}
#endif
