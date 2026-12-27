# Linux 仅转发宿主 · 一期伪代码

[设计](../design/linux-server-forward.md) · [自测记录](../self-test.md)

以下外部消息沿用 Phase 4B，`vd-server`、入口策略、资源预留及错误处理是 Linux 宿主的设计约定。本机策略默认覆盖回环与私网，允许进一步收窄。

## 1. 本机配置和身份

```text
setup(目录, 选择的入口)
  以运行用户打开专属目录，逐层 openat 禁止链接，statx 复核专属目录及其文件的类型、所有者和权限，取得配置锁和运行锁
  读取已有配置并保留未变更的入口及仍有效的证书
  在入网前验证本地参数、STUN、入口组合及目标交集。只对待登记的身份推迟目录字段校验
  若首次初始化，生成 gateway.pfx，DNS SAN 对应 gatewayName
  若选择 LAN，校验并记录明确的本机监听地址、端口和单一认证模式
  若只启用静态 LAN，提交本地身份，不访问 Relay

  若使用已入网的身份且仅调整 LAN 模式，校验同源配置，不重复登记
  若需要新登记反向连接或 LAN 目录授权
    准备独立的 host.pfx，取证书 DER 的小写 SHA-256 作为 hostId
    从固定的 WSS /devices 地址派生同源端点，保留端口及 /vd-relay 等前缀
    按入网方式分派
      扫码审批 → 通过 HTTPS /join/create 申请 host，本机展示审批二维码、申请编号和确认码
                 以 requestId 和 pollSecret 轮询 /join/status 至批准或过期
                 仅消费一次批准结果，从中取 bindUri 和可选 grantPubPem
      一次性码 → 从受保护输入读取 aasc-bind URI，另取已信任的授权公钥
      账号入网 → 从交互输入取得口令和 TOTP，另取已信任的授权公钥
    使用绑定码时，验证 role=host、目录地址和预期 Relay 信任配置
    在消费入网凭据前校验授权公钥，缺少可用公钥则停止
    若与已固定公钥不一致，要求本机管理员核对轮换，不自动替换信任
    用 host.pfx 调用 /enroll，核对返回的角色、设备 ID 和账号
    以 OriginalConnectionGrant.Load 校验文件与 hostId，准备 watch 身份
    原子发布完整配置，保留已有网关指纹
  失败时不替换原配置，若远端已登记则保留受保护的待恢复身份
  仅向本地操作者显示必要的配对指纹，不输出任何令牌

run(目录)
  校验配置版本、目录权限、策略、证书及 1 ≤ maxSessions ≤ 4
  初始化共享会话名额、每入口最多 8 条连接（含握手及会话）、取消源和会话表
  校验启用的监听端口在 1024–65535 内，地址与端口组合不可冲突
  LAN → OriginalNetwork.Assigned 再限制为回环、RFC 1918 或无作用域 ULA
        只在该地址监听，接受时复核远端来源，固定入口模式 pins 或 relayGrant
  若 accept 期间对端已复位或中止，只回收该连接并继续等待，其他监听错误停止服务
  公网 → 在 127.0.0.1 独立监听，固定入口模式 reverse，强制双凭证与 watch
          监听成功后才启动反向代理，回环地址不得参与 LAN 身份选择
  不创建插件 WS、媒体子进程、桌面租约或 X11 设备
  收到 SIGTERM 或 Ctrl+C → 停止接收 → 取消会话 → 等待资源释放

lan-trust(操作, 控制证书指纹)
  list → 在本机列出静态指纹
  add 或 remove → 将指纹规范化为 64 位小写十六进制，拒绝非法输入
    持写锁读回当前配置，只修改 lan.allowedControllerPins，去重后原子写回
    不改变监听模式或动态授权，不将空名单解释为允许全部

status(目录)
  读本机配置和公开证书指纹，独立显示配置状态
  读取受保护的本地运行快照，仅当运行锁有效且快照新鲜时报告在线状态
  快照只保存入口、连接状态、会话计数和更新时间，不包含秘密

控制端选择仅转发模式
  选择“转发” → 显示局域网直连与规则。公网卡片选择“仅转发” → 打开同一页并保留目录来源
  手动切页 → 保留独立转发。断开 → 释放监听，若仍在由公网自动打开的转发页则恢复目录
  离线 LAN → ReverseRelay=false，Relay=null，HostId、目录指纹和 StunServer 置空
  目录授权 LAN → ReverseRelay=false，提供 Relay、目录指纹、HostId，StunServer 置空
  公网 → ReverseRelay=true，从选中的目录设备固定 HostId、网关名称、端口和指纹
  仅公网允许使用用户明确启用的 TURN，两种 LAN 模式均关闭 AllowTurn 和 RequireTurn
  通过 TunnelSettings.Parse 固定参数，使用对应的持久控制证书与网关指纹
  以 EnableForward=true、ForwardOnly=true 调用 OriginalTunnelClient.ConnectAsync
  仅在就绪后启动选中的规则，断开时关闭客户端监听及关联的本地连接
```

## 2. 反向路由

```text
RelayBridgeHost(已校验的宿主身份, 固定回环端点)
  循环直至服务停止
    经 mTLS 连接 /rendezvous/host，等 route.host.ready
    Linux 控制连接空闲 20 秒主动 PING，10 秒等不到 PONG 视为断线，更新离线状态并重新连接
    发送 route.host.meta，gateway 只含 name、port、fingerprint
    控制端向 /rendezvous/controller 发 route.open(host=hostId)，Relay 校验后配对
    监听 route.offer，检查 route 为 64 位小写十六进制且本宿主无其他活动路由
    在配对期限内连接固定的本机回环端点和 /rendezvous/data
    发送 route.attach(route)，等待 route.ready
    只在 route.ready 后双向传输内层 TLS 字节，分段且等待发送完成
    任一方向结束 → 取消本路由、关闭两端、继续等待下一个 offer
    控制连接结束 → 取消所属路由，按 1、2、4、8、16、30 秒退避重连
    新控制连接就绪后重置退避，并重新上报网关信息
```

## 3. 网关鉴权

```text
ForwardGatewayHost(入口, 连接)
  握手单独限流和计时，TLS、升级、首轮认证总预算 10 秒
  TLS 1.2/1.3 要求客户端证书，验证双方有效期与私钥持有证明
  controllerId ← SHA-256(内层控制端叶证书 DER)，忽略所有远端自报身份
  若入口为 pins，常量时间核对本地白名单，空名单拒绝所有客户端
  复用 OriginalTlsGateway 的升级检查
    仅 GET /original HTTP/1.1，头部小于 8192 字节，无 Origin
    LAN 的 Host 必须匹配本入口 IP 和端口，反向 Host 必须匹配上报的 DNS SAN 和端口
    禁止通配符或 CN 兜底
    校验 WebSocket 版本、Upgrade、Connection、Key，拒绝重复头和请求体
  原子预留共享会话名额，满额则关闭本次连接，所有出口在 finally 归还一次
  按入口分派
    pins → 不发 challenge，直接进入已授权分支
    relayGrant 或 reverse →
      以 host.pfx 连接 /grants/watch，发 grant.watch(controller=controllerId)
      首次收到 grant.active 后持续读取，失败立即取消同一连接的所有任务
      分别生成两个独立的 32 字节随机数，编码为无填充 Base64URL
      发 gateway.challenge(protocol=1, challenge, forwardChallenge)
      仅收一次 gateway.authenticate(token, forwardToken)
      验证 token 的 typ、七字段、签名、sub、aud、challenge、时间和 original.control
      主凭证无效 → 关闭
      调用 VerifyPluginScope(forwardToken, controllerId, forwardChallenge, "port.forward")
      转发凭证缺失或无效 →
        回 gateway.ready(protocol=2, portForward=false, forwardOnly=false, pluginChannel=false)
        结束连接，供现有客户端显示权限提示，绝不分配 Peer
      复查 watch 仍活跃，期间取消则禁止进入 ready
  发 gateway.ready(protocol=2, portForward=true, forwardOnly=true, pluginChannel=false, rttProbe=true)
  不下发 account，不启动 gateway.renew，不接受 gateway.renewed
  进入等待 offer 状态，超时或断线统一清理
```

## 4. 信令与数据通道

```text
信令循环(入口, 已认证身份, 取消源)
  单读者接收 UTF-8 文本，单写者串行发送，JSON 必须含 type
  单条 ≤ 131072 字节，data 为非空字符串且长度 ≤ 65536，id 长度为 1–128
  仅 offer 和 ice 需要 data，最多接收 512 条业务信令
  等待首个 offer 最多 15 秒，已建链后不因没有业务流量而退出
  按状态和 type 分派
    等待 + rtc.original.offer →
      forwardOnly 不是布尔 true → 回 operation.error(id, error="forward_only_host") 并结束
      仅接受数据通道 SDP，拒绝音视频轨。固定 id，禁止开启插件和原厂通道
      LAN → 绑定本入口网卡，stun 置空，不领票，校验 SDP 及后续候选仅限 LAN
      公网直连 → 按已配置 Relay 或 STUN 选实际出站地址，使用本机指定 STUN
      公网要求中转 →
        仅当入口为 reverse、allowTurn=true 且本机允许 TURN 才继续
        用已认证 controllerId 调 RelayTurnClient.RequestAsync，宿主不强制 tcp
        按返回的 TURN 地址选出站网卡，设置 relay-only，领票失败即结束
      创建 OriginalTunnelPeer(bind, port=0, stun, reply, 会话取消源, turn,
                               pluginPort=0, enableForward=true, forwardOnly=true)
      映射 rtc.original.offer → Peer.SignalAsync 收到 rtc.offer，原样保留 data 字符串
    协商中或运行中 + rtc.original.ice → 对齐 id，检查候选，再映射为 rtc.ice
    协商中或运行中 + rtc.original.stop → 对齐 id，停止转发，尽力回复 original.stopped
    重复 offer、不同 id、越序或未知消息 → 拒绝并清理本连接
  Peer 回调 → 加回固定 id，按原类型发 rtc.answer、rtc.ice、rtc.state 或 rtc.error
  SDP 和 ICE 保持 JSON 字符串，最多缓存 128 个待应用候选
  保留原 ICE 失败错误码，客户端按自身允许条件重建独立反向路由

转发会话就绪
  客户端创建 Bootstrap → 只接受一个，禁止业务帧
  宿主创建 Discovery → 可靠有序，打开时先发二进制 [2]
  Discovery 收到 [4][8 字节探针] → 回 [5][原样 8 字节]，不发送本机发现包
  宿主创建 ForwardTcp(ordered=true) 和 ForwardUdp(ordered=false, maxRetransmits=0)
  客户端等 Discovery READY 且两转发通道均 open，再应用本地监听规则
```

## 5. 帧、目标和流生命周期

```text
共同帧头 = [op:1B][id:UInt32LE]，每帧为二进制，总长 5–16384 字节
校验目标(host, port, protocol)
  调用 ForwardTargetPolicy.IsAllowed 取得归一化 IP，不做 DNS 解析
  拒绝非法地址、元数据、定向广播和本进程网关监听端点
  IPv6 链路本地仅按本机选定的网络接口确定作用域，不能由远端任意指定
  依次检查 loopbackOnly、allowedCidrs、allowedPorts，任一不符即拒绝
  后续建连和发送只使用已校验的 IPEndPoint

ForwardTcp 按 streamId 分派
  1 OPEN_REQ → 读取 UTF-8 JSON {host, port}，校验目标
    原子预留唯一 streamId 和 TCP 名额，含连接中的流，最多 64
    限时 8 秒连接目标，取消或已释放的预留不得再次加入流表
    成功 → 先发 2 OPEN_OK，再启动双向读取
    失败 → 发 3 OPEN_ERR，载荷为固定 UTF-8 错误码，释放本次预留
    错误码包括 invalid_target、target_rejected、limit_reached、duplicate_stream、connect_failed
  超长 OPEN 返回 invalid_target。已有流若收到空 DATA 或超长 DATA，只重置该流
  4 DATA → 每帧 1–16379 字节，按序写入该流有界队列，单流至多 128 块
  5 FIN → 排空该方向待写数据并半关闭，保留另一个方向，双向完成才回收
  6 RST → 取消该流的连接或收发并关闭，不反复回发 RST
  目标 EOF → 发 FIN，单流队列溢出、写失败或发送超时 → 关闭该流，尽力发 RST
  发送等待合计上限 15 秒，可靠数据不可静默丢弃后继续同一 TCP 流

ForwardUdp 按 flowId 分派
  1 C2H → [帧头][地址字节数:1B][UTF-8 地址:2–64B][port:UInt16LE][载荷:0–16000B]
    每包校验长度和目标，超限或非法直接丢弃
    新流原子预留名额，最多 128，绑定首个合规目标，禁用广播
    存量流只发送到相同的已验证端点，每流单个发送任务，最多排队 8 包
  2 H2C → [帧头][载荷:0–16000B]，仅接受对应目标的回包
    过大、背压或来源不符则丢弃，不刷新非法包的活跃时间
  3 CLOSE → 释放指定流，可重复处理
  每 10 秒用单调时钟回收空闲超过 60 秒的流，允许 CLOSE 丢失
```

## 6. 取消与回收

```text
会话监督
  动态模式 → 仅使用已建立的 watch，未建立时拒绝会话。每次等 grant.active 最多 12 秒，关闭、异常消息或超时都撤销本次授权
  所有入口 → 到达任一相关证书的有效期终点即停止相应会话
  静态模式 → 每秒复查名单，删除指纹或名单损坏即停止相应会话
  WSS → 维持读取，显式设置 PING 间隔和 PONG 超时，初值 20 秒和 10 秒
  RTC → 短暂 disconnected 等待恢复，failed 或 closed 立即收尾
  任一终止条件成立 → 仅第一个调用者执行清理，其余等待同一次完成
    标记 closing，停止接受新帧并取消所有进行中的目标连接
    关闭已有 TCP/UDP socket、Peer、watch 和所属信令连接
    等待流任务、空闲清理器及信令任务退出，释放 Peer 和引用，由网关 finally 归还名额
    服务只记录受控的错误类型与入口，运行快照仅含时间、入口状态及计数，不保存业务载荷或握手材料
```

.NET 的 [WebSocketCreationOptions.KeepAliveTimeout](https://learn.microsoft.com/en-us/dotnet/api/system.net.websockets.websocketcreationoptions.keepalivetimeout?view=net-10.0) 默认不会等待对端 PONG。实施时需验证静默连接、实际丢网和显式撤权三种情况。

## 7. 本机发布与回归

```text
publish-linux(rid 列表，默认 linux-x64 与 linux-arm64)
  仅接受支持的架构，使用独立临时目录
  各架构用 .NET 10 Release 自包含发布，关闭裁剪，保留调试符号在构建机
  在临时目录更新架构锁，比对基线依赖版本和内容哈希，收集运行时及依赖许可，统一无扩展名许可的文件名
  打入 systemd 用户模板、使用说明并校验 ELF 架构
  生成 tar.gz 和独立 SHA-256 文件，只写入本机构建产物目录
用户服务
  从用户目录执行 vd-server run，UMask=0077，失败重启
  仅写已初始化的专属目录，SIGTERM 后等待清理
回归
  本地临时目录和自签证书，使用真实共享客户端与隔离 Node Relay
  文件边界 → 校验目录、硬链接、FIFO 和重入锁。重复 setup 保留相同身份，错误参数不能覆盖已有配置
  静态鉴权 → 即使指纹在名单内仍拒绝过期证书。错误授权模式不能自动改变连接方式
  通过客户端实际绑定配置构造动态 LAN，验证两种凭证的主体、受众、挑战和有效期，验证停用账号会中断目标流
  签发后未完成鉴权时收回权限，watch 必须关闭等待认证的 WSS，不允许旧凭证恢复
  暂停测试 Relay，检查授权监听先撤销活动连接，反向控制心跳超时后进入离线，恢复后重新上报元数据
  静态 LAN 与公网共用同一控制端证书做隔离测试，静态许可不授予公网权限，目录停机时 LAN 可持续收发
  分别验证回环端口冲突和不同私网地址与反向监听共用端口，重启 Relay 后检查两台临时宿主各自重新上线
  发布版用同一 CLI 读取状态，以监听端点和真实 Echo 复核启动，用 SIGTERM 复核带流量停止
  仿真环境可显式选择最多八次预热，记录阶段和耗时，首次建立即结束预热。最终连接仍须单次成功，不改变任何生产超时
  选择自测配置（默认 Release，可单独使用 Debug），同一配置内构建并运行，长测期间不替换已加载的程序集
  无出口的隔离私网分别验证 IPv4 RFC 1918 和 IPv6 ULA 的双向转发
  可选的 TURN/TCP 用隔离命名空间与临时 coturn，只允许测试私网，核对真实选中候选对与转发数据
  回退测试 → 目录只先发 UDP 凭证且允许 TCP 回退，隔离网卡 UDP 不响应，重建路由后验证两端选用 TCP 凭证和实际数据
  TCP 背压 → 创建两个真实回环连接，缩小目标接收缓冲区，首个目标始终不读
    控制端按 DataChannel 排队量限速发送合法 DATA，等候慢流收到 RST
    在已有的第二个流发送标记，逐字节核对目标收到的请求和原路返回的应答，双方半关闭并消费 FIN 后再跑下一用例
    在同一会话继续检查 64 条 TCP 和 128 条 UDP 名额，复核慢流已释放
  限流混合负载运行 30 分钟，每次重新鉴权，100 轮均在真实目标端检查撤权
    网关握手超时 -> 只记阶段与时长，30 秒内合并。主动断开、正常撤权或停服不记作握手超时
    记录当前轮次和测试阶段。若清理也失败，保留原始故障并单独报告退出异常，不放宽时限
```
