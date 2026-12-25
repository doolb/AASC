# 公网 Relay 多账号两步认证（2FA）隔离整体设计

日期：2026-12-21。状态：**设计已确认（1B / 2A / 3B），实施 Phase 1 中**。本文在 [设备管理与认证授权设计](device-identity-and-authorization.md) 与 [传输与端口聚合设计](transport-aggregation.md) 基础上，定义将 Relay 部署至公网并通过两步认证（2FA）实现**多账号租户隔离**的端到端架构、协议边界、安全约束与分阶段实施计划。

---

## 1. 核心目标与安全原则

1. **2FA 绑定入口仅限服务器本机命令行（CLI）**
   - 账号创建、TOTP 密钥生成与首次绑定、2FA 重置、账号停用/启用**全部仅通过本机 CLI 执行**。
   - **严禁暴露任何网络接口（HTTP / WebSocket / 网页）用于创建账号、初始化 2FA 或重置 2FA**，彻底杜绝公网部署瞬间被抢注或远程重置的风险。
2. **首次 2FA 绑定设备，日常全走 mTLS 设备证书**
   - 新电脑或新手机只需在**首次绑定设备**时输入一次「账号 + 口令 + 手机验证器 6 位动态码（或一次性恢复码）」；
   - 绑定完成后，客户端**立即清空口令与动态码、不落盘保存 TOTP 密钥**，日常上线、查询设备、签发短期凭证与建链全部使用本机持久化私钥的双向 TLS（mTLS）证书；
   - 设备丢失时只需吊销该台设备证书，不影响账号密码与其他已绑定设备。
3. **多账号硬租户隔离（Defense in Depth）**
   - 每个账号拥有独立的设备域（`owner`）。不同账号之间**设备不可见、证书指纹不可抢占、授权不可跨账号、短期凭证与反向路由严禁跨账号互通**。
   - 停用某账号后，立即切断该账号名下全部在线设备、反向信令路由与宿主监听，其他账号不受影响。
4. **公网暴露最小化**
   - 宿主 Streamer 的明文插件端口 `ws://38960` **绝不映射到公网**；跨公网通信全部由宿主主动外连公网 Relay，内层保持端到端双向 TLS 与 WebRTC DTLS/SRTP。
   - Relay 默认仍只允许内网/回环监听；显式启用公网绑定时，代码强制要求已加载有效的 2FA 账号库。

---

## 2. 总体架构与信任边界

```mermaid
flowchart LR
    Admin["服务器本机 CLI 管理员<br/>(唯一 2FA 初始化/启停入口)"] -->|本地 0600 文件| AuthDB["auth-accounts.json<br/>(多账号 scrypt + TOTP + 恢复码哈希)"]
    subgraph PublicServer["公网 Relay 服务器"]
        Proxy["可选前置代理 / 防火墙<br/>(IP 限速 / 连接数保护)"] --> Relay["Relay 进程<br/>mTLS + /enroll + /devices<br/>/grants/watch + /rendezvous"]
        Relay --- AuthDB
        Relay --- DirDB["directory.json (v5)<br/>设备 owner + 授权 scopes/expiresAt"]
        Coturn["独立 coturn (STUN/TURN)<br/>短时 HMAC + denied-peer-ip 防 SSRF"]
    end

    HostA["宿主 A (owner=alice)<br/>反向代理 + 内层 mTLS 网关"] -->|主动外连 mTLS| Proxy
    ClientA["客户端 A (owner=alice)<br/>本地设备私钥证书"] -->|首次 /enroll (mTLS+2FA)<br/>日常 /devices & /rendezvous (mTLS)| Proxy
    HostB["宿主 B (owner=bob)"] -->|主动外连 mTLS| Proxy
    ClientB["客户端 B (owner=bob)"] -->|完全隔离于 alice 域| Proxy

    ClientA <-.->|ICE 打洞直连 或 授权 TURN<br/>DTLS/SRTP 端到端加密| HostA
    ClientA <-.->|直连失败时经配额受限中转| Coturn
    HostA <-.-> Coturn
```

### 信任与隔离边界

| 边界 | 约束 |
| --- | --- |
| 本机 CLI ↔ `auth-accounts.json` | 仅本机属主 `0600` 普通文件，拒绝符号链接；Relay 运行期只读验证与核销一次性恢复码，绝不提供网络写入/建号接口 |
| 公网客户端 ↔ Relay | `/devices`、`/grants/watch`、`/rendezvous/*` 必须 mTLS（已登记设备或管理员）；`/enroll` 必须显式开关 `--allow-enroll enabled` 且仍要求客户端出示新证书完成 mTLS 握手；所有接口拒绝 `Origin` 头 |
| 账号 A ↔ 账号 B | 任意接口、任何权限表、任何路由配对与凭证签发均校验 `controller.owner === host.owner` 且账号为 `enabled` |
| Relay ↔ 媒体/输入正文 | 反向信令通道内层为客户端 ↔ 宿主端到端双向 TLS；媒体为 WebRTC DTLS/SRTP；Relay 仅见加密帧与必要路由元数据，无法注入未授权输入 |
| `coturn` ↔ 云服务器内网 | 必须配置 `denied-peer-ip` 禁止访问 `127.0.0.0/8`、私网段、`169.254.169.254`（云元数据）及 IPv6 私有/链路本地段，彻底阻断 SSRF |

---

## 3. 账号与两步认证设计（仅 CLI 入口）

### 3.1 账号模型（`auth-accounts.json`，version 1）

| 字段 | 规则与安全约束 |
| --- | --- |
| `account` | 唯一账号名，正则 `^[a-z0-9][a-z0-9_-]{1,31}$`（2–32 位小写字母/数字/短横线/下划线） |
| `role` | 角色枚举 `'user'`（默认）或 `'admin'`；仅限服务器 SSH CLI（`account:set-admin` / `account:unset-admin`）升降级，禁止通过网络接口提权或修改管理员账号 |
| `enabled` | 布尔值；设为 `false` 时立即拒绝新认证、撤销签发并断开该账号所有活动连接与路由 |
| `password` | `{ salt: 16字节hex, hash: 64字节hex }`，使用 Node 内置 `scrypt (N=16384, r=8, p=1)`；口令最少 10 位、最长 128 位，不存明文 |
| `totpSecret` | 20 字节随机密钥的 RFC 4648 Base32 编码（RFC 6238，HMAC-SHA1，6 位，30 秒步长）；文件仅 `0600` 属主可读 |
| `recoveryHashes` | 8 个一次性恢复码（`xxxx-xxxx-xxxx`，48 bit 熵）的 SHA-256 哈希数组；明文仅在 CLI 绑定时打印一次，使用后原子删除 |
| `updatedAt` | 最近变更 UTC Unix 秒 |

### 3.2 本机 CLI 命令集（唯一绑定与管理入口）

| 命令 | 行为 |
| --- | --- |
| `npm run account:init -- --data <file> --account <name> [--issuer <label>]` | 终端隐藏输入两次口令 → 生成随机 TOTP 密钥并输出 `otpauth://totp/...` URI → **要求现场输入验证器当前 6 位码校验通过才原子写入** → 打印 8 个一次性恢复码 |
| `npm run account:reset-2fa -- --data <file> --account <name>` | 重新生成 TOTP 密钥与恢复码，同样要求现场验通 6 位码后替换旧密钥 |
| `npm run account:disable -- --data <file> --account <name>` | 停用指定账号；运行中的 Relay 感知文件摘要变化后立即踢掉该账号所有在线设备、反向路由与监听 |
| `npm run account:enable -- --data <file> --account <name>` | 重新启用账号 |
| `npm run account:set-admin -- --data <file> --account <name>` | 授予指定账号 Relay 管理员角色（仅限本机 SSH） |
| `npm run account:unset-admin -- --data <file> --account <name>` | 撤回指定账号管理员角色，降为普通用户（仅限本机 SSH） |
| `npm run account:list -- --data <file>` | 仅输出账号名、角色、启用状态、剩余恢复码个数和更新时间，**绝不输出口令哈希或 TOTP 密钥** |

### 3.5 纯 APK 管理员控制台与扫码注册（零网页暴露面）

- **角色与访问面**：全部管理员接口仅挂载于现有 `/devices` mTLS WSS（拒绝 `Origin`，不新增任何 HTTP 网页管理路由），要求调用方为已登记 `controller` 设备且所属账号 `enabled && role === 'admin'`。
- **管理能力与红线**：`account.profile` 返回当前账号角色；`admin.account.list` 返回账号摘要与生效中注册邀请；`admin.account.setEnabled` 仅可启停 `role === 'user'` 普通账号（停用即刻断连与回收 TURN，严禁修改任何 `admin` 账号）；`admin.invite.create` / `admin.invite.revoke` 管理一次性普通用户注册邀请令牌（`register-invites.json` `0600` 仅存 SHA-256 摘要，TTL 60–3600s，上限 32 条）。
- **扫码注册建号（`/enroll` `account.register`）**：未注册设备在 `/enroll` mTLS 上提交一次性邀请码、账号名、强口令（10–128 位）、TOTP 密钥及现场 6 位动态码。服务端先做邀请令牌哈希、管理员签发者状态、指定账号名与设备名合法性前置校验，通过后再执行异步 `scrypt`，在串行队列内二次核验并原子建号（固定 `role: 'user'`）、绑定该控制端设备并销毁邀请码。

### 3.3 防枚举、防爆破与防重放

- **防账号枚举**：即使账号不存在，仍对虚拟盐/哈希执行真实 `scryptSync` 对齐耗时；账号不存在、账号被禁用、口令错误、TOTP 错误或恢复码错误对外统一返回 `auth_failed`。
- **双维度防爆破**：按 `clientIp` 与 `account` 两个维度独立计数，15 分钟窗口内连续失败 5 次则对应维度锁定 15 分钟并返回 `rate_limited`（防止刷爆账号 B 导致账号 A 被误锁）。
- **防 TOTP 重放**：校验允许 `[-1, 0, +1]` 共三个 30 秒时间窗以容忍轻微时钟漂移；通过后在内存中登记 `${account}:${matchedStep}:${code}`（保留 90 秒自动清理），同一时间窗内重复提交同一动态码一律拒绝。

### 3.4 浏览器链接申请 + 已绑定移动 APK 扫码审批（简化后续设备加入）

首个移动 APK 通过 `account:bind-qr` 或 2FA 完成绑定并持有本机 mTLS 设备证书后，后续任意新设备（WPF 客户端、新宿主机或另一台手机）无需再登录服务器终端即可安全入网：
1. **浏览器申请页（`GET {basePath}/join`）与轻量内存申请 API（`POST {basePath}/join/create`、`POST {basePath}/join/status`）**：
   - 仅在 `--allow-enroll enabled` 且加载有效 `auth-accounts.json` 时启用；关闭时返回 `404`。
   - 新设备通过浏览器页面或 WPF 客户端提交角色（`controller` / `host`）与设备名，Relay 在内存创建 3 分钟有效的短命申请单（`requestId`、`pollSecret` 与 4 位防钓鱼确认码 `code`，按 IP 限流与待审总数封顶 64 条，不落盘），返回审批二维码 `aasc-approve://v1?relay=...&req=...&role=...&name=...&code=...`（附带零依赖 SVG 与布尔矩阵）。
2. **已绑定控制端 mTLS 审批（`/devices` WSS：`device.join.approve`）**：
   - 手机 APK 扫描审批二维码后弹窗确认角色（宿主角色突出警示）、设备名与 4 位确认码，经既有 mTLS `/devices` 发送 `device.join.approve(requestId, code)`。
   - Relay 严格校验审批方必须是已登记、角色为 `controller` 且所属账号启用的设备（禁止宿主机或未绑定/停用设备代审）；核对 4 位确认码（恒定时间比对，连续错 3 次立即作废申请单）后，复用 `AccountStore.issueEnrollToken` 为同账号签发单次 5 分钟 `enroll-token`，生成标准 `aasc-bind://v1?...`。
3. **一次性取回与入网**：
   - 申请端凭 `requestId + pollSecret` 轮询 `/join/status`，审批通过后一次性取回 `bindUri`（含绑定二维码及宿主机一键命令）并立即销毁申请单，再走既有 `/enroll` mTLS 完成设备证书入网。全程不传输、不保存账号口令或 2FA 密钥。

---

## 4. 多账号目录隔离模型（Directory v5）

### 4.1 持久化格式升级

- 兼容读取历史 `v1`、`v2`、`v3`、`v4` 目录；当目录中存在任意带 `owner` 字段的设备时，持久化写为 **`version: 5`**，确保旧版 v1–v4 Relay 拒绝加载而不会忽略租户字段造成越权。
- 历史未设置 `owner` 的设备归属系统管理员域（`owner: undefined`），**不对任何普通账号可见或可控**。
- **全局指纹唯一**：任何设备证书 SHA-256 指纹只能归属一个 `owner`，禁止通过 `/enroll`、`device.register` 或 `device.rotate` 抢占已归属其他账号的设备指纹。

### 4.2 全链路租户隔离矩阵

| 能力 / 接口 | 系统管理员（`--admin` mTLS） | 普通账号设备（`owner = X`） | 跨账号（`owner = Y ≠ X`） |
| --- | --- | --- | --- |
| `device.list` | 全部设备（含 `owner`） | 仅自己 + 同 `owner` 且获授权的宿主 | 不可见 |
| `device.presence` | 仅宿主自身 | 仅本宿主上报自身地址 | 拒绝 |
| `/enroll` 首次绑定 | 不经过此接口 | mTLS 证书证明私钥 + 2FA 校验 → 登记至 `owner = X` | 若指纹已属 `Y` 直接拒绝 |
| `auth.2fa.verify` | 可选 2FA 提权 | 仅校验本设备所属 `owner = X` 的 2FA → 获本连接 10 分钟 `X` 域管理权 | 禁止填其他账号名 |
| `device.rename` / `rotate` / `remove` | 全局可操作 | 仅 2FA 提权后可操作 `owner = X` 的设备 | 一律 `forbidden` |
| `device.permission.set` / `list` | 全局可操作（仍禁止跨 `owner` 授权） | 仅 2FA 提权后可管理 `owner = X` 内部控制端→宿主授权（含 `scopes`/`expiresAt`） | 一律 `forbidden` |
| `device.connection.grant` | — | 强校验 `controller.owner === host.owner === X` 且 `X` 启用 + 授权有效 | 一律 `access_denied` |
| `/rendezvous/*` & `/grants/watch` & TURN | — | 强校验双端同 `owner` 且账号启用；账号停用立即切断 | 一律拒绝并断开 |

---

## 5. 首次 2FA 绑定设备与日常使用流程

```mermaid
sequenceDiagram
    participant CLI as 服务器本机 CLI
    participant User as 用户 (手机验证器 App)
    participant Client as 新设备 (WPF/Android/CLI)
    participant Relay as 公网 Relay
    participant Host as 同账号宿主 (已绑定)

    Note over CLI,User: 阶段 0：一次性初始化账号（仅本机 CLI）
    CLI->>User: 输出 otpauth:// 二维码/密钥
    User->>CLI: 输入当前 6 位 TOTP 确认绑定
    CLI->>Relay: 原子写入 auth-accounts.json (0600)

    Note over Client,Relay: 阶段 1：首次 2FA 绑定新设备（一次性）
    Client->>Client: 本地生成非对称密钥 + 自签设备证书
    Client->>Relay: mTLS 连接 /enroll（出示新设备证书）
    Client->>Relay: 提交 { account, password, totp, name, role }
    Relay->>Relay: 从对端证书算指纹 + 验 scrypt & TOTP 防重放 + 检查指纹未占用
    Relay->>Client: 返回登记成功 { deviceId, owner, role }
    Client->>Client: 立即清空口令与 TOTP，仅安全保存本机设备私钥

    Note over Client,Host: 阶段 2：日常免 2FA 自动连接（全走 mTLS）
    Client->>Relay: mTLS 连接 /devices（不再输口令/TOTP）
    Relay->>Client: 仅返回 owner=同账号 的授权宿主列表
    Client->>Relay: 申请反向信令 / 短期挑战凭证 (≤30s)
    Client<-->Host: 内层端到端 mTLS + WebRTC ICE/DTLS/SRTP 建链
```

### 账号内自助管理提权流程

当需要给自己账号内某台设备修改名称、换证、删除、配置权限（`scopes`/`expiresAt`）或吊销丢失设备时：
1. 用本账号下任意一台已绑定的控制端 mTLS 连上 `/devices`；
2. 发送 `{ type: "auth.2fa.verify", password, totp }`（服务端自动按当前设备 `owner` 校验，不接受跨账号）；
3. 校验通过后，该连接获得 **10 分钟本账号管理提权**（超时或断开自动失效），可执行本账号内的设备与权限管理操作。

---

## 6. 公网部署安全约束与 `coturn` 防护

1. **监听硬守卫**
   - 默认仍只允许 `isLocal`（回环 / 私有 IPv4 / IPv6 ULA）。
   - 新增 `--public-bind enabled` 参数允许绑定指定公网/通配地址；**代码强制检查：启用 `--public-bind enabled` 时必须同时提供有效的 `--auth-accounts` 文件，否则拒绝启动**。
   - 新增 `--allow-enroll enabled` 独立开关（默认关闭），只在需要绑定新设备或明确运营期间开放 `/enroll`。
2. **公网地址策略**
   - 公网模式下宿主不依赖上报内网 IP，客户端通过反向信令（`/rendezvous`）与 ICE（STUN/TURN）协商可达路径，避免向目录泄露无关内网拓扑。
   - 日志继续遵循白名单错误码，**绝不输出口令、TOTP 密钥、动态码、恢复码、原始指纹、令牌或 SDP**。
3. **独立 `coturn` 强制防 SSRF 配置基线**
   - 使用独立 REST 共享密钥（与 Relay TLS/签名密钥分离）；
   - 必须配置 `denied-peer-ip` 封禁：`0.0.0.0-0.255.255.255`、`10.0.0.0-10.255.255.255`、`127.0.0.0-127.255.255.255`、`169.254.0.0-169.254.255.255`、`172.16.0.0-172.31.255.255`、`192.168.0.0-192.168.255.255`、`::1`、`fc00::-fdff:...`、`fe80::-febf:...`；
   - 配置 `no-cli`、`total-quota`、`user-quota`、`max-bps` 与最小必要中继端口范围。

---

## 7. 分阶段实施路线与待确认决策点

### 分阶段规划

| 阶段 | 范围 | 核心产出与验收 |
| --- | --- | --- |
| **Phase 1（Relay 核心）** | `virtual-desktop-relay` | `src/auth-accounts.cjs`（CLI-only 2FA 初始化与多账号存储）、目录 v5 `owner` 隔离、`/enroll`、`/devices` `auth.2fa.verify` 提权、`--public-bind` 硬守卫、全量单测与隔离双 NAT 回归、公网与 `coturn` 安全部署文档 |
| **Phase 2（Streamer 宿主）** | `virtual-desktop-streamer` | 宿主侧 CLI/工具辅助完成首次 `/enroll` 绑定；评估是否把普通插件会话（WebRTC/输入/文件/剪贴板）也复用反向加密隧道，彻底消除公网明文 `ws://38960` |
| **Phase 3（Client 接入）** | `virtual-desktop-client` | WPF / Android 新增本机设备证书自动生成（系统密钥库保护）、首次 `/enroll` 2FA 绑定弹窗与账号内设备/权限管理入口 |
| **Phase 4（公网实测与审计）** | 三端 + 公网环境 | 真实公网服务器 + 独立 `coturn` 跨运营商穿透/中转、弱网切网、防爆破/防 SSRF 验证与外部独立安全复核 |

### 已确认的 3 项设计决策（2026-12-21）

1. **决策 1B（同账号自动授权）**：新设备通过 `/enroll` 登记到 `owner = account` 名下时，自动在**同账号内部**建立控制端 ↔ 宿主的默认权限（`access: "original.control"` 及默认业务 `scopes: ["media","input","clipboard","telemetry","files.read","files.write","port.forward"]`，2026-12-25 Phase 4A/4B 补入文件读写与受控端口转发，仍受宿主沙箱、私网目标守卫与大小上限约束）；绝不触碰跨账号或系统管理员域设备，且支持后续随时在账号内 2FA 提权后单独撤销、降级或收紧 `scopes` / `expiresAt`。
2. **决策 2A（分两阶段覆盖公网通道）**：Phase 1 完成 Relay 多账号 2FA 隔离（支持公网原协议反向 mTLS 隧道）；Phase 2 再将普通插件会话（WebRTC/键鼠/文件/剪贴板）封装进同一端到端加密反向隧道，全程零明文公网端口。
3. **决策 3B（双模式服务端证书校验）**：客户端同时支持**标准公网域名 CA 证书校验**（如 `https://c.aasc.us/`，服务端指纹留空时使用系统根证书 + 主机名校验）与**显式 SHA-256 指纹固定**（内网自签证书兼容不变）。

### 公网部署目录划分（`c.aasc.us`）

- 公开下载目录：`~/a/virtual-desktop/`（公网 `https://c.aasc.us/mnt/virtual-desktop/`），仅存放客户端与服务端分发产物和 `manifest.json`，**严禁放入任何私钥、2FA 凭据或设备目录**。
- Relay 私有运行目录：`~/vd-relay-service/`（`0700` 权限，位于 Web 根目录之外），存放 Relay 代码、`auth-accounts.json`、`directory.json`、签名密钥与证书，兼容远端 Node 18.20.4+。
- 同域名 443/TCP + 443/UDP 与内置 TURN（免 `coturn`）：
  - `443/TCP` 复用现有 `c.aasc.us` Apache Let's Encrypt 证书，仅将 `/vd-relay/*` 反代至本机 `127.0.0.1:38970`（Relay 启用 `--base-path /vd-relay` 与 `--trusted-proxy-secret-file`，仅在回环校验代理密钥并解析前端透传的客户端证书）；
  - `443/UDP` 由 Relay 内置 `src/turn-server.cjs` 统一响应 STUN Binding 与 RFC 5766 TURN 中转（免装 `coturn`），内置 SSRF 黑名单、配额限流及账号停用/撤权即时销毁分配；
  - 本机 CLI `account:init` / `account:reset-2fa` / `account:show-2fa`（需验口令）通过纯 JS `src/qr-terminal.cjs` 直接在 SSH 终端渲染可扫二维码。

### Phase 3：一次性扫码绑定令牌与免指纹一键公网连接

- **一次性扫码绑定令牌（`account:bind-qr`）**：仅由服务器本机 CLI 在核验账号口令后签发，生成 32 字节随机令牌，仅将 SHA-256 摘要、所属账号、允许角色（`controller`/`host`）与 5 分钟过期时间原子写入同目录 `enroll-tokens.json`（`0600`），在终端渲染仅包含 `aasc-bind://v1?relay=...&pin=...&stun=...&token=...` 的二维码；**绝不将口令或永久 TOTP 密钥放入二维码**。设备通过 `/enroll` 出示本机 mTLS 证书与 `enrollToken` 时原子核验并一次性销毁令牌。
- **宿主只读网关元数据发现**：宿主通过 mTLS 连上 `/devices` 或 `/rendezvous/host` 时上报本机网关的只读描述 `{ name, port, fingerprint }`；`device.list` 仅对同账号且具备 `original.control` 权限的控制端返回 `reverseOnline` 与 `gateway`，避免客户端手工抄写 64 位指纹与网关端口。
- **客户端独立「连接公网」页签**：Android APK（底部 3 页签 `设备 | 连接公网 | 远控`）与 Windows WPF 均新增独立「连接公网」页签；启动 App 不产生公网请求，**切入该页签时自动检查本机自动生成的证书与绑定状态**——未绑定时提供「扫码绑定本机」（点击时才申请相机权限并用 `ZXing.Net` 识别 `aasc-bind://v1?...`）、「粘贴绑定码」与手工 2FA 绑定；已绑定时自动拉取同账号公网电脑列表，点一下即可自动填充参数并拉起反向 UDP 聚合连接。
- **宿主动态信任 Relay 授权控制端**：`OriginalGatewayService` 与 `OriginalTlsGateway` 在**同时配置** `relayGrantPublicKeyFile` 与 `relayWatchFile` 时，允许 `controllerFingerprints` 填 `"relay"`，无需每新增一台手机就手动修改 Windows 宿主白名单；提供 `BrowserMedia --setup-relay` 与 `--bind-relay-web`（由宿主托盘右键一键拉起本机回环临时绑定网页，`/join/status` 审批通过时同时返回只读 `grantPubPem` 公钥）完成零命令行入网。
- **同账号控制端直接移除设备（`device.remove`）**：允许同账号启用中的 `controller` 设备经 mTLS 直接删除本账号下的其他设备（不含自身，跨账号或 `host` 调用仍一律 `forbidden`），服务端同步撤销该设备在线连接、反向通道、授权监听与内置 TURN 中转分配，便于在客户端一键清理离线/废弃宿主机记录。
