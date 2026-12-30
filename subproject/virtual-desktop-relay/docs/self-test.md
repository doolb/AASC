# 自测记录

## 同账号入网权限与定向迁移

2026-12-30 在本项目执行 `npm test`，37 项通过。覆盖两个角色的注册顺序、不同账号、无主、撤权后重连、手动限制、过期和只读目录。v5、v6 快照检查候选与原件的差异、错误数量和重复输出拒绝、连续预检第二次为零。候选只修改匹配的 scopes 数组。

公网部署先在隔离目录核对运行中的服务版本和变更范围。隔离验证 35 项通过，与线上代码相配的测试集 29 项通过。现场 TURN 测试夹具与部署版本有差异，在原版本复现后使用仓库匹配的测试夹具，保留运行中的 TURN 实现。线上健康检查恢复耗时约 1.18 秒。迁移匹配 4 条，包含目标 Windows 宿主的 2 条，复核 4 条均有 17 项，二次预检 0 条。Windows 隔离办公会话通过 apps 权限和实际任务栏切换验收。不将隔离身份等同于用户的在线会话。

## 直达重试与中转

在 Relay 子项目运行。脚本只改新建命名空间里的路由，使用测试身份和真实 Node 目录。两侧各有独立 NAT，允许目录和 STUN 通过。每轮用两端的候选类别、反向配对次数、实际选中路径和丢包计数交叉核对。

| 命令 | 验收条件 |
|---|---|
| `npm run test:udp:original-retry` | 前五轮丢弃点对点 UDP，释放旧连接后恢复。六次配对、五次重试，第六轮 UDP 直达。核对发现、hello、四路 TCP 往返及半关闭。 |
| `npm run test:udp:original-retry -- --blocked` | 六轮均受限，报告（6/6），普通用户不显示中转建议，不得第七次拨号。 |
| `npm run test:udp:original-retry -- --cancel` | 首轮回收后取消，只有一次配对，未进入第二轮。 |
| `npm run test:udp:original-retry -- --host-failed` | 前五轮真实应答后由实验宿主报告失败。客户端记录五次 `host-failed`，不等本地超时，第六轮恢复直达。 |
| `npm run test:tcp:original-turn -- --host-failed` | 直达和 UDP 中转的真实应答后分别由实验宿主报告失败。客户端记录两次 `host-failed`，第三轮必须使用实际 TCP 中转。 |
| `npm run test:udp:original-gateway` | 反向连接启用重试时，网关错误指纹与名称分别只配对一次，均未进入 ICE 检查。 |
| `npm run test:udp:original-turn`、`npm run test:tcp:original-turn` | 两端授权后进入 TURN，完全限制 UDP 时仅在目录允许的情况下尝试 TCP。 |
| `npm run test:udp:original-recover`、`npm run test:udp:original-lost` | 连接成功后短时阻断只恢复原连接，长期阻断则回收端口，两种情况均不重拨或转中转。 |
| `npm run test:ipv6:original` | 双网卡环境排除无路由地址，使用可达的 IPv6 ULA 完成 ICE 和五通道传输。 |

2026-12-26，修改后的共享客户端通过三组双 NAT 实验。首轮共丢弃 28 个点对点 UDP 包，解除限制后第二轮直达，发现与四路 TCP 全部通过。持续受限时两轮 ICE 分别等待 7,005 和 7,001 ms。首轮后取消只配对一次。三个实验均未申请中转。ICE 等待时间从客户端接受应答时起算，登录、配对和通道握手另计。

当晚在双方允许中转的独立实验中，直达超时后自动选中 TURN/UDP，两侧中转端口分别记录 300 和 294 个包。禁止所有终端 UDP 后，先后耗尽直达和 UDP 中转的检查窗口，再选中 TURN/TCP，两侧分别记录 272 和 259 个包。两种中转均通过了发现、hello 和四路数据往返。构建机高负载时曾在等待应答阶段或实验总时限处失败。以上为保留原超时限制和断言、分组复跑的结果。

12 月 27 日用 `--host-failed` 补测。中转关闭时，第一轮收到应答后 340 ms 记录宿主失败，第二轮成功直达。允许中转且目录开放 TCP 时，直达和 UDP 中转分别在应答后 269 和 507 ms 记录宿主失败，第三轮走 TURN/TCP。两次实验均未触发本地超时，最终路径、五通道及双向路由计数均通过。这些时间是实验中安排失败消息后的观测值，不代表真实移动网络时延。

故障退出检查使用相同的 `unshare` 参数启动短时进程与子进程。主动终止本次 `unshare` 后，4 ms 内确认两者均已结束。普通网关使用相同的隔离参数。另行验证六组无效选项均在构建及联网前拒绝。

12 月 27 日执行 `npm run test:udp:original-gateway`。开发机高负载时多次触发外层时限，保留 120 秒时限、原断言和授权有效期，复跑整套通过。启用直达重试后，错误指纹及证书名称各只配对一次，没有进入 ICE。网关握手主动取消与 20002 ms 阶段超时均未触发重试或中转。授权降级后，反向和直连的五通道分别耗时 25 和 11 ms 回收，无授权监听的签名续验模式耗时 14283 ms。直连监听和签名续验的临时配对到期偏差分别为 5 和 4 ms，回收后重连均被拒绝。

12 月 27 日复测已连接会话。中断媒体 10,500 ms 后，两端从开始阻断起 16,011 ms 内在原连接恢复，并通过发现与四路 TCP 收发。持续阻断 15,590 ms 后，客户端结束会话并释放四个端口。两组均只配对一次，未申请中转。IPv6 ULA 双网卡实验亦通过。

12 月 26 日，Note8 通过有线网运行修复前的独立验收包。`npm run test:android:original` 的直接与反向路径分别用 12,500 ms 和 9,660 ms 建链，各完成 131,076 字节回声。设置 `VD_PHONE_TURN=tcp` 后首次等待信令应答超时。相同条件复跑丢弃 12 个直达 UDP 包和 25 个中转 UDP 包，TCP 中转于 29,260 ms 连通，30,220 ms 完成回声。中转端口观测到手机发送 161,940 字节、接收 163,932 字节，直达 UDP 收发均为零。此实验没有访问生产账号。

## systemd 部署验证

从 Relay 子项目目录运行。线上只做[只读巡检](usage/relay-systemd.md#1-只读巡检)，演练使用独立 Linux 测试账号。

| 命令 | 环境与预期 |
| --- | --- |
| `npm test` | 含两套单元的 6 项回归。核对安装目标、用户、启动器、低端口能力、进程守护、检查顺序、响应正文、限频和恢复命令。不会操作 systemd。 |
| `npm run test:systemd` | 只跑模板检查。Linux 还为每套单元创建临时的目标和服务 `.wants` 依赖，分别用 [systemd-analyze verify](https://manpages.debian.org/bookworm/systemd/systemd-analyze.1.en.html) 验证。需要支持 `--recursive-errors=one` 的版本和对应基础单元。其他系统明确报告跳过原生验证。 |
| `npm run test:systemd:recovery` | 先完成上述模板验证，再执行约 80 秒的用户级故障演练。仅适用于 Linux 普通用户，要求有效的 `XDG_RUNTIME_DIR`、用户管理器、`/usr/bin/systemctl`、`/usr/bin/sleep`、`/usr/bin/curl`。不能在生产机运行。 |

演练在当前账号的运行时目录建立随机命名的 `vd-check-<UUID>` 单元和定时器链接，执行用户管理器的 `daemon-reload`。发现已安装的用户级 Relay 时拒绝继续。主程序替换为 sleep，HTTP 服务只绑定随机回环端口，不访问实际启动器、设备目录或生产端口。

1. 等待真实的 60 秒定时触发，确认正确正文只请求一次，主进程 PID 不变。
2. 向替身发送 SIGTERM，确认自动重启一次。再让检查收到连续 503，确认共请求三次，失败触发新的 PID。
3. 返回 HTTP 200 和 `{"ok":false}`，确认只请求一次并再次恢复。第三次启动恢复单元应返回 `start-limit-hit`，PID 保持不变。
4. 仅重置替身的恢复计数，停止替身主服务。确认定时器停止，单独调用恢复单元也不会拉起主服务。
5. 确认临时单元和链接已清理。若测试进程被强制终止，用 `systemctl --user list-units --all 'vd-check-*'` 和 `find "$XDG_RUNTIME_DIR/systemd/user" -name 'vd-check-*'` 排查。核对本次 UUID 后逐个停止，仅删除该次创建的四个单元及其定时器链接和空目录，再执行 `systemctl --user daemon-reload`。不要按通配符删除。

回归对照可在临时副本的 `vd-relay-health.timer` 的 `[Unit]` 中加回 `After=vd-relay.service`。静态检查应失败。在 Linux 直接运行副本的 `node scripts/test-systemd.cjs` 单独验证依赖图，应报涉及 `timers.target`、`basic.target`、主服务和定时器的排序环。不得在已安装单元上做这个改动。

2026-12-26 已在 Windows 和 arch0 完成 32/32 回归。arch0 的两套依赖图、用户级隔离恢复和清理均通过，反例在两层检查均被拒绝。线上 Debian 的用户级单元通过原生校验。未切换系统级服务或重启生产服务器。

## 2026-12-21 · Phase 3 一次性扫码绑定与三端独立「连接公网」页签

2026-12-21（上海）｜P2、P7 Relay/Streamer/Client｜Relay 本地与远端 `c.aasc.us`（Debian Node v18.20.4，`~/vd-relay-service/` `0700`）`npm test` 均 **22/22 通过**（新增一次性 `enrollToken` 单次消费防重放、角色隔离及宿主 `route.host.meta` 网关元数据隔离下发测试）；Streamer 7 项目编译（`net471`/`net10.0`）+ `HostTests` **790/790 通过** + `publish:browser-media` 通过；Client `PluginSessionSmoke`（新增 `RelayBindUri` 与 `RelayAccountStore` 证书/TOFU 校验）、`publish:native`（WPF win-x64）及 `npm run build:android`（非 AOT `arm64` 含 `ZXing.Net` 扫码与三页签「连接公网」，0 错误，`apksigner` 签名验证通过）全部通过；`https://c.aasc.us/mnt/virtual-desktop/` 4 项主分发产物 HTTP 200 与 SHA-256 核对一致。真机相机扫码与真实公网 Windows↔手机端到端连线待用户实机体验。详见[任务记录](task/2026-12-21_Phase3扫码绑定与独立连接公网页签.md)。

## 2026-12-21 · 内置 STUN/TURN（免 coturn）、同域名 443 反代与 CLI 二维码

2026-12-21（上海）｜P2、P3.2、P7 Relay｜本地 `npm test` **21/21 通过**（新增 3 组：零依赖 `qr-terminal` 二维码与 `show-2fa` 口令核验、内置 STUN/TURN 共用 UDP 端口 + SSRF 黑名单 403 + 双端 `Send/Data` 与 `ChannelData` 转发 + 配额 486 + 撤权即时销毁、`--base-path /vd-relay` + `--trusted-proxy-secret-file` 受信反代 mTLS 头 + 内置 TURN 联动撤权）；`npm run test:directory:interop` 退出 0。远端 `c.aasc.us`（Debian Node v18.20.4，私密目录 `~/vd-relay-service/` `0700`）执行 `node --test tests/*.test.cjs` **21/21 通过**（13.5 s）。联动验证 Streamer 7 项目编译（`net471`/`net10.0`）与 `HostTests` 790/790 通过、Client `PluginSessionSmoke`（含 `/vd-relay` 端点派生与非法前缀拦截）及 `publish:native` 通过。公网下载目录 `https://c.aasc.us/mnt/virtual-desktop/`（含 Client/Streamer win-x64 ZIP、`virtual-desktop-client-android-arm64.apk`、`client/web/index.html`、插件 DLL 与 `manifest.json`）7 项文件全部 HTTP 200 且字节数、SHA-256 与本地一致。注：本机重负载（load ~6）下 `test:udp:original-gateway` 各轮回收断言均通过（反向 18–20 ms、宿主监听 10–16 ms、到期偏差 3–8 ms），仅末尾 `unshare` 触发 120 s 脚本总上限；真实跨运营商公网 TURN 与 Apache 443 实配待上线验证。详见[任务记录](task/2026-12-21_内置TURN同域名443与二维码CLI.md)。

## 2026-12-21 · 公网多账号 2FA 隔离（1B/2A/3B）与 c.aasc.us 验证

2026-12-21（上海）｜P2、P7 Relay｜本地 `npm test` **18/18 通过**（含 RFC 6238 TOTP 向量、±1 窗口、重放防重、恢复码一次性消耗、IP/账号双维度防爆破、`/enroll` 首次 2FA 绑定、1B 同账号自动授权、v5 目录跨账号硬隔离、`auth.2fa.verify` 账号内提权、停用账号即时断链、`--public-bind` 强制要求 `--auth-accounts`）；`test:directory:interop` 与 `test:udp:original-gateway` 全部退出 0。远端 `c.aasc.us`（Debian Node v18.20.4，私有目录 `~/vd-relay-service/` `0700`）执行 `node --test tests/*.test.cjs` **18/18 通过**。公开下载目录 `https://c.aasc.us/mnt/virtual-desktop/` 校验 HTTP 200、大小与 SHA-256 与本地一致。详见[任务记录](task/2026-12-21_公网Relay多账号2FA隔离与部署.md)。

## 2026-12-21 · 细粒度 scopes v4、端口池评估与安全边界回归

2026-12-21（上海）｜P2.1、P2.2、P3、P7 Relay｜`npm test` **16/16 通过**，新增目录 v4 `scopes` 持久化与防旧版误读、`purpose=plugin.session` RSA-SHA256 签发、`watchControl` 范围降级即时回收及 P2.2 错误码脱敏检查。`npm run test:udp:port-pool` **通过**，证实 SIPSorcery 10.0.17 单固定偶数端口拒绝第二路 `RTCPeerConnection`（`ApplicationException`），受限偶数 `PortRange [42000..42003]` 两路并发 `control` DataChannel 会话与端口归还全部通过。`npm run test:directory:interop`、`test:stun:interop`、`test:udp:port`、`test:udp:bundle`、`test:udp:original-gateway`、`test:udp:original-nat`、`test:android:original -- --check` 全部退出 0（双 NAT 双向路由计数 278 / 281 UDP 包，反向/宿主监听降级回收 31 / 6 ms，到期偏差 4 / 2 ms）。本机未配置 `turnserver`（coturn），未重跑 TURN 专项；真实异网与外部独立安全评审仍待验。详见[任务记录](task/2026-12-21_Relay细粒度授权与端口池评估.md)。

## 2026-12-15 · 跨项目复测与基线

2026-12-15 13:31–13:46（上海）｜P7 Relay｜20 组退出 0。依次运行 `npm test`、`test:directory:interop`、`test:stun:interop`、`test:udp:port`、`test:udp:bundle`、`test:udp:original` 及其 worker、pipe、plugin、gateway，`test:ipv6:original` 与隔离 nat、turn、manual、quota、switch，再验 `test:directory:ipv6`、`test:udp:original-recover`、`test:udp:original-lost`、`test:tcp:original-turn`。反向降级与宿主监听回收 25 / 6 ms，配对到期偏差 8 / 9 ms。隔断媒体 10500 ms 后原连接在 14845 ms 内恢复，持续隔断 16237 ms 后确认失败并收回四路端口。授权 UDP、主动切换、配额、过期拒绝、TCP 走真实测试中转，均在隔离网络。

隔离双 NAT 的同版短测按 UDP、TCP 顺序单独执行，时长 120.3 / 120.4 秒，视频数据平均往返 175.0 / 180.1 ms。并行负载下两轮各 3900.4 秒，平均 250.4 / 248.5 ms，每轮 260 次网关续验、14 次 TURN 刷新。两种轮次时长及调度不同，仅作容量和存活证据，不能推导实际显示延迟或跨版本回退。详见[回归与性能对照](task/2026-12-15_VirtualDesktop连续回归与性能复核.md)。

## 2026-12-15 · ADB 内网探测与中转长测

2026-12-15 13:56（上海）｜P3.1、N03｜`npm run test:stun:android -- 192.168.1.6:5555 192.168.1.39`，SM-N9500 Android 9 经 ADB 运行临时探针。手机桌面空闲 127 秒，无通话与播放，未切换前台。收到内网 UDP Binding 成功响应，响应长度、事务 ID、IPv4 XOR-MAPPED-ADDRESS 类型和非零端口校验通过。临时 dex 同类文件前后均为 0。仅证实同一局域网探测，不据此判断 NAT 穿透。

2026-12-15 14:03（上海）｜P3.2、N05–N08｜第 3 轮 UDP，使用限时配对、阶段超时与暂时中断修订。Relay 执行 `npm run test:udp:original-turn -- --duration 3900`。隔离双 NAT 禁止直达，经授权 UDP 中转 3900.4 秒，发现、hello、四路随机回声和半关闭通过。网关续验 260 次，TURN REFRESH 成功 14 次，438 质询 10 次，双侧规则累计 700479296 / 700548240 B。客户端 RSS 109 → 115 MiB，CPU 322.28 秒。

| 流 | 单向字节 | 往返次数 | 平均 / 最大往返 ms |
| --- | ---: | ---: | ---: |
| Video | 504806445 | 15405 | 250.4 / 1189.4 |
| Audio | 50895360 | 26508 | 141.6 / 988.7 |
| Input | 1568512 | 24508 | 132.8 / 988.5 |
| Messaging | 1980928 | 7738 | 145.9 / 986.4 |

第 2 轮和第 3 轮负载与优先级不一致。本轮视频回声量比上轮减少约 19.1%，平均往返增加约 23.2%。真实音视频、不同运营商和端到端延迟仍待测。

## 2026-12-15 · 完整回归复核

2026-12-15 13:31–13:46（上海）｜P7 Relay｜20 组退出 0。依次运行 `npm test`、`test:directory:interop`、`test:stun:interop`、`test:udp:port`、`test:udp:bundle`、`test:udp:original` 及其 worker、pipe、plugin、gateway，`test:ipv6:original` 与隔离 nat、turn、manual、quota、switch，再验 `test:directory:ipv6`、`test:udp:original-recover`、`test:udp:original-lost`、`test:tcp:original-turn`。反向降级与宿主监听回收 25 / 6 ms，配对到期偏差 8 / 9 ms。隔断媒体 10500 ms 后原连接在 14845 ms 内恢复，持续隔断 16237 ms 后确认失败并收回四路端口。授权 UDP、主动切换、配额、过期拒绝、TCP 走真实测试中转，均在隔离网络。

2026-12-15 12:59–13:02（上海）｜P1.1、P2.1、P3.2、P6｜SM-N9500 Android 9 独立版 SHA-256 `497c293144e96f393f77509dae9aa9412d0a9a1a19620eb54489d7d1693188fa`。使用带授权到期与暂失处理的客户端和网关，依次在 Relay 运行 `npm run test:android:original -- --check`、空闲真机直接与反向、`VD_PHONE_TURN=udp`、`VD_PHONE_TURN=tcp`。本轮使用普通有效测试配对，到期回收另测。每组错误指纹均拒绝，6 条新连接均核对真实 ICE 路径，发现与 hello、四路各 32769 B 随机回声、半关闭通过。

| 信令及路径 | 建链 / 完成 ms | 路由计数 |
| --- | ---: | --- |
| 直接、反向直达 | 5730 / 7060，6130 / 7680 | 手机 UDP 共发 300507 B、收 300432 B |
| 反向直达、手动 UDP 中转、切回直达 | 6480 / 7930，5810 / 6960，4560 / 5590 | TURN UDP 发 161636 B、收 163452 B |
| 反向自动 TCP 中转 | 29160 / 30340 | 丢弃直达 UDP 12 包和中转 UDP 25 包，UDP 转发 0 B，TURN TCP 发 161632 B、收 163452 B |

中转计数含开销。只连接本机隔离测试宿主，未访问真实 Windows，未改手机网络和设置，保留原有 9 条 ADB 转发。返回桌面，验收包已退出，正式 APK 摘要不变，系统共享为空且验收包无录音记录。真实异网和原厂聚合音画另验。

2026-12-15 12:57（上海）｜P3.2、N05–N08｜第 5 轮，保留暂失会话后，Relay 目录 `npm run test:tcp:original-turn -- --duration 3900`。本机隔离双 NAT 丢弃直达和 TURN 的 UDP，实际选择 TCP 中转。发现和 hello 成功，持续 3900.4 秒，四路随机回声逐块相等，半关闭和两侧路由计数通过。网关续验 260 次，TURN REFRESH 成功 14 次，记录到 10 次 438。客户端累计 CPU 402.00 秒，RSS 104 → 138 MiB。此轮没有发生暂失，暂失后恢复另由受控隔断覆盖。并发运行了其他试验，各轮负载有差异。保留此前 2802.3 秒未知取消与 2077.9 秒暂失立即断开两条失败记录。

| 流 | 单向字节 | 往返次数 | 平均 / 最大往返 ms |
| --- | ---: | ---: | ---: |
| Video | 618940872 | 18888 | 204.8 / 505.3 |
| Audio | 63559680 | 33104 | 113.3 / 499.9 |
| Input | 1900992 | 29703 | 106.4 / 480.9 |
| Messaging | 1991680 | 7780 | 106.2 / 405.1 |

2026-12-15 12:35–12:41｜P2.1、N01、N09、D06。Relay `npm test` 14/14，`npm run test:directory:interop`、`npm run test:directory:ipv6` 通过。覆盖 v1 / v2 兼容、v3 存取和错误格式、只读、换证保留截止、配对缩短、签名和 TURN 时限、两端空闲反向连接到期关闭、过期隐藏地址、重授与原生本地时间显示。

第一次跨端验收错误启动了旧的独立宿主程序，未到截止就断开。用当前源码 `npm run build:browser-media` 后复跑 `npm run test:udp:original-gateway`，三种手动降级到五通道回收分别为反向 20 ms、直连监听 7 ms、只签名续验 14317 ms。到期自动关闭的监听和只签名续验分别比截止晚 3 / 2 ms，重连拒绝、UDP 与四个 TCP 端口均能重新绑定。脚本已补宿主增量构建。实际部署的主机时钟、已签发凭证撤销和独立安全评审另验。

2026-12-15 12:06｜[P7 回归](task/2026-12-15_VirtualDesktop连续回归与性能复核.md) 16 组命令通过，包括 14 项 Node 测试、证书、撤权、IPv6、双 NAT、中转限额和切网恢复。网关降级回收反向 9 ms、监听直达 16 ms、兼容续验 14395 ms。

2026-12-15 11:58–11:59（上海）｜P3.2、P6、N02、N05–N07、S14｜SM-N9500 Android 9 独立包 `f45a1d6979b6d12dd8b1f9621f8b355740daa997dd0b827d340a9fdb555e7ea0`。在 Relay 目录运行 `npm run test:android:original -- --check` 和真机入口，分别使用 VD_PHONE_TURN=udp 与 tcp。手机同一内网经真实目录、插件、coturn、临时 TLS 身份及双向认证，不连接原厂宿主。每轮验证路径标签和 ICE 候选、97 / 211 B 两次发现与 hello，以及四路 TCP 各 32769 B 随机内容与半关闭。

- 手动使用一次性重连参数，反向直达、UDP 中转、切回直达的建链 / 完成依次为 6340 / 7500、4880 / 5870、4270 / 5740 ms。手机仅在中转端口实际发送 161408 B，接收 163324 B。三轮 UDP 总发送 461701 B，接收 463514 B。
- 自动回退时，入口仅丢弃手机 12 个直达和 25 个中转 UDP 包，转发 UDP 为 0，分别出现两段 ICE 超时，随后 TCP 中转 26640 ms 建链、27780 ms 完成，手机向中转端口发送 161412 B，接收 163324 B。计数含协议开销。
- 两次错误指纹均拒绝，手机已返回原桌面。ADB 仅控制专用测试包和一次性身份，不传输上述媒体数据。未改变设备网络配置，未启用共享、录音或全局输入。此为实际 Android 传输层联验，连接 UI 操作、真实音画和异网 NAT 另验。

2026-12-15 11:53（上海）｜P1.1、P2、P6，N01–N02、N05、N09｜Android 9 SM-N9500 独立包 SHA-256 `e11272784fc10f604bdb5f7950051b2be45f55766ad9750df5b6d888bb82e4b3`，Relay `npm run test:android:original -- --check` 先核对隔离空间，随后以 VD_IDLE_PHONE 和 VD_WAKE_AUTHORIZED 分别指定已授权设备，运行 `npm run test:android:original -- <ADB序列号>`。错误网关指纹拒绝，正确指纹下直接信令耗时 5840 ms 建链、6940 ms 完成，反向信令留空宿主 IP，4620 / 5630 ms。两次实际选择 UDP 直达，各通过 UDP 两个数据报、四路 TCP 各 32769 B 随机双向回声及半关闭。手机到本机隔离入口记录 2 条网关 TCP、3 条目录及反向 TCP，UDP 实收 301030 B、实发 300952 B，含协议开销。ADB 仅做状态和一次性测试身份交付，数据流经私网。退出回原桌面，原有 9 条转发保留。此轮只验证生产设置解析、认证和传输，未检验原厂宿主、证书选择器、真实远端音画与手势。

2026-12-15｜N06、N07、P3.2｜双 NAT 中 `npm run test:udp:original-recover` 仅隔断媒体 10500 ms，保留目录和信令。两端均从 connected 到 disconnected 再回到 connected，13802 ms 内恢复，沿用原端口，四路各双向 32769 B 及半关闭通过。`npm run test:udp:original-lost` 持续隔断，16642 ms 后最终失败，四路本机端口拒绝新连接。两次均使用同一版 ICE 判断，未更改授权和信令时限。

2026-12-15 11:10（上海）｜P3.2、N05、N07–N09｜在隔离双 NAT 禁用直达，`npm run test:tcp:original-turn -- --duration 3900` 使用独占脚本及二进制副本，退出码 0。发现、hello、四路逐块随机回声校验及半关闭完成，用时 3900.3 秒，客户端 RSS 103 → 103 MiB，CPU 471.64 秒。视频 / 音频 / 输入 / 消息单向 645549300 / 68436480 / 1968768 / 1991936 B，平均回声往返 196.3 / 104.3 / 100.2 / 100.0 ms，最大 667.4 / 545.4 / 602.6 / 481.4 ms。两侧 TCP 3479 计数 967570 包 910748572 B、985336 包 911781144 B。260 次响应网关续验，coturn 分配成功 2 次、权限 34 次、刷新 14 次，另见 4 次 401 与 10 次 438。未观察到本轮会话提前终止。使用合成数据和本机中转，回声耗时无法代替端到端显示延迟。前一轮 2802.3 秒取消的原因仍未定位。

2026-12-15｜P2.1、N07、D07｜master 增量。`npm run test:directory:interop` 实测回环 TLS 无响应在 10002 ms 报建立连接超时，主动取消独立返回。`npm run test:udp:original-gateway` 网关停滞 20003 ms，无错误回退。反向降级 24 ms、宿主监听直接信令 4 ms、兼容签名续验 14267 ms 后五通道回收。`npm run test:ipv6:original` 双网卡、候选排除、指纹校验、进度和 IPv6 五通道通过。上一轮 TCP 取消发生在诊断改动之前，现有结果不能确认历史中断根因。

2026-12-14 至 15｜P3.2、N07、N09｜第二次隔离 TCP TURN 长测退出失败。2760.2 秒时视频已核对 469809153 B，客户端 RSS 62 MiB、CPU 378.65 秒。随后再响应一次续验，2802.3 秒处出现 TaskCanceledException 与 Messaging 提前 EOF。本轮没有记录取消来源，不能认定凭证或网络是根因。第三次使用独占脚本及构建副本，从 12 月 15 日 10:04 起复测 3900 秒。

## 双栈选路与媒体实测

2026-12-14｜N04、N06、D07｜master 工作区增量，Linux 隔离网。Relay 的 `npm test` 14 项、`npm run test:directory:interop`、`npm run test:directory:ipv6` 和 `npm run test:ipv6:original` 通过。真实 IPv6 UDP 映射、双网卡无路由候选跳过、错误证书指纹拒绝、选中 ULA 媒体地址、发现与四路回声通过。原厂服务由测试端代替，原始发现仍是 IPv4。

## 2026-12-14 P2.2 轮换、流量和撤权

- Relay 的 `npm test` 13 项通过。受控回环覆盖 TLS 与签名密钥不可复用、限制文件权限、删除和损坏后拒签、原子替换恢复、TURN 两次换钥、启动日志仅保留错误码、连接和字节分项限额与恢复。1.125 MiB 受控信令超限时两端回收，下一窗口可重连。拒绝文本帧且不向对端转发。
- Streamer 执行 `npm run build:browser-media` 后 Relay 执行 `npm run test:udp:original-gateway`。临时密钥、证书、运行中的真实签发端、网关及假原协议服务。旧钥、双公钥过渡、换签发端、只保留新钥均可建立。换回不再受信的旧签名、重复公钥、尾部损坏公钥文件均拒绝，恢复单个合法公钥后连接通过。权限降级回收五通道分别为反向 35 ms、带宿主监听的直接 8 ms、兼容签名续验 14218 ms。
- 仅为受控网络下的内部实现和复核。独立审计、真实异网、生产密钥托管与已分配 TURN 资源的外部回收仍待环境支持。

## 2026-12-14 S14 可直达时手动选路

`npm run test:udp:original-manual` 隔离双 NAT、真实 Relay、插件与授权网关，核对未获准强制中转拒绝、不可再次取得临时证书、直达及指定 TURN 的发现回声，再切回直达做五通道回归。中转前未触发超时，双方 UDP 3479 各 42 包；直达两个路由器分别统计 312、320 个回包。

## 2026-12-14 P3.2 授权中转长时传输

- 工作区增量，Linux 两侧隔离 NAT、实名证书替身、短期授权、实际 Relay、插件、BrowserMedia、临时 coturn，原厂端口由随机回声代替。执行 `npm run test:udp:original-turn -- --duration 3900`，阻止终端直接互通，两个路由器到 UDP 3479 分别计 1311930 与 1311927 个包。发现、hello、四路逐次校验与半关闭通过。
- 持续 3900.4 秒，视频单向 622152234 字节，音频 64022400，输入 1893184，消息 1990400。顺序写入并等回声的平均往返依次 203.6、111.6、102.3、103.0 毫秒，最大 1754.7 毫秒。客户端 RSS 121 至 144 MiB，累计 CPU 489 秒。包含测试进程、并发负载与排队，不能当作实际音画或输入时延。
- 日志计 ALLOCATE 2、CREATE_PERMISSION 34、REFRESH 14、错误 438 共 10 次。超过 3600 秒签发期限后已建立会话仍能传输，未证明过期凭据能新建分配。旧版摘要不含重试细节。后续为两种中转核对状态与过期后的新会话。

## 2026-12-14 目录显示与签名材料

2026-12-14｜P2.1–P2.2｜`npm test`（Streamer）共 469 项通过。使用一次性随机令牌和回环插件，验证只授媒体时禁用输入、剪贴板、配置、睡眠、监控、控制隧道与虚拟屏，二进制帧同样拒绝。权限变更主动断开，重新认证后可单独读取剪贴板。未保存测试令牌。Relay 的 `npm test` 11 项及 `npm run test:directory:interop` 通过，含签名私钥文件权限、符号链接拒绝、客户端显示权限与错误指纹。

## 2026-12-14 直接与反向撤权

- 工作区 P2 使用 `npm run build:browser-media`（Streamer）、`npm test` 和 `npm run test:udp:original-gateway`（Relay），.NET 10、独立网络命名空间、一次性证书、真实 Relay、插件和网关进程、回环假原协议端口。Relay 11 项通过，网关本地名单、无效挑战、跨连接重放、直接与反向、通道读写和半关闭通过。
- 先连接 Discovery 与四路 TCP，再把控制权降为仅目录。反向路径 20 ms、开通监听的直接信令 9 ms、旧签名模式一次合法续验后 14297 ms 断开。四路连接结束、五个本机端口可复用，未恢复控制权前重连失败。单次时长仅描述该环境。Windows 与手机仍待验证。

## 2026-12-14 P2 目录与撤销

`npm test` 10 项通过，含只读授权、换证、重载、限额和反向路由降级中止。`npm run test:directory:interop`、`test:stun:interop`、`test:udp:original-worker`、`test:udp:original-plugin` 与 `test:udp:original-gateway` 通过。最后三项分别在单个隔离命名空间中运行，原厂端为假服务。

2026-12-06 WPF 反向入口配套：`npm run test:udp:original-gateway` 使用不可解析的证书 SAN 名称验证反向连接及发现与四路 TCP，错误证书名称、指纹、Host 和端口被拒绝；实机、跨 NAT 与 TURN 未验证。

2026-12-06 反向信令阶段：`npm test` 7 项通过，新增 Relay 证书身份、无权目标拒绝、一次性路由、256 KiB 字节流、授权撤销和宿主连接替换测试；`npm run test:udp:original-gateway` 在单个隔离网络命名空间中验证真实 Relay、插件托管反向代理、客户端内层双向 TLS、五通道与授权撤销。客户端界面、不同 NAT、真实原厂及公网部署仍未验证，不能据此宣称公网打洞或媒体中转可用。

2026-12-06 按需 OPEN 与客户端适配：`npm run test:udp:original-worker` 验证假 TCP 只在发现/hello 后启动、OPEN 前数据拒绝、READY 前不发业务数据；`npm run test:udp:original-gateway` 验证真实 Relay 到共享客户端回环端口的双向 TLS、短期凭证、发现及四路 TCP、FIN 和断线释放。真实原厂、Android 和跨 NAT 未验收。

2026-12-06 发现与连接授权：`npm test` 覆盖证书设备发现过滤、授权签发、撤销后拒绝及签名声明；`npm run test:udp:original-gateway` 在独立网络命名空间由真实 Relay 签发凭证，验证网关验签、错误签名/身份/目标/挑战/过期、跨连接重放、五通道及异常断线回收。测试不代表公网、真实 Streamer、APK 或安全审计已完成。

2026-12-06 局域网网关：`npm run test:udp:original-gateway` 在独立网络命名空间启动真实插件、受插件托管的双向 TLS 网关、工作进程和假原协议服务，覆盖未登记/缺失客户端证书、错误服务端指纹、非法 Origin、异常握手与命令、五通道与 FIN、突然断线释放 TCP、UDP 端口及租约、插件停止回收。没有真实 Streamer、Android APK 或不同 NAT 的测试。

2026-12-06 插件入口：`npm run test:udp:original-plugin` 在独立网络命名空间运行真实插件和工作进程，验证四路 TCP、发现 UDP、38960/UDP、半关闭、有效令牌与来源限制、并发租约和释放；`npm run test:udp:original-worker` 额外拒绝客户端创建业务通道、Bootstrap 业务数据和非法帧。本机假服务不能证明原厂 Streamer、APK 或跨 NAT 可用。

2026-12-06 原协议聚合原型：`npm run test:udp:original` 在本机两端建立同一 WebRTC UDP 会话，以五个可靠有序 DataChannel 对接四个回环假 TCP 服务与一个 UDP 假发现服务；各通道双向内容及报文边界通过。SIPSorcery 的远端通道回调可能发生在通道已经打开后，测试接线同时处理已打开与稍后打开。原厂 Streamer、正式插件入口、APK 和跨 NAT 尚未验证。

2026-12-06 聚合原型：`npm run test:udp:bundle` 在同机创建两个 SIPSorcery PeerConnection，经 SDP/ICE 连接后完成双向 DataChannel 消息及音频 RTP 接收；宿主使用固定偶数 UDP 端口。首次使用随机奇数端口时库拒绝绑定，因此宿主与 WPF 的新配置校验增加偶数约束。此测试不证明音频解码、原协议隧道、跨 NAT 或多会话共享 socket。

2026-12-06 第一阶段：`npm test` 六项通过，覆盖设备证书登记、目录隔离/撤销、在线状态、重启持久化及 UDP Binding 和非法报文；`npm run test:directory:interop` 以真实 .NET 客户端验证双向 TLS 目录查询和错误服务证书指纹拒绝，`npm run test:stun:interop` 验证 SIPSorcery 与 STUN 服务互通；`npm run test:udp:port` 验证 TCP 同号、PeerConnection 端口争用被拒绝与关闭释放。Android 通过 ADB 启动临时独立探针从 `192.168.1.6` 向 `192.168.1.39` 发起 STUN Binding，验证返回后删除临时探针，未切换前台应用。上述结果不代表跨 NAT 打洞、Windows 播放或安全审计通过。

2026-12-06 设计复核：只读检查 WPF 原协议发现与四路 TCP、插件 WebSocket 认证/配置、WPF 与宿主 WebRTC、网页 ICE 配置及 SIPSorcery 本地 API 文档；设计明确区分同号 TCP/UDP、单会话复用和多会话共享 socket。核对 LAN 直连无需 relay、跨 NAT、TURN/TCP 回退及输入释放的场景矩阵。用户要求先设计，没有运行新网络测试、修改配置或控制设备。

2026-12-06 认证设计复核：只读检查 `RemoteGamepadPlugin.cs` 的认证分支、`NativeMediaBackend.AuthenticateAccount` 的账号名匹配、`LoopbackAccessPolicy` 的回环条件、`PluginSessionClient` 的 `ws://` 与客户端本地设备字段；设计文档明确隔离现有弱认证路径和回环代理，并列出 relay 离线时撤销无法即时送达的边界。本次没有进行渗透测试、上线或更改认证配置。

## 2026-12-14 P3.1 独立双 NAT

`npm run test:udp:original-nat` 在独立 Linux 用户、PID 和网络命名空间运行，10.1.0.2 与 10.2.0.2 分属两个私网，前置 NAT 的外侧地址为 10.254.0.2 和 .3，中间网段只连接两路 NAT 及测试 Relay/STUN。首次未限制路由器本机接收未映射入站包，看到双方 srflx 但没有有效返回流。给两台隔离路由器加上本地入站默认丢弃后，选中 10.254.0.2:38960，方向计数 277 和 280 包。发现、hello、四路每路 32769 字节随机数据回显和双向 FIN 校验通过。未改变开发机或物理路由器配置。此次使用真实 Relay、插件与假原厂，不代表真实公网穿透。

## 2026-12-14 · P3.2 受控回退

基线 cf0e97cbe 加本工作区改动。Linux 用户、PID 与网络命名空间隔离，SIPSorcery 10.0.17，临时 coturn 4.19.0。Streamer 执行 `npm run build:browser-media`，Relay 的 `npm test` 11 项通过。设置 AASC_TURNSERVER 为本机 coturn 可执行文件后，在 Relay 运行下列脚本。

| 命令 | 实测证据 |
| --- | --- |
| npm run test:udp:original-nat | 允许回退但未申请中转，选中宿主外侧 10.254.0.2:38960 |
| npm run test:udp:original-turn | 阻断直连后重建认证路由，选中 TURN/UDP，双方到 3479 端口计数 285 和 281 |
| npm run test:tcp:original-turn | 阻断所有终端 UDP 外发，直达和 UDP 中转均超时后选中 TURN/TCP，计数 253 和 241 |
| npm run test:udp:original-quota | 真实 coturn 总分配为一，第二次分配拒绝，校验服务端 486 或配额错误，客户端未建立数据通道 |
| npm run test:udp:original-switch | 已通过中转建立通道后断开隔离客户端的信令，开放直接 UDP 路径。收到故障事件，释放旧连接，同身份重连直达，双向计数 284 和 289 |

成功路径均通过回环发现、hello、四路各 32769 字节随机数据及半关闭。补测的解析器拒绝过期凭证。初次混合 ICE 候选未完成协商，TCP 固定端口与插件监听有冲突风险，调整为分次协商及中转使用独立端口后通过。媒体端使用假原厂服务，实际视频、声音、实体输入、真实异网、长时续期及第三方安全评审仍待验。

## 2026-12-26 设备运维与健康检查

npm test 通过 26 项。隔离证书测试覆盖越权拒绝、踢出重连、吊销持久化、拒绝原证书再注册及健康检查。arch0 完整插件互通含 1 MiB PNG 双向校验通过。四个单元通过 systemd-analyze verify。

见[执行记录](task/20261226_公网远控与运维.md)和[实现规格](spec/public-desktop-operations.md)。

在子项目运行 `npm test` 和 `dotnet run --project tests/StunInterop -- --input-cap-test`。Linux 先构建相邻的 BrowserMedia Release，在安装 ws 且支持 unshare 的隔离环境运行 `npm run test:udp:original-plugin`。检查旧入口和 --plugin-tunnel-test 都执行，最后必须出现 1 MiB 图片往返成功。不要把普通桥接用例的通过当成图片验证。

反向路由中的控制端没有目录连接时，配对前离线、配对后在线、撤销后离线。修复前中间断言失败，修复后通过，26 项 Relay 测试和 Linux 插件互通复测通过。

## Relay 管理员中转权限（2026-12-28）

在 server.cjs、reverse-rendezvous.cjs 和 auth-accounts.cjs 中核验控制端账号，管理员降级时撤销内置分配。更新 rendezvous、turn-and-proxy 和隔离网络测试身份。npm run test 通过 32 项，覆盖普通用户 UDP/TCP 拒绝、管理员双端领票、降级后宿主拒绝和直达路由保留。 未进行 Windows 实机或手机异网联验。

## 2026-12-28 Windows 公网六轮直达

- 双 NAT 保留目录和 STUN，前五轮阻断点对点 UDP，第六轮放通。实际为 6 次配对和 5 次重试，第六轮选中 UDP 直达，发现、hello、四路 TCP 随机数据及半关闭通过。
- 持续阻断时第六轮结束，未申请 TURN，普通用户没有开启中转的提示。首轮回收后取消仅配对一次。高负载下部分实验等待信令应答超时，复用已编译探针单独重跑持续阻断场景通过。未改变客户端的单轮信令和 ICE 超时。
- Windows 发布包运行选路检查，直达上限 6，每轮 ICE 最多 7 秒，其他客户端默认 2 轮。启用授权中转后仍按原策略回退。未在用户的 SteamDeck 网络进行实机验证。
- 使用已编译探针运行宿主先报失败实验，前五轮均记录 host-failed，第六轮恢复直达，通过五通道与双向路由验收。

## 2026-12-28 远程唤醒

npm run test 通过 34 项。npm run test:wake 在独立网络命名空间接入真实 BrowserMedia，验证指定转发机、三份 102 字节广播及回执。覆盖普通账号、撤权、异地出口、断线、非法 MAC、重复请求和重载。未对真实关机设备进行唤醒。
