# 变更记录

### Streamer 扩展

- ✅ [2026-11-26] 按用户确认开放局域网 HTTP 管理，允许局域网所有设备访问。
  - `HostConfig.cs` 新增默认关闭的 `allowLanHttp`，显式私有 IPv4 HTTP 开放后保留同端口回环入口；`ManagementServer.cs` 注册两条前缀，原认证和 HTTPS 行为保留。
  - 更新 `init-config.cjs`、`install-dashboard-windows.ps1`、npm 入口及 `test-lan.cjs`；部署保留配置/令牌、共用 HostConfig 校验、兼容共享目录 DLL 字节加载、创建目标 IP/端口的 LocalSubnet 防火墙规则并支持失败回滚。
  - 构建与 FrameworkSmoke 编译通过；74 项检查、原浏览器回归、Windows 真实插件域、配置预检、实际启动失败回滚和重复部署通过。39 直接访问 `http://192.168.1.101:38890/` 页面 200，未认证/错误令牌 401，认证查询 200，浏览器登录/状态/自动刷新/退出通过；测试临时令牌文件已删除。
  - Windows 实际规则为目标 192.168.1.101/TCP38890、来源 LocalSubnet、Profile Any；原 `127.0.0.1:38890` 入口保持可用，原 EXE 未改动，没有 Linux 中转。
  - C 盘零空间曾阻断测试，已将本任务创建的原版 EXE 备份迁到 D 盘并保留旧路径链接，迁移前后原版 SHA-256 不变，释放约 25 MiB；只清理本工程过期影子副本，其他用户文件未动。详情记录在局域网 design/task。
  - 同步 README/design/spec/task/todo/usage，完成项移出 todo；凭据、二进制与部署临时文件不提交。
- ✅ [2026-11-26] 管理网页作为独立插件实现，并部署到 192.168.1.101。
  - SDK 新增可选 `IPluginWebProvider` / `PluginWebPage`，Host 新增跨 AppDomain 网页转发与 `/web/{id}/` 命名空间，生命周期旧接口不变，停用后撤销页面。新增 `plugins/PluginDashboard`，根入口跳转管理页。
  - `PluginManager` 增加 `installed`，网页认证后分别显示已安装/已启用/实际运行/错误，每三秒刷新，断线清空过期状态；令牌只保存在页面内存，数据和管理 API 继续认证。网页响应限制类型/体积并设置安全头。
  - 修复 Windows Framework 通过 Headers 设置受限 `WWW-Authenticate` 导致 500，改为响应 AddHeader；未登录和错误令牌实测返回 Bearer 401。
  - 新增可回滚的 `install-dashboard-windows.ps1`、Chromium 与 Windows 实际浏览器测试脚本、npm 入口；Windows 两次安装验收成功，现有令牌和其他插件清单得到保留。原 EXE 与原厂备份保留，EXE 哈希未变；本机入口 `http://127.0.0.1:38890/` 已用 Vivaldi 打开。
  - `npm run build` 及 FrameworkSmoke 构建通过；Linux 55 项检查、真实 Chromium 交互、Windows Framework 真实域及实际 Streamer + Vivaldi 登录/状态/自动刷新/退出均通过。旧客户端媒体与输入未重新回归。本次没有重写 EXE、增加 Linux 中转或修改媒体协议。
  - 同步 README、design/spec/task/todo/usage；完成项移出 todo。凭据、报告、截图与二进制不提交。
- ✅ [2026-11-26] 修复补丁导致的 Windows 初始化崩溃，并在 192.168.1.101 重新部署打开。
  - 修改 `tools/StreamerPatch/PatchEngine.cs`、csproj，新增 `TokenPreservingWriter.cs`：dnlib 4.5.0 PreserveAll、末尾追加引导类型；旧补丁移动 142843 个原方法 token，新方案校验 441289 行原元数据、129702 个未改动方法体及嵌入资源。
  - `tests/HostTests/Program.cs` 新增编号位移故障用例及真实 EXE 元数据检查，49 项通过，重复生成 EXE 哈希一致。新产物 `artifacts/plugin-host-v3/VirtualDesktop.Streamer.exe` SHA-256 `ac9ca19e31675cf60ada1bb9bc69692127ebc3f293e740e4b7d17393a2b2fda9`。
  - Windows 实际 AppDomain 自测及新程序启动通过；新增 `scripts/test-streamer-windows.ps1` 和 npm 入口，在真实进程内验收认证上传、实际插件 Start/Stop、权威状态及日志。脚本兼容 Windows PowerShell 5.1，结束后关闭临时监听、禁用测试配置并正常打开程序。
  - 部署目录 `C:\Program Files\Virtual Desktop Streamer`；原 EXE 保留在 `aasc-backup-20261126-101949-7ba35069`，哈希与输入一致。旧 `plugin-host-v2` 已确认不可运行，不再部署；未宣称旧客户端音视频和控制已回归。
  - 官方来源 dnSpyEx 6.6.0 Framework ZIP 经 SHA-256 核验，安装到 `D:\AASC-Tools\dnSpyEx-6.6.0\dnSpy.exe` 并打开，通过 remote-gamepad 远程操作；下载包、截图、临时脚本、报告及调试数据不提交 Git。
  - 同步 README/design/spec/task/todo，完成项从 todo 移除。
- ✅ [2026-11-26] 完成基于现有 EXE 的可编译插件基础及受版本限制补丁工程。
  - 新增 `package.json`、`Directory.Build.props`、`src/Plugin.Sdk`、`src/Plugin.Host`、`tools/StreamerPatch`、`examples/DiagnosticPlugin`、配置初始化和自测脚本；生产 DLL 为 net471，工具与 Linux 测试为 net10。
  - 补丁只接受已检查 SHA-256/1.34.19.0，保留原件及文件名，在原启动入口初始化成功后注入一次异常保护反射引导，避免提前退出路径启动插件；重新检查原指令、分支、异常区域及输入哈希，输出哈希清单。重复构建 EXE 哈希一致。
  - 完成 Bearer 认证、远程 HTTPS 约束、受限托管 DLL 上传、SHA-256、原子替换、独立 AppDomain 生命周期、影子复制、启用清单、重启恢复、持久化失败回滚及卸载失败重试。管理默认关闭。
  - `npm run build` 及 `FrameworkSmoke` 编译均为 0 warning/0 error；`npm test -- <真实原始EXE>` 通过 47 项检查，含真实 HTTP、引导 IL 异常分支及实际二进制补丁。配置初始化验证默认关闭、摘要匹配、0600 权限及拒绝覆盖。
  - 已提供 `npm run test:windows`，生产 AppDomain 与 Streamer 实机启动、旧客户端音视频和输入仍需 Windows 验收；Linux Wine/Mono 尝试超时，不计为验证通过。EXE、DLL、反编译产物、凭据和 Wine 缓存不提交 Git。
- ✅ [2026-11-26] 定位无视频连接的服务端握手及媒体生命周期依赖。
  - 新增 `research:protocol` 和 `docs/design/no-video-protocol.md`，记录原始 MVID、方法 token 和 IL 位置。服务端串行等待消息/视频/音频/控制，连接后共同启动音频与桌面采集；`StopVideo` 会切回桌面，不是无视频开关。
  - 更新 design/spec/task/todo/README/usage；完成基础实现的条目已移出 todo，保留 Windows 回归、能力协商/媒体解耦及后续原生浏览器插件。本轮没有部署 Linux 中转或修改旧媒体协议。
- ✅ [2026-11-26] 记录反编译全量导出及失败构建结果。
  - 全量规范化导出完成，`artifacts/normalized-build.log` 为 1850 个错误；完整厂商工程尚不能普通重建，后续列为可选研究，插件补丁工程独立编译。
- ✅ [2026-11-26] 建立基于用户现有 EXE 的插件扩展设计、伪代码与任务；不实施 Linux 转发。
- ✅ [2026-11-26] 补充从现有 EXE 导出工程并尝试编译的验证方案。
