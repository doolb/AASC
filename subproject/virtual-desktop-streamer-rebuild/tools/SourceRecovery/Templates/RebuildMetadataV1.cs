using System;
using System.Collections.Generic;
using System.Reflection;

namespace Aasc.Streamer
{
    /// <summary>
    /// 重编译 C# 宿主与 Plugin.Host 之间的确定性元数据桥。
    /// 通过编译期强校验类型表将原版 1.34.19.0 元数据 token 与混淆符号映射至重编译程序集的真实反射对象。
    /// </summary>
    public static class RebuildMetadataV1
    {
        private const BindingFlags AllMembers = BindingFlags.Instance | BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.DeclaredOnly;

        private static readonly Dictionary<int, Type> TypeTokens = new Dictionary<int, Type>
        {
            [0x02003E12] = typeof(ObfN_C28102.ObfT_3E12),
            [0x02003DA1] = typeof(ObfN_C28B.ObfT_3DA1),
            [0x02003D9D] = typeof(ObfN_0F.ObfT_3D9D)
        };

        private static readonly Dictionary<int, (Type Owner, string Name)> FieldTokens = new Dictionary<int, (Type, string)>
        {
            // StreamerManager / LoopbackCapture
            [0x040002DA] = (typeof(VirtualDesktop.Streamer.StreamerManager), "ObfF_002DA"),
            [0x040000FC] = (typeof(VirtualDesktop.Streamer.LoopbackCapture), "ObfF_000FC"),
            [0x040000FD] = (typeof(VirtualDesktop.Streamer.LoopbackCapture), "ObfF_000FD"),
            [0x04000105] = (typeof(VirtualDesktop.Streamer.LoopbackCapture), "ObfF_00105"),
            // 编码器基类 ObfT_3E12（7 配置字段 + 2 事件字段 + 显示器索引 + 连接与 AnnexB）
            [0x04014D90] = (typeof(ObfN_C28102.ObfT_3E12), "ObfF_14D90"),
            [0x04014D91] = (typeof(ObfN_C28102.ObfT_3E12), "ObfF_14D91"),
            [0x04014D92] = (typeof(ObfN_C28102.ObfT_3E12), "ObfF_14D92"),
            [0x04014D93] = (typeof(ObfN_C28102.ObfT_3E12), "ObfF_14D93"),
            [0x04014D94] = (typeof(ObfN_C28102.ObfT_3E12), "ObfF_14D94"),
            [0x04014D95] = (typeof(ObfN_C28102.ObfT_3E12), "ObfF_14D95"),
            [0x04014D96] = (typeof(ObfN_C28102.ObfT_3E12), "ObfF_14D96"),
            [0x04014D97] = (typeof(ObfN_C28102.ObfT_3E12), "ObfF_14D97"),
            [0x04014D98] = (typeof(ObfN_C28102.ObfT_3E12), "ObfF_14D98"),
            [0x04014D99] = (typeof(ObfN_C28102.ObfT_3E12), "ObfF_14D99"),
            [0x04014DA1] = (typeof(ObfN_C28102.ObfT_3E12), "ObfF_14DA1"),
            [0x04014DA2] = (typeof(ObfN_C28102.ObfT_3E12), "ObfF_14DA2"),
            // 输入共享内存与状态结构
            [0x04014A90] = (typeof(ObfN_11.ObfT_3D98), "ObfF_14A90"),
            [0x04014A91] = (typeof(ObfN_11.ObfT_3D98), "ObfF_14A91"),
            [0x04014AA8] = (typeof(ObfN_0F.ObfT_3D9D), "ObfF_14AA8"),
            [0x04014AA9] = (typeof(ObfN_0F.ObfT_3D9D), "ObfF_14AA9"),
            [0x04014ABD] = (typeof(ObfN_C294.ObfT_3D9F), "ObfF_14ABD"),
            [0x04014ABF] = (typeof(ObfN_C29202.ObfT_3DA0), "ObfF_14ABF"),
            [0x04014AC0] = (typeof(ObfN_C29202.ObfT_3DA0), "ObfF_14AC0"),
            [0x04014AC1] = (typeof(ObfN_C29202.ObfT_3DA0), "ObfF_14AC1"),
            [0x04014AC2] = (typeof(ObfN_C29202.ObfT_3DA0), "ObfF_14AC2"),
            [0x04014AC3] = (typeof(ObfN_C29202.ObfT_3DA0), "ObfF_14AC3"),
            [0x04014AC4] = (typeof(ObfN_C29202.ObfT_3DA0), "ObfF_14AC4"),
            [0x04014AC5] = (typeof(ObfN_C29202.ObfT_3DA0), "ObfF_14AC5"),
            [0x04014AC8] = (typeof(ObfN_C28B.ObfT_3DA1), "ObfF_14AC8"),
            [0x04014AC9] = (typeof(ObfN_C28B.ObfT_3DA1), "ObfF_14AC9"),
            [0x04014ACA] = (typeof(ObfN_C28B.ObfT_3DA1), "ObfF_14ACA"),
            [0x04014ACB] = (typeof(ObfN_C28B.ObfT_3DA1), "ObfF_14ACB"),
            [0x04014ACC] = (typeof(ObfN_C28B.ObfT_3DA1), "ObfF_14ACC"),
            [0x04014ACD] = (typeof(ObfN_1103.ObfT_3DA2), "ObfF_14ACD"),
            [0x04014ACE] = (typeof(ObfN_1103.ObfT_3DA2), "ObfF_14ACE"),
            [0x04014ACF] = (typeof(ObfN_1103.ObfT_3DA2), "ObfF_14ACF"),
            [0x04014AD0] = (typeof(ObfN_1103.ObfT_3DA2), "ObfF_14AD0"),
            [0x04014AD1] = (typeof(ObfN_1103.ObfT_3DA2), "ObfF_14AD1"),
            [0x04014AD2] = (typeof(ObfN_1103.ObfT_3DA2), "ObfF_14AD2"),
            [0x04014AD3] = (typeof(ObfN_1103.ObfT_3DA2), "ObfF_14AD3"),
            [0x04014AD4] = (typeof(ObfN_1103.ObfT_3DA2), "ObfF_14AD4"),
            [0x04014AD5] = (typeof(ObfN_1103.ObfT_3DA2.ObfT_3DA3), "ObfF_14AD5"),
            [0x04014AD6] = (typeof(ObfN_1103.ObfT_3DA2.ObfT_3DA3), "ObfF_14AD6"),
            [0x04014ADD] = (typeof(ObfN_1A.ObfT_3DA4), "ObfF_14ADD"),
            [0x04014ADE] = (typeof(ObfN_1A.ObfT_3DA4), "ObfF_14ADE")
        };

        private static readonly Dictionary<int, (Type Owner, string Name)> MethodTokens = new Dictionary<int, (Type, string)>
        {
            [0x06021533] = (typeof(ObfN_C28102.ObfT_3E12), "get_SampleTexture"),
            [0x06021534] = (typeof(ObfN_C28102.ObfT_3E12), "get_RenderTargetView"),
            [0x0602153E] = (typeof(ObfN_C28102.ObfT_3E12), "Forward0602153E"),
            [0x0602153F] = (typeof(ObfN_C28102.ObfT_3E12), "Forward0602153F"),
            [0x06021540] = (typeof(ObfN_C28102.ObfT_3E12), "Forward06021540"),
            [0x06021541] = (typeof(ObfN_C28102.ObfT_3E12), "Forward06021541"),
            [0x06021542] = (typeof(ObfN_C28102.ObfT_3E12), "Forward06021542"),
            [0x06021544] = (typeof(ObfN_C28102.ObfT_3E12), "Forward06021544"),
            [0x06021545] = (typeof(ObfN_C28102.ObfT_3E12), "Forward06021545"),
            [0x06021546] = (typeof(ObfN_C28102.ObfT_3E12), "Forward06021546"),
            [0x06021547] = (typeof(ObfN_C28102.ObfT_3E12), "Forward06021547"),
            [0x06021548] = (typeof(ObfN_C28102.ObfT_3E12), "Forward06021548"),
            [0x06021549] = (typeof(ObfN_C28102.ObfT_3E12), "Forward06021549"),
            [0x0602154A] = (typeof(ObfN_C28102.ObfT_3E12), "Forward0602154A"),
            [0x0602154D] = (typeof(ObfN_C28102.ObfT_3E12), "Forward0602154D")
        };

        private static readonly Dictionary<string, Type> OriginalTypeNames = new Dictionary<string, Type>(StringComparer.Ordinal)
        {
            ["\u008c.\u0001"] = typeof(ObfN_C28C.ObfT_0045),
            ["\u0082\u0002.\u0003"] = typeof(ObfN_C28202.ObfT_3DE4),
            ["\u008c.\u0005"] = typeof(ObfN_C28C.ObfT_3DD3),
            ["\u001f.\u0005"] = typeof(ObfN_1F.ObfT_3DE3),
            ["\u0094\u0002.\u0002"] = typeof(ObfN_C29402.ObfT_3DC0)
        };

        private static readonly Dictionary<(Type Owner, string OrigName), string> OriginalMethodNames = new Dictionary<(Type, string), string>
        {
            [(typeof(ObfN_C28C.ObfT_0045), "\u0001")] = nameof(ObfN_C28C.ObfT_0045.ObfM_000E8),
            [(typeof(VirtualDesktop.Streamer.ConnectionManager), "\u0001")] = nameof(VirtualDesktop.Streamer.ConnectionManager.ObfM_00178),
            [(typeof(VirtualDesktop.Streamer.ConnectionManager), "\u0002")] = nameof(VirtualDesktop.Streamer.ConnectionManager.ObfM_0017A)
        };

        public static Type ResolveTypeByToken(int token) =>
            TypeTokens.TryGetValue(token, out var t) ? t : throw new KeyNotFoundException($"RebuildMetadataV1 未映射类型 token 0x{token:X8}");

        public static FieldInfo ResolveFieldByToken(int token)
        {
            if (!FieldTokens.TryGetValue(token, out var entry))
                throw new KeyNotFoundException($"RebuildMetadataV1 未映射字段 token 0x{token:X8}");
            return entry.Owner.GetField(entry.Name, AllMembers)
                ?? throw new MissingFieldException(entry.Owner.FullName, entry.Name);
        }

        public static MethodInfo ResolveMethodByToken(int token)
        {
            if (!MethodTokens.TryGetValue(token, out var entry))
                throw new KeyNotFoundException($"RebuildMetadataV1 未映射方法 token 0x{token:X8}");
            return entry.Owner.GetMethod(entry.Name, AllMembers)
                ?? throw new MissingMethodException(entry.Owner.FullName, entry.Name);
        }

        public static Type ResolveTypeByOriginalName(string originalFullName)
        {
            if (OriginalTypeNames.TryGetValue(originalFullName, out var mapped)) return mapped;
            return typeof(RebuildMetadataV1).Assembly.GetType(originalFullName, true);
        }

        public static string ResolveMethodName(Type owner, string originalName) =>
            OriginalMethodNames.TryGetValue((owner, originalName), out var mapped) ? mapped : originalName;
    }
}
