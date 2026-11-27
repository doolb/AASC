# Windows 客户端 .NET 6

用户已明确确认 WPF 与 Core 一起迁移，实施中。

设计与伪代码见 docs/design/unified-client.md 和 docs/spec/unified-client.md 的 .NET 6 章节。主等级 L6 运行契约，拆为目标框架、短读循环和部署校验的 L4 操作。

文件：src/Client.Wpf/Client.Wpf.csproj、src/Client.Core/Client.Core.csproj、MainWindow.xaml.cs、Core/Program.cs，新增 src/Shared/StreamRead.cs 并链接两项目和 tests/UnifiedSmoke。测试目标一并使用 net6.0 以验证真实 API。构建脚本如无硬编码目标则复用现有 npm scripts。

自测：短读拼接、提前 EOF、异步取消、现有输入/反馈/WOL；Windows 发布验证 runtimeconfig 与启动/页面认证/断开。兼容性：原协议/共享网页不变；Android 不改变目标。性能：循环仅处理部分读取，保持原有界缓冲，无额外媒体复制。风险：旧框架缺失新 API 由构建和运行发现，不只更换项目标签。预计 30–60 分钟，含设备验证。

兼容修复：Core 在默认绑定失败后优先当前运行时的可信系统程序集映射，避免 Android 提取目录的 System.Net.* 9 加载失败。真实 .NET 6.0.36 的 PlatformAccessToken 与原 NetMessagingClient 构造验证通过。WPF 实际窗口认证/断开通过，加载模块的 FileMajorPart=6、FileMinorPart=0；coreclr 产品版本资源采用逗号分隔，不能以字符串前缀误判。新增 artifacts/ 精确忽略，测试探针/发布中间产物不入 Git。

实际视频失败：原厂程序集还把 OSPlatform 等类型归属至新版 CoreLib，且合并后的加密程序集导致 Aes 构造类型不匹配。不能只靠程序集绑定满足 Core 6 完整媒体兼容。用户新增移除厂商依赖与 FFmpeg 的方向，待范围澄清后合并方案；WPF 6.0.36 界面已实测通过，Core 视频仍待处理。服务端工作进程先恢复已验证旧版，以保持可用性。

2026-11-26 用户要求尝试复用 Android DLL 后，再次在 101 校验四库摘要并运行对照：原工作进程通过 1087 视频块/30,780,558 字节及视频中截图；Core 6 三通道已连、加密通道初始化失败，未收到视频。独立 .NET 6.0.36 探针确认 Aes 构造参数与运行时类型身份不同。临时切换使用 finally 原始字节恢复配置，恢复后视频/截图/停止再次通过 1058 块/29,602,731 字节。调度报告 passed 仅表示执行与恢复完成，不能视为 Core 6 媒体通过。探针和报告留在忽略的 artifacts 内，未修改正式代码或 Android。
