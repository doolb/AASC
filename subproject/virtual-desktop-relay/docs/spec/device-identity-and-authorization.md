# 设备管理与认证授权伪代码（设计草案）

```text
认证发现 = 双向 TLS 证书身份 → 已登记设备 → 目录授权过滤 → 仅返回有权查看的宿主
签发连接凭证 = 授权控制端证书 + 宿主身份 + 当前网关随机挑战 → 查询有效授权 → 短期用途/身份/挑战声明 → Relay 私钥签名 → 加密连接返回
宿主连接认证 = 管理员启用 Relay 授权模式 → 生成每连接随机挑战 → 控制端提交凭证 → 固定 Relay 公钥验签 + 本地证书名单 + 证书身份/目标/挑战/用途/期限校验 → 成功后连接本机插件 → 单连接只接受一次认证
权限撤销 = 目录删除授权 → 后续签发拒绝 → 已签凭证至过期仍可使用 → 已建立会话不自动终止
```

以下后续流程为拟议方案，上方短期连接授权已实现；具体流程、冲突处理、离线边界与验证见 [设备管理与认证](../design/device-identity-and-authorization.md)。

```text
身份主体 = 用户身份 + 客户端设备身份 + 宿主设备身份 + 会话身份 → 分离管理账号登录、设备所有权和单次访问授权
设备密钥 = 设备本地安全密钥存储生成非对称密钥对 → 私钥不上传 → 公钥指纹成为已绑定的稳定设备身份 → 更新地址不改变身份
首次配对 = 本地明确开启短期配对 + 受信任渠道核对宿主公钥指纹 → 客户端提交公钥 → 宿主本地确认并验证双方显示信息 → 写入宿主本地授权表 → relay 可同步元数据
可信管理 = 所有者登录 relay → 按权限查看设备、共享对象、在线与审计状态 → 配对和授权修改须经宿主或已信任管理密钥确认 → relay 签名消息不单独构成宿主批准
在线连接 = 客户端验证宿主稳定公钥 + 双方证明持有对应设备私钥 → 宿主检查本地授权表及授权版本 → 认证安全信令绑定会话标识、双方身份、权限、随机挑战、过期时间和 SDP/DTLS 指纹 → 会话按最小权限执行
局域网离线 = relay 不可达 → 查询宿主和客户端本地可信设备缓存 → 本地双向认证 + 缓存策略与有效期校验 → 允许已配对会话或明确拒绝 → 音视频及控制直连、不访问 relay
信令中转 = relay 验证用户与设备会话且限定目标/频率/有效期 → 仅转递被授权且被对端身份签名的会话描述与候选 → 对端独立验证授权与 DTLS 指纹 → 无权通过本机回环免认证代入任意控制者
权限检查 = 根据目标、用户、设备、权限与策略版本计算授权 → 逐命令和数据通道检查查看/输入/剪贴板/文件/电源/管理 → 默认拒绝未授权动作 → 成功或失败仅记录脱敏审计
撤销 = 受权管理员签名撤销目标身份或授权 → relay 阻止新会话并推送版本 → 在线宿主原子更新本地表、终止相关会话并释放输入 → 离线宿主在重新同步前按已配置离线窗口执行并明确显示延迟
恢复 = 设备丢失或密钥轮换 → 受信任管理方式撤销旧身份 → 本机或可信管理设备重新配对新公钥 → 旧授权不可因改名、重装或复制地址自动继承
能力兼容 = 原协议账号与旧 Token 仅在旧局域网兼容路径受限使用 → 新 relay 不接收原厂密码、系统登录密码或旧明文 Token → 禁止直接代理宿主回环免认证入口
配置与查询 = type=config.set → 宿主校验/持久化 → config.current 权威广播 → 断线重连补发；设备列表为带权限的业务查询 → 不建立重复的 HTTP 配置保存接口
```

## 第一阶段：本地证书设备目录（已实现；宿主操作授权待实现）

```text
启动 = 读取显式指定的服务端证书/私钥与管理员证书指纹 → 默认仅绑定 127.0.0.1 → 加载权限受限的持久目录 → 启动 HTTPS/WSS → 不开启代理或公网服务
TLS 连接 = 客户端使用证书完成 TLS 私钥持有证明 → 计算客户端证书 SHA-256 指纹 → 校验证书有效期 → 匹配管理员指纹或已启用设备表 → 未匹配拒绝
管理消息 = 管理员发送 type + id → 注册、重命名、删除设备及查询/修改目录可见授权 → 校验身份、名称、角色和授权参数 → 原子持久化 → 返回操作结果；删除后关闭受影响的设备会话
设备在线 = 已登记设备建立 WSS → 替换同身份旧连接 → 不信任设备自报在线状态 → 断开/过期后删除在线状态
局域网地址 = 已登记宿主连接后发送内网 IPv4 地址与插件端口 → 临时绑定到当前连接 → 仅向被授权可见的设备返回 → 断线删除；地址仅供后续连接候选，不构成宿主身份或控制授权
设备查询 = 管理员返回完整目录 → 控制端仅返回有明确授权的宿主 → 宿主仅返回自身 → 字段仅含设备标识、名称、角色、连接状态与更新时间
授权检查 = 授权表按控制端指纹与宿主指纹绑定查看权限 → 每次列表查询重新计算 → 撤销立即从目录中消失；该目录权限不授予宿主控制权
退出 = 拒绝新连接 → 关闭 WSS 和监听 socket → 完成/中断有界写入 → 保留证书和持久数据
```

此阶段 WPF 仅接入证书目录查询并将地址填入旧连接表单；不实现远程代理、数据转发、用户账号登录、宿主本地权限控制或跨 NAT。它们保留在总体任务中，不以目录访问授权代替宿主操作授权。证书由管理员在可信渠道登记，使用说明见 `docs/usage/local-directory.md`。

```text
加载授权 = v1 旧记录 → 沿用 original.control；v2 → 强制校验 access，拒绝重复或未知项
设置授权 = 管理员 + 登记的控制端与宿主 → 明确 access 或保留原级别 → 原子写入 → 降级和撤销时断开反向路由
查询目录 = 登记的控制端 → 只列出自己和被授权的宿主 → 返回对应 access
签发与路由 = 核实双端角色 + 权限为 original.control + 配额未用尽 → 允许签发或路由配对，配对前再次核验
设备换证 = 管理员核实新指纹 → 拒绝重复或管理员身份 → 复制原角色、名称与授权 → 落盘成功后关闭旧设备在线连接与路由
限额 = 单调时钟 + 有界来源表 + 固定时间窗 → 过量放弃或返回限流 → 新窗口清空计数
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

```text
加载签名私钥 = 拒绝链接和超长文件 → Unix 检查无组与其他用户权限 → 生成 RSA 私钥实例
```

```text
管理员 device.permission.set → 新授权可选 expiresAt 正整数 Unix 秒 → 必须晚于当前时刻
更新已有权限未填截止 → 保留原截止，过期项须显式提供新截止或先撤销再重新授权
旧目录 v1 / v2 按原含义读取并拒绝未声明的限时字段；含限时项写 v3 → 旧服务拒绝载入
控制端查询 → 到期项不返回设备及地址；管理员列表保留截止以便审计；换证保留已设截止
连接授权 / 反向配对 / 附加 / 转发 / 中转申请 → 每次以当前时刻核查权限
签发截止 = min(原凭证截止，配对截止) → 剩余无效拒绝；TURN 少于 30 秒拒绝
活动反向路由与宿主监听分别登记有限订阅 → 授权变更与定时到期复查，撤销或到期主动关闭，移除订阅
释放前检查旧截止 → 授权已过期后重新设置不得让旧会话跨越空档；结束释放定时器
```

```text
原协议网关验收 → 通过既有 build:browser-media 增量构建当前宿主 → 构建探针 → 任一失败即退出 → 使用同一批输出做授权与中转验收
```

## 2026-12-21：目录细粒度操作范围（scopes）与插件短期凭证

```text
目录权限 v4 = 管理员 device.permission.set 可选提交 scopes（白名单去重，最多 16 项）→ 含 scopes 时持久化为 version=4 → 旧 v1–v3 服务拒绝加载，防止误判为全权
监听变更 = grant.watch 除监听 access 与 expiresAt 外，同步比对 scopes 快照 → 任意降级、增删或到期立即关闭连接，触发宿主回收
签发插件凭证 = device.connection.grant(purpose=plugin.session, host, challenge) → 校验控制端有效授权含非空 scopes → 生成 aasc-plugin-grant-v1 声明（sub、aud、challenge、scope=plugin.session、scopes、iat、exp<=min(now+30, expiresAt)）→ RSA-SHA256 签名
宿主验签与隔离 = /session 收到 session.challenge → 生成单连接随机 32 字节 challenge（5 秒有效、单次消费）→ 客户端发 session.authenticate(protocol=2, kind=relay.grant, token) → 宿主读本机 relay-plugin-grant.json 与固定公钥 PEM（1–2 枚，禁符号链接）→ 验签与声明匹配 → 计算 token.scopes ∩ 本地 controller.allow 交集（空则拒绝）→ 失败直接 unauthorized，绝不回退回环免认证、原厂账号或旧令牌
```

## 2026-12-21：多账号 TOTP 两步认证隔离（仅 CLI 绑定入口）

```text
2FA 绑定入口 = 仅服务器本机 CLI（account:init / account:reset-2fa / account:enable / account:disable）→ 严禁开放任何网络接口创建账号或初始化 TOTP → 终端设置 scrypt 口令 + 随机 20 字节 RFC 6238 TOTP 密钥 + 现场验 6 位动态码后以 0600 原子写入 auth-accounts.json → 仅存 8 个恢复码的 SHA-256 哈希
防爆破与防重放 = 校验口令（未知账号执行虚拟 scrypt 对齐耗时）+ TOTP（±1 个 30 秒窗，已用 timeStep+code 内存去重防重放，或一次性恢复码原子销毁）→ 按 IP 与 account 双维度独立限流与锁定 → 失败统一返回 auth_failed
目录租户隔离 v5 = 设备增加可选 owner（所属账号，历史无 owner 归属系统管理员域）→ 含 owner 时目录写 version=5（旧 v1–v4 拒绝加载）→ 同一设备指纹全局唯一禁止跨账号抢占或 rotate 冒领
首次 2FA 绑定设备 = 显式开启 --allow-enroll enabled 时开放 /enroll（拒绝 Origin、仅客户端证书 mTLS 握手、服务端直接从对端证书算指纹）→ 提交 account + password + totp + name + role → 2FA 通过且账号启用 → 登记设备至 owner=account → 按决策 1B 自动在同账号内部建立控制端↔宿主默认授权(original.control + 默认 scopes)，绝不跨账号且不覆盖已有显式设置 → 后续日常连接全走 mTLS 设备证书，免输 2FA
账号内自助提权 = 已登记控制端在 /devices 发送 auth.2fa.verify(password, totp) → 自动绑定当前设备 owner 账号 → 通过后获当前连接 10 分钟本账号管理权 → 仅可管理 owner=本账号 的设备与权限，跨账号一律 forbidden
运行时同账号纵深检查 = device.list / device.connection.grant / reverse-rendezvous / grant-watch / TURN 领票 → 强制校验 controller.owner === host.owner 且所属账号启用；账号禁用或文件热更新后立即拒绝并回收该账号在线连接、反向路由与监听
受控公网监听 = 默认仅允许 isLocal → 显式 --public-bind enabled 放开公网绑定，且强制要求同时配置有效的 --auth-accounts 文件（否则拒绝启动）；兼容 Node 18.20.4+
终端二维码与查看 = src/qr-terminal.cjs（零依赖 ISO/IEC 18004 QR + Unicode 半块字符）→ account:init / account:reset-2fa 直接打印可扫二维码；新增本机 CLI 命令 account:show-2fa（先验口令通过再打印二维码，绝不开放网络接口）
同域名 443 反代模式 = --base-path /vd-relay（默认空串）+ --trusted-proxy-secret-file（仅允许回环监听 127.0.0.1/::1）→ Apache/Nginx 443 终结 Let's Encrypt TLS 并透传 X-AASC-Proxy-Secret 与 X-AASC-Client-Cert → Relay 恒定时间验代理密钥并解析叶证书有效期与 SHA-256 指纹，无密钥或非回环来源一律 403
内置 STUN+TURN 中转（免 coturn） = src/turn-server.cjs 与 stun.cjs 共用入口 UDP 端口（支持 443/UDP）→ 标准 RFC 5766 Allocate/Refresh/CreatePermission（按 RFC 5766 §9.1 允许 XOR-PEER-ADDRESS 端口为 0，仅校验合法非黑名单目标 IP）/ChannelBind/Send/Data/ChannelData → 校验 Relay 自签短时 HMAC 凭据、内置 SSRF 黑名单禁止回环/私网/云元数据、受限中继端口池与配额 → 账号停用或撤权时毫秒级销毁对应分配并关 socket
客户端双模式 TLS（决策 3B）与路径前缀 = RelayDirectoryClient.CertificateValidator 支持 ca 或留空走系统 CA 与 64 位指纹双模式；RelayDirectoryClient / TunnelSettings / RelayTurnClient / RelayWebSocketStream / OriginalReverseAgent / OriginalAuthorization 统一解析可选前缀（如 /vd-relay/devices）并派生同前缀子路径
```

## 2026-12-21：一次性扫码绑定令牌与宿主只读网关元数据

```text
一次性绑定令牌 account:bind-qr =
  本机 CLI 核验账号口令且账号启用 → 生成 32 字节随机 base64url token（默认 300 秒有效，角色 controller 或 host）
  → 仅存 token 的 SHA-256 哈希、account、role、expiresAt 至同目录 enroll-tokens.json（0600 原子替换，自动清理过期项）
  → 终端打印 aasc-bind://v1?relay=...&pin=...&stun=...&token=... 二维码（严禁含口令或 TOTP 密钥）

/enroll 令牌消费 =
  收到 device.enroll(enrollToken, name, role) → 检查 IP 限流 → 热加载 enroll-tokens.json → 按 SHA-256 匹配未过期且角色相符项
  → 校验通过后立即原子删除该令牌（单次消费防重放）→ 登记设备至 owner=token.account 并按决策 1B 自动同账号授权
  → 令牌缺失/过期/已用/角色不符/账号已停用统一返回 auth_failed

宿主只读网关元数据 =
  宿主在 /devices 发送 device.gateway.set(name, port, fingerprint) 或在 /rendezvous/host 连接后发 route.host.meta(gateway)
  → 严格校验 name 为合法 DNS/IP（<=128 字符，无控制字符）、port 1024..65535、fingerprint 64 位十六进制
  → 仅保存在运行期内存 Map（宿主离线或换证/移除自动清除）
  → device.list 仅对同账号且具备有效 original.control 授权的控制端返回 reverseOnline: boolean 与 gateway: { name, port, fingerprint }
```

## 2026-12-24：浏览器链接申请与已绑定移动 APK 扫码审批

```text
申请单管理 JoinRequestStore（纯内存，不落盘） =
  仅当 --allow-enroll enabled 且加载 auth-accounts 时启用，否则 HTTP/WSS 均拒绝
  create(role, name, clientIp, relayUrl, pin, stun) →
    校验 IP 创建频控（10 次/60s）与全局待审上限（64 条）→ 校验 role ∈ {controller, host} 与安全 name
    → 生成 32 位 hex requestId、32 字节 pollSecret、4 位随机确认码 code、3 分钟过期
    → 构造 approveUri = aasc-approve://v1?relay=...&req=...&role=...&name=...（严禁在二维码内附带 4 位 code，code 仅展示在申请页屏幕供手机审批端手动输入防钓鱼）
    → 使用 qr-terminal.cjs 渲染零依赖 approveQrSvg 与 approveQrGrid 返回

  approve(requestId, code, account, issueEnrollToken) →
    仅允许 /devices mTLS 连接上已登记、role == controller 且账号启用的设备调用 device.join.approve
    → 查找未过期 pending 申请单 → 恒定时间比对 4 位 code（累计错 3 次立即删除申请单防爆破）
    → 调用 AccountStore.issueEnrollToken({ account, role, ttlSeconds: 300 }) 生成标准一次性绑定令牌
    → 构造 bindUri = aasc-bind://v1?...，标记状态 approved（最多保留 120 秒待取回）

  status(requestId, pollSecret, clientIp) →
    校验 IP 轮询频控（60 次/60s）与 timingSafeEqual(pollSecret)
    → expired 返回 expired；pending 返回 pending + 剩余秒数
    → approved 时立即删除申请单（单次取回）并返回 bindUri + bindQrSvg + bindQrGrid + 可选 grantPubPem（由 grantKey 派生的只读 SPKI 公钥 PEM，绝不含私钥）

同账号控制端删除设备 device.remove（2026-12-25） =
  /devices mTLS 收到 { type: "device.remove", id, deviceId } →
    若 admin → 直接按 directory.remove(deviceId) 删除
    否则若已 2FA 提权（actorOwner）→ 允许删除同账号任意设备
    否则若调用方为已登记、role == controller、所属账号启用，且 targetId != callerId → 以 caller.owner 作为 actorOwner 调用 directory.remove(deviceId)（跨账号或 host 调用一律 forbidden）
    删除后立即撤销 rendezvous / watch / builtinTurn 并关闭目标在线 WSS（1008 revoked）

同账号自动授权默认业务 scopes（2026-12-25 Phase 4A / Phase 4B） =
  VALID_SCOPES 新增 'port.forward'
  DEFAULT_ENROLL_SCOPES = ['media', 'input', 'clipboard', 'telemetry', 'files.read', 'files.write', 'port.forward']
  旧账号既有授权不受破坏；新入网设备或重授时自动包含文件读写与受控端口转发范围，且仍受宿主 FileTransferSession 沙箱与 ForwardTargetPolicy 私网目标守卫约束
  aasc-original-grant-v1 保持严格 7 字段不变；port.forward 权限通过既有 purpose='plugin.session' 短期凭证在网关握手期同步核验

HTTP 路由（仅 allowEnroll 启用时挂载，响应统一 Cache-Control: no-store 与严苛 CSP） =
  GET  {basePath}/join        → 零外链静态 HTML 申请页（选角色/填名称 → 展审批二维码与 4 位确认码 → 轮询展示一次性绑定码与宿主命令）
  POST {basePath}/join/create → 校验 JSON <= 1 KiB → 依请求 Host 推导 relayUrl/pin/stun（域名用 ca；纯 IP 在反代模式下优先读取 --public-ip-pin-file 64 位指纹）→ 调用 create（全局上限 256，满额时优先清理过期项并按 LRU 淘汰最老未审批 pending 项，绝不淘汰已 approved 待取回项；单 IP 仍限 10 次/分钟）
  POST {basePath}/join/status → 校验 JSON <= 1 KiB → 调用 status

公网长期暴露安全加固（2026-12-25） =
  AccountStore 失败表拆分与异步验密：
    ipFailures 与 acctFailures 拆分为两个独立 Map；ipFailures 超 4096 项时仅清理过期项或按最老窗口淘汰 IP 记录，绝不清空 acctFailures 账号锁定表
    verify() 内口令校验改为异步 scryptAsync（crypto.scrypt 线程池执行），保留非法/不存在账号的恒定时间 dummy 派生，不阻塞 Node 事件循环
  反代真实客户端 IP 提取 extractClientIp：
    proxyMode 下优先读取反代覆写的 X-AASC-Client-IP 或 X-Real-IP（须为合法 IP）；否则取 X-Forwarded-For 末项（单跳 Apache/Nginx 追加的真实直连对端 IP，防止客户端伪造首项绕过 IP 限流）

纯 APK 管理员控制台与扫码邀请注册（2026-12-25，零网页暴露面） =
  AccountStore 角色与注册邀请存储：
    accounts 条目增加 role ('user' | 'admin'，缺省 'user')；setRole 仅暴露给本机 CLI（account:set-admin / account:unset-admin）
    register-invites.json（0600，上限 32 条）仅保存 { inviteId, tokenHash(SHA-256), issuedBy, presetAccount, createdAt, expiresAt }
    registerWithInvite({ token, account, password, totpSecret, totp, clientIp })：
      先校验 IP 锁定、token 格式、accountName、password 策略、Base32 TOTP 密钥与 ±1 时间窗 6 位动态码
      执行快速只读邀请预检（存在未过期 tokenHash、issuer 仍为启用 admin、presetAccount 匹配、account 不重名），不合法直接记 IP 失败并拒绝（避免匿名触发 scrypt DoS）
      预检通过后异步 scryptAsync 派生口令哈希 → 进入 this.queue 串行临界区再次核对邀请与账号唯一性 → 原子写入 role='user' 新账号、删除已用邀请、返回 8 组一次性恢复码
  /devices mTLS 管理员接口（仅 controller 且 accounts.isAdmin(owner) 允许，拒绝 admin 证书冒用与跨角色操作）：
    account.profile → 返回 { account, role, isAdmin, deviceRole }
    admin.account.list → 返回所有账号摘要（含设备数/在线数）与生效中邀请列表
    admin.account.setEnabled(account, enabled) → 拒绝目标 role=='admin'；停用后触发 onChange 立即断开该账号所有在线设备与 TURN
    admin.invite.create(presetAccount?, ttlSeconds=600) / admin.invite.revoke(inviteId)
  /enroll mTLS account.register：
    前置校验设备指纹未占用且设备名满足 directory.deviceName 规则（1..64 且无控制字符）→ 调用 registerWithInvite → directory.register(role='controller', owner=account) → 返回设备与一次性恢复码
```
