using System.Runtime.CompilerServices;

namespace VirtualDesktop.Streamer
{
    internal static class ModuleInitBootstrap
    {
        // 在 App.Main() 之前自动执行合并库的模块初始化（对应原版 <Module>..cctor）
        [ModuleInitializer]
        internal static void InitializeMergedModules()
        {
            SharpDX.ModuleInit.Setup();
            SharpDX.Interop.ModuleInit();
            SharpDX.DXGI.ModuleInit.Setup();
            SharpDX.Direct3D9.ModuleInit.Setup();
            SharpDX.Direct3D11.ModuleInit.Setup();
            SharpDX.Direct2D1.ModuleInit.Setup();
            Xenko.Core.Mathematics.Module.Initialize();
            Xenko.Core.DataSerializers.Xenko_CoreSerializerFactory.Initialize();
            Xenko.Core.DataSerializers.Xenko_Core_MathematicsSerializerFactory.Initialize();
        }
    }
}
