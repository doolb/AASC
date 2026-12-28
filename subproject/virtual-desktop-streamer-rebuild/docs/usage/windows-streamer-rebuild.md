# Virtual Desktop Streamer 恢复工程使用说明

## 环境要求

- **Linux 编译机（`arch0` / `192.168.1.39`）**：`.NET SDK 10`、`Node.js`、`Microsoft.NETFramework.ReferenceAssemblies.net471`。
- **Windows 编译与实机验证机（`192.168.1.61`）**：`.NET SDK 10`、`.NET Framework 4.7.1+` 运行时、`dnSpyEx 6.6.0`（`D:\AASC\Tools\dnSpyEx-6.6.0\dnSpy.Console.exe`，用于 BAML→XAML 导出参考）。

## 一键可重复恢复与编译流程

在 `subproject/virtual-desktop-streamer-rebuild/` 目录执行：

```bash
# 1. （可选）生成最新 patch-media 补丁输入包至 artifacts/original/patched-latest
#    默认脚本会优先使用 artifacts/original/patched-latest/VirtualDesktop.Streamer.exe，
#    也可通过环境变量 VD_ORIGINAL_EXE 指定纯原版 VirtualDesktop.Streamer-src.exe

# 2. IL 四阶段预处理（不透明谓词折叠、动态代理内联、SmartExceptions 剥离、保映射规范化与全量 MemberRef 同步）
node scripts/preprocess.cjs

# 3. 现代反编译导出（ICSharpCode.Decompiler 9.1 + net471/Facades）
node scripts/export-modern.cjs

# 4. 第三方依赖替换 + 原版二进制资源提取 + <Module>..cctor 注入
node scripts/restore-dependencies.cjs --source=ilspy9-preprocessed --mode=nugets

# 5. 执行 29 条确定性源码修复规则
node scripts/recover-source.cjs

# 6. 在 arch0 构建并输出错误统计报告
node scripts/build.cjs src/VirtualDesktop.Streamer/VirtualDesktop.Streamer.csproj local-check

# 7. 运行 32 项兼容性自测（元数据、入口点、核心类型、嵌入资源、引用闭合）
node scripts/test.cjs
```

## Windows 本机编译与隔离目录运行

在 Windows `192.168.1.61` 上执行（绝不修改 `C:\Program Files\Virtual Desktop Streamer`）：

```powershell
# 本机编译（0 错误）
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\build.ps1 -Round win-local

# 同步原生依赖与最新 Plugin.Host/Sdk 至隔离目录 D:\Temp\vd-streamer-rebuild-run 并使用本地开发证书签名
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\run-isolated.ps1 -SignWithDevCert

# 停掉冲突单实例后启动隔离宿主（或加 -Launch 参数）
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\run-isolated.ps1 -SignWithDevCert -Launch
```

> 注：本工程严格保留原版 `WinVerifyTrust` Authenticode 校验；首次在测试机签名需在 `CurrentUser\My` 创建 `CN=AASC Local Dev Rebuild` 代码签名证书并导入 `CurrentUser\Root`。
