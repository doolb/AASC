# Virtual Desktop Streamer Windows 宿主恢复实现伪代码

## 1. 程序集审计与差异分析（AssemblyInspector）

```text
函数 InspectAssembly(inputExePath, optionalCompareExePath, reportOutputPath):
    校验 inputExePath 存在，计算 FileSize 与 SHA-256
    使用 dnlib.ModuleDefMD 只读加载 inputExePath
    收集程序集名、版本、目标框架、AMD64、入口点、AssemblyRef、P/Invoke ModuleRef、嵌入资源与 SmartAssembly 特征统计
    若提供 optionalCompareExePath:
        逐字节与逐方法体对比差异，输出差异方法摘要
    写出 artifacts/reports/assembly-inspect.json
```

## 2. 第三方依赖与代理调用分析（DependencyAnalyzer）

```text
函数 AnalyzeDependencies(inputExePath, reportOutputPath):
    加载 inputExePath
    解析 SmartAssembly MemberRefsProxy (0x020022CA) 的 Base58 字段编码（~ 前缀表示 callvirt，解析 0x0A000001 + rid）
    反演全部 1,695 个代理字段的真实目标方法/构造器
    按第三方组件分组统计类型数、版本线索、应用代码直接引用数、非公开成员访问数（实测 0 处）
    提取 <Module>..cctor 中合并的 9 个 SharpDX/Xenko 模块初始化调用
    写出 dependency-inventory.json 与 dependency-inventory.md
```

## 3. IL 层四阶段可逆预处理（IlPreprocessor v7）

```text
函数 PreprocessAssembly(inputExePath, outputExePath, symbolMapPath, reportPath):
    校验 inputExePath != outputExePath，严禁覆盖输入原件
    加载 inputExePath，确认字符串解密未启用（initCalls == 0）

    阶段 0（折叠不透明谓词与清理死代码）:
        识别 SmartAssembly 常量不透明分支，折叠为无条件跳转，清零不可达死块指令（消除伪造栈下溢）

    阶段 1（CFG 前向栈槽模拟内联 MemberRefsProxy）:
        构建每方法基本块 CFG，前向追踪每个 ldsfld <proxyField> 对应的压栈深度与匹配 callvirt ::Invoke
        按字段反演表精确替换为原始 call / callvirt / newobj（4,061~4,062 / 全部内联，跳过=0）
        清理完全无引用的 535 个 <Global> 代理委托类型

    阶段 2（精准剥离 SmartExceptionsCore 包装）:
        对每个方法的 ExceptionHandler:
            仅当 Catch(System.Exception) 体只执行参数压栈 + 调用 \u009C\u0002 上报器 + rethrow 且无业务调用/状态修改时剥离
            将被移除的 handler 指令置 nop，并将不再跨保护区的 leave 改回 br
            重新 OptimizeBranches（剥离 120,241~120,243 处，跳过=0）

    阶段 3（保映射规范化与全量精确 MemberRef 同步）:
        3.0 预反序列化全部 CustomAttribute，使 typeof(...) 绑定至活 TypeDef
        3.1 规范化含控制字符的命名空间（ObfN_<HEX>）、类型（ObfT_<RID>）、泛型参数（T_<RID>_<i>）
            保留以 '<' 或 "CS$<>" 开头的编译器生成名称以保护 lambda/迭代器反编译
            仅当 '<' 开头闭包内嵌 ObfT_* 混淆异步状态机时，将其显式重命名为 ObfClosure_<RID> 并移去 [CompilerGenerated]
        3.1c 反转 SmartAssembly Seal Classes（解除 81 个含非 final 虚方法类的 sealed）
        3.1d 提升 ObfT_* / ObfClosure_* 与公开签名引用的本地类型可见性，严格跳过 '<' 开头编译器生成闭包/迭代器
        3.2 基于显式 .override、隐式基类虚方法与接口实现构建 Union-Find 方法改名等价类
        3.2b 还原被 Prune Metadata 剥离的 PropertyDef / EventDef（含显式 .override 与公开 [SpecialName]）
        3.3 在改名前快照 origFieldNames / origMethodNames；对属性/事件/字段/方法/参数去重规范化
            强制将所有 Property.SetMethod 末参数与 Event.Add/Remove 参数名恢复为 "value"
        3.4 从 mod.GetMemberRefs()、MemberRefTable 全表、全部指令、MethodSpec 与 Overrides 收集全部 MemberRef
            按 (ResolveLocalTypeDefDeep(DeclaringType), 原名, SubstituteTypeVars 实例化签名) 精确同步改名（818~819 成功，0 未匹配）
        3.5 重绑定残留控制字符 CustomAttribute typeof(...) 引用
        规范化含控制字符的托盘嵌入资源为 VirtualDesktop.Streamer.ObfResources.resources 并同步 IL ldstr

    原子写出 outputExePath、symbolMapPath 与 JSON 报告，并回读验证入口点
```

## 4. 工程导出与资源/依赖恢复（ModernDecompiler + dnSpyEx + ResourceRecovery + restore-dependencies）

```text
函数 ExportAndRestore(preprocessedExe, origExe, mode):
    ModernDecompiler:
        配置 ICSharpCode.Decompiler 9.1.0.7988（CSharp12_0, FunctionPointers=true）
        添加 net471 与 net471/Facades（netstandard.dll）引用搜索路径，导出 ~12,091 个 .cs
    dnSpyEx (Windows):
        使用 dnSpy.Console.exe 6.6.0 导出全部 16 个 BAML→XAML 保留至 _DnSpyXamlReference/
    ResourceRecovery:
        从 origExe 提取全部 27 个原始二进制嵌入资源（含 VirtualDesktop.Streamer.g.resources / MipmapCS.cso / ObfResources.resources）
    restore-dependencies (--mode=nugets):
        排除 19 个已核验标准 NuGet 对应的反编译目录及重复 FxResources/ILLink 资源
        注入 _ModuleInitBootstrap.cs（[ModuleInitializer] 调用全部 9 个原 <Module>..cctor 初始化器）
        注入 _RebuildMetadataV1.cs（Aasc.Streamer.RebuildMetadataV1：表驱动映射原版类型/字段/方法 token 与 5 个混淆类型/3 个方法名至重编译强类型反射对象，供 Plugin.Host 无缝解析）
        生成 net471 x64 WinExe VirtualDesktop.Streamer.csproj（Compile=3,990，BinRes=16）
```

## 5. 确定性源码恢复（SourceRecovery 规则 1–29）

```text
函数 RecoverSource(srcRootDir, reportPath):
    遍历全部 .cs 文件，按规则执行确定性修复（严禁删除核心逻辑、空实现或跳过安全检查）:
        R1-R2: 值类型 ref 强转成员访问与空条件扩展调用修复
        R3: 清理 AssemblyInfo.cs 编译器保留特性，并将 AssemblyInformationalVersion 恢复为 "1.34.19.0"
        R4-R5: [In][IsReadOnlyAttributeN] ref -> in；[ClassInterface(0)] -> ClassInterfaceType.None
        R6-R7: 解码 ILSpy 转义的 _002E 显式接口属性与 [IndexerName("...Item")] 显式接口索引器
        R8-R10: 清理 LibraryImport 重复 Nullable 特性、恢复 ref struct、对齐 WindowsAPICodePack 基接口可见性
        R11/R27: 还原 ObfT_3E12 SampleTexture/RenderTargetView 抽象属性并适配 PluginEncoderV1 全部 override 签名
        R12-R13: 恢复 ObfT_22E1 / GameCollection 抽象覆写，移除 GameSystem / LoggerResult 重复显式接口空转桩
        R14-R15: 提升分离声明的 stackalloc byte[N] 到变量初始化器；修复 InverseBooleanToVisibilityConverter is bool 模式
        R16-R20: SharpDX Shadow/FillCallbackHelper 补 unsafe、同方法近邻 fixed (T*) 还原、Interop cpblk/2D 数组扁平地址、out 默认初始化、Buffer IntPtr 强转
        R21-R26: 修复 ObfT_3E0C using 作用域、ObfT_3D89 fixed buffer、ObfT_3DCF KeepAliveValues、ObfT_3D2F out 赋值、ConcurrentCollection 隐藏后备字段与索引器参数对齐
        R28-R29: 修复 StreamerManager MediaHooks 拆箱值类型本地变量与 ConnectionManager 孤立委托语句
    输出各规则命中统计至 artifacts/reports/source-recovery.json
```

## 6. 双端编译、兼容性自测与隔离实机运行（BuildErrorAnalyzer + CompatibilityTests + run-isolated.ps1）

```text
函数 BuildAndVerify():
    arch0 (scripts/build.cjs) 与 Windows (scripts/build.ps1) 执行 Release --no-incremental 构建
    BuildErrorAnalyzer 按错误码/目录/文件/模式统计并与上一轮差值对比，确认 0 Error
    CompatibilityTests 执行 32 项自动化校验:
        非原版复制 SHA-256、程序集名/版本/InformationalVersion(1.34.19.0)/AMD64/net471/App::Main、
        3 个插件宿主补丁类型、13 个核心业务类型、<Module>..cctor、3 项关键资源、39 个引用闭合、0 代理委托残留
    run-isolated.ps1 (-SignWithDevCert):
        只读复制生产目录原生依赖（排除生产 EXE 与 Updater）+ 叠加最新 Plugin.Host/Plugin.Sdk + 重编译 EXE/DLL
        使用本地受信任开发代码签名证书签名，严禁触碰 C:\Program Files\Virtual Desktop Streamer
```
