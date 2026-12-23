# Virtual Desktop 连续执行总计划

目标一是让 RemoteGamepad、Relay、WPF 和 Android 支持原协议 UDP 聚合、认证发现、公网打洞与必要时的中转回退。目标二是按 [UU 远程逐项验收表](virtual-desktop-uuyc.md) 还原适用功能，优先保证按键映射可用。两个目标独立判定，当前均未完成。

## 从这里启动或恢复

> 在 /mnt/AASC 按 goal/virtual-desktop.md 和关联验收表继续执行。我确认下列 P0–P7 涉及的文件与改动方案，范围内连续实现、测试并更新进度。遇到阻塞先做其他可执行项，直到完成或只剩具体外部阻塞。保留现有设备状态和局域网直连，不开放公网。

以上是供用户发出的启动指令模板。执行前核对当前会话授权与 [项目规则](../AGENTS.md)。先一次性告知涉及的文件、改法和测试，已获用户明确确认的同一范围无需逐项重复确认。计划文件本身不授予修改代码、控制设备、发布或付费的权限。

**当前检查点 · 2026-12-21**　在 2026-12-15 检查点基础上，已完成剩余本地可落地的核心协议与安全边界代码：1）插件 WebRTC 可靠有序 `control` DataChannel 控制聚合（Streamer `BrowserPeer`/`WebRtcBridge`/`RemoteGamepadPlugin` + Client WPF `RtcVideoReceiver`/`PluginRemoteSession` + Web `index.html` 单一权威控制路径与断连释放）及视频 RTCP PLI/FIR 500 ms 节流转宿主 IDR；2）Relay 目录 v4 细粒度 `scopes` 持久化、降级即时撤权监听与 `purpose=plugin.session` RSA-SHA256 短期凭证签发，以及 Streamer `RelayPluginGrant`（兼容 `net471`/`net10.0`、双公钥轮换、取交集、严禁回退回环免认证）与 Client `RelayDirectoryClient`/`PluginSessionClient` 接入；3）SIPSorcery 固定单 UDP 端口 vs `PortRange` 偶数端口池并发实测（`test:udp:port-pool`）与 P2.2 日志脱敏自检。三子项目构建与本地/隔离回归全部通过（Relay 16/16 + 8 组互操作/双 NAT；Streamer 7 项目构建 + HostTests 790/790 + BrowserMediaSmoke 38/38 + Dashboard；Client build:web + Core/Wpf 编译 + 14 组单元/UI/功能回归）。在线 ADB 真机 `192.168.1.6:5555` 前台正运行 `com.netease.android.cloudgame`，依空闲保护规则未打扰；本机缺少 `.NET android workload` 与 `coturn`。两个总目标仍待获准的真实 Windows 宿主、空闲真机、真实异网及外部独立安全评审验收，[逐项表](virtual-desktop-uuyc.md) 225 格状态维持 29 验 / 2 免 / 194 待完成。

**前序检查点 · 2026-12-15**　初始基线 `cf0e97cbe`，本轮从 master `a45342349` 和原有工作区增量恢复。复核到 `79c664d80`，测试包含尚未提交的三个子项目增量。两个目标均未完成。[逐项表](virtual-desktop-uuyc.md)共 225 格，已验证 29 格、2 格不适用，194 格仍待完成。三端分别判定。

- **原协议与网络**　手机面向 Windows 尝试八次。早上原说明为两次，11:06、11:12 首帧前退出后又在 11:16 做两次，按尝试计共四次。11:16 和 14:47 各两次均收到 1280×800 H.264。11:16 首次提交上界 3414 / 2033 ms，首次发出一对反向微小位移，无独立输入观测。14:47 第二批仅观看，首次提交上界 3110 / 2094 ms，图层新增 66 / 63 帧。四次 PCM 实写均 0 B，14:47 两轮有效 PCM 接收也为 0 B。15:24 和 15:25 各一次均在四路建立后、首帧前断开，音频统计未知。手机同机以正式音频回调收发合成 PCM，明文与 AES 各 268800 B，已写入并核对播放头。16:00 至 16:48 的真机回环均报告[有线输出](../subproject/virtual-desktop-client/docs/task/2026-12-15_真机原协议播放输出类型核对.md)。测试音轨静音，不能判断外放或历史路由。[早退计数](../subproject/virtual-desktop-client/docs/task/2026-12-15_原协议音频通道与播放器分段计数.md)已改为在释放前取样，未再次直连。尚缺带测试声源的真实会话、输入效果及 WPF 原生窗口。[真机直连](../subproject/virtual-desktop-client/docs/task/2026-12-15_ADB真机与原协议宿主直连.md) · [音频对照](../subproject/virtual-desktop-client/docs/task/2026-12-15_原协议音频回调与本机播放验证.md)
- **授权与聚合**　内网发现、目录只读、换证、限时配对、撤权与续验已通过隔离联调。手机对本机隔离端复验六次建链，含直接和反向信令、UDP 中转、切回及 TCP 自动回退。隔离双 NAT 最新 UDP、TCP 各 3900.4 秒，分别续验 260 次。10.5 秒断流后保留原连接恢复，持续失联释放。早期一次 2802.3 秒中断原因未定，另一次 2077.9 秒 ICE 暂失触发提前关闭，已修复并复测。仍需真实异网、操作权限和独立安全评审。[真机聚合](../subproject/virtual-desktop-relay/docs/task/2026-12-15_ADB真机双向信令聚合联验.md) · [中转长测](../subproject/virtual-desktop-relay/docs/task/2026-12-15_原协议聚合暂时断连与恢复.md)
- **UU 交互**　三端接入映射、指针、设备库、工具、文件及协助等功能。网页验收覆盖旧版方案导入导出、删除失败保持启用、离线分组与恢复、快捷列表、浮钮偏好和引导。手机已测旋转、中文、双指组合、宏中止、两轮各 73 条键鼠、8 帧触点、四份文件双向各 1139501 B、双向批注和小窗。曾按单次授权共享到回环浏览器，已停止，全程未开麦克风。解码回调时间为 0，实际呈现另查系统图层。宿主使用替身的显示、触摸和系统操作仍需真实驱动及授权桌面，账号与云端功能需外部服务。[客户端结果](../subproject/virtual-desktop-client/docs/self-test.md) · [宿主结果](../subproject/virtual-desktop-streamer/docs/self-test.md)
- **回归**　客户端最近两批 11/11 及 10/10，Relay 20/20，宿主 4/4。SM-N9500 已回桌面，16:58 确认内屏自然熄灭，正式应用和原有端口不变。见[Client](../subproject/virtual-desktop-client/docs/task/2026-12-15_VirtualDesktop连续回归与性能复核.md)、[Relay](../subproject/virtual-desktop-relay/docs/task/2026-12-15_VirtualDesktop连续回归与性能复核.md)和[Streamer](../subproject/virtual-desktop-streamer/docs/task/2026-12-15_VirtualDesktop连续回归与性能复核.md)。单机负载下的回声与实际显示时延分别记录，保留失败轮次和复测条件。未开放公网、发布或修改 Windows 配置。

1. 先读根目录与相关子项目的规则、`package.json`、当前差异、下方证据和检查点。默认在 `master` 原工作区操作。保留已有改动及未跟踪文件，禁止 reset、git clean、擅自提交或清理。Relay 源码已纳入 Git，勿把本地 bin/obj 当源码。
2. 先复核断点，按 P0→P7 取首个可执行子项。仅跳过实际受阻的部分。P1 的局域网诊断、P2 的授权测试、P4 的本地编辑器和 P5 的独立功能可分别推进。修复能自行解决的失败并复测，避免无条件反复重试同一外部故障。
3. 每项先对照设计与实际代码，按所属子项目更新 design、spec 伪代码和 task，再实施、补测试、运行并记录结果。维护 self-test、todo、changelog 和受影响的使用说明。已完成项移出 todo，待实机部分继续保留。
4. 每次完成、阻塞、切换任务或准备中断时，更新本页当前检查点和下表状态，并在对应子项目 self-test/task 中写入证据。UU 明细只在关联表维护。记录格式为 `日期｜编号与平台/路径｜版本或工作区差异｜命令/环境与结果｜证据链接｜缺口与恢复条件｜下一步`。不保存密钥、凭证、原始 SDP 或个人内容。
5. 恢复时检查关联文件是否已变更，受影响的旧结果退回待验。优先接续未完成步骤，已验证且未受影响的步骤可复用。每轮重查已解除的阻塞。只有全部验收通过或已无任何获准且可执行的工作时才结束，分别报告两项目标、失败、未验证项和恢复条件。

### 下一轮所需条件

| 范围 | 对应证据及继续条件 |
| --- | --- |
| P1.2、P6、S12 | 本轮 Windows 连接已结束。下次在获准的空闲时段使用确认正在播放的测试音源，按同一时间线比对 Windows 系统播放、原协议采集与发送、真机 TCP、有效 PCM、音轨写入、播放头及输出类型。无首帧也取释放前统计。物理出声另需明确的扬声器路由和独立听验。 |
| P1.1、P1.3、P2、P3 | 实际原协议宿主与授权目录，核对操作权、证书、撤权和日志。需要两处获准真实网络复验直连及中转回退、切回、弱网和切网，另行完成独立安全评审。 |
| P4、P5、P6 | 需要 Windows 交互桌面与 WPF 实窗、能回读的输入环境、外设及相应驱动。Android 只用获准 ADB 真机，系统选档与跨应用剪贴板需隔离的测试数据及系统授权，避免访问私人内容。账号、云服务和权益需可用的受权测试接口。 |
| P7 | 对齐基线与候选版本、硬件、网络和测试源，分别记录实际显示、播放、输入、延迟、丢包及退出资源。先决条件未满足时保留现有回归与异常证据。 |

## P0–P7 文件、改动与验收

以下路径在 [Client](../subproject/virtual-desktop-client/)、[Relay](../subproject/virtual-desktop-relay/)、[Streamer](../subproject/virtual-desktop-streamer/) 下。按实际缺口改动列出的模块、同目录配套文件、对应 tests、scripts 和 docs。已有功能先补证据。超出确认范围的改动另列并说明影响。

| 编号 | 现状 | 文件与下一步 | 通过条件 |
| --- | --- | --- | --- |
| P0.1 | 已核基线 | 复核三个 package.json、todo、changelog、self-test 和本地差异 | 记录版本、可用测试、设备条件和未验证部分，恢复时只补差异 |
| P0.2 | 已核对首轮 225 格 | 按验收表逐项关联客户端、宿主、授权与测试 | 所有编号在 Android、WPF、Web 都有核对结论，平台限制有依据 |
| P1.1 | 设置页与五通道通过，待原厂会话 | Client `android/UnifiedActivity.cs` 的 `OpenVideoAsync` 允许先进入聚合表单，`MainActivity.cs` 按连接模式校验地址，`DirectSession.cs` 复用 `src/Shared/OriginalTunnelClient.cs` 和 `RelayWebSocketStream.cs`，参照 `src/Client.Wpf/NativeVideoWindow.Ui.cs` 增加默认关闭的反向选项 | 从设备页留空宿主 IP 能进入反向连接，校验目标、目录和网关名称/指纹，错误或取消不降级，密码不落盘，旧直连和非反向聚合仍要求有效地址 |
| P1.2 | 两次预试未出画，之后四次出画、两次早退，待复核音画、输入及 WPF | Client `tests/DiscoverySmoke`、WPF `Sessions/` 与 Android 直连，先查获准的真实 Streamer 发现与 hello | 不启动 Relay、STUN 或新隧道，两端分别发现、直连、原窗口出画、有声、可输入、可重连 |
| P1.3 | 真机五通道回声通过，待原厂会话和 WPF | Streamer `plugins/RemoteGamepad/Original*.cs`、`tools/BrowserMedia/Original*.cs` 和 Client 共享隧道，核对五通道与退出 | WPF、Android 分别验直接聚合及反向信令，发现和四路 TCP 共用 UDP 会话，延迟监听、半关闭、断网和重连无挂起、残留输入或端口占用 |
| P2.1 | 限时配对及撤权回收通过，操作授权待联验 | Relay `src/directory.cjs`、`connection-grants.cjs`、`reverse-rendezvous.cjs`，Client `RelayDirectoryClient.cs`，宿主网关区分发现、配对、连接与操作授权 | 允许的设备可见且能按权限操作，未授权、过期、错误身份和重放被拒，撤销后活动会话释放，新请求失败，离线授权边界单测 |
| P2.2 | 受控轮换通过，待独立评审 | Relay `src/server.cjs`、`stun.cjs`、宿主网关和代理，补齐密钥轮换、限额、日志脱敏和隔离检查 | 限流及资源回收有测试，远程入口不复用旧免认证路径，安全评审留证，试验服务仍仅在获准环境 |
| P3.1 | 隔离通过，待真实异网 | Relay STUN、Client 共享隧道与 Streamer `OriginalTunnelPeer.cs`，核对候选交换和实际选路 | 先隔离双 NAT，再在获准的不同真实网络验证公网打洞。记录拓扑、实际选中候选对和双向流量，排除同网段直达和中转，验证首帧、声音和输入 |
| P3.2 | UDP、TCP 隔离长测通过，待真实异网 | 两端 ICE 配置、会话状态及 Relay 配套，补授权 TURN 与受限网络回退、断线恢复和路径展示 | 阻断直达后证实媒体经过授权中转，验证 UDP 受限时的 TCP 回退、凭证失效、配额耗尽和切网恢复。只转发信令不能通过此项 |
| P4 | Android 与 Web 方案库通过，待 WPF 和实机输入 | Client `src/Shared/KeyMapping.cs`、`android/KeyMapping*.cs`、`MainActivity.cs`、`UnifiedActivity*.cs`、`VirtualPadView.cs`、WPF 输入与 `web/index.html`，扩展映射和外设 | 逐项完成 I01–I17，兼容旧方案，原协议与插件均实际验证多指、后台、断线及释放 |
| P5 | 分平台验证中，云端与系统操作受限 | Client `NativeVideoWindow.*`、`android/`、`src/Shared/PluginSessionClient.cs`、`web/index.html`，Streamer `plugins/RemoteGamepad/` 与 `src/Plugin.Host/`，按缺口补设备、音画、文件与工具 | 逐项完成 D、S、F、C 组，复核 N 组在界面中的反馈。依赖外部服务的部分单列，仍可实现的本地部分继续做 |
| P6 | ADB 与回环已测，待 Windows 和异网 | 三端 tests、scripts 与自测记录，按下方矩阵交叉验证 | 适用平台、协议、网络与异常路径均有版本一致的证据，失败回到原项修复 |
| P7 | 本地回归通过，实机及同条件性能对照待验 | 三项目回归脚本、性能对照及文档同步 | 最新版本构建及回归通过，性能差异有解释和处理，全部适用项已验，未决阻塞不得勾销 |

## 复现与证据

- [客户端测试](../subproject/virtual-desktop-client/docs/self-test.md)和[隧道设计](../subproject/virtual-desktop-client/docs/design/original-tunnel-client.md)记录了 WPF 反向入口及 Android 局域网聚合。Android 反向入口已接入，直接聚合仍按 IP 建立网关地址。2026-12-07 已记录三端图片剪贴板及构建，旧分发包不能证明后续修改已生效。
- [Relay 测试](../subproject/virtual-desktop-relay/docs/self-test.md)和[反向信令设计](../subproject/virtual-desktop-relay/docs/design/reverse-rendezvous.md)记录了单命名空间内真实 Relay、插件、假原协议服务、内层双向 TLS、在线撤销和五通道。TCP 按需 OPEN，等待 READY，宿主监听延迟时限时重试。
- [宿主测试](../subproject/virtual-desktop-streamer/docs/self-test.md)和[原协议桥接设计](../subproject/virtual-desktop-streamer/docs/design/original-protocol-udp-bridge.md)记录了图片转换及隧道修复。12 月 7 日自测为 446 项检查。

优先在对应子项目目录执行下列已有脚本。按变更范围选用，P7 再跑全量适用项。需要跨 .NET 主版本运行旧测试时使用 `DOTNET_ROLL_FORWARD=Major` 并记录环境。

| 目录 | 本地构建与回归 | 额外条件 |
| --- | --- | --- |
| virtual-desktop-client | `npm test`、`npm run test:key-mapping`、`npm run test:ui`、`npm run test:input`、`npm run test:video-options`、`npm run build` | 浏览器用例需 Chromium。原协议依赖和 Android SDK 就绪后执行下方命令 |
| virtual-desktop-relay | `npm test`、`npm run test:directory:interop`、`npm run test:stun:interop` | 在隔离网络内执行 `npm run test:udp:original-worker`、`npm run test:udp:original-plugin`、`npm run test:udp:original-gateway`，避免与真实服务争用端口 |
| virtual-desktop-streamer | `npm run build`、`npm test`、`npm run test:web` | 真实 Windows 桌面、输入、剪贴板与音频另验，构建不含远端安装授权 |

```sh
cd /mnt/AASC/subproject/virtual-desktop-client
npm run build:android -- -p:VendorAssembliesDir=/mnt/VirtualDesktop_1.34.19.0_dwgx/VirtualDesktop-LAN-Monitor/simulator-files/assemblies -p:AndroidSdkDirectory=/opt/android-sdk
```

## P6 验收矩阵与阻塞恢复

- WPF 与 Android 分别测试插件、旧直连、直接聚合、反向信令聚合。Web 测实际支持的 WebRTC、控制与剪贴板路径，不能用网页测试替代原厂 TCP 或原生播放器。
- 对每条适用路径记录首帧、音画同步、中文与多点输入、退出、拒绝、切网及重连。Android 另测旋转、Surface 重建和前后台，WPF 另测失焦与窗口关闭，Web 另测权限拒绝与标签切换。相同条件对比修改前后帧率、时延、丢包、CPU、内存和断开后资源，注明样本与时长。
- 2026-12-06 从 `192.168.1.39` 到 `192.168.1.61` 的原协议 UDP 发现未获有效响应，当时插件 HTTP 38960 返回 200、管理 TCP 38890 可连接。2026-12-14 使用已授权账户复测发现成功，历史原因未定。禁止擅自重启或覆盖远端配置。
- Waydroid 曾因 DNS 53 端口冲突无法启动，未停止原服务。2026-12-15 16:22 用户明确仅使用 ADB 真机，Android 后续验收固定为授权真机。过去的模拟器记录仅作历史诊断，不计入真机通过项。可复用隔离双 NAT 和受控 TURN。真实异网需两端设备、允许控制路由的独立测试网及可验证的候选对，禁止直接将试验服务开放公网。
- 网络目标按 P1–P3、N01–N12 及对应 P6/P7 判断。UU 目标按全部适用编号及对应 P6/P7 判断。若仍缺实机或厂商能力，明确写“待验”或“受阻”，不以完成计划整理、模拟测试或已记录依赖代替交付。

2026-12-15 11:16｜[ADB 真机与原协议宿主直连](../subproject/virtual-desktop-client/docs/task/2026-12-15_ADB真机与原协议宿主直连.md)｜两轮 H.264 1280×800，首次提交上界 3414 / 2033 ms，分别提交 79 / 75 帧。两轮 PCM 实写 0 B，光标效果未独立确认。早上另有两次预试未到首帧，一并计入当时的尝试总数。后续首帧前退出也占一次，不复用早先空闲窗口。

2026-12-15 11:32｜[ADB 真机回环](../subproject/virtual-desktop-client/docs/task/2026-12-15_ADB真机映射旋转与文件联验.md)｜映射控件双触点与方向变化、播放恢复、插件文件暂停和继续、模拟副屏以及双向各 1 MiB 校验通过。外设、真实驱动仍需对应设备。

2026-12-15 11:40｜[ADB 真机故障恢复](../subproject/virtual-desktop-client/docs/task/2026-12-15_ADB真机映射旋转与文件联验.md)｜一次认证三次播放，40130 / 15100 ms 两种超时后同连接 1070 ms 内提交首帧，摇杆与宏中止、旋转及文件复验通过。

2026-12-15｜P1.1、P6｜[真机聚合联验](../subproject/virtual-desktop-relay/docs/task/2026-12-15_ADB真机双向信令聚合联验.md)｜补直接和反向信令、五通道回声、拒绝和回收。

2026-12-15 11:47｜P3.2、N06–N08｜隔离 TCP 中转第 4 轮在 2077.9 秒收到 ICE disconnected，紧接着 closed。138 次网关续验响应、6 次 TURN REFRESH、4 次 438，最后一分钟采样视频 337520700 B、RSS 114 MiB。音频读取 EOF 时已回传 36257280 B。双方都在暂时断连事件立即关闭，未给底层恢复的机会。尚无法认定触发 ICE 失联的外部原因，与上一轮 3900.3 秒完成及早期 2802.3 秒中断分别记录。

2026-12-15｜P5｜[协助中的锁屏和临时静音](../subproject/virtual-desktop-streamer/docs/task/2026-12-15_授权会话锁屏和静音恢复.md)｜三端能力和状态已接入，插件、两页 Chromium、共享原生端通过替身验证。真实 Windows 锁屏、登录及设备切换待验。

2026-12-15 11:53｜P1.1、P2、P6｜[真机到隔离网关](../subproject/virtual-desktop-client/docs/task/2026-12-15_ADB真机双向信令聚合联验.md)｜无效指纹拒绝、正反向信令和四路加发现均通过。直接与反向完成耗时 6940 / 5630 ms。待真实原协议宿主与手机界面。

2026-12-15｜N06、N07、P3.2｜双 NAT 中 `npm run test:udp:original-recover` 仅隔断媒体 10500 ms，保留目录和信令。两端均从 connected 到 disconnected 再回到 connected，13802 ms 内恢复，沿用原端口，四路各双向 32769 B 及半关闭通过。`npm run test:udp:original-lost` 持续隔断，16642 ms 后最终失败，四路本机端口拒绝新连接。两次均使用同一版 ICE 判断，未更改授权和信令时限。

2026-12-15 11:59｜P3.2、P6｜[ADB 真机中转](../subproject/virtual-desktop-relay/docs/task/2026-12-15_ADB真机双向信令聚合联验.md)｜反向直达、手动 TURN/UDP、切回直达通过。隔离入口丢弃 12 + 25 个 UDP 包后自动 TURN/TCP 27780 ms 完成。未替代原厂音画和异网验收。

2026-12-15 12:06｜P7 Relay｜[命令与结果](../subproject/virtual-desktop-relay/docs/task/2026-12-15_VirtualDesktop连续回归与性能复核.md)｜16 组命令通过，撤权回收 9 / 16 / 14395 ms。持续传输结果单列。

2026-12-15 12:10｜P1.1、P4、P6｜[聚合设置页](../subproject/virtual-desktop-client/docs/task/2026-12-15_真机反向聚合设置页与口令清除.md)和[组合输入](../subproject/virtual-desktop-client/docs/task/2026-12-15_真机中文组合输入与释放.md)｜空地址、开关、错误与清除口令通过。实际输入控件复现并修复三项异常，6 次预期提交及按键释放均通过。

2026-12-15 12:16｜P7｜[客户端](../subproject/virtual-desktop-client/docs/task/2026-12-15_VirtualDesktop连续回归与性能复核.md) 18 组、[Streamer](../subproject/virtual-desktop-streamer/docs/task/2026-12-15_VirtualDesktop连续回归与性能复核.md) 4 组回归通过。期间 master 到 `79c664d80`，与前一基线比较未涉及本计划路径。

2026-12-15 12:33｜P5、P6｜[回调与图层](../subproject/virtual-desktop-client/docs/task/2026-12-15_Android解码提交与渲染回调核对.md)、[手写批注](../subproject/virtual-desktop-client/docs/task/2026-12-15_授权临时批注与输入隔离.md)和[浮动入口](../subproject/virtual-desktop-client/docs/task/2026-12-15_ADB真机浮动入口与引导.md)｜手机与 Chromium 双向互传，五秒到期修复后连续两次偏差 10 ms，失焦及旋转还原通过。手机每轮提交 228 帧，224 次渲染回报均无时间，最近 2 秒图层 49 / 50 帧。等待有有效时间的解码器后严格复核。

2026-12-15 12:41｜P2.1｜[限时配对](../subproject/virtual-desktop-relay/docs/task/2026-12-15_设备配对限时授权与到期释放.md)｜目录双栈、换证、到期重授和拒绝重连通过。到期时启用监听与只启用签名续验的五通道回收偏差分别 3 / 2 ms。未开启监听时手动降级需等下一次挑战。

2026-12-15 12:51｜P5、N08、N12｜[弱网恢复](../subproject/virtual-desktop-client/docs/task/2026-12-15_按量网络提示与网页弱网恢复.md)｜隔离丢包 5.2% 后回到 0，目标码率 1.50 → 1.125 → 1.50 Mbps，恢复耗时 50019 ms。真实按量切换及可调编码器待验。

2026-12-15 12:55｜P4、P6｜[真机映射](../subproject/virtual-desktop-client/docs/task/2026-12-15_ADB真机映射鼠标视角与功能夹.md)｜实际控件回环收到完整 33 条事件，未使用物理外设或原厂宿主。

2026-12-15 12:57｜P3.2｜[暂失及恢复](../subproject/virtual-desktop-relay/docs/task/2026-12-15_原协议聚合暂时断连与恢复.md)｜受控断流 10.5 秒后复用原端口，长期断流释放。修正后第 5 轮 TCP 中转 3900.4 秒、260 次续验、四路内容与半关闭通过。早期取消来源未知，真实异网待验。

2026-12-15 13:02｜P1–P3、P6｜[独立包六次聚合重建](../subproject/virtual-desktop-relay/docs/task/2026-12-15_ADB真机双向信令聚合联验.md)｜直接和反向、直达切中转再切回、仅 TCP 通过，手机回原桌面。限时授权到期在隔离网关另测。

2026-12-15 13:16｜P5–P7｜[WPF 接收统计](../subproject/virtual-desktop-client/docs/task/2026-12-15_WPF媒体接收统计与丢包恢复.md)与[回归](../subproject/virtual-desktop-client/docs/task/2026-12-15_VirtualDesktop连续回归与性能复核.md)｜隔离 5.47% 后恢复，双栈验证通过。会话工具与浏览器时间戳首轮失败后分别复测通过，真实桌面待验。

2026-12-15 13:36｜P4–P7｜[原生映射取消与保存](../subproject/virtual-desktop-client/docs/task/2026-12-15_原生映射编辑取消与方案库回读.md)、[插件多点](../subproject/virtual-desktop-streamer/docs/task/2026-12-15_插件平板多点与输入归还.md)｜ADB 真机方案库、平板手势回环、共享原生端和 Chromium 插件联验通过，宿主 761 项通过，Windows 系统手势和实窗待验。P4 继续复查自由摇杆命中。

2026-12-15 13:47｜P3.2、P4、P7｜[Relay 20 组回归](../subproject/virtual-desktop-relay/docs/task/2026-12-15_VirtualDesktop连续回归与性能复核.md)、[中转长测](../subproject/virtual-desktop-relay/docs/task/2026-12-15_原协议聚合暂时断连与恢复.md)、[自由摇杆](../subproject/virtual-desktop-client/docs/task/2026-12-15_自由摇杆命中与方向切换.md)｜修订后 UDP 3900.5 秒、第六轮 TCP 3900.4 秒，分别续验 260 次。10.5 秒隔断原连接于 14.845 秒内恢复，永久隔断 16.237 秒后释放。客户端 23 组、真机 41 条键鼠及 8 帧触点复验通过。

2026-12-15 13:54｜P1.2、P6、N10、S12｜[原协议音频回环](../subproject/virtual-desktop-client/docs/task/2026-12-15_原协议音频回调与本机播放验证.md)｜同机明文和加密各 268800 B 全部到达、写入并有播放头进度，明确排除了“在该设备上无法用正式回调播放任何合成样本”。不推断 Windows 真实声源或当时的收包数。

2026-12-15 14:06｜P3、P4–P7｜[第三轮 UDP](../subproject/virtual-desktop-relay/docs/task/2026-12-15_原协议聚合暂时断连与恢复.md) 3900.4 秒，续验 260 次。[真机内网 STUN](../subproject/virtual-desktop-relay/docs/task/2026-12-15_VirtualDesktop连续回归与性能复核.md) 和[旋转、输入与双向文件](../subproject/virtual-desktop-client/docs/task/2026-12-15_ADB真机映射旋转与文件联验.md)通过。网页 I02–I04、D01、D05、S02–S03、S06 逐项结果已写入[明细表](virtual-desktop-uuyc.md)。

2026-12-15 14:16｜P5–P6｜[ADB 设备卡片和快捷列表](../subproject/virtual-desktop-client/docs/task/2026-12-15_ADB真机设备卡片与快捷操作.md)｜D01、D05、S02–S03、S06 的 Android 本地交互复验通过。P4 继续核对删除活动方案后剩余按键的启用状态。

2026-12-15 14:47–14:48｜P1.2、P6、N10、S12 Android｜[只收音画两轮直连](../subproject/virtual-desktop-client/docs/task/2026-12-15_ADB真机与原协议宿主直连.md)｜独立版新计数，1280×800 H.264。首次提交上界 3110 / 2094 ms，图层独立记录 66 / 63 帧。两轮有效 PCM 接收、实写及播放头均 0。未发输入，已返回桌面。真实声音、同步和独立输入观测未通过。本次两轮授权已用完。

2026-12-15 15:15｜P4、P6｜[方案弹窗和文档往返](../subproject/virtual-desktop-client/docs/task/2026-12-15_ADB真机方案弹窗和文档往返.md)｜I02–I04 Android 真机通过。使用本包临时文档回执，未读取系统最近文件。WPF 实际操作和远端输入效果另验。

2026-12-15 15:21｜P1.2、P6｜[音频通道与播放器](../subproject/virtual-desktop-client/docs/task/2026-12-15_原协议音频通道与播放器分段计数.md)｜Android 9 能按本次连接观察音频 TCP 字节和原始回调。之前 14:47 两轮通道原始字节未知，不能补推。播放器回环通过，物理出声和音画同步仍待验。

2026-12-15 15:24–15:25｜P1.2、P6｜[两次提前断开](../subproject/virtual-desktop-client/docs/task/2026-12-15_原协议音频通道与播放器分段计数.md)｜四路已连接，第一次检查时视频已断。没有首帧，两次音频计数未知。未发送输入或录音，测试均已停止，保留最初四次直连成功的历史记录。

2026-12-15 16:22–16:31｜P4–P7｜用户要求 Android 验收仅用 ADB 真机。SM-N9500 独立版四轮[应用内剪贴板](../subproject/virtual-desktop-client/docs/task/2026-12-15_Android图片剪贴板回送与换端隔离.md)无换端回送。[双向文件](../subproject/virtual-desktop-client/docs/task/2026-12-15_Android文件选择隔离与多任务回读.md)各 1139501 B 及中断重传复验。应用内数据源未触及个人内容，F01 系统选档与 F07 跨应用权限待验。

2026-12-15 16:48｜P4–P7｜[ADB 真机按键映射](../subproject/virtual-desktop-client/docs/task/2026-12-15_ADB真机组合键与宏计时.md)两轮各 73 条键鼠及 8 帧触点，原协议合成音频明文与 AES 均已写入并核对播放头，均为有线输出。未开启麦克风，未新增 Windows 连接。客户端 11 组命令含一次独立浏览器启动失败后缩短临时路径通过，16:52 串行复核 11/11 通过，16:58 补充 10/10 通过。Relay 20 组，宿主最近 4 组通过。各项目的外部验收与版本性能对照保留。

2026-12-15 16:58｜P7｜[工作区摘要与回归记录](../subproject/virtual-desktop-client/docs/task/2026-12-15_VirtualDesktop连续回归与性能复核.md)含三端文件摘要及当前外部限制。ADB 真机已退出到原桌面、内屏自然熄灭，原应用和原有九条转发不变，独立版保留。后续按本页“下一轮所需条件”继续，两个目标均未完成。
