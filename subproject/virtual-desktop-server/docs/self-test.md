# Linux 仅转发宿主 · 验收矩阵

[设计](design/linux-server-forward.md) · [协议伪代码](spec/linux-server-forward.md) · [实施任务](task/2026-12-26_Linux宿主一期端口转发.md)

## 运行自测

以仓库根目录为当前目录，使用 Linux、.NET 10 SDK、Node、OpenSSL 及仓库内已安装依赖的 `virtual-desktop-relay`。普通自测在 0700 临时目录生成测试账户、证书、授权密钥与新的目录数据，结束时回收。只访问本机测试服务。

```sh
cd subproject/virtual-desktop-server
npm run restore -- --locked-mode
npm test
npm run test:isolated
npm run test:ipv6
npm run test:isolated -- --relay
npm run test:limits
npm run test:turn-tcp
npm run test:turn-fallback
npm run test:load
npm run test:isolated -- --ipv6 --load
```

- `npm test` 包括回环 LAN 和独立 Node Relay。`npm test -- --lan` 和 `npm test -- --relay` 可单独运行。Relay 测试走真实入网、配对、双凭证和 watch。停用的账号以及暂停、重启的 Node 进程都由此次测试创建。
- 隔离测试需要允许非特权用户使用网络命名空间，安装 `unshare`、`ip` 和 dummy 网卡支持。脚本建立独立网络，只有回环与测试私网卡，清除显示会话环境变量。TCP 中转测试还需 coturn 的 `turnserver`，可用 `AASC_TURNSERVER` 指定可执行文件。两种中转测试均使用临时密钥。
- `test:limits` 先在接收窗口较小的目标上验证慢流隔离，随后做并发和空闲检查。最后多等 72 秒，检查未收到 CLOSE 的 UDP 流能自动回收。`test:load` 与隔离 IPv6 长测各跑 30 分钟。测试同一目录内运行时不要替换正在加载的程序集。隔离脚本可用 `VD_TEST_CONFIGURATION=Debug` 另行构建，用 `VD_TEST_SKIP_BUILD=1` 复用同配置下刚生成的文件。
- 若只检查发布物，解开本地 `tar.gz`，运行 `npm test -- --binary /绝对路径/vd-server`。测试会创建独立配置、通过 CLI 交换指纹、验证传输、在活动连接上发送 SIGTERM、检查退出和运行锁。只有仿真环境可另传 `--warmup` 记录预热，最终连接仍单次执行，服务的握手和 ICE 超时均未修改。

## 2026-12-26 实测

Linux x64、.NET SDK 10.0.111、Node.js v26.8.1。下表列出实际运行到的检查，后文验收矩阵保留完整目标。

| 范围 | 已验证结果 |
|---|---|
| 构建与配置 | 锁文件还原和 Release 构建通过。检查 0700/0600、运行期间放宽权限、父目录与文件符号链接、硬链接、FIFO、目录冒充普通文件、互斥锁、重复和未知配置项、错误端口组合、未绑定目录身份、保护目标及策略交集 |
| L1–L3、P1 | 无出口的 `192.168.98.2` 与 `fd12:3456:789a::a` 实际建链。静态首帧、空信任、已列入名单的过期控制端证书、错误网关指纹、桌面请求拒绝、跨会话上限、RTT、删除信任断流、初始 SDP 两层 ICE 与增量 ICE 校验通过 |
| R1–R2 | `/vd-relay` 前缀。控制端实际绑定，宿主一次性码、账号 2FA、扫码申请与控制端程序审批通过。检查缺公钥、重复用码、宿主与网关身份分离、设备元数据。双凭证核对主体、受众、挑战、类型、过期与缺权限拒绝 |
| L3、R4 入口隔离 | 在隔离私网中，私网和回环不同地址使用同一端口。同一证书仅有 LAN 转发权限时公网拒绝。Relay 完全关闭期间静态 LAN 继续传输且可新建连接。两台宿主在重启后重新上报。已签发、未回复认证时撤权，WSS 直接关闭 |
| R3 | 真实数据路径分别核对 `udp-direct`、`turn-udp`、`turn-tcp`。Node 内置 UDP 和隔离 coturn 的 TCP 均可转发。强制使用中转后让 UDP 端口静默，目录声明允许回退，客户端重新配对并转至 TCP |
| R4 | 一次 Release 抽样中动态 LAN 和反向路由共存超过 32 秒。提交移除 `port.forward` 后，178 ms 收到管理响应，203 ms 目标与客户端均断开。watch 停发后 11,910 ms 断开。设置约 4 秒配对有效期后 3,844 ms 断开，外部停用临时账号后 811 ms 断开。计时均从测试侧提交开始，受调度和目录刷新影响 |
| R4 静默断网 | 隔离私网内暂停 Node 进程，11,217 ms 时 watch 撤销活动会话。反向控制连接空闲 20 秒后发 PING，再等 10 秒未收到 PONG 则重连。运行快照在 31,162 ms 时显示离线。恢复 Node 后宿主重新上报网关并显示在线 |
| P2–P4、Q1–Q2 | 真实控制端本地监听。4 路 TCP 各 64 KiB，目标等待 FIN 后原样回写。UDP 逐包核对 0、1、64、1024、4096、16000 字节。超长 TCP DATA 仅重置该流，邻流的 16379 字节仍到达。另测不读数据的 TCP 目标，一次抽样中控制端发出 256 个合法数据帧后观察到该流复位。同会话已打开的邻流仍双向收发并正常半关闭。帧数包含系统缓冲和在途数据，随环境变化。65 个 TCP 请求仅 64 个获准，129 个 UDP 目标流仅 128 个可用。超长 UDP、切换目标、错误回包来源均被丢弃。显式关闭与 72 秒空闲后可以新建流 |
| 客户端与旧组件 | WPF win-x64 Release、Android Debug 构建和已签名 APK 的 v3 签名验证通过。旧版 Client.Core 的目标框架和 Android 已弃用 API 仍有警告。客户端 `npm test`（`DOTNET_ROLL_FORWARD=Major`）、Node Relay 32/32、原五通道工作组件、BrowserMedia 构建及 Phase 4B 互操作回归通过 |
| D2 | 两个自包含包均核对启动器与 CoreCLR 的 ELF 架构、17 项依赖版本及哈希、许可目录、使用说明、systemd 模板和独立 SHA-256。x64 原生与 ARM64 预热后仿真均通过真实 CLI 配对、转发、活动连接 SIGTERM 和释放运行锁。`systemd-analyze --user verify` 通过 |

### 控制端界面的验证边界

使用隔离网络、临时用户目录和 Wine 11.17 加载实际 WPF Release 窗口类。直接渲染在字体布局中止。关闭显示后用控件事件验证了进入 LAN 页面、拒绝公网地址、提示未绑定目录、添加 TCP 和 UDP 规则及取消连接。生成新证书时 Wine 返回 `0x80090027`。使用已有临时客户端证书能够读取指纹，重新连接仍在 mTLS 阶段失败，未完成 WPF 端数据传输。

对照测试沿用同一宿主进程、同一客户端证书和同一静态名单项，独立 TLS 客户端核验网关 SAN 和指纹，分别以 TLS 1.2 及 1.3 完成双向认证与 `GET /original`，均收到 `gateway.ready`。未因仿真结果调整生产认证条件。Linux 共享客户端通过了实际数据测试。现场验证仍需 Windows 和 Android 设备。

### 旧组件复测

原有互操作用例复测中，首次以测试管理员连接本机 `/devices` 时发生一次 TLS 提前断开，发生在创建插件之前。使用同一构建和原有超时值，`dotnet run --no-build` 单独执行 `--port-forward-test` 后全程通过。另跑五通道工作组件验收通过。

### 发布包复验

- `linux-x64` 与 `linux-arm64` 使用同一套 `--binary` 验收。x64 原生直接运行。ARM64 使用相同压缩包中的程序、ARM64 用户态库和独立测试目录，未改动发布物或放宽服务端及客户端握手时限。
- QEMU 7.2 在首次 TLS 及 System.Text.Json 生成反射元数据时失败。更换 QEMU 10.0.13 后，以 `--warmup` 单独执行预热。前六次分别在网关、信令应答、ICE 或 Discovery 阶段超时或断连，最终交付包第七次在 12,736 ms 建立连接。之后的单次正式连接完成四路 TCP 及六组 UDP 往返，SIGTERM 收尾和状态复核通过。微软的 [.NET 10 支持说明](https://github.com/dotnet/core/blob/main/release-notes/10.0/supported-os.json)将 QEMU 列为不受支持的运行环境。ARM64 实机冷启动仍需验证。
- 本轮包的 SHA-256 以发布目录随附的 `.sha256` 文件为准，重新打包后使用新清单。交付前再次校验复制出的两个压缩包。

### Q3 长测数据

在每轮只允许一个会话的宿主上重复添加和删除信任，每次使用同一对端的实际 TCP 与 UDP Echo，并在目标端观察 TCP EOF 或复位以及客户端断开通知。每组请求携带 TCP 16,379 字节和 UDP 1,024 字节，两者均原样回传。每组之间限速 250 ms。RSS 和文件描述符在每轮收尾后采样，统计包含宿主、控制端和 Echo 的测试进程。平均速率只描述此次限速负载。

| 入口 | 时间与轮次 | 往返组数 | 建链 p50 / p95 | 删除信任到回收 p50 / p95 | 双向总量与平均速率 | 采样 RSS 峰值 | FD 范围 |
|---|---|---|---|---|---|---|---|
| 回环 | 1800.9 s，100 轮 | 3,135 | 592 / 2,263 ms | 616 / 1,044 ms | 104.06 MiB，59.2 KiB/s | 162 MiB | 128–134 |
| 无默认路由的 IPv6 私网 | 1801.4 s，100 轮 | 3,604 | 390 / 1,993 ms | 546 / 964 ms | 119.63 MiB，68.0 KiB/s | 180 MiB | 128–134 |

回环长测使用当时冻结的 Release 程序集，之后的超长 TCP DATA 处理和动态授权改动分别另测。IPv6 长测涵盖更新后的转发代码，后续新增的公网反向控制心跳单独做了静默断网测试。两次长测均在每轮关闭时抽样，未直接采集内部队列占用峰值。两种 UI 的实机交互、物理 ARM64、生产 Relay 的网络策略、跨设备 NAT 和长期 systemd 托管没有由本机测试确认。

## 改造前的兼容性基线

2026-12-26 在 Linux 本机对仓库 `7c950f962` 执行，使用 Node.js v26.8.1、.NET SDK 10.0.111、本机临时证书和隔离 Relay。未接触生产目录或真实设备。这些结果仅覆盖既有组件。

| 运行项 | 结果 |
|---|---|
| `npm --prefix subproject/virtual-desktop-relay run test` | 26/26 通过，覆盖目录权限、入网、反向路由、watch、STUN、TURN 及反代前缀 |
| `npm --prefix subproject/virtual-desktop-streamer run build:browser-media -- --no-restore` | Release 构建通过，0 警告、0 错误 |
| [OriginalPluginInterop](../../virtual-desktop-relay/tests/OriginalPluginInterop/Phase4BPortForwardInterop.cs) 的 `--port-forward-test` | 退出码 0。真实 Node Relay、RemoteGamepadPlugin、BrowserMedia 和共享控制端完成拒绝无权限连接、仅转发会话、4 路 TCP 各 64 KiB 及 5 组 UDP 往返。构建原插件时有 3 条 Windows COM 平台警告 |

复现第三项时先完成上表构建。在仓库根目录执行以下命令。当前 Relay 的 npm scripts 没有单独调用 `--port-forward-test` 的入口。

```sh
cd subproject/virtual-desktop-relay
dotnet run --no-restore --project tests/OriginalPluginInterop/OriginalPluginInterop.csproj -- \
  --port-forward-test "$PWD/../virtual-desktop-streamer/tools/BrowserMedia/bin/Release/net10.0/BrowserMedia"
```

该基线用测试管理员预登记设备。Linux 版另测真实 `/enroll`、活动转发期间撤权与两个入口。旧测试里的桌面、剪贴板场景只用于检查共享改造的兼容性。

## 完整验收目标

下表描述完整目标，实际覆盖以上方实测为准。自动化使用隔离的 Node Relay、临时证书、回环及隔离私网 Echo 服务。公网和元数据拒绝测试仅使用纯策略断言，不访问真实元数据服务或外部目标。

| 编号 | 场景 | 可观察的通过条件 |
|---|---|---|
| L1 | 无网络出口、无 DISPLAY、没有 Relay 配置，初始化并直连 | 正确双向指纹成功，错误指纹、空名单、过期证书失败。DNS、外部 STUN、TURN、目录请求数均为零。仅静态模式首帧直接 ready |
| L2 | LAN 可选动态授权 | 直连网关，Relay 只参与双凭证和 watch。Relay 断开时不转静态。拒绝嵌入 SDP 或增量 ICE 中的外部候选 |
| L3 | 双入口、同端口不同地址、重复配置、删除信任 | 两个入口可共存，冲突配置明确失败。只在公网专用回环入口出示静态指纹不能转发。移除指纹仅回收对应静态会话 |
| R1 | 带前缀的扫码、绑定码和账号 2FA 三种登记，重启与断线 | hostId、SAN、端口、网关指纹一致。角色错误、公钥缺失、绑定码过期或二次使用均失败，原配置可恢复。重连重新上报 meta |
| R2 | 控制及插件凭证分别缺失、错身份、错受众、错挑战、过期、缺权限 | 无可用 Peer、TURN 或目标连接。控制凭证有效而缺 `port.forward` 时，旧客户端可识别权限不足 |
| R3 | 直连、授权 UDP 中转、可用时 TCP 中转 | 分别断言最终 ICE 候选对和真实 Echo。关闭回退时不领票。每次新路由控制端先领，宿主后领，禁止认证失败触发中转 |
| R4 | 建链中及长连接期间移除 `port.forward`、配对到期、禁用账号、断开或静默丢弃 watch | 保持有效授权超过 30 秒时会话仍可用。撤权后不能新增流，现存流全部关闭。watch 无消息最长等待 12 秒。分别记录变更、检测、回收的时刻 |
| P1 | 仅转发、错误 offer、错误 id、重复 Bootstrap、非二进制数据 | 合法会话收到 Discovery 就绪和 RTT 响应，两个转发通道打开。无音视频、Plugin 或原厂端口访问。桌面 offer 立即收到同 id 的 `forward_only_host` |
| P2 | TCP 正常、半关闭、连接失败、慢目标和背压 | 4 路各 64 KiB 逐字节一致。单帧 16379 字节成功，超限失败。FIN 后能收完回包。单流超时或 RST 不破坏其他流 |
| P3 | UDP 双向、回包源、乱序、显式关闭及空闲 | 含 16000 字节报文，超限丢弃。错误回包源或同流切换目标无效。丢失 CLOSE 时在 60 秒空闲后的下一次 10 秒扫描回收 |
| P4 | 目标边界与本机策略 | 覆盖回环、私网、ULA、链路本地接口、IPv4 映射、元数据、域名、广播、组播、自身监听端点及 CIDR/端口交集。拒绝项未发生实际拨号 |
| Q1 | 并发与反向重连 | 默认 2 会话，配置最多 4，单宿主最多 1 条公网路由。并发请求 65 条 TCP 和 129 条 UDP 时，含待建连的峰值不超过 64 和 128 |
| Q2 | 撤权时仍在连接目标、静默掉线、主动停止和 SIGTERM | 取消后无迟到连接，socket、后台任务和名额均释放。无流量的健康会话持续存活。重复清理不会抛错或影响其他会话 |
| Q3 | 运行 30 分钟混合负载并反复建连 100 次 | 记录建链和撤权回收 p50/p95、吞吐、RSS、文件描述符与队列峰值。每轮结束后流表归零，资源无持续增长 |
| D1 | 文件与日志 | 校验 0700/0600、父目录链接、非普通文件、错误属主、损坏配置与重入初始化。命令行及日志中无测试秘密、SDP 或业务载荷 |
| D2 | 客户端和部署实机 | 分别从 WPF 和 Android 的“公网”卡片与“转发”页建立隧道。切页保持转发，主动断开后检查来源页和本地监听释放。linux-x64、linux-arm64 无头运行、systemd 启停和重连各记录结果。实机未测项不能标为通过 |
