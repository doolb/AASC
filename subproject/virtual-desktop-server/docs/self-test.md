# 独立桌面与仅转发宿主 · 验收矩阵

<a id="platform-reuse-20261228"></a>
## 2026-12-28 · 统一宿主复用平台

在 arch0 运行 `npm run build`、`npm test`，然后运行 `VD_TEST_SKIP_BUILD=1 npm run test:desktop -- --audio`。旧客户端协议回归迁入 ServerTests 后，隔离 X11 的桌面组中有 20 条 D 系列通过记录和两次 P2/P3 转发检查。

- D2 真实 fMP4 解码首帧 293 ms，独立音频开启。D18 同一会话切换实时视频首帧 389 ms，覆盖实际解码、键鼠、音频、停止重播与丢包恢复。
- D3、D4、D14 保留图文剪贴板与双向文件校验。D5 覆盖 XTEST 实际输入和断线恢复。D11、D16 使用 XRandR 验证双屏、副屏创建、选屏和回收。
- D23 核验直达与中转切换。D8 在隔离网络里验证 TURN/UDP 画面、键盘与转发，撤权后 13 ms 释放按键。D9、D15 的平板和马达使用模拟设备。
- [原协议实测](../../virtual-desktop-streamer-rebuild/docs/self-test.md) 使用相同的采集和注入实现，按宿主独立记录。测试夹具仅在本工程编译。

最终复测增加 `npm run test:media`、`npm run test:panel`、`npm run test:mobile`，随后再次执行 `test:desktop -- --audio`。所有命令退出码均为 0。管理页 D21 一次性访问与会话交接、移动接收 D17 隔离 Chromium 与 Android 共享发送库、D20 编码器回退均通过。第二组测得 D2 和 D18 首帧为 287 和 373 ms，D8 撤权至释放为 20 ms。

## 2026-12-27 · 独立桌面

[双平台设计](design/standalone-desktop.md) · [协议伪代码](spec/standalone-desktop.md) · [任务](task/2026-12-27_双平台独立桌面宿主.md) · [配置示例](usage/standalone-desktop.md)

在 `subproject/virtual-desktop-server` 执行以下命令。Linux 自测需要 .NET 10、Node、OpenSSL、已安装仓库依赖的 Relay、FFmpeg、Xvnc、xauth、xclock、xdpyinfo、xrandr、xsetroot、xclip 和 XCB 依赖。脚本新建仅本机可用的 X11 测试显示器，使用独立授权文件和临时目录。只允许在这个显示器上执行桌面采集、键鼠及剪贴板用例。

```sh
npm run build
npm run test:desktop -- --audio --typing
npm run test:desktop:relay
npm run test:desktop:turn-fallback
npm run test:media
npm run test:panel
npm run test:mobile
npm run publish:linux
npm run publish:windows
```

- `--audio` 为本次测试单独启动 PipeWire、pipewire-pulse、WirePlumber policy 和空输出。需要 dbus-run-session、pactl、pacat、parec 和 Python。音源是固定幅度的测试脉冲。`--typing` 使用 Python gi 和 GTK3 文本框。没有这些可选依赖时运行 `npm run test:desktop`，跳过相应的音频或实际文字输入检查。
- `test:desktop:relay` 单独复跑本机 Node 目录、撤权、直达与中转路径，无需公网账号。`test:mobile`、`test:panel` 依赖仓库的 puppeteer-core 和 Chromium，可用 `VD_CHROMIUM` 指定浏览器路径。浏览器使用临时用户目录。
- Windows x64 用 `npm run test:windows`，只需文件用例时用 `npm run test:windows:files`。测试只接受回环地址。自包含的 `ServerTests.exe --windows` 也可以单独运行。Windows 测试不采集屏幕、不访问系统剪贴板、不播放声音、不执行系统输入或电源操作。

| 编号 | 实际检查与验证方式 |
| --- | --- |
| D1、D6 | 独立的转发与桌面证书名单、只读和设置权限、删除信任后断流与按键释放 |
| D2、D18 | 共享客户端解析、FFmpeg 解码 fMP4，JPEG、遥测和权威设置回读。同一连接切至 H.264 SRTP，核对首帧、音频、重播、丢包后等待关键帧和时间戳回绕 |
| D3、D4、D14 | X11 文本、PNG、文件剪贴板及收发箱双向内容核对，拒绝链接、私有文件、失效令牌与错误摘要。Windows 文件清单使用内存编码样例 |
| D5、D24 | XTest 真实按键和鼠标、两会话输入互斥、失焦释放。GTK3 实际核对中英文、空格、标点与扩展平面字符 |
| D7、D8、D23、D26 | 测试目录反向配对、权限交集，同设备直达、TURN/UDP、切回直达和再中转。D26 另用隔离网络、静默 UDP 端点和 coturn，检查每轮先尝试 UDP 再实际选中 TURN/TCP。两条中转路径均查实时画面、键盘及 TCP/UDP 并撤销授权 |
| D9、D15 | 模拟平板全帧、停止、重播拒绝、双端坐标，Linux 虚拟手柄反馈、增益和过期。此项未创建真实输入设备 |
| D10、D11、D16 | 双控制端标注及擦除，XRandR 切屏与热拔。独立 Xvnc 中临时输出创建、独占、改尺寸、裁切、点击、主动与异常断开后的还原 |
| D12、D13 | 快捷项脱敏、排序、重复与越权拒绝，真实本机审批命令和主动结束。应用启动、唤醒、锁屏、静音和睡眠使用模拟平台 |
| D17、D21 | Chromium 对接 Android 发送库，校验合成图片、声音、邀请过期与重放。管理页核对来源、一次性认证、拒绝、交接、定向断开及停止接待 |
| D19、D20、D22 | 内存样例转换 16/24/32 位和浮点、单声道到 5.1、44.1–192 kHz，模拟硬件编码首帧前后故障。实际子进程双向大块管道、限额和取消 |
| D25 | 当前用户依赖检查、配置预算、缺项提示与无头跳过。模拟工具冷启动、重试次数及主动取消。只有 FFmpeg 列表查询超时才共用一次额外重试。硬件编码器列出仅代表已编译，仍需检查实际输出 |
| D27 | 在 `test:media` 中核对负原点、屏幕边界和 35,480 个像素的绝对坐标换算。发布检查 Windows 普通用户和逐屏 DPI 清单，混合缩放实机输入另验 |
| D28 | 从实际 Linux 包启动。分别建立桌面、转发信任和两个同时存活的会话。启用实时轨且按住测试鼠标时发送 SIGTERM，检查两端断开、按键释放、退出码与运行锁 |
| W1、W2、W3 | Windows 用户目录、ACL、独占锁、原子更新、保留名称与文件快照，DROPFILES 内存布局、负原点映射与 GDI 参数。完整用例另验 mTLS、转发回环、只读桌面与撤权 |

### Linux x64 和 Windows x64 成品

从已核对 SHA-256 的 Linux x64 压缩包解出完整目录。在宿主子项目目录执行下面两条命令，传入解包后的可执行文件绝对路径。第二条命令自动准备临时 Xvnc，拒绝复用真实桌面。验证包使用普通用户的外部 FFmpeg。D28 关闭声音，独立音频另由 D2、D18 检查。

```sh
npm test -- --binary /path/to/vd-server
npm run test:desktop -- --binary /path/to/vd-server
```

Linux x64 直接运行上述两项均通过。覆盖 4 路各 64 KiB TCP 半关闭、0–16000 字节 UDP、480×360 fMP4 关键帧、实时 H.264 接收解码及重新开流。此次实时首帧 474 ms。两条活动连接在 SIGTERM 后均终止，XTest 按住的鼠标释放，宿主正常退出且状态恢复为停止。

| 校验项 | Linux x64 | Windows x64 |
| --- | --- | --- |
| 文件名 | `vd-server-linux-x64.tar.gz` | `vd-server-win-x64.zip` |
| 字节数 | 45,331,058 | 45,627,853 |
| SHA-256 | `2a397ad0653baa6ec9e7ce9cd3a7fee33579e4df5cc14d8039618e74b05eee34` | `8e569532fb333de640129cb74f442fcaf55f74897946dc1411d2cc4b901726c1` |

两包分别核对 281 和 278 个文件，检查架构、许可、配置与凭据排除规则、使用说明。Linux 两份用户服务模板通过 `systemd-analyze --user verify`。Windows 检查应用清单，另在隔离 Wine 中核对重定向帮助、中文错误与非零退出码。Windows 真实系统回环使用的是独立自测包。根据用户要求停止 Linux ARM64 验证。

### 隔离环境结果

2026-12-27 在 Linux x64 使用临时证书、无外网出口的测试网络、本机 Node Relay 和 coturn。桌面矩阵 D1–D27 分组通过。独立音频使用私有 PipeWire 输出，中文输入使用 GTK3 文本框。一次完整运行中 fMP4 和 H.264 实时轨分别在 514 ms、1279 ms 得到首帧。这是测试进程收到编码帧的用时，不含控制端显示。繁忙时曾触发一次 12 秒媒体启动超时。未放宽开流或网关鉴权时限，随后重复测试通过。

同一次回归记录到静态删除信任、TURN/UDP 撤权、UDP 静默后 TURN/TCP 撤权分别为 539 ms、16 ms、19 ms。均检查活动会话和按键释放。单次本机样本不能外推为公网时延。仅转发的完整回归覆盖目录和离线直连、IPv6、UDP 与 TCP 中转、超限流量和 UDP 空闲回收。目标停止读取时，测试端累计发送 260 帧后观察到流复位，相邻连接仍能双向传输。

### 重复建连与撤权

在 Linux x64 使用 `npm run test:load`，每轮只建立一个轻量转发会话，双向回送 TCP 与 UDP，删除信任，等目标和控制端观察到连接关闭后再进入下一轮。样本使用同一进程里的测试客户端和宿主，固定发送间隔。进程 RSS、文件描述符和限速吞吐均不能当作单独服务的容量指标。

本轮使用独立的 Release 构建目录，1800.9 秒完成 100 轮、4,829 组双向往返。建连 p50 / p95 为 448 / 2131 ms，撤权至回收为 548 / 963 ms。限速双向合计 160.29 MiB，平均 91.1 KiB/s。逐轮采样 RSS 峰值为 174 MiB，文件描述符范围 128–134。最后一轮为 172 MiB、134 个描述符。

此前三次在繁忙构建机运行时分别遇到超时、TLS 握手中途关闭和网关连接超时，后两次发生在第 53、70 轮。补充阶段和耗时诊断、限制重复握手错误的日志频率。继续使用 10 秒鉴权期限，未把失败连接计为成功，尚需在可控资源负载下复现。该项不覆盖公网、桌面连续开流或内部队列峰值。

### Android 真机与隔离 X11

Note8 的独立应用经真实私网 IP 两次连接测试桌面并渲染 H.264。横竖屏、只读、侧栏与断开返回通过。该项为历史客户端结果，见提交 `789d2b3b` 的客户端自测文档。当前客户端可查阅[统一入口实测](../../virtual-desktop-client/docs/self-test.md#unified-20261228)。在繁忙的构建机上，首次 FFmpeg 探测未成功。独立 X11 采集的 5 帧测试分别耗时 9.57 和 1.36 秒，随后复查 `doctor` 未报告缺项。上述时间含程序加载和系统调度。

### Windows 回环实测

在获准的 Windows x64 测试机上，用仅当前用户有权访问的临时目录传入自包含测试程序，复核 SHA-256 后执行 `ServerTests.exe --windows`。首轮 W1、W2、D19、D20 通过，随后系统导入 PFX 时报告拒绝访问。用独立的一次性证书检查当前用户导入能力后，原测试包在新临时配置下连续两次完整通过，首次失败原因未确定。未修改系统凭据、权限策略或应用证书校验方式。

两次均完成 W1、W2、W3、D19、D20 及完整回环握手、过期和错误身份拒绝、转发、RTT 与撤权。4 条 TCP 流每条 64 KiB 并执行半关闭，UDP 覆盖 0 至 16000 字节。撤销转发信任后分别在 962 ms、252 ms 观察到断流。单独验证只读桌面握手、未授权输入拒绝、桌面撤权。测试目录已删除并复核，使用的是非交互回环环境，未验证 Windows 真实采集、声音、驱动与输入。

## 一期 · 仅端口转发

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

## 2026-12-28 远程唤醒

npm run build 通过，无警告和错误。共享反向代理通过 Relay 的隔离网络唤醒测试。relay-fixture.cjs 为强制 TURN 用例创建临时管理员，npm run test -- --relay 通过直达、中转、断线恢复和授权撤销检查。未对真实关机设备进行唤醒。
