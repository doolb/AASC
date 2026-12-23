# Virtual Desktop 连续回归与性能复核

按[总计划](../../../../goal/virtual-desktop.md)和[逐项验收表](../../../../goal/virtual-desktop-uuyc.md)核对 P7。当前 master `a45342349` 基线加工作区增量，包含未提交文件。使用 Linux、.NET 10、DOTNET_ROLL_FORWARD=Major 和 Chromium。记录脚本、设备、适用范围、运行时间、问题和重跑结果。未执行真实系统动作、发布和外部付费。不把 Linux 编译、合成流或隔离服务计作真实异网和 Windows 窗口的结论。

复测协议、权限、弱网、输入、三端工具及构建，检查剩余项是否确实依赖外部环境。间接计数分别标明提交、合成、播放头或数据回声，不能以应用活动时间推算显示帧率。跨轮时长、机器负载或版本不同不据此判定优化成效。预计本地回归 2–4 小时，遇到失败定位并重测。

2026-12-15 11:59–12:06｜Relay 依次运行 16 组命令，均以 0 退出。首组 Node 测试 14 项通过，网关撤权后回收的反向、监听直达和兼容续验路径分别为 9、16、14395 ms。网关停滞 20002 ms 超时且未降级。双网卡 IPv6、反向签名、换证、双 NAT 实际直达、UDP 中转、手动切回、限额拒绝和断开重连均通过。

```sh
npm test
npm run test:directory:interop
npm run test:stun:interop
npm run test:udp:port
npm run test:udp:bundle
npm run test:udp:original
npm run test:udp:original-worker
npm run test:udp:original-pipe
npm run test:udp:original-plugin
npm run test:udp:original-gateway
npm run test:ipv6:original
npm run test:udp:original-nat
npm run test:udp:original-turn
npm run test:udp:original-manual
npm run test:udp:original-quota
npm run test:udp:original-switch
```

TURN 脚本使用本机 coturn，通过 AASC_TURNSERVER 指定。隔断媒体与长时传输见[断连恢复记录](2026-12-15_原协议聚合暂时断连与恢复.md)。

2026-12-15 13:31–13:46（上海）｜P7 Relay｜20 组退出 0。依次运行 `npm test`、`test:directory:interop`、`test:stun:interop`、`test:udp:port`、`test:udp:bundle`、`test:udp:original` 及其 worker、pipe、plugin、gateway，`test:ipv6:original` 与隔离 nat、turn、manual、quota、switch，再验 `test:directory:ipv6`、`test:udp:original-recover`、`test:udp:original-lost`、`test:tcp:original-turn`。反向降级与宿主监听回收 25 / 6 ms，配对到期偏差 8 / 9 ms。隔断媒体 10500 ms 后原连接在 14845 ms 内恢复，持续隔断 16237 ms 后确认失败并收回四路端口。授权 UDP、主动切换、配额、过期拒绝、TCP 走真实测试中转，均在隔离网络。

三个 .NET 验收项目构建后，bin 与 obj 下有 156 个未跟踪输出。在 tests/.gitignore 只列这六个目录，复核原文件仍在，项目和自测源码未被排除。

2026-12-15 13:56（上海）｜P3.1、N03｜`npm run test:stun:android -- 192.168.1.6:5555 192.168.1.39`，SM-N9500 Android 9 经 ADB 运行临时探针。手机桌面空闲 127 秒，无通话与播放，未切换前台。收到内网 UDP Binding 成功响应，响应长度、事务 ID、IPv4 XOR-MAPPED-ADDRESS 类型和非零端口校验通过。临时 dex 同类文件前后均为 0。仅证实同一局域网探测，不据此判断 NAT 穿透。

2026-12-15 14:06–14:12（上海）｜P7、P3.2｜停止其他 Virtual Desktop 构建与媒体回归，在同一开发机、同一普通调度优先级顺序执行 Relay `npm run test:udp:original-turn -- --duration 120` 和 `npm run test:tcp:original-turn -- --duration 120`。两轮均阻止双 NAT 直达，以 ICE 选中类型及双侧路由计数确认授权中转。发现、hello、四路数据、半关闭均通过。

| TURN 传输 | 时长 s | 视频单向 B | 视频平均 / 最大往返 ms | 音频 / 输入 / 消息平均往返 ms | CPU s | 客户端 RSS MiB | 双侧计数 B |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| UDP | 120.3 | 22348458 | 175.0 / 816.7 | 91.0 / 85.0 / 86.4 | 28.24 | 110 → 114 | 31105060 / 31108736 |
| TCP | 120.4 | 21725847 | 180.1 / 404.0 | 95.4 / 89.6 / 85.2 | 24.00 | 112 → 119 | 30756180 / 30803652 |

短测视频有效回声约 1.49 / 1.44 Mbit/s，平均往返差 5.1 ms。最新 65 分钟并发长测分别为 1.04 / 1.04 Mbit/s、250.4 / 248.5 ms。两轮短测同版同条件，未同时做编译与 Chromium 用例，不能消除系统其他负载、轮次、时长和调度差异。长测支持续验和存活结论，短测支持单机基线，均不能证明真实端到端性能没有回退。后续用同一获准宿主、相同负载和流参数按同一时间窗口对比实际版本。
