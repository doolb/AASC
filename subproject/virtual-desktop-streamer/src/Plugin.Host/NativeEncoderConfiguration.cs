using System;
using System.Linq;
using System.Reflection;

namespace Aasc.Streamer.Plugin.Host
{
    /// <summary>
    /// 仅在已核对版本的主域内同步编码器。代理与原厂对象共享基类布局，但 NVENC 等派生类还要
    /// 依靠配置通知更新私有初始化结构。缓存字段和回调，避免在每次提交时重新解析元数据。
    /// </summary>
    internal sealed class NativeEncoderConfiguration
    {
        private const BindingFlags InstanceFields = BindingFlags.Instance | BindingFlags.Public |
            BindingFlags.NonPublic | BindingFlags.DeclaredOnly;
        private readonly FieldInfo[] fields;
        private readonly FieldInfo[] settings;
        private readonly MethodInfo[] notifications;
        private readonly FieldInfo[] events;

        internal static NativeEncoderConfiguration Bind(VendorMetadataResolver resolver)
        {
            // 1.34.19.0 中七个连续字段与七个虚方法一一对应；原版按元数据标识绑定，重编译宿主通过 RebuildMetadataV1 强类型表绑定。
            var indices = Enumerable.Range(0, 7);
            return new NativeEncoderConfiguration(resolver.ResolveType(0x02003E12),
                indices.Select(i => resolver.ResolveField(0x04014D90 + i)).ToArray(),
                indices.Select(i => resolver.ResolveMethod(0x06021544 + i)).ToArray(),
                new[] { resolver.ResolveField(0x04014D97), resolver.ResolveField(0x04014D98) });
        }

        internal NativeEncoderConfiguration(Type baseType, FieldInfo[] settings, MethodInfo[] notifications, FieldInfo[] events)
        {
            fields = baseType.GetFields(InstanceFields);
            if (settings.Length != 7 || notifications.Length != settings.Length || events.Length != 2 ||
                settings.Concat(events).Any(f => f.IsStatic || f.DeclaringType != baseType) ||
                events.Any(f => f.FieldType != typeof(EventHandler)) ||
                notifications.Any(m => m.DeclaringType != baseType || !m.IsVirtual || m.IsAbstract || m.IsFinal ||
                    m.ReturnType != typeof(void) || m.GetParameters().Length != 1 || m.GetParameters()[0].ParameterType != typeof(EventArgs)))
                throw new InvalidOperationException("原厂编码器配置通知契约不匹配");
            this.settings = settings;
            this.notifications = notifications;
            this.events = events;
        }

        // 原厂回写代理只复制状态，不能再触发代理的虚方法，否则会循环转发。
        internal void Copy(object source, object target)
        {
            foreach (var field in fields) field.SetValue(target, field.GetValue(source));
        }

        /// <summary>旧 EXE 或 Compute 回退时，调用方在实例锁内补发原厂对象错过的配置变化。</summary>
        internal void Synchronize(object proxy, object original, ref int pending)
        {
            for (int i = 0; i < settings.Length; i++)
            {
                var field = settings[i];
                if (!Equals(field.GetValue(proxy), field.GetValue(original))) pending |= 1 << i;
            }
            Copy(proxy, original);
            if (pending == 0) return;

            // 这些 setter 已经在代理上触发过基类事件。重放只为更新派生状态，不能再次通知外部订阅者。
            // 保留未成功的位，避免回调抛错后因两侧基类字段已经相等而永久漏掉此次变化。
            try
            {
                foreach (var field in events) field.SetValue(original, null);
                for (int i = 0; i < notifications.Length; i++)
                {
                    int bit = 1 << i;
                    if ((pending & bit) == 0) continue;
                    notifications[i].Invoke(original, new object[] { EventArgs.Empty });
                    pending &= ~bit;
                }
            }
            finally
            {
                foreach (var field in events) field.SetValue(original, field.GetValue(proxy));
            }
        }
    }
}
