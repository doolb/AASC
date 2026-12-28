# Virtual Desktop Streamer 原版恢复与 .NET 10 统一宿主

[统一宿主使用说明](docs/usage.md) · [跨平台协议核心](docs/design/protocol-core.md) · [Linux 与 Windows 设计](docs/design/unified-host.md) · [验收结果](docs/self-test.md)

本子工程保留 `VirtualDesktop.Streamer.exe` 1.34.19.0 的可重复源码恢复流程，并从已恢复的源码中抽取跨平台原协议核心。Linux X11 和 Windows .NET 10 宿主共享同一套发现、控制、音视频和输入协议。运行统一宿主从[准备与编译](docs/usage.md#准备)开始。

## 边界说明

- 原版恢复仍面向 Windows x64 的 .NET Framework 4.7.1 与 WPF。新宿主链接 virtual-desktop-server 的平台实现，Windows 另接入 virtual-desktop-streamer 的 .NET 10 插件。运行与验收均使用独立目录，禁止改写生产安装。
- 厂商原始 EXE、DLL、反编译源码、恢复后的厂商源码、原生组件及构建产物均保存在本地 `artifacts/`（及 `src/VirtualDesktop.Streamer/`，已通过 `.gitignore` 忽略），不提交到 Git。
- Git 仅跟踪自研工具、脚本、模板、宿主源码、自测和技术文档。协议库由脚本在本机重新生成。

## 可重复恢复流程

```text
原版安装目录（SHA-256 校验）
  → npm run inspect            # 分析原程序集、SmartAssembly 结构、资源与第三方依赖
  → npm run preprocess         # IL 层无损剥离 SmartExceptions 崩溃上报包装、还原动态代理并规范化非法标识符
  → npm run export:windows     # 在 Windows 上通过 dnSpyEx 6.6.0 (dnSpy.Console.exe) 导出 C# + WPF XAML 工程
  → npm run restore:deps       # 校验并恢复匹配版本的第三方 NuGet / DLL 依赖
  → npm run recover:source     # 基于 Roslyn 与规则表执行自动化语法/语义与资源恢复
  → npm run build:streamer     # 构建恢复工程并记录错误统计（先 arch0，后 Windows WPF 本地编译）
  → npm run test               # 运行程序集/引用/结构与兼容性自测
  → npm run run:isolated:windows  # 隔离临时目录启动并在 192.168.1.61 执行实机验证
```

详见 [设计文档](docs/design/windows-streamer-rebuild.md)、[实现伪代码](docs/spec/windows-streamer-rebuild.md)、[使用说明](docs/usage/windows-streamer-rebuild.md) 与 [自测记录](docs/self-test.md)。
