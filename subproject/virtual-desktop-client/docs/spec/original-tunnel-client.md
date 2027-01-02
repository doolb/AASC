# 原协议 UDP 聚合客户端伪代码

```text
反向信令 = 已授权控制端连接受信 Relay → 请求宿主单次路由 → 流内部验证宿主证书及客户端证书 → 现有网关授权与 SDP/ICE → 优先两端 UDP；原局域网直连不使用此路由
```

```text
连接选择 = 旧插件 / 旧局域网原协议 / 新认证 UDP 聚合 → 明确选择且保留旧入口
授权网关 = 加载临时客户端证书 → 验证网关证书指纹、名称、有效期 → 需要时向受信 Relay 请求绑定当前挑战的短期凭证 → 校验协议版本并启动信令
聚合会话 = 创建 Bootstrap + 可靠通道 → 交换 SDP/ICE → 发现通道 READY → 启动回环动态 UDP 和四路 TCP 端点
发现适配 = 原厂发现或 hello 发往回环动态端口 → DataChannel 报文 → 宿主原厂服务 → 返回相同会话的本地 UDP 请求端
TCP 适配 = 本地单连接接入 → 对应 DataChannel OPEN → 等待宿主 READY → 限速有序双向搬运 DATA → 两方向 FIN 独立清理；任一方向抛错立即取消另一方向避免挂死
媒体积压 = Video 队列满或 DataChannel 出站水位超时则丢弃媒体数据，等待后续关键帧恢复；Audio 队列满或出站水位超时则丢弃最旧/当前完整包；Discovery/Control/Input 或 READY 前控制数据仍然报错
Input 诊断 = 仅记录通道注册、READY、首包长度、累计包数、队列溢出时 READY/TCP 状态和队列计数；不记录输入载荷；诊断完成前 Input 仍不丢包
原协议视频与测速启动（WPF / Android 统一） =
  若 tunnel != null 且 !encrypted 且 tunnel.InputBitrateCapSupported → 在连接四路 TCP 前调用 tunnel.EnableInputBitrateCap(true)（Input 通道以 OPEN(8) 请求宿主 1 MiB 测速限流；旧宿主或加密流自动回退 OPEN(3)）
  四路本地 TCP READY 后：
    1. 后台任务调用 NetDataClient(38820/Input).TryMeasureBitrate(out int bps) 完整消费宿主下发的测速载荷（取消时调用 data.Disconnect() 解除阻塞，记录脱敏 ok/bps）；完成后再在锁内初始化 InputBridge 并补齐已收到的显示 Bounds，保证不对 NetDataClient.Stream 并发读写
    2. 同步立即在独立通道执行单次 StartReceiving、设置公网码率/帧率与 MeasuredBandwidth（Messaging 38810）并发送 ForceKeyFrame，避免慢速 TURN 消费测速流期间触发宿主超时断开
    3. WPF 控制面 `video.start` 若此时尚未呈现首帧则补发一次 ForceKeyFrame，不重复调用 StartReceiving
    4. Android DirectSession 将 OriginalTunnelClient.Diagnostic 回调接入 Android Log（tag=VDClient，前缀 `[Tunnel] `），与 WPF 输出同口径五通道摘要
失败清理 = 认证失败 / 数据异常 / 断线 / 用户退出 → 停止会话并释放输入、套接字、证书、工作任务 → 不自动降级到未认证路径
WPF 播放 = 动态 UDP 端口用于发现与 hello + 动态 TCP 端口用于原厂四通道 → 复用 DirectRemoteSession 与原窗口播放
WPF 反向入口 = 显式选择反向 Relay → 发起连接前锁定表单并快照连接模式/地址/端口/凭据 → 校验 Relay 地址和设备身份 + 读取本机证书 + 使用用户填写的网关证书名称与指纹 → ReverseRelay 选项传入认证隧道 → 发现使用本机回环；不要求宿主 IPv4，不绕过证书名称校验
共享隧道依赖 = 显式引入 HTTP 消息调用类型 → WPF 和 Android 编译同一套反向信令代码
WPF 原有入口 = 未选择反向 Relay → 按旧规则验证宿主 IPv4 与网关端口 → 直连及现有聚合保持原行为
Android 聚合入口 = 用户选择 PFX + 会话内输入密码与受信指纹 → 内存加载证书 → 认证网关和可选 Relay → 动态端点适配原生发现、hello 及四路 TCP → MediaCodec/AudioTrack 原窗口播放 → 退出回收证书与套接字
Android 旧直连 = 原有入口 + 原有 UDP/TCP 端口 → 不使用新凭证、不依赖 Relay/STUN → 原生命周期和输入处理
```

```text
公网视频诊断 =
  连接阶段记录 Relay/ICE 最终路径（含统一代码 udp-direct / turn-udp / turn-tcp）、五个 DataChannel 的 dcId/label/localPort/READY 相对时间与四路本地 TCP accept/READY 相对时间
  → 统计五通道（Messaging/Input/Video/Audio/Discovery）收发包数、累计字节、首包/首数据包长度、最大包长度、最近收包时间与丢弃计数，每 2 秒及失败/断开前输出单通道短行摘要（单行不超过 240 字符）
  → 记录原协议客户端端口映射、单次 StartReceiving、ForceKeyFrame 发送原因、Audio 首包、Video 通道首包/累计转发字节、原厂 FormatChanged/FrameReceived/SliceReceived/IDR
  → 记录播放器队列高水位、MF ProcessInput/ProcessOutput 结果、解码输出和 Present
  → 失败时记录固定阶段、耗时和异常类型，不记录地址、令牌、信令正文或任何数据包载荷
```

```text
视频启动 = 配置公网码率/帧率 → 启动 NetVideo/NetAudio 接收 → 发送 ForceKeyFrame
  → 只有 FormatChanged 后接受有效尺寸的视频样本
  → 首包 40 秒、首帧呈现 15 秒分别失败；断开后保留失败原因并允许重新连接
```

## Android 与 WPF 聚合设置

```text
进入聚合表单 = 有原厂账号 → 允许地址为空 → 只在有效地址时更新原有直连偏好
普通连接 = 核验宿主 IPv4 → 使用原直连或直接聚合网关
反向连接 = 显式选择 → 以回环地址适配原厂客户端 → 强制有效网关证书名称、WSS /devices、目录指纹与宿主身份
聚合设置 = 快照地址、网关端口与指纹、目录三元组及 STUN → 校验后加载 PFX → 证书交给原有隧道
取消准备 = 断开、离开或失去有效 Surface → 取消读取、清理敏感缓冲及证书 → 不启动会话
反向统计 = 跳过回环 ICMP → 上报空 RTT，保留实际帧统计
```

```text
构建 Android = 默认原包名及 provider → 显式 VdTestProfile 才设包名 .validation 与对应剪贴板 authority → 核对清单及签名 → 空闲时独立安装
```

```text
路径 = 读取 NominatedEntry → 未确定时报未知 → 任一候选为 relay 则标记 TURN，否则为 UDP 直达 → 与信令模式分别显示
```

```text
诊断 = 仅在显式提供回调时报告候选类型、协商阶段、已知错误类别 → 不记录原始候选、令牌或 SDP
```

```text
准备 ICE = 先通过网关认证 → 按本次快照协商直达或强制中转 → 每次重建先释放旧路由并重新配对、认证 → 仅中转轮次申请绑定当前配对的临时服务器
发送 offer = 仅回退时发送允许中转标志，不转发凭证 → ICE 自行选择可达候选对 → 显示实际类型
```

```text
本次尝试 = 强制中转 ? TURN : 直达
剩余直达重试 = 入口允许重试 且 反向连接 且 未允许中转
每轮为独立会话，记录本轮地址族、候选类别和 ICE 是否曾经连通
收到有效 answer 后等待 ICE，若已连通则不再重试或切换，后续媒体握手和通道超时各自报错
若等待 ICE 超时、连接失败或宿主明确报告 original_ice_disconnected
    仅在本轮未取消、已应答且 ICE 从未连通时按 ICE 失败处理
    脱敏诊断记录轮次、路径、应答后检查耗时、本轮总耗时和固定原因。仅保留地址族和候选类别，不记录原始地址、候选、身份、令牌或 SDP
    直达且还有重试 → 消耗一次重试，下一轮仍直达
    直达且已允许中转 → 下一轮 TURN
    UDP 中转且目录允许 TCP → 下一轮 TCP 中转
    否则以当前路径的失败原因结束
    先释放旧会话 → 区分提前失败与等待超时 → 可取消等待 800 ms → 用同一组目标和身份重新开始
错误 = 用户取消、证书异常、授权拒绝、其他信令异常直接结束 → 仅交付后的故障通知当前播放器
```

```text
验收构建 = 独立标识 + 剪贴板自动同步缺省关闭 → 指定 mediaOnly 只走直连 → 初次解码提交、每 60 次提交与首次有效音频写入记录计数
正式构建 = 忽略验收探针参数 → 保留原运行行为
```

```text
网关授权 = mTLS 名单 + 凭证验签 + 当前挑战 + 控制端与宿主 + 有效期
若设 relayWatchFile = 核对配置路径、证书和宿主指纹 → mTLS /grants/watch → 只发控制端指纹 → 收到授权后才连本机插件
目录监听 = 限定宿主角色、配额和首包时限 → 检查当前配对 → 每 4 秒重新验证并发送存活 → 换证、移除、降级立即关闭匹配监听
宿主监听 = 等待存活最长 12 秒 → 任意异常、取消或超时终止媒体与信令 → 释放端口
若只设签名 = 旧凭证剩余时间内发随机挑战 → 客户端核对会话后向原目录请求新的凭证 → 网关只消耗当前待答挑战 → 重新计时，逾期断开
纯本机名单 = 不使用目录凭证或监听 → 仍校验证书当前有效且只允许原协议通道
客户端已设目录但没有网关挑战 = 拒绝降级；仅本地名单且未选目录 = 保留原流程
```

## 分项操作授权伪代码

```text
策略 = 从本机私有目录读有界 JSON → 校验版本、标识、SHA-256 格式、过期时间、作用域和唯一性 → 快照
连接 = 按前缀区分委派令牌与历史认证 → 委派仅接受 v2，校验摘要与有效期 → 其他连接按管理凭证和兼容策略 → 失败统一拒绝
能力 = 实际能力与授权范围求交 → 连接初始化仅发送允许的配置和反馈 → 每项请求按类型及 scope 映射所需权限 → 缺少权限返回 operation.error
撤销 = 每秒核对存储和截止时间 → 撤销、换证或策略变更关闭受影响连接 → 现有清理流程释放按键、影音与观察者
错误日志 = 固定阶段、时间戳、错误类型 → 禁止输出原消息、异常正文与认证材料
目录 = 显示宿主在线状态、可见范围与控制授权 → 只读不得代填控制目标 → 连接仍须独立认证
```

```text
目录请求 → 只启动一次 10 秒计时，依次标记建立连接 / 发送 / 接收
若父令牌取消 → 保持取消语义；若自己的预算耗尽 → 安全的目录阶段超时
聚合启动 → 保留 20 秒总预算；报告配对 / 网关 / 挑战与验证 / 准备媒体与信令 / ICE / 发现就绪
超时 → 优先保留后台已记录的原始错误，其余根据固定阶段生成提示；用户主动停止不报告网络超时
后台任务 → 分类信令、候选、发现和固定通道名，失败只报告阶段、经过毫秒和类型
续验 → 只向指定目录申请一次，记录安全的超时阶段，失败交给原终止流程
```

## ADB 真机独立版

```text
脚本 → 显式核对测试目标与时段，检查手机空闲 → 本地随机回环端口与挑战 → 独立包私有一次性标记 → 确认内屏本次活动
活动 → 安全显示，读取私有标记后立即删除，发随机挑战 → 仅在有效期内接收本轮授权账号（内存）和有限的测试模式
会话 → 禁止辅助功能与其他输入 → 复用原协议直连 → 首帧后统计视频提交与已写 PCM 字节、非零情况和播放头，脚本另查当前图层的实际呈现时间戳
允许微移且处于前台 → 原协议一对水平相对事件，无按键与文字，归还输入；不代表宿主实际移动已确认
停止 → 先关本次连接，等待 Released，再按本次约定验证一次重连；失焦、超时、触摸、脚本中断直接释放，不自动重试
结束 → 关闭独立包本次活动、仅回收本次标记与端口，回原桌面，按系统原设定自然熄屏
```

```text
InputBridge 验收计数 → 真实发送返回时若水平或垂直位移非零才递增，立即清空累计量；不记录坐标和输入内容
```

```text
脚本核对专用包 / 设备空闲 / LAN 路由 → 临时目录生成仅本轮有效的服务与设备身份 → 在独立网络及进程空间启动目录、插件和五个模拟服务
外层只在连接手机的本机私网 IP 分配临时 TCP 网关、目录与 UDP 媒体端口 → 按手机私网 IP 过滤 → 转交隔离环境；固定服务端口不得监听真实网卡
ADB 反转单个随机回环端口 → 向独立包私有文件传入一次性随机挑战和回环端口 → 经挑战在内存接收临时证书、网关和目录指纹、目标以及端口
先测错误网关指纹不可进入媒体 → 使用生产表单解析和聚合连接，直接有地址、反向留空 → 认证后核对实际候选为手机到测试机
每轮回环 UDP 发现 / hello → 并行四路 TCP 等待就绪 → 随机回声比对与半关闭 → 回收端口 → 再建连接
失焦、干预、超时、协议失败 → 取消回收，日志只留阶段、错误类别和计数，不记录证书、账号、明文或协议正文
结束 → 退出专用包，核对桌面与临时转发收回、命名空间关闭，仅清理本次随机测试目录
```

```text
已经连接 + ICE disconnected → 标记暂时检查中 → 保持底层保活、原信令和授权续验，队列仍有界
同一连接恢复 connected → 清除暂失标记，返回真实路径 → 既有通道继续传输，不重复创建会话
ICE failed / closed 或信令、数据通道错误 / 撤权 / 主动取消 → 立即执行已有一次性失败和回收逻辑，不等待保活
隔离双 NAT → 发现和 hello 后仅阻断两端 UDP，超过暂失阈值后恢复 → 两侧重回 connected → 原会话四路逐字节与半关闭
同样阻断直至失败 → 确认主动结束且本机适配端口回收
```

```text
测试标记区分普通、手动中转和限制 UDP，测试机临时生成 TURN 密钥，只在隔离空间开通白名单与回退
手动 → 反向直达 → 用 TunnelReconnect 一次性取出连接凭证强制 TURN UDP → 再重建直达
自动 → 同一手机的直达及 TURN UDP 数据报只计数后丢弃 → 分别触发 ICE 超时 → 授权 TURN TCP → 验证选择的中转端点、服务端交换字节和四路回声
保留真实目录、网关、认证、权限、媒体连接与旧回归，测试机和手机网络设置保持不变
```

```text
普通直连 + 空地址 → 留在设备页提示；有账号选择聚合 → 地址允许为空，传到聚合页但不自动连接
进入聚合页 → 反向及授权中转默认关，取消反向或取消允许中转时清除强制标记
开始尝试 → 读取本次口令并清空输入框 → 再校验必填项与地址、证书名称、两个指纹、目标、PFX 选择
地址 / 设置 / 证书无效 → 返回提示，不建立任何网络连接
离开页面、断开、后台 → 取消准备，清除输入框，并保持既有持久设备记录不变
仅限独立包 → 私有一次性标记 → 依次进入两页验证，不打开系统选档器，不触发真实主机访问
```

```text
mTLS 目录列表 → 解析可选 expiresAt Unix 秒 → 已到期和异常时间不进入候选 → 其余显示本地有效期
无截止沿用原有名称与访问等级 → 实际申请仍由目录和宿主核验，不把界面判断当授权
```

## 同域名路径前缀与公网 CA 校验（Relay 443 反代兼容）

```text
路径前缀校验 TryExtractBasePath(url, suffix) =
  仅接受 wss，且无 query/fragment/userinfo
  若 url.AbsolutePath == suffix → basePath = ""
  否则若 url.AbsolutePath 以 suffix 结尾，且前缀严格匹配 ^/[a-z0-9][a-z0-9_-]{0,31}$ → basePath = 前缀（如 /vd-relay）
  其余多段路径、路径穿越或非法字符一律拒绝

端点派生 DeriveEndpoint(source, knownSuffix, targetSuffix) =
  提取 source 的 basePath → 构造同主机同端口（默认 443 省略端口）且路径为 basePath + targetSuffix 的 WSS URI
  - RelayDirectoryClient: /devices 或 /enroll → 支持 /vd-relay/devices、/vd-relay/enroll
  - RelayWebSocketStream: {basePath}/devices → 派生 {basePath}/rendezvous/controller
  - RelayTurnClient: {basePath}/devices 或 {basePath}/rendezvous/host → 派生 {basePath}/rendezvous/ice
  - TunnelSettings: 支持 {basePath}/devices；目录指纹接受 64 位 SHA-256 或（仅公网域名）显式 "ca"

跨平台 TLS 证书加载标志 RelayDirectoryClient.TlsKeyStorageFlags =
  Windows（Schannel 不支持 EphemeralKeySet）→ X509KeyStorageFlags.UserKeySet（非持久化，Dispose 自动释放临时密钥容器）
  Linux / Android（OpenSSL / BoringSSL）→ X509KeyStorageFlags.EphemeralKeySet
```

## 独立「公网」页签、扫码一次性绑定与本机证书管理

```text
一次性绑定码解析 RelayBindUri.Parse(text) =
  仅接受 aasc-bind://v1?relay=...&pin=...&stun=...&token=...
  校验 relay 通过 TryExtractBasePath("/devices")、pin 为公网域名 "ca" 或 64 位十六进制、token 为 32–128 位 base64url、可选 stun 合法

本机公网身份存储 RelayAccountStore(dir) =
  EnsureCertificate() → 若私有目录不存在 device.pfx/secret，则本机生成 ECDSA P-256 自签 X.509 证书（10 年有效期）与 32 字节随机密码，按平台私有保护写盘（Windows DPAPI CurrentUser / Android App 私有文件 0600），严禁保存账号口令或 2FA 码
  BindWithTokenAsync(bindUri, deviceName) → 调用 RelayDirectoryClient.EnrollWithTokenAsync → 成功保存 profile.json（relayUrl, relayPin, stunUrl, account, deviceId, deviceName）
  BindWithPasswordAsync(...) → 调用 RelayDirectoryClient.EnrollAsync → 立即清空口令/动态码并保存 profile.json
  CheckOrPinGateway(hostId, gatewayFingerprint) → 本地 TOFU 记录，首次记录，变更时返回变更提示由用户显式确认后才更新
  Unbind() → 删除 profile.json、TOFU 与本地 device.pfx/secret

Android 独立「公网」页签 =
  UnifiedActivity 底部三页签 → 设备 | 公网 | 转发。活动远控另有返回入口
  切入「公网」时：
    若未绑定 → 展示「扫码绑定本机」（点击才申请 CAMERA 权限并启动 QrScanActivity）、
               「粘贴绑定码」与折叠的「账号口令 + 2FA 手动绑定」表单
    QrScanActivity = 持有 Camera2 回调强引用 + cameraOpening 防重入守卫 → 查询 ScalerStreamConfigurationMap 与 SensorOrientation，按屏幕方向与宽高比选最匹配的 Yuv420888 分辨率 → 按旋转后真实宽高比计算居中 fit-center 的 SurfaceView 尺寸（OnConfigurationChanged 同步重算，避免画面被拉伸或压缩）→ 使用 API 28+ SessionConfiguration + OutputConfiguration 启动预览与 4 帧缓冲 ImageReader → AcquireLatestImage 全程 try/catch 保护 → ZXing.Net TRY_HARDER 同时尝试正色与反色解码；按 scanMode（bind / approve）识别 aasc-bind://v1?... 或 aasc-approve://v1?...
    若已绑定 → 自动加载本机证书并发起 RelayDirectoryClient.ListAsync 刷新同账号电脑列表；提供「允许回退 Relay 中转」开关（默认 false，持久化到 profile.AllowTurnFallback）、「扫码批准新设备加入」按钮（扫码回调按 URI 前缀分发，不再因域名/IP 别名不同阻断弹窗，弹窗展示账号、新设备名、角色及来源提示，并提供 4 位数字输入框要求用户输入新设备屏幕上的 4 位确认码 → 确认后经本机已绑定 mTLS /devices 调用 device.join.approve）以及每台公网电脑卡片上的「删除」按钮（弹窗二次确认 → 调用 RelayDirectoryClient.RemoveDeviceAsync 经 mTLS 删除该同账号宿主机并刷新列表）
    就绪电脑卡片选择「连接」 → 校验 TOFU 网关指纹 → 通过 Intent 传入 Relay 一键模式与当前 allowTurn（默认 false）拉起 MainActivity 自动建立反向 UDP 聚合；原厂 Streamer 账号可选留空，留空时由 OriginalTunnelClient 解析 gateway.ready.account（ResolvedAccount）自动完成原厂发现与握手

WPF 独立「公网」页签 =
  NativeVideoWindow 左侧选择「公网」 → 目录卡片与连接设置宽时分列，窄时顺排
    未绑定时 → 切入页签即自动发起一次 `/join/create` 并在窗口内原生渲染二维码矩阵与 4 位确认码、每 2 秒轮询 `/join/status` 获取一次性 bindUri 后自动完成 BindWithUriAsync（同时保留「重新生成二维码」「取消等待」、粘贴绑定码与高级 Relay/2FA 设置）
    已绑定时 → 自动刷新公网电脑列表，提供「允许回退 Relay 中转」复选框（默认 false，持久化到 profile.AllowTurnFallback）、刷新、一键连接所选公网电脑（AllowTurn 按开关传递）、卡片「更多」中移除电脑（弹窗二次确认后调用 RelayDirectoryClient.RemoveDeviceAsync 并刷新列表）与解绑本机；原厂 Streamer 账户可选留空，留空时使用 OriginalTunnelClient.ResolvedAccount 自动握手

LocalDiscovery.FindAsync(net, address, token, destinationPort = 38850, cancel) =
  Validate(net)
  构造原厂 RSA/AES 发现请求报文 request（进程内锁保护静态 _token 字段）
  socket = new UdpClient(new IPEndPoint(IPAddress.IsLoopback(address) ? IPAddress.Loopback : IPAddress.Any, 0))
  timeout = CreateLinkedTokenSource(cancel), CancelAfter(8000ms)
  同步发送首次 request 到 (address, destinationPort)，再启动后台重发任务（1500ms、3000ms 最多追加 2 次，共 3 次），收到响应或超时即停止
  循环 ReceiveAsync(timeout):
    过滤 RemoteEndPoint.Address == address 且长度 > 128
    RSA-OAEP 解密 48 字节 AES Key/IV → AesStream + DataContractSerializer 反序列化 Computer
    写入 Computer.UdpEndPoint = response.RemoteEndPoint 并返回

Android DirectSession.RunCoreAsync 聚合发现与四路建连 =
  若 tunnel != null:
    address = IPAddress.Loopback
    effectiveAccount 留空时回退 tunnel.ResolvedAccount
  无论直连还是聚合，统一调用：
    computer = await LocalDiscovery.FindAsync(net, address, token, tunnel?.DiscoveryPort ?? 38850, stop.Token)
  若 computer == null:
    抛出 IOException（直连："未找到 Streamer"，聚合："聚合隧道已通但未找到 Streamer"）
  发 17 字节 hello 时，若 IPAddress.IsLoopback(endpoint.Address) 则绑定 (IPAddress.Loopback, 0)
  四路 TCP（Messaging / Video / Audio / Input）统一并行调用 LocalPeer.ConnectAsync：
    目标端口为 tunnel?.Port(name) ?? 默认固定端口（38810/38830/38840/38820）
    先并行发起四路连接再发一次 hello（与 WPF DirectRemoteSession 保持一致），聚合模式再等待 tunnel.WaitForTcpAsync(stop.Token)

OriginalTunnelClient / LocalPeer / 会话低延迟优化 =
  LocalPeer.ConnectAsync 建连后显式设置 client.NoDelay = true
  OriginalTunnelClient:
    通道入站有界容量：Video=2048，Audio=512，Messaging/Input/Discovery=256（拒绝无界缓冲，覆盖公网 SCTP 重传突发与高码率 IDR 关键帧）
    TuneSctpLowLatency（首次进入 connected 或首个通道注册时一次性执行，反射字段不存在或异常时静默跳过）：
      路径：peer.sctp.RTCSctpAssociation → SctpAssociation._dataSender (SctpDataSender)
      _burstPeriodMilliseconds = 2、_rtoMinimumMilliseconds = 200、_rtoInitialMilliseconds = 400、初始 _congestionWindow < 65536 时抬升至 65536
    RunTcp 接入本机回环 TCP 后设置 client.NoDelay = true 与 SendBufferSize = 1 MiB
    SendChannel 出站背压等待：bufferedAmount > 256 KiB 时按 1 ms 轮询等待，最多 10 秒超时
    onconnectionstatechange 收到 failed 时：
      若协商中且应答有效且 ICE 从未连通 → 交给本轮 ICE 失败处理
      否则按原逻辑 Fail(IOException("UDP 聚合连接已断开"))
    SignalLoop 收到 rtc.error / operation.error 时：
      若协商中且应答有效且 ICE 从未连通且 code == "original_ice_disconnected" → 交给本轮 ICE 失败处理
      否则映射完整错误码文案（包含 original_channel_backpressure / original_channel_failed / original_channel_closed / original_already_started / original_signal_failed / rtc_stale_session / HttpRequestException 等，并安全附带白名单详情如 media_busy）
    Audio 通道可选 Opus 解码（AudioOpusSupported && audioOpusEnabled）：
      RunTcp("Audio") 发送 OPEN_OPUS(6) 替代 OPEN(3)
      ReceiveRemote 收到：
        type==6（Opus 帧）→ Concentus IOpusDecoder(48000, 2) 解码为 480 samples（1920 B PCM）→ 按原协议 [Int32 1920][1920 B PCM] 写入本机回环 TCP，并上报压缩包网络字节数给 AudioNetworkBytes
        type==7（静音帧，data[1]=count，1..255）→ 连续写 count 帧 [Int32 1920][1920 B 零字节] 给本机回环 TCP，上报 2 B 网络字节数
        type==0（原始透传）→ 保持原有直接透传逻辑
  WPF NativeVideoWindow / DirectRemoteSession 外网画面修复 =
    NativeVideoWindow.StartVideoAsync：ShowWorkspace() → VideoContainer.Visibility = Visible → Window.UpdateLayout() → 若 video.VideoHandle == 0 则等待 Dispatcher.Yield(Render) 与再次 UpdateLayout() 直到句柄有效再创建 NativePlayback
    NativeVideoWindow.FinishDisconnectAsync：同步将连接/播放失败原因更新到 PublicRelayStatus
    DirectRemoteSession：
      发现完成后若 !encrypted && tunnel.AudioOpusSupported → tunnel.EnableAudioOpus(true)（统计真实压缩音频字节）
      回环 hello 显式绑定 IPEndPoint(IPAddress.Loopback, 0)
      OnFormat 收到新格式后立刻补发 RequestKeyframe()
      MonitorAsync 在开始接收且尚未呈现（PresentedCount() == 0）期间每 2 秒补发一次 RequestKeyframe()，首次呈现即停；暴露 TunnelRttMs 供 WPF Metrics 显示
  公网模式辅助插件通道（2026-12-25 Phase 4A） =
    OriginalTunnelClient:
      ValidateGateway 解析 gateway.ready.pluginChannel → pluginChannelSupported
      发送 rtc.original.offer 时显式携带 enablePlugin = pluginChannelSupported（仅新版客户端与新版宿主双方协商启用第 6 路 Plugin DataChannel，保证旧客户端连接新宿主完全零回归）
      构造时预绑定 127.0.0.1:0 的回环监听器 streams["Plugin"]（WaitForTcpAsync 仍只等待四路核心 TCP，不阻塞旧宿主）
      RegisterChannel 允许 "Plugin" DataChannel；暴露 PluginChannelSupported 与 PluginPort
      RunPluginTcp("Plugin")：仅在 pluginChannelSupported 为 true 且本地连接 127.0.0.1:PluginPort 时发送 OPEN(3) 并桥接 DATA(0)/FIN(1)；Plugin 侧断连或异常仅关闭本地 socket，不触发整条媒体隧道 Fail()
    WPF（DirectRemoteSession + NativeVideoWindow）:
      DirectRemoteSession 暴露 TunnelPluginAvailable、TunnelPluginPort 与 RequestPluginGrantAsync（调 RelayDirectoryClient.GrantPluginAsync）
      NativeVideoWindow.ConnectAsync 成功后：若 tunnelMode && direct.TunnelPluginAvailable → ConnectTunnelAuxiliaryPluginAsync → aux.ConnectWithRelayGrantAsync("127.0.0.1", direct.TunnelPluginPort, direct.RequestPluginGrantAsync, startVideo: false)
      OnAuxiliaryMessage 收到 session.ready 时同步解锁中文输入、文字/图片剪贴板、绝对指针模式，并在 aux.Files != null 时调用 BindFiles(aux.Files)
    Android（DirectSession + MainActivity + MainActivity.Files）:
      DirectSession 暴露 TunnelPluginAvailable、TunnelPluginPort、RequestPluginGrantAsync 及 TunnelReady 回调（隧道建连后触发）
      MainActivity 在 TunnelReady 且 TunnelPluginAvailable 时调用 ConnectTunnelAuxiliaryPluginAsync → aux.ConnectWithRelayGrantAsync("127.0.0.1", port, RequestPluginGrantAsync, startVideo: false)，恢复中文输入、文字/图片剪贴板与绝对指针切换
      MainActivity.Files：OnAuxMessage 收到 session.ready 且 aux.Files?.Enabled == true 时绑定公网「收发文件」面板（挂于控制中心「设备」页），经系统 SAF 选择文档上传/另存下载，且不中断原协议音画

  WPF 双向 < 32 MiB 剪贴板文件复制粘贴（2026-12-25） =
    NativeVideoWindow.ClipboardFiles:
      前置条件：syncClipboard == true 且同时具备 clipboard 与 files.write（上传）或 files.read（拉取）；远端内部复制默认不自动后台预下载，零闲置公网流量浪费
      本地 → 远端：窗口 Activated（或点击「发送剪贴板文件」）→ 校验 Clipboard.ContainsFileDropList() 仅含 1..8 个普通文件且每项及总计 < 32 MiB、无重解析点 → 对内容指纹去重 → 依次发送 clipboard.file.put/write/finish → clipboard.files.commit（记录返回的远端 sequence 为 lastUploadedRemoteClipFileSeq 防回环）
      远端 → 本地：
        窗口前台（IsActive）收到 clipboard.files 元数据 → 仅记录 pendingRemoteClipFiles 并更新状态栏，不自动预下载
        窗口失焦（Deactivated）或失焦后收到延迟到达的 clipboard.files 通知（消除 < 300 ms 切窗竞态）或点击「拉取远端文件」：
          若 pendingRemoteClipFiles 为空且非手动 → 先发轻量 clipboard.files.get 探测远端文件元数据（仅数十字节，无文件则直接返回；若 sequence 等于 lastPulledRemoteClipFileSeq 或 lastUploadedRemoteClipFileSeq 则跳过）
          逐项发 clipboard.file.read 拉取至 %LOCALAPPDATA%\AASC\VDClient\clip-files\<batch>\ 并校验 SHA-256 → 以 DataObject 同时写入 DataFormats.FileDrop 与 Preferred DropEffect(DROPEFFECT_COPY=1) 到本机剪贴板（置 isWritingLocalClipboard=true 防回环）

  公网受控 TCP + UDP 局域网端口转发与无画面轻量模式（2026-12-25 Phase 4B） =
    OriginalTunnelOptions 新增 EnableForward（默认 true）、ForwardOnly（默认 false）
    OriginalTunnelClient:
      NegotiateAsync 收到 gateway.challenge 若含 forwardChallenge 且 EnableForward：并行/顺序调 GrantPluginAsync 获取 forwardToken 随 gateway.authenticate 上报
      ValidateGateway 读取 gateway.ready.portForward / forwardOnly
      rtc.original.offer 携带 enableForward = EnableForward && portForwardSupported, forwardOnly = ForwardOnly && forwardOnlySupported
      ForwardOnly 模式下仅绑定 Discovery（供 RTT 探针）并监听 ForwardTcp / ForwardUdp，不绑定 Messaging/Input/Video/Audio 四路端口、不启动原厂发现收发
      RegisterChannel 识别 "ForwardTcp" 与 "ForwardUdp" 并交给 PortForwardManager（异常严格隔离，绝不触发主隧道 Fail）
    PortForwardStore / PortForwardManager:
      规则模型 PortForwardRule { Id, Name, Protocol("tcp"|"udp"), LocalPort, BindAll(默认false->127.0.0.1), RemoteHost, RemotePort, Enabled }，持久化于本地 JSON
      StartRule(rule)：TCP 启动 TcpListener 接受本地连接并分配 streamId 发 OPEN_REQ(1) → 收到 OPEN_OK(2) 后双向 DATA(4)/FIN(5)/RST(6)；UDP 启动 UdpClient 按本地源端点映射 flowId 发 C2H(1)，收到 H2C(2) 回写对应本地源端点（空闲 60 秒自动清理）
      StopAll() / Dispose()：隧道断开或撤权时立即关闭全部本地监听与活跃流
    WPF（NativeVideoWindow.PortForward + PublicRelay）:
      「公网」页就绪电脑点「仅转发」 → 转到「转发」页 → 启动独立 OriginalTunnelClient(ForwardOnly=true, EnableForward=true) 轻量会话，显示实时 RTT 与端口转发规则管理面板
      远控工作台控制中心「设备」组显示同一份转发规则与统计，可在「转发」页添加规则
    Android（UnifiedActivity.Relay + PortForwardPage + MainActivity）:
      就绪电脑点「仅转发」 → 在 UnifiedActivity 内打开 PortForwardPage → 启动仅转发会话并加载规则，展示实时状态与 RTT，不启动播放器
      转发时手动切页 → 保留连接和表单。停止转发 → 恢复来源或保留用户已切换的页面
      MainActivity 接到 dedicatedForward → 本次远控不重复应用本地规则
    纯 APK 管理员控制台、扫码注册与本机 2FA（2026-12-25）:
      TotpUtility：RFC 4648 Base32 与 RFC 6238 6 位 30 秒 TOTP 计算，支持 otpauth:// 解析与格式化，密钥字节数组使用后 CryptographicOperations.ZeroMemory 清零
      RelayRegisterInviteUri / RelayAccountStore.RegisterWithInviteAsync / SetTotpSecret：解析与生成 aasc-register-invite://v1?...，本地生成 TOTP 密钥与 mTLS 设备证书调用 /enroll account.register，按用户勾选决定是否保存 TotpSecret 到本机私密 profile.json
      UnifiedActivity.RelayAdmin + UnifiedActivity.Relay + QrScanActivity：
        QrScanActivity 绑定模式同时接受 aasc-bind://v1? 与 aasc-register-invite://v1?
        已绑定设备扫到/粘贴 aasc-register-invite:// 直接拦截提示，不弹出注册表单
        本机 2FA 卡片每秒刷新 6 位动态码与剩余秒数，OnPause / OnDestroy 暂停计时器、OnResume 恢复；复制动态码、密钥与恢复码附加 Android 13+ ClipDescription IS_SENSITIVE 标记
        RefreshPublicHostsAsync 同步调用 account.profile，仅 isAdmin == true 时显示管理员控制台（签发/撤销一次性注册二维码、启停普通账号）
  DirectSession / DirectRemoteSession 公网码率与帧率控流:
    局域网直连（tunnel == null）→ MeasuredBandwidth = 100_000_000、DesktopBitrateLimit = 0.17f、DesktopFramerate = 60
    公网 UDP 直达（tunnel != null && !tunnel.Relayed）→ 默认 6 Mbps / 30 fps（MeasuredBandwidth = 6_000_000、DesktopBitrateLimit 按线性曲线不低于目标码率）
    公网 TURN 中转（tunnel != null && tunnel.Relayed）→ 默认 2 Mbps / 30 fps（MeasuredBandwidth = 2_000_000、DesktopBitrateLimit = 0f）
    最低支持 1 Mbps（SharedMobileSettings.MeasuredBandwidth 下限为 1_000_000 bps）；设置 MeasuredBandwidth 时若单例当前值等于目标值，先置 0 再设目标值确保触发 OnPropertyChanged 通知宿主
    公网聚合模式保活循环不再每 10 秒强发 ForceKeyFrame()（仅保留建连首帧请求），局域网保留原定时行为
    Android DirectSession.SetStreamQuality(bitrateMbps, framerate) + MainActivity 画面/声音面板实时切档：
      支持 1M/30fps（最低）、2M/30fps（中转默认）、4M/30fps、6M/30fps（直达默认）、10M/30fps、12M/60fps，无需重连直接通过 SharedUserSettings / SharedMobileSettings 同步宿主
  Android DirectSession 低延迟解码与渲染:
    OnFormat 配置 MediaCodec:
      始终设置 MediaFormat.KeyPriority = 0（实时解码优先级）
      若 OperatingSystem.IsAndroidVersionAtLeast(30) 且 decoder.CodecInfo.GetCapabilitiesForType(mime).IsFeatureSupported(FeatureLowLatency):
        尝试设置 MediaFormat.KeyLowLatency = 1 并 Configure；若厂商解码器抛异常则 decoder.Reset() 并回退仅带 KeyPriority = 0 的标准 Configure
    OnVideo 时间戳采集:
      先完成 Stream.ReadExactly(bytes) 接收完整帧体，再采集 queuedTicks = Stopwatch.GetTimestamp() 传入 videoClock.Next(queuedTicks) 与 QueueInputBuffer，确保解码耗时不混入网络收帧时间；同时更新 lastQueuedTicks 并释放 frameSignal
    RenderAsync:
      每次循环排空所有 DequeueOutputBuffer(info, 0) >= 0 的就绪输出帧
      活跃等待策略：若距 lastQueuedTicks 不超过 25 ms（或本轮刚排空出帧），异步等待 frameSignal 至多 1 ms；空闲时等待至多 5 ms 兜底

Android DirectSession 真实错误透出 =
  OriginalTunnelClient 失败回调与 Listen 接收回调触发 stop.Cancel() 前，通过 Interlocked.CompareExchange 写入首个 failureReason
  RunAsync 捕获 OperationCanceledException 时，若 !disposed 且 failureReason != null → 优先抛出 failureReason（不再显示 "A task was canceled."）

隧道 RTT 探针与 APK 帧延迟指标 =
  OriginalTunnelClient:
    Discovery 通道就绪后启动后台 ProbeRttLoop：每秒向 Discovery DataChannel 发送 9 字节帧 [4, LittleEndian(Stopwatch.GetTimestamp())]
    Discovery 通道 onmessage 收到 bytes.Length == 9 && bytes[0] == 5（Pong）时：
      直接用单调时钟计算 (Stopwatch.GetTimestamp() - sentTicks) * 1000.0 / Stopwatch.Frequency，过滤异常值（0..60000 ms），更新 TunnelRttMs（不进入 Discovery UDP 队列）
  PerformanceMonitor:
    支持可选外部 RTT 读取回调 rttProvider（聚合模式优先返回 tunnel.TunnelRttMs，直连沿用 ICMP Ping）
    新增 AddEncodeTime(double encodeMs)，1 秒统计窗口输出均值 encodeMs（同步保留原有 decodeMs、fps、rtt、mbps）
  DirectSession / MainActivity:
    OnVideo(Metadata) 读取 FrameMetadata.EncodeTime（合理范围 0..500 ms）传给 monitor.AddEncodeTime
    MainActivity metricsView 显示：
      第 1 行："{codec} · {fps:F1} fps · 帧延迟 {frameLatency}（编码 {enc} · 网络 {net} · 解码 {dec}）"
        其中单向网络 = rtt / 2.0，帧延迟 = 编码 + 单向网络 + 解码（任一关键项未知时按已有项标注或显示未知）
      第 2 行："{route} · 网络 RTT {rtt} · 码率 {mbps:F1} Mbps"
```

### WPF 播放诊断伪代码
```text
收到合法 Video 数据块 → 原子累加负载字节
收到格式 → 保存宽高并请求关键帧
收到有效样本 → 区分整帧与切片，统计 Annex-B IDR
开始接收后每两秒 → 尚未呈现且仍在启动期则请求关键帧
解码输出 → 累加解码数
每秒 → 工作台显示各阶段快照，首次呈现前异步记录
断开 → 记录最终快照和失败类别，重置指标，工作台展示失败原文
日志 → 仅写固定字段和计数，达到 1 MiB 轮换一份，失败不阻塞播放
```

```text
离线探针(mode=off) → LocalVideoReplay 投喂 fMP4 → NativePlayback → CreateVideoProcessorEnumerator
若 Wine 跟踪记录 stub 且返回 E_NOTIMPL → 记为本机呈现接口不可用，不推断公网状态
```

## 2026-12-26 · 仅转发 LAN 入口

```text
WPF 左侧或 Android 底部选择「转发」打开局域网直连 → 不进入公网刷新或入网流程
  静态模式通过 lan-forward-identity 保存独立控制证书，可在无公网账号时复制其指纹
  目录模式从 relay-identity 只读加载当前绑定，校验设备 ID 匹配，缺少时提示先绑定
仅接受私网或回环 IP、端口、固定网关证书指纹，关闭 TURN、清空 STUN
  离线 → Relay=null，HostId 为空，ReverseRelay=false，期望 gateway.ready
  目录授权 → 使用已绑定的同源目录、设备证书和指定宿主 ID，ReverseRelay=false
  已有公网入口 → 使用原来的设备选择和指纹检查，ReverseRelay=true
共享 ForwardOnlyConnection 按快照调用 OriginalTunnelClient(EnableForward=true, ForwardOnly=true)
  直连仅转发时明确关闭 WSS 系统代理，取消时丢弃旧尝试的连接结果
  就绪后加载本地规则，断开时释放监听、证书和关联任务，禁止过期异步回调影响新会话
```

## 2026-12-28 Windows 公网六轮直达

```text
Windows 公网设备卡 → 标记 WindowsPublic
仅直达且允许重试 → 上限 = WindowsPublic ? 6 : 2
收到应答且 ICE 从未连通且未取消且轮次小于上限 → 释放旧会话 → 提示下一轮/上限 → 可取消等待 800 ms → 重新配对
证书或授权拒绝、已连通或用户取消 → 不重试
Windows 普通用户失败 → 仅提示检查 UDP 网络
```


## 双栈 OfficeTransport（pion/ice/v4 + QUIC）通用隧道与反向端口转发

```text
统一通道抽象 ITunnelChannel =
  Label, IsOpen, BufferedAmount, Send(byte[]), OnMessage(byte[]), OnClose()
  实现 1: SipsorceryTunnelChannel（包装既有 RTCDataChannel，保持旧宿主与未安装 OfficeTransport 环境 100% 兼容）
  实现 2: QuicTunnelChannel（映射到 OfficeTransport 独立单向 QUIC 流，通道号 30..37）

双栈 QUIC 隧道协商（OriginalTunnelClient，覆盖完整原协议、仅端口转发与手机 ADB 公网转发）=
  gateway.ready 附带可选 quicTunnel: true
  若 quicTunnel == true 且 OfficePeer.Installed == true：
    启动 OfficePeer（mode="tunnel", server=false, relay=attempt!=Direct, url=turn?.urls ?? stun）
    OfficePeer（Go pion/ice/v4）同时收集全部 IPv4 + IPv6 全局单播 host 及 STUN srflx 候选（允许中转轮次仅收集 relay）
    → 发送 rtc.original.offer { id, data: localCandidatesJson, transport: "quic", allowTurn, turnTcp, enablePlugin, enableForward, forwardOnly }
    → 接收宿主 rtc.answer { id, data: remoteCandidatesJson } 并交给 OfficePeer
    → 等待 OfficePeer 输出 OfficeRecord.Connected（OfficePath: Local, Remote, IPv6, Relayed, SameHost）
    → 按需打开对应 QuicTunnelChannel（30=Messaging, 31=Input, 32=Video, 33=Audio, 34=Discovery, 35=Plugin, 36=ForwardTcp, 37=ForwardUdp）
    → PathLabel 汇报真实双栈路径（含 IPv6/IPv4 与 QUIC 标识），后续业务/Discovery/PortForward 帧格式与既有协议完全一致
  否则：沿用既有 SIPSorcery WebRTC 协商与 Trickle ICE 路径

双向（正向 + 反向）TCP / UDP 端口转发（PortForwardStore + PortForwardManager + WPF/Android UI）=
  PortForwardRule 新增 Direction = "forward"（默认，兼容旧 JSON）| "reverse"
  校验规则：
    forward: LocalPort ∈ [1024, 65535], RemotePort ∈ [1, 65535], RemoteHost 为宿主回环或私网 IP
    reverse: RemotePort ∈ [1024, 65535]（远端监听端口）, LocalPort ∈ [1, 65535]（本地目标端口）, RemoteHost 字段复用为本地目标 IP（默认 127.0.0.1，须满足 IsAllowedTargetIp）
  反向 TCP（ForwardTcp 通道操作码 10..19）：
    规则启动 → 分配 listenId，发送 RevListenReq(10, listenId, { protocol:"tcp", port:RemotePort, bindAll:BindAll })
    → 10s 内等待 RevListenOk(11) 或 RevListenErr(12)（超时提示宿主不支持反向转发，请更新宿主）
    → 收到 RevTcpAccept(14, streamId, 4B listenId) → 校验规则运行中 → 连接本地 (LocalTargetIp, LocalPort)
    → 成功回发 RevTcpAcceptOk(15) 并启动双向拷贝（RevTcpData(17) / RevTcpFin(18) / RevTcpRst(19)），失败回发 RevTcpAcceptErr(16)
    → 规则停用/删除/断开时发送 RevUnlisten(13, listenId) 并关闭全部关联流
  反向 UDP（ForwardTcp 控制 10..13 + ForwardUdp 数据 10..12）：
    规则启动 → 发送 RevListenReq(10, listenId, { protocol:"udp", port:RemotePort, bindAll:BindAll }) 等待 RevListenOk/Err
    → 收到 RevUdpH2C(10, flowId, 4B listenId + payload) → 按 flowId 建/复用本地连接式 UdpClient 发往本地目标，收包经 RevUdpC2H(11, flowId + payload) 发回宿主
    → 60s 空闲或停用规则时清理 flow 并发送 RevUdpClose(12) + RevUnlisten(13)
```
