using System;
using System.Reflection;

namespace Aasc.Streamer.Plugin.Host
{
    /// <summary>
    /// 统一解析原版 IL 补丁宿主与重编译 C# 宿主的内部元数据引用。
    /// 原版 EXE（匹配已审计 MVID）直通原元数据表，保持零回归；重编译 EXE 通过 Aasc.Streamer.RebuildMetadataV1 强类型表解析。
    /// </summary>
    internal sealed class VendorMetadataResolver
    {
        internal static readonly Guid AuditedOriginalMvid = new Guid("6dea84b4-ba87-49a9-9c29-1ffaa8932b17");
        private const string RebuildMetadataTypeName = "Aasc.Streamer.RebuildMetadataV1";

        private readonly Func<int, Type> resolveTypeByToken;
        private readonly Func<int, FieldInfo> resolveFieldByToken;
        private readonly Func<int, MethodInfo> resolveMethodByToken;
        private readonly Func<string, Type> resolveTypeByOriginalName;
        private readonly Func<Type, string, string> resolveMethodName;

        public Assembly Assembly { get; }
        public Module Module => Assembly.ManifestModule;
        public bool IsRebuiltHost { get; }

        private VendorMetadataResolver(
            Assembly assembly,
            bool isRebuiltHost,
            Func<int, Type> resolveTypeByToken,
            Func<int, FieldInfo> resolveFieldByToken,
            Func<int, MethodInfo> resolveMethodByToken,
            Func<string, Type> resolveTypeByOriginalName,
            Func<Type, string, string> resolveMethodName)
        {
            Assembly = assembly;
            IsRebuiltHost = isRebuiltHost;
            this.resolveTypeByToken = resolveTypeByToken;
            this.resolveFieldByToken = resolveFieldByToken;
            this.resolveMethodByToken = resolveMethodByToken;
            this.resolveTypeByOriginalName = resolveTypeByOriginalName;
            this.resolveMethodName = resolveMethodName;
        }

        public static VendorMetadataResolver? TryCreate(Assembly? vendor)
        {
            if (vendor == null) return null;
            var name = vendor.GetName();
            if (name.Name != "VirtualDesktop.Streamer" || name.Version?.ToString() != "1.34.19.0")
                return null;

            Module module = vendor.ManifestModule;
            if (module.ModuleVersionId == AuditedOriginalMvid)
            {
                return new VendorMetadataResolver(
                    vendor,
                    isRebuiltHost: false,
                    token => module.ResolveType(token),
                    token => module.ResolveField(token)!,
                    token => (MethodInfo)module.ResolveMethod(token)!,
                    origName => vendor.GetType(origName, true)!,
                    (_, origMethodName) => origMethodName);
            }

            Type? bridge = vendor.GetType(RebuildMetadataTypeName, false);
            if (bridge == null) return null;

            return CreateFromBridge(vendor, bridge);
        }

        internal static VendorMetadataResolver CreateFromBridge(Assembly vendor, Type bridge)
        {
            var typeFn = (Func<int, Type>)Delegate.CreateDelegate(
                typeof(Func<int, Type>),
                bridge.GetMethod("ResolveTypeByToken", BindingFlags.Public | BindingFlags.Static)!);
            var fieldFn = (Func<int, FieldInfo>)Delegate.CreateDelegate(
                typeof(Func<int, FieldInfo>),
                bridge.GetMethod("ResolveFieldByToken", BindingFlags.Public | BindingFlags.Static)!);
            var methodFn = (Func<int, MethodInfo>)Delegate.CreateDelegate(
                typeof(Func<int, MethodInfo>),
                bridge.GetMethod("ResolveMethodByToken", BindingFlags.Public | BindingFlags.Static)!);
            var origTypeFn = (Func<string, Type>)Delegate.CreateDelegate(
                typeof(Func<string, Type>),
                bridge.GetMethod("ResolveTypeByOriginalName", BindingFlags.Public | BindingFlags.Static)!);
            var methodNameFn = (Func<Type, string, string>)Delegate.CreateDelegate(
                typeof(Func<Type, string, string>),
                bridge.GetMethod("ResolveMethodName", BindingFlags.Public | BindingFlags.Static)!);

            return new VendorMetadataResolver(vendor, isRebuiltHost: true, typeFn, fieldFn, methodFn, origTypeFn, methodNameFn);
        }

        public Type ResolveType(int token) => resolveTypeByToken(token);
        public FieldInfo ResolveField(int token) => resolveFieldByToken(token);
        public MethodInfo ResolveMethod(int token) => resolveMethodByToken(token);
        public Type GetTypeByOriginalName(string originalFullName) => resolveTypeByOriginalName(originalFullName);
        public string ResolveMethodName(Type owner, string originalName) => resolveMethodName(owner, originalName);
    }
}
