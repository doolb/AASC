using Aasc.Streamer.Plugin.Host;
using Mono.Cecil;
using Mono.Cecil.Cil;
using StreamerPatch;
using System.Reflection;

/// <summary>模拟非虚 setter 先修改基类、再通知派生编码器的契约，不需要 GPU 或厂商 DLL。</summary>
internal static class EncoderConfigurationChecks
{
    private class EncoderBase
    {
        public int Codec;
        public (int Width, int Height) Size;
        public int Rate, Target, Peak, Minimum;
        public bool Enabled;
        public EventHandler? Changed, Resized;

        public void Resize(int width, int height)
        {
            if (Size == (width, height)) return;
            Size = (width, height);
            OnSize(EventArgs.Empty);
        }

        public virtual void OnCodec(EventArgs e) => Changed?.Invoke(this, e);
        public virtual void OnSize(EventArgs e) => Resized?.Invoke(this, e);
        public virtual void OnRate(EventArgs e) => Changed?.Invoke(this, e);
        public virtual void OnTarget(EventArgs e) { }
        public virtual void OnPeak(EventArgs e) { }
        public virtual void OnMinimum(EventArgs e) { }
        public virtual void OnEnabled(EventArgs e) { }
    }

    private sealed class HardwareEncoder : EncoderBase
    {
        public readonly int[] Calls = new int[7];
        public (int Width, int Height) DriverSize;
        public bool FailRate;
        public override void OnCodec(EventArgs e) { base.OnCodec(e); Calls[0]++; }
        public override void OnSize(EventArgs e) { base.OnSize(e); Calls[1]++; DriverSize = Size; }
        public override void OnRate(EventArgs e)
        {
            base.OnRate(e);
            Calls[2]++;
            if (FailRate) throw new InvalidOperationException("模拟帧率更新失败");
        }
        public override void OnTarget(EventArgs e) => Calls[3]++;
        public override void OnPeak(EventArgs e) => Calls[4]++;
        public override void OnMinimum(EventArgs e) => Calls[5]++;
        public override void OnEnabled(EventArgs e) => Calls[6]++;
    }

    internal static void Run(Action<bool, string> check)
    {
        var type = typeof(EncoderBase);
        string[] names = ["Codec", "Size", "Rate", "Target", "Peak", "Minimum", "Enabled"];
        var sync = new NativeEncoderConfiguration(type,
            names.Select(n => type.GetField(n)!).ToArray(),
            names.Select(n => type.GetMethod("On" + n)!).ToArray(),
            [type.GetField("Changed")!, type.GetField("Resized")!]);
        int changes = 0, pending = 0;
        var proxy = new EncoderBase { Codec = 1, Rate = 60, Target = 30, Peak = 40, Minimum = 5, Enabled = true };
        proxy.Changed = proxy.Resized = (_, _) => changes++;
        var original = new HardwareEncoder();
        proxy.Resize(1920, 1080);
        sync.Synchronize(proxy, original, ref pending);
        check(original.Size == (1920, 1080) && original.DriverSize == original.Size, "旧代理初始化前同时更新基类与派生编码尺寸");
        check(original.Calls.All(n => n == 1) && changes == 1, "七项配置各补发一次且外部事件不重复");
        sync.Copy(original, proxy);
        sync.Synchronize(proxy, original, ref pending);
        check(original.Calls.All(n => n == 1) && changes == 1, "反向回写及未变化的帧提交不重放通知");
        proxy.Resize(1280, 720);
        proxy.Resize(1080, 1920);
        sync.Synchronize(proxy, original, ref pending);
        check(original.DriverSize == (1080, 1920) && original.Calls[1] == 2 && changes == 3,
            "连续改尺寸时保留最新值与正常的代理事件次数");

        original.FailRate = true;
        proxy.Rate = 30;
        proxy.Target = 12;
        bool rejected = false;
        try { sync.Synchronize(proxy, original, ref pending); }
        catch (TargetInvocationException e) when (e.InnerException is InvalidOperationException) { rejected = true; }
        check(rejected && pending != 0 && original.Changed == proxy.Changed && original.Resized == proxy.Resized,
            "派生回调失败后归还事件并保留未完成通知");
        original.FailRate = false;
        sync.Synchronize(proxy, original, ref pending);
        check(pending == 0 && original.Calls.SequenceEqual(new[] { 1, 2, 3, 2, 1, 1, 1 }) && changes == 3,
            "重试只执行失败和未调用的回调");
        var fallback = new HardwareEncoder();
        sync.Synchronize(proxy, fallback, ref pending);
        check(fallback.DriverSize == (1080, 1920) && fallback.Rate == 30 && fallback.Calls.All(n => n == 1),
            "Compute 回退到新原厂实例可取得完整配置");
        original.Resize(1920, 1080);
        sync.Copy(original, proxy);
        check(changes == 4 && proxy.Size == original.DriverSize, "原厂触发的尺寸事件仍然有效并可回写");

        // 验证 VendorMetadataResolver 拒绝未知程序集并通过 RebuildMetadataV1 桥完成编码器配置绑定
        check(VendorMetadataResolver.TryCreate(typeof(EncoderConfigurationChecks).Assembly) == null,
            "VendorMetadataResolver 拒绝非 VirtualDesktop.Streamer 程序集");
        var resolver = VendorMetadataResolver.CreateFromBridge(type.Assembly, typeof(FakeRebuildBridge));
        check(resolver.IsRebuiltHost && resolver.ResolveType(0x02003E12) == type,
            "VendorMetadataResolver 桥接解析重编译宿主基类类型");
        check(resolver.GetTypeByOriginalName("\u008c.\u0001") == typeof(HardwareEncoder),
            "VendorMetadataResolver 桥接解析原版混淆类型名");
        check(resolver.ResolveMethodName(type, "\u0001") == "OnCodec",
            "VendorMetadataResolver 桥接解析原版混淆方法名");
        var bridgedConfig = NativeEncoderConfiguration.Bind(resolver);
        int bridgedPending = 0;
        var bridgedOrig = new HardwareEncoder();
        bridgedConfig.Synchronize(proxy, bridgedOrig, ref bridgedPending);
        check(bridgedPending == 0 && bridgedOrig.DriverSize == (1920, 1080) && bridgedOrig.Calls.All(n => n == 1),
            "NativeEncoderConfiguration.Bind 支持重编译宿主桥接解析并完成配置同步");
    }

    private static class FakeRebuildBridge
    {
        private static readonly string[] Names = ["Codec", "Size", "Rate", "Target", "Peak", "Minimum", "Enabled"];
        public static Type ResolveTypeByToken(int token) => token == 0x02003E12 ? typeof(EncoderBase) : throw new KeyNotFoundException();
        public static FieldInfo ResolveFieldByToken(int token)
        {
            if (token >= 0x04014D90 && token < 0x04014D97) return typeof(EncoderBase).GetField(Names[token - 0x04014D90])!;
            if (token == 0x04014D97) return typeof(EncoderBase).GetField("Changed")!;
            if (token == 0x04014D98) return typeof(EncoderBase).GetField("Resized")!;
            throw new KeyNotFoundException();
        }
        public static MethodInfo ResolveMethodByToken(int token)
        {
            if (token >= 0x06021544 && token < 0x0602154B) return typeof(EncoderBase).GetMethod("On" + Names[token - 0x06021544])!;
            throw new KeyNotFoundException();
        }
        public static Type ResolveTypeByOriginalName(string name) => name == "\u008c.\u0001" ? typeof(HardwareEncoder) : throw new KeyNotFoundException();
        public static string ResolveMethodName(Type owner, string name) => owner == typeof(EncoderBase) && name == "\u0001" ? "OnCodec" : name;
    }

    internal static void CheckGeneratedProxy(ModuleDefinition module, Action<bool, string> check)
    {
        var type = module.GetType(EncoderHooks.TypeName);
        var field = type.Fields.Single(f => f.Name == "ForwardConfiguration");
        check(!field.IsStatic && field.FieldType.MetadataType == MetadataType.Boolean, "配置转发按代理实例启用");
        for (uint token = 0x06021544; token <= 0x0602154A; token++)
        {
            var method = type.Methods.Single(m => m.Name == $"Forward{token:X8}");
            var code = method.Body.Instructions;
            check(method.Overrides.Single().MetadataToken.ToUInt32() == token &&
                code.Any(i => i.OpCode == OpCodes.Ldfld && i.Operand == field) &&
                code.Any(i => i.OpCode == OpCodes.Call && i.Operand is MethodReference m && m.MetadataToken.ToUInt32() == token) &&
                code.Any(i => i.OpCode == OpCodes.Ldc_I4 && (int)i.Operand == (int)token) &&
                code.Any(i => i.OpCode == OpCodes.Ldsfld && i.Operand is FieldReference f && f.Name == "Dispatch"),
                $"配置通知 {token:X8} 同时保留基类调用与原厂转发");
        }
    }
}
