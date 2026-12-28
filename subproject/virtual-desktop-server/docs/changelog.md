# 变更日志

### 平台采集复用与兼容性

- ✅ [2026-12-28] 统一宿主链接现有平台实现，保留旧服务端的音视频与转发
  - DesktopOptions.Capture.cs 分离可复用参数，DesktopCapture.cs 支持内部选择关键帧间隔及源帧透传。DesktopInput.cs 允许独立释放手柄，旧服务端配置和默认参数保持不变。
  - DesktopChannelStream.cs 和 DesktopRtpTracks.cs 归入 Server/Desktop。旧接收端、屏幕选择及协商测试归入 ServerTests/Legacy。当前客户端无需再包含旧画面协议。
  - [兼容性回归](self-test.md#platform-reuse-20261228) 覆盖音视频解码、XRandR、输入释放、剪贴板、文件、授权和转发。复测包括 20 项 D 系列桌面检查、2 次转发及独立的媒体、面板与移动接收回归。

### 远程唤醒

- ✅ [2026-12-28] VirtualDesktop.Server.csproj 链接 WakeOnLan.cs，与 Streamer 共享宿主登记和唤醒代发逻辑。
  - npm run build 通过，无警告和错误。共享反向代理通过 Relay 的隔离网络唤醒测试。relay-fixture.cjs 为强制 TURN 用例创建临时管理员，npm run test -- --relay 通过直达、中转、断线恢复和授权撤销检查。

### Linux X11 和 Windows 独立桌面

- ✅ [2026-12-27] 为 .NET 10 的 `vd-server` 增加可选桌面，默认保留无头端口转发。见[安装与配对](usage/standalone-desktop.md)、[实现说明](spec/standalone-desktop.md)和[分平台自测](self-test.md)。
  - `Program.cs`、`Config/`、`Gateway/` 和 `Tunnel/` 增加 Windows 用户目录、独立信任、目录授权交集、撤权、逐次审批和本机管理页。仅有转发许可时无法获得画面。保留局域网离线直连和公网反向连接。
  - `Desktop/`、`Platform/` 增加 H.264 实时轨和 fMP4、Opus 与系统输出、截图、键鼠和文字、图文与文件剪贴板、收发箱、标注、遥测、多屏、临时副屏、触控、手柄、快捷项、会话交接与独立的手机接收命令。增加 `doctor` 检查和首帧前编码回退。视频依赖外部 FFmpeg，驱动相关能力按本机条件开放。
  - `scripts/publish-linux.sh`、`publish-windows.cjs` 和 `verify-publish.cjs` 生成并检查两个 x64 本地包。Linux 成品双会话播放、停止与鼠标释放通过。Android 真机在隔离 X11 播放，Windows 实机两轮回环认证、只读与撤权通过。隔离 Node Relay、TURN/UDP 和 UDP 静默后 TURN/TCP 均通过。未在 Windows 真实桌面采集或注入输入。
  - `Load.cs` 补充建连、回送和撤权阶段诊断。Linux x64 仅转发回环长测完成 30 分钟 100 轮，4,829 组往返，撤权回收 p95 为 963 ms。繁忙构建机上此前中断的三次运行另行记录。

### 控制端接入说明

- ✅ [2026-12-26] 对齐 WPF 和 Android 的“公网”“转发”入口。
  - 更新 `usage/linux-server.md`、`design/linux-server-forward.md`、`spec/linux-server-forward.md` 和实机验收项。校对 `PortForwardPage.cs` 链接与两端按钮名称。宿主协议及程序保持不变。

### Linux 宿主 · 仅端口转发

- ✅ [2026-12-26] 完成 C# / .NET 10 单进程宿主、局域网和公网反向入口、WPF 与 Android 的仅转发连接及本地发布。
  - 新增 `VirtualDesktop.Server.csproj`、`Program.cs`、`Config/`、`Gateway/`、`Tunnel/ForwardOnlySession.cs`，链接共享协议。提供 `setup`、`run`、`status` 和 `lan-trust`。支持离线指纹名单、目录双凭证与撤权、反向控制心跳及中断后自动恢复、独立的本机转发限制。
  - 提取共享 `OriginalWebSocket.cs` 和 `RelayHostIdentity.cs`，调整 `OriginalTunnelPeer.cs`、`ForwardTunnelHost.cs` 等，连接中也占 TCP 名额，限制发送队列，固定 UDP 端点并回收超时流。客户端共用 `ForwardOnlyConnection.cs`，增加两个 LAN 入口，保留公网选择流程。
  - 新增 `tests/ServerTests/`、`scripts/test-isolated.sh` 和 npm 脚本。通过 IPv4 / IPv6 离线转发、隔离真实 Node Relay 入网、双入口权限隔离、授权到期、账号停用、TURN/UDP、TURN/TCP 及 UDP 超时后切换 TCP。通过不读目标的单流复位与邻流半关闭、64/128 配额和回环、隔离 IPv6 各 30 分钟 100 轮限速混合负载，实测见[自测记录](self-test.md)。
  - `scripts/publish-linux.sh`、`verify-publish.cjs` 生成并检验 `vd-server-linux-{x64,arm64}.tar.gz` 及 SHA-256。x64 原生和 ARM64 仿真预热后通过发布版 CLI、转发和停止验证。`virtual-desktop-server.service` 通过静态校验。未部署生产服务，实机工作见[待办](todo.md)。

### Linux 宿主 · 端口转发设计

- ✅ [2026-12-26] 完成一期设计评审、协议伪代码及旧组件兼容性基线验证。
  - 新增 [设计](design/linux-server-forward.md)、[伪代码](spec/linux-server-forward.md)、[配对与部署草案](usage/linux-server.md)、[实施任务](task/2026-12-26_Linux宿主一期端口转发.md)、[自测矩阵](self-test.md) 和 [待办](todo.md)。
  - 明确离线 LAN 与公网反向入口的身份边界、Discovery 就绪帧、双凭证与 watch、每宿主一条公网路由、目标收窄和原生客户端 LAN 入口的缺口。
  - 本机既有 Node Relay 测试 26/26 通过，BrowserMedia Release 构建及 OriginalPluginInterop 的 `--port-forward-test` 通过。此条为编码前的基线。
  - 校验 7 份 Markdown 的章节、43 个本地链接与 4 段 Shell 示例语法，架构图在仓库自带的 Mermaid 文本渲染器中解析通过。
