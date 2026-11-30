using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.Serialization;
using Aasc.Streamer.Plugin.Sdk;

namespace Aasc.Streamer.Plugin.Host
{
    [DataContract]
    public sealed class PluginState
    {
        [DataMember(Name = "enabled")] public string[] Enabled { get; set; } = new string[0];
    }

    [DataContract]
    public sealed class PluginStatus
    {
        [DataMember(Name = "id")] public string Id { get; set; } = "";
        [DataMember(Name = "installed")] public bool Installed { get; set; }
        [DataMember(Name = "enabled")] public bool Enabled { get; set; }
        [DataMember(Name = "running")] public bool Running { get; set; }
        [DataMember(Name = "version", EmitDefaultValue = false)] public string? Version { get; set; }
        [DataMember(Name = "previousVersion", EmitDefaultValue = false)] public string? PreviousVersion { get; set; }
        [DataMember(Name = "error")] public string? Error { get; set; }
    }

    public sealed partial class PluginManager : IDisposable
    {
        private readonly object gate = new object();
        private readonly string root;
        private readonly string plugins;
        private readonly string statePath;
        private readonly PluginPackageStore packages;
        private readonly Func<IPluginRuntime> factory;
        private readonly Dictionary<string, IPluginRuntime> running = new Dictionary<string, IPluginRuntime>(StringComparer.Ordinal);
        private readonly Dictionary<string, string> errors = new Dictionary<string, string>(StringComparer.Ordinal);
        private HashSet<string> enabled;
        private bool disposed;

        public PluginManager(string root, Func<IPluginRuntime>? factory = null)
        {
            this.root = Path.GetFullPath(root);
            plugins = Path.Combine(this.root, "plugins");
            statePath = Path.Combine(this.root, "enabled.json");
            packages = new PluginPackageStore(plugins);
            this.factory = factory ?? (() => new PluginRuntime());
            Storage.RejectLinks(plugins);
            Directory.CreateDirectory(plugins);
            PluginState state = File.Exists(statePath) ? Storage.Read<PluginState>(statePath) : new PluginState();
            if (state.Enabled == null) throw new InvalidDataException("启用清单缺少 enabled");
            foreach (string id in state.Enabled) Storage.ValidateId(id);
            enabled = new HashSet<string>(state.Enabled, StringComparer.Ordinal);
        }

        public void Restore()
        {
            lock (gate)
            {
                CheckOpen();
                foreach (string id in enabled.OrderBy(value => value).ToArray())
                {
                    if (running.ContainsKey(id)) continue;
                    try { Start(id); }
                    catch (Exception ex) { errors[id] = ex.GetType().Name; Trace.TraceError("恢复插件 {0} 失败：{1}", id, ex.GetType().Name); }
                }
            }
        }

        public void Upload(string id, byte[] bytes, string expectedHash, int maximumBytes)
        {
            Storage.ValidateId(id);
            if (bytes.Length == 0 || bytes.Length > maximumBytes) throw new ArgumentException("插件体积超限或为空");
            if (Storage.Hash(bytes) != expectedHash) throw new ArgumentException("插件 SHA-256 不匹配");
            lock (gate)
            {
                CheckOpen();
                if (running.ContainsKey(id) || enabled.Contains(id)) throw new InvalidOperationException("请先停用插件再上传");
                if(packages.Current(id)!=null)throw new InvalidOperationException("完整包插件须通过 package 接口更新");
                string path = DllPath(id);
                string checkPath = Path.Combine(plugins, Guid.NewGuid().ToString("N") + ".check.dll");
                try
                {
                    using (FileStream stream = new FileStream(checkPath, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                        stream.Write(bytes, 0, bytes.Length);
                    // 只读取程序集元数据；实际接口和构造函数在独立域内检查，不在上传时执行代码。
                    AssemblyName name = AssemblyName.GetAssemblyName(checkPath);
                    if (name.Name == typeof(PluginManager).Assembly.GetName().Name || name.Name == typeof(IStreamerPlugin).Assembly.GetName().Name)
                        throw new ArgumentException("插件不能使用宿主或 SDK 的程序集标识");
                    Storage.Save(path, bytes);
                    errors.Remove(id);
                }
                finally { if (File.Exists(checkPath)) File.Delete(checkPath); }
            }
        }

        public void Enable(string id)
        {
            Storage.ValidateId(id);
            lock (gate)
            {
                CheckOpen();
                if (running.ContainsKey(id))
                {
                    if (errors.ContainsKey(id)) throw new InvalidOperationException("插件清理失败，请先重试停用");
                    return;
                }
                Start(id);
                try
                {
                    HashSet<string> next = new HashSet<string>(enabled, StringComparer.Ordinal) { id };
                    Persist(next);
                    enabled = next;
                }
                catch
                {
                    Release(id, running[id]);
                    throw;
                }
            }
        }

        private void Start(string id, string? versionOverride = null, bool legacy = false)
        {
            string? version=legacy?null:versionOverride??packages.Current(id)?.Version;
            if(version!=null)packages.Verify(id,version);
            string path=version==null?DllPath(id):packages.Entry(id,version);
            if (!File.Exists(path)) throw new FileNotFoundException("插件 DLL 不存在");
            string data = Path.Combine(root, "data", id);
            Storage.RejectLinks(data);
            Directory.CreateDirectory(data);
            IPluginRuntime runtime = factory();
            try
            {
                runtime.Start(path, new PluginContext { Id = id, DataDirectory = data,
                    PackageDirectory=version==null?"":packages.DirectoryFor(id,version), PackageVersion=version??"" });
                running.Add(id, runtime);
                errors.Remove(id);
            }
            catch
            {
                // 失败的域若无法卸载，必须继续保留引用，以便管理端重试停用。
                Release(id, runtime);
                throw;
            }
        }

        public void Disable(string id)
        {
            Storage.ValidateId(id);
            lock (gate)
            {
                CheckOpen();
                HashSet<string> next = new HashSet<string>(enabled, StringComparer.Ordinal);
                next.Remove(id);
                Persist(next);
                enabled = next;
                if (!running.TryGetValue(id, out IPluginRuntime? runtime)) return;
                Release(id, runtime);
            }
        }

        public PluginStatus[] List()
        {
            lock (gate)
            {
                CheckOpen();
                return Directory.GetFiles(plugins, "*.dll").Select(Path.GetFileNameWithoutExtension)
                    .Concat(Directory.GetDirectories(plugins).Where(directory=>File.Exists(Path.Combine(directory,"current.json"))).Select(Path.GetFileName))
                    .Concat(enabled).Concat(running.Keys).Distinct().OrderBy(id => id)
                    .Select(id => Status(id!)).ToArray();
            }
        }

        private PluginStatus Status(string id)
        {
            ActivePackage? current=packages.Current(id);
            return new PluginStatus { Id=id,Installed=File.Exists(current==null?DllPath(id):packages.Entry(id,current.Version)),
                Enabled=enabled.Contains(id),Running=running.ContainsKey(id),Version=current?.Version,PreviousVersion=current?.PreviousVersion,
                Error=errors.TryGetValue(id,out string? error)?error:null };
        }

        public PluginWebPage? GetPage(string id, string relativePath)
        {
            Storage.ValidateId(id);
            lock (gate)
            {
                CheckOpen();
                // 只向仍在运行且没有卸载错误的实例分派，停用立即撤销网页路由。
                if (errors.ContainsKey(id) || !running.TryGetValue(id, out IPluginRuntime? runtime)) return null;
                return (runtime as IWebPluginRuntime)?.GetPage(relativePath);
            }
        }

        private string DllPath(string id)
        {
            string path = Path.Combine(plugins, id + ".dll");
            Storage.RejectLinks(path);
            return path;
        }

        private void Persist(HashSet<string> next) => Storage.Save(statePath, Storage.Json(new PluginState { Enabled = next.OrderBy(id => id).ToArray() }));
        private void CheckOpen() { if (disposed) throw new ObjectDisposedException(nameof(PluginManager)); }

        private void Release(string id, IPluginRuntime runtime)
        {
            try
            {
                runtime.Dispose();
                running.Remove(id);
                errors.Remove(id);
            }
            catch
            {
                running[id] = runtime;
                errors[id] = "unload_failed";
                throw;
            }
        }

        public void Dispose()
        {
            lock (gate)
            {
                if (disposed) return;
                disposed = true;
                foreach (IPluginRuntime runtime in running.Values)
                    try { runtime.Dispose(); } catch (Exception ex) { Trace.TraceError("卸载插件失败：{0}", ex.GetType().Name); }
                running.Clear();
            }
        }
    }
}
