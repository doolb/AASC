请在 /mnt/AASC 继续完成虚拟桌面项目的两项长期目标，不要只做方案或停在部分实现：

1. 完成 RemoteGamepad 插件、virtual-desktop-relay、WPF 和 Android 的原协议 UDP 聚合、认证设备发现、公网 NAT 打洞，以及需要时的中转回退。
2. 根据已调研的 UU 远程功能和交互，逐项还原到 virtual-desktop-client，包括用户特别要求的按键映射。持续目标和证据入口见 goal/virtual-desktop-uuyc.md。

必须保留原有局域网原协议直接发现和直连入口；局域网直连不能强制依赖 Relay、STUN 或新的 UDP 聚合。新路径作为独立选择，视频继续在原播放器窗口输出。

先阅读并遵守 /mnt/AASC 的 AGENTS.md 和相关子项目文档。默认在 master 工作区开发，不创建 worktree；保留所有现有未提交改动，不要 reset、git clean 或清理无关文件。优先使用 package.json 的 npm scripts。按项目规则先同步 design、spec 伪代码和 task，再修改代码，完成后更新 todo、changelog 和自测记录。

当前状态，请以工作区实际文件重新核对，不要从头重做：

- 原协议 UDP 聚合已通过单个隔离网络命名空间中的假服务测试：发现/hello 加四路 TCP，共用 WebRTC UDP 会话。TCP 通道按需 OPEN，宿主监听延迟时限时重试。
- WPF 和 Android 已增加独立的局域网聚合试验入口，原有局域网直连保留；尚未完成真实 Streamer、Android 实机和跨 NAT 验收。
- Relay 已有设备证书、设备可见性授权和绑定网关挑战的短期连接凭证。反向信令内核、插件托管的宿主反向代理及客户端内层双向 TLS 已实现；单命名空间内真实 Relay、插件和假原协议服务的五通道及在线撤销测试通过。WPF/Android 界面尚未提供反向 Relay 路径，跨 NAT、公共 STUN、防滥用、TURN、真实原厂和公网部署仍未完成。
- Android 已实现本地单键、最多四键组合、WASD 摇杆的映射编辑、拖动、缩放和保存；核心逻辑测试通过。鼠标/滚轮、宏、3D 视角、多方案库、导入分享和真机验证等仍待完成，不能把这一部分当作 UUYC 全部功能已还原。
- UUYC 调研资料位于 subproject/virtual-desktop-client/docs/design/uuyc-*.md。请逐项对照实际代码、平台、依赖和证据，继续实现，不把 APK 静态资源或界面入口当成功能已验证。
- 192.168.1.61 可 ping 通，38960 插件 HTTP 返回 200；最近一次原协议 UDP 发现未收到有效响应，原因未知。不要据此猜测故障，也不要未经确认重启或覆盖远端配置。
- 本机 Waydroid 会话启动时因现有服务占用 DNS 53 端口而失败；不要停止占用端口的服务。此前没有把本轮调试 APK 安装到手机。
- 工作区有大量无关用户改动；subproject/virtual-desktop-relay/ 目前仍是未跟踪目录。不要擅自提交或清理。

已有验证：Relay npm test 7 项通过；Streamer npm test 442 项通过；Relay 的 test:udp:original-worker、test:udp:original-plugin、test:udp:original-gateway 通过；客户端 test:key-mapping、test:ui 通过。此前 WPF 与 Android 构建成功，但反向信令新增代码之后需要重新构建，不能把旧 APK 当作最新产物。

Android 构建可使用：
npm run build:android -- -p:VendorAssembliesDir=/mnt/VirtualDesktop_1.34.19.0_dwgx/VirtualDesktop-LAN-Monitor/simulator-files/assemblies -p:AndroidSdkDirectory=/opt/android-sdk

请先检查当前代码和测试状态，再接通 WPF/Android 的反向 Relay 入口，完成受控 NAT 测试和必要的认证、撤销与中转能力，同时继续 UUYC 功能还原。先在局域网和隔离环境测试；不要直接将试验服务开放公网。持续推进直到目标真实完成，并准确报告未验证部分。
