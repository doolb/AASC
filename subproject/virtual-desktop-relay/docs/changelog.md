# 变更记录

### 设备目录与权限

- ✅ [2026-12-30] 同账号新配对默认开放 17 项插件业务权限，保留跨账号隔离、管理员中转限制和已撤销或收窄的授权。
  - 更新 `src/directory.cjs`、`scripts/migrate-enroll-scopes.cjs`、`package.json`、`tests/auth-accounts.test.cjs` 和 `tests/enroll-scopes.test.cjs`。本地 37 项通过。公网已先备份再切换，仅迁移指定账号的 4 条旧默认授权，复核 17 项和幂等预检通过。

### 远程唤醒

- ✅ [2026-12-28] 在 directory.cjs、wake.cjs、reverse-rendezvous.cjs 和 server.cjs 增加网卡登记、代发选择、双端授权、限流和回执。网卡资料不经列表返回。
  - npm run test 通过 34 项。npm run test:wake 在独立网络命名空间接入真实 BrowserMedia，验证指定转发机、三份 102 字节广播及回执。覆盖普通账号、撤权、异地出口、断线、非法 MAC、重复请求和重载。

### 公网 Relay 部署与 Windows 直达验收

- ✅ [2026-12-28] 在 c.aasc.us 部署 80f048b7 的 auth-accounts.cjs、reverse-rendezvous.cjs 和 server.cjs，备份旧源码并核对全部 14 个服务源文件。保留线上账号、设备、授权、启动脚本和服务配置。重启用户级 vd-relay.service 后本机及公网健康检查通过，定时检查正常，公网 UDP 443 STUN 连续三次应答成功。
  - 更新 OriginalNatInterop.cs、test-original-gateway.cjs 和 original-nat-lab.sh 的隔离实验。Windows 第六轮恢复后通过发现、hello、四通道双向随机数据、半关闭及路由计数，取消仅配对一次。未在生产设备上发起远控。

### Relay 中转权限

- ✅ [2026-12-28] 仅管理员控制端可使用 TURN 中转。
  - 在 server.cjs、reverse-rendezvous.cjs 和 auth-accounts.cjs 中核验控制端账号，管理员降级时撤销内置分配。更新 rendezvous、turn-and-proxy 和隔离网络测试身份。npm run test 通过 32 项，覆盖普通用户 UDP/TCP 拒绝、管理员双端领票、降级后宿主拒绝和直达路由保留。

### 隔离网络下的客户端连接回归

- ✅ [2026-12-27] 为[移动网络直达重试](../../virtual-desktop-client/docs/task/2026-12-26_移动网络直达重试.md)增加双 NAT 验收。仅修改测试和文档，公网 Relay 服务、配置与协议保持不变。
  - `package.json`、`scripts/test-original-gateway.cjs` 和 `scripts/original-nat-lab.sh` 新增直达重试入口与受限网络场景。普通网关与双 NAT 实验都在独立 PID 命名空间中运行，外层超时也能回收实验进程。
  - `tests/OriginalPluginInterop/OriginalNatInterop.cs` 和 `OriginalGatewayInterop.cs` 核对配对次数、证书拒绝、候选、失败来源及实际路径。关闭中转时验证恢复、持续受限和取消，开启后验证 UDP 与 TCP 中转。模拟宿主先报错的两组五通道和路由计数均通过。见[设计](design/transport-aggregation.md#双-nat-直达重试验收)、[伪代码](spec/transport-aggregation.md)和[自测结果](self-test.md#直达重试与中转)。
  - `npm test` 32 项通过。隔离网关的 IPv6 ULA 选路、已连接后短时中断恢复、持续中断回收端口均通过。故障退出演练确认临时目录服务与工作进程不会遗留。完整网关复跑通过，包括签名续验到期回收、拒绝重连与握手超时不重试。

### Relay 的 systemd 部署与验证

- ✅ [2026-12-26] 将线上四个用户级单元同步至 `deploy/systemd/user/`，逐一核对 SHA-256。修复系统级 `vd-relay-health.timer` 的启动排序环，并在 `vd-relay.service` 中限定并传递绑定 UDP 443 的能力。线上文件和进程保持原状。
  - `package.json`、`tests/systemd.test.cjs`、`scripts/test-systemd.cjs` 新增模板校验和独立恢复演练。Windows 与 arch0 的 32 项测试均通过，两套依赖图通过验证，旧顺序的反例被静态和原生校验拒绝。
  - 隔离实测定时触发、进程退出、503 三次请求、错误正文单次请求、两次恢复后限频、手工停服和清理均通过。线上主服务重启计数为 0，回环和公网健康接口均返回 200。
  - 更新 README、使用指南、设计、伪代码、任务与待办，补充[部署、诊断和回滚](usage/relay-systemd.md)及[自测步骤](self-test.md#systemd-部署验证)。未重启生产服务器，开机后的免登录验收留到下次计划重启。

### 公网 Relay 上线

- ✅ [2026-12-26] 在 c.aasc.us 部署 `999c4383` 的 `server.cjs`、`directory.cjs` 和 `reverse-rendezvous.cjs`。核对了全部 14 个服务源文件。保留原启动器、依赖和业务配置，旧进程正常退出后约 0.49 秒恢复本机健康响应和 UDP 443 监听。
  - 使用 `as` 的用户级 systemd 和 `Linger=yes`。四个单元位于 `~/.config/systemd/user/`，主服务随 `default.target` 启动，健康定时器随主服务启动。用户级启动沿用系统 Node 现有的低端口绑定能力，恢复命令使用 `systemctl --user`。定时器不加 `After=vd-relay.service`，避免 systemd 252 排序环，健康检查服务本身保留依赖。
  - 登录后用 `systemctl --user status vd-relay.service vd-relay-health.timer`、`systemctl --user list-timers vd-relay-health.timer` 和 `journalctl --user -u vd-relay-health.service -n 12` 查看状态。健康路径为 `/vd-relay/healthz`。保留了受限访问的旧源码与设备目录快照。升级到 v6 后禁止以旧目录覆盖线上吊销记录。
  - 本机 HTTP、arch0 公网 HTTPS 和 Windows 已固定指纹的 IPv4 HTTPS 均返回 200。Windows 工作站通过域名直接访问时仍出现连接重置。WPF 目录请求成功，两台宿主均已恢复公网就绪，原网关指纹匹配。两个旧宿主未上报版本，WPF 已上报。核对 4 个设备及 4 条授权内容未变，公网 STUN Binding 验证通过。
  - 主服务和定时器均启用，连续三轮计划检查成功。隔离演练验证进程退出自动恢复、HTTP 503 共请求三次后重启测试服务。生产进程在演练中保持运行，未重启整机，未在真实设备执行踢出或吊销。

### 设备运维与健康检查

- ✅ [2026-12-26] 目录展示在线状态、最近活动及自报版本。管理员可管理本账号其他设备和普通用户设备，不能操作自身或其他管理员。踢出允许重连，吊销同时移除授权并持久拒绝同一证书。提供本机健康探测和 systemd 守护模板。
  - server.cjs、directory.cjs、reverse-rendezvous.cjs、deploy/systemd、auth-accounts.test.cjs、rendezvous.test.cjs、test-original-plugin.cjs、StunInterop。未保留目录连接的控制端在已配对路由期间按在线计算。
  - npm test 通过 26 项。隔离证书测试覆盖越权拒绝、踢出重连、吊销持久化、拒绝原证书再注册及健康检查。arch0 完整插件互通含 1 MiB PNG 双向校验通过。四个单元通过 systemd-analyze verify。

### 纯 APK 管理员控制台与扫码邀请注册（零网页暴露面）

- ✅ [2026-12-25] 新增 Relay 账号 `admin` / `user` 角色（仅本机 SSH CLI `account:set-admin` / `account:unset-admin` 可升降级）、一次性普通用户注册邀请存储（`register-invites.json` `0600` 仅存 SHA-256 摘要）、`/devices` mTLS 管理接口（`account.profile`、`admin.account.list`、`admin.account.setEnabled`、`admin.invite.create`、`admin.invite.revoke`）与 `/enroll` mTLS `account.register` 扫码建号接口；同步加固邀请预检（校验邀请哈希与状态后再执行异步 `scrypt` 防匿名 DoS）以及设备名控制字符前置校验（防止孤儿账号）。
  - 改动：`package.json`、`src/{auth-accounts.cjs,server.cjs}`、`tests/auth-accounts.test.cjs`、`docs/{design/public-relay-2fa-isolation.md,spec/device-identity-and-authorization.md}`。
  - 验证：本机、`arch0` 与 `c.aasc.us`（Node v18.20.4）`npm test` 均 **26/26** 通过；已部署至 `c.aasc.us:~/vd-relay-service/` 并重启服务（PID `1854122`）。

### 公网长期暴露安全加固（2026-12-25）

- ✅ [2026-12-25] 完成公网 Relay 4 项安全加固：拆分 `ipFailures`/`acctFailures` 防止多 IP 刷失败清空账号 15 分钟锁定表；反代模式 `extractClientIp` 优先读取 `X-AASC-Client-IP`/`X-Real-IP` 并在无显式头时取 `X-Forwarded-For` 末项防首项 IP 伪造；`/enroll` 口令校验由同步 `scryptSync` 改为异步线程池 `crypto.scrypt` 防主线程阻塞；`/join/create` 容量提至 `256` 并支持满槽 LRU 仅淘汰最老 `pending` 项、保护已 `approved` 待取回项。
  - 改动：`src/{auth-accounts.cjs,server.cjs,join-requests.cjs}`、`tests/{auth-accounts.test.cjs,join-requests.test.cjs}`、`docs/{spec/device-identity-and-authorization.md,usage/public-relay-2fa.md}`。
  - 验证：本机与公网机 `c.aasc.us`（Node v18.20.4）`npm test` 均 **25/25** 通过（含 4 项新增安全回归用例）；已部署至 `c.aasc.us:~/vd-relay-service/` 并重启服务（PID `1853702`）。

### Phase 4B：公网受控端口转发授权与端到端实链路验收

- ✅ [2026-12-25] 将 `port.forward` 加入 `PLUGIN_SCOPES` 与同账号新设备默认授权 `DEFAULT_ENROLL_SCOPES`（并将单条授权 scopes 上限由 `16` 扩展至 `32`），使同账号控制端可通过 `plugin.session` 短期凭证向宿主证明受控端口转发权限（同时保持 `aasc-original-grant-v1` 原 7 段结构 100% 向后兼容）；在 `OriginalPluginInterop` 新增 `--port-forward-test` 全链路验收。
  - 改动：`src/directory.cjs`、`tests/auth-accounts.test.cjs`、`tests/OriginalPluginInterop/{OriginalPluginInterop.csproj,Program.cs,Phase4BPortForwardInterop.cs}`、`docs/{design/public-relay-2fa-isolation.md,spec/device-identity-and-authorization.md,todo.md}`。
  - 验证：本机与公网机 `c.aasc.us`（Node v18.20.4）`npm test` 均 **24/24** 通过；`arch0` 运行 `OriginalPluginInterop --plugin-tunnel-test` **17/17** 与 `--port-forward-test` **13/13**（含无 `port.forward` 拒绝、`native_session_active` 下轻量 `ForwardOnly` 成功、4 路并发 TCP 256 KiB SHA-256 往返、5 组 UDP 4 KiB 往返及公网 `< 32 MiB` 剪贴板文件双向收发）全量通过；已部署至 `c.aasc.us:~/vd-relay-service/`、将线上现有 2 条授权补齐 `port.forward`（备份 `directory.json.bak-phase4b-20261225`）并重启服务（PID `1852892`）。

### Phase 4A：公网模式受控插件通道（默认文件传输授权）

- ✅ [2026-12-25] 将 `files.read` 与 `files.write` 纳入同账号新设备入网默认细粒度权限 `DEFAULT_ENROLL_SCOPES`（`['media', 'input', 'clipboard', 'telemetry', 'files.read', 'files.write']`），使公网模式受控 `Plugin` 通道的 `plugin.session` 短期凭证直接支持中文输入、图文剪贴板、性能监控与文件收发；同时在 `OriginalPluginInterop` 新增 `--plugin-tunnel-test` 全链路端到端集成验收。
  - 改动：`src/directory.cjs`、`tests/auth-accounts.test.cjs`、`tests/OriginalPluginInterop/{OriginalPluginInterop.csproj,Program.cs,Phase4APluginTunnelInterop.cs}`、`docs/{design/public-relay-2fa-isolation.md,spec/device-identity-and-authorization.md,todo.md}`。
  - 验证：本机与公网机 `c.aasc.us`（Node v18.20.4）`npm test` 均 **24/24** 通过；`arch0` 运行 `OriginalPluginInterop --plugin-tunnel-test` **17/17** 全链路断言通过（含专用端口 404/回环免认证拒绝/管理令牌拒绝、Relay 签发 `plugin.session` 认证、中文输入、图文剪贴板、绝对指针切换、128 KiB 文件上传 SHA-256 核验及辅助通道断连故障隔离）；已部署至 `c.aasc.us:~/vd-relay-service/` 并重启服务（PID `1851758`）。

### Phase 3.5：浏览器 `/join` 申请页与已绑定手机扫码审批入网

- ✅ [2026-12-25] `/join/status` 审批通过响应自动附带只读 `grantPubPem` 公钥（供宿主机零命令行自动绑定），并放行同账号已绑定 `controller` 通过 `/devices` `device.remove` 直接移除同账号下其他设备（如离线宿主机）。
  - 改动：`src/server.cjs`、`tests/join-requests.test.cjs`、`docs/{design/public-relay-2fa-isolation.md,spec/device-identity-and-authorization.md}`。
  - 验证：本机与 `c.aasc.us`（Node v18.20.4）`npm test` 均 24/24 通过（覆盖 `grantPubPem` 下发、同账号 `controller` 删除 `host` 成功、禁止删自身/跨账号/由 `host` 删除）；已部署至 `c.aasc.us` 并重启服务（PID `1850103`）。
- ✅ [2026-12-24] 强化审批二维码防钓鱼安全：`join-requests.cjs` 生成的 `aasc-approve://v1?...` 不再内嵌 4 位确认码（4 位确认码仅展示在新设备屏幕供手机端手动输入）。
  - 改动：`src/join-requests.cjs`、`tests/join-requests.test.cjs`、`docs/spec/device-identity-and-authorization.md`。
  - 验证：本机与 `c.aasc.us`（Node v18.20.4）`npm test` 均 24/24 通过；已更新部署并重启公网 Relay（PID `1845982`），实测 `POST /vd-relay/join/create` 返回的 `approveUri` 不含 `code=`。
- ✅ [2026-12-24] 新增公网 Relay 浏览器自助申请页与已绑定手机 mTLS 扫码审批入网闭环，无需再为每台新设备登录服务器终端执行 CLI；新增可选 `--public-ip-pin-file` 参数，使同域名 443 反代与纯 IP 443 虚拟主机均可正确生成 `aasc-bind://v1?...` 指纹。
  - 改动：`src/qr-terminal.cjs`（新增零依赖 `renderQrSvg` 与 `renderQrGrid`）、`src/join-requests.cjs`（纯内存申请单 `JoinRequestStore`，含 3 分钟 TTL、4 位防钓鱼确认码、错 3 次作废、IP 频控、64 条待审上限、单次取回与零外链 HTML `/join` 申请页）、`src/server.cjs`（`allowEnroll && accounts` 下挂载 `GET {basePath}/join`、`POST {basePath}/join/create`、`POST {basePath}/join/status`，严格 CSP + `no-store`，新增 `--public-ip-pin-file`，并在 `/devices` mTLS WSS 新增仅限已绑定 `controller` 角色调用的 `device.join.approve`）、`tests/join-requests.test.cjs` 及 `docs/{design/public-relay-2fa-isolation.md,spec/device-identity-and-authorization.md,task/2026-12-24_浏览器申请与手机扫码审批入网.md,todo.md}`。
  - 验证：本机与公网机 `c.aasc.us`（Node v18.20.4）执行 `npm test` 均 24/24 通过，0 失败 0 跳过；已部署至 `c.aasc.us:~/vd-relay-service/` 并重启服务（PID `1845577`，附 `--public-ip-pin-file ./data/ip443.fp`），实测 `GET /vd-relay/join` 返回 HTTP 200、`POST /vd-relay/join/create` 在域名（`c.aasc.us`）与纯 IP（`120.79.245.103`）下均正常返回审批码与二维码点阵。

### Phase 3：一次性扫码绑定令牌与宿主网关元数据发现

- ✅ [2026-12-21] 修复内置 TURN 服务器 [turn-server.cjs](../src/turn-server.cjs) 误拒 RFC 5766 §9.1 `CreatePermission` 携带 `port=0` 导致 SIPSorcery TURN 中继无法建立转发权限的问题；并在 `c.aasc.us` 配置 Apache 默认 IP 443 虚拟主机（`000-ip-ssl.conf` + 10 年期 `SAN=IP:120.79.245.103` 证书，绕开国内未备案域名 SNI 拦截）与快捷脚本 `~/vd-relay-service/bind-qr.sh`，`start-public.sh` 改用 `--turn-url turn:120.79.245.103:443?transport=udp`。
  - 改动：`src/turn-server.cjs`、`tests/turn-and-proxy.test.cjs`、`docs/spec/device-identity-and-authorization.md`。
  - 验证：本地 22/22 与 `c.aasc.us` 4/4（含 `CreatePermission port=0` 回归用例）全部通过，重启 Relay（PID 1823918）正常监听 `127.0.0.1:38970` 与 `0.0.0.0:443/UDP`。
- ✅ [2026-12-21] 新增本机 CLI 命令 `account:bind-qr`（口令核验后生成 5 分钟有效、单次消耗的 `enrollToken` 哈希并渲染 `aasc-bind://v1?...` 二维码，不含口令/TOTP 密钥）；`/enroll` 支持 `enrollToken` 原子消费；宿主支持通过 `route.host.meta` / `device.gateway.set` 上报只读网关元数据，`device.list` 仅向同账号已授权控制端下发 `reverseOnline` 与 `gateway`。
  - 改动：`src/{auth-accounts.cjs,directory.cjs,reverse-rendezvous.cjs,server.cjs}`、`package.json`、`tests/turn-and-proxy.test.cjs` 及 `docs/{design,spec,usage,task,self-test,todo}`。
  - 验证：本地与 `c.aasc.us`（Node v18.20.4）`npm test` 均 22/22 通过，已同步部署至 `~/vd-relay-service/`（`0700`）。

### 内置 STUN/TURN（免 coturn）、同域名 443 反代与 CLI 二维码

- ✅ [2026-12-21] 实现零依赖终端二维码输出（`qr-terminal.cjs`）与本机口令核验查码命令 `account:show-2fa`；实现 Relay 内置 STUN + RFC 5766 TURN 服务（`turn-server.cjs`，共用 `443/UDP`、内置 SSRF 黑名单、端口池与配额、同服双端内存桥接及撤权/停用毫秒级销毁）；新增同域名反代参数 `--base-path` 与 `--trusted-proxy-secret-file`（强制回环监听，校验共享密钥与客户端证书头）。
  - 改动：`src/{qr-terminal.cjs,turn-server.cjs,auth-accounts.cjs,server.cjs,stun.cjs,grant-watch.cjs,reverse-rendezvous.cjs}`、`package.json`、`tests/turn-and-proxy.test.cjs` 及设计/伪代码/部署指南 `docs/usage/public-relay-2fa.md`、`docs/task/2026-12-21_内置TURN同域名443与二维码CLI.md`。
  - 验证：本地与远端 `c.aasc.us`（Node v18.20.4，私密目录 `~/vd-relay-service/` `0700`）`npm test` 均 21/21 通过，`test:directory:interop` 通过；同步刷新 `/mnt/AASC/build/virtual-desktop/` 并更新 `https://c.aasc.us/mnt/virtual-desktop/`（新增 Android APK 上传，7 项公开文件 HTTP 200 与 SHA-256 全部一致）。

### 公网多账号 2FA 隔离（Phase 1）与 c.aasc.us 分发

- ✅ [2026-12-21] 实现仅本机 CLI 绑定的多账号 RFC 6238 TOTP 两步认证、目录 v5 `owner` 硬租户隔离、首次 2FA 设备入网 `/enroll`（1B 同账号自动授权）、账号内 2FA 提权 `auth.2fa.verify` 及受控公网参数 `--public-bind`。
  - 改动：`src/auth-accounts.cjs`、`src/directory.cjs`、`src/server.cjs`、`src/reverse-rendezvous.cjs`、`src/grant-watch.cjs`、`scripts/client.cjs`、`package.json`、`tests/auth-accounts.test.cjs` 及设计/伪代码/部署指南 `docs/usage/public-relay-2fa.md`。
  - 验证：本地与远端 `c.aasc.us`（Node v18.20.4）`npm test` 均 18/18 通过，`test:directory:interop` 与 `test:udp:original-gateway` 通过。
- ✅ [2026-12-21] 同步本地 `/mnt/AASC/build/virtual-desktop/` 并发布公开分发包至 `https://c.aasc.us/mnt/virtual-desktop/`（含 Client/Streamer win-x64 ZIP、单页网页、插件 DLL 与 `manifest.json`，HTTP 200 与 SHA-256 核对一致）；Relay 运行目录独立部署于私密路径 `~/vd-relay-service/`（`0700`）。

### 细粒度业务授权、端口池评估与安全边界

- ✅ [2026-12-21] 扩展设备目录支持细粒度 `scopes`（v4 持久化防旧版误读）与 `purpose=plugin.session` 短期凭证签发，`watchControl` 监听 `scopes` 降级即时回收；完成 SIPSorcery 固定单 UDP 端口 vs `PortRange` 端口池并发评估与 P2.2 日志脱敏自检。
  - 改动：`src/directory.cjs`、`src/connection-grants.cjs`、`src/server.cjs`、`tests/boundaries.test.cjs`、`tests/StunInterop/{Program.cs,BundleInterop.cs}`、`package.json` 及相关设计/伪代码/任务文档。
  - 验证：`npm test` 16/16、`test:udp:port-pool`、`test:directory:interop`、`test:stun:interop`、`test:udp:port`、`test:udp:bundle`、`test:udp:original-gateway`、`test:udp:original-nat`、`test:android:original -- --check` 全部通过。详见[任务记录](task/2026-12-21_Relay细粒度授权与端口池评估.md)。
- ✅ [2026-12-21] 复制 Relay 运行目录（`src/`、`scripts/client.cjs`、`package.json`、`node_modules/`）至 `/mnt/AASC/build/virtual-desktop/relay/`（33 文件，211,883 B，已验证 `src/server.cjs` 载入正常，SHA-256 见 `/mnt/AASC/build/virtual-desktop/manifest.json`）。

### 受限网络验收

- ✅ [2026-12-15] 本地回归 20 组通过，`test:udp:original-recover` 断流 10.5 秒后同连接恢复，`test:udp:original-lost` 持续断流回收端口。
  - 授权 UDP 与 TCP 中转各 3900.4 秒，续验各 260 次。补记同版顺序 120 秒基线和并发长测差异。早期一次中断原因及真实异网仍待核实。

### 中转与内网探测

- ✅ [2026-12-15] 复验授权中转长连接和 Android 9 局域网探测。
  - `test:udp:original-turn`、`test:tcp:original-turn` 最新两轮各 3900.4 秒，续验各 260 次。真机 `test:stun:android` 通过并移除临时探针。未开放公网。
  - `tests/.gitignore` 仅排除三个互操作测试项目下的 bin、obj，保留全部 156 个本地生成文件和测试源码。

### ADB 真机聚合联验

- ✅ [2026-12-15] 在含到期授权与暂失处理的版本复验直接、反向、切换及 UDP 受限回退
  - `test:android:original` 和 `docs/self-test.md`。三组错误指纹被拒，六次实际建链和四路半关闭通过，真实异网待验。

### 原协议聚合的短时断连

- ✅ [2026-12-15] 保留已建立的通道直至恢复、底层最终失败或会话授权结束
  - `OriginalNatInterop.cs`、`test-original-gateway.cjs`、隔离网络脚本和 `package.json`。仅媒体中断 10.5 秒恢复，持续中断后端口释放，TCP 中转 3900.4 秒四路回声和半关闭通过。

### 原协议限时配对

- ✅ [2026-12-15] 补齐配对截止和到期释放
  - `directory.cjs`、`grant-watch.cjs`、`connection-grants.cjs`、`reverse-rendezvous.cjs`、`turn-credentials.cjs` 和跨端测试。目录 14 项、两种地址族互操作与五通道到期释放通过，监听和签名续验截止偏差 3 / 2 ms。

### 真机隔离联验

- ✅ [2026-12-15] 联验 Android 原协议聚合、授权中转与回退
  - `test-original-gateway.cjs`、`phone-lab.py`、`PhoneHost.cs` 和 npm 脚本支持同一手机经真实目录、网关、coturn，完成每路 32769 B 双向回声。回退时只丢弃本轮直达及中转 UDP。

### 原协议 TCP 中转

- ✅ [2026-12-15] 临时副本跑完双 NAT TCP TURN 3900.3 秒，刷新、四路数据和半关闭通过。更新 self-test、transport-aggregation 与两份长测任务文档。此前一次提前退出保留追踪。

### 目录与网关超时

- ✅ [2026-12-15] DirectoryInterop、OriginalGatewayInterop 增加独立无响应与主动取消探针，10 秒与 20 秒阶段定位、进度顺序、撤权和双栈测试通过。

### 原协议授权中转

- ✅ [2026-12-15] 补记第二轮 TCP 长测 2802.3 秒中断数据。未判为通过，继续隔离复测。

### 双栈地址与多网卡

- ✅ [2026-12-14] 支持内网 IPv6 选路并核对实际媒体
  - server、目录联调、OriginalPluginInterop 和隔离网络脚本覆盖 ULA、不可达地址和证书拒绝。14 项测试、IPv4/IPv6 目录与双网卡五通道通过。

### 连接授权

- ✅ [2026-12-14] 实现签发密钥轮换及受控信令限额
  - private-material.cjs、connection-grants.cjs、server.cjs、turn-credentials.cjs、request-limits.cjs、reverse-rendezvous.cjs、OriginalConnectionGrant.cs 与 GrantRotationChecks 等更新。13 项与网关隔离联调通过。

### 原协议会话

- ✅ [2026-12-14] 新增可直达时手动指定中转与切回直达的双 NAT 验收
  - package.json、test-original-gateway.cjs、original-nat-lab.sh、OriginalNatInterop.cs 新增 test:udp:original-manual，首次直达、中转和切回直达均有实测。

### 原协议授权中转

- ✅ [2026-12-14] 隔离双 NAT 的 UDP 中转 65 分钟传输通过
  - test-original-gateway.cjs、original-nat-lab.sh、OriginalNatInterop.cs 支持可选持续时间。记录四路字节校验、时延、资源和续期统计，实测时长 3900.4 秒。

### 签名与授权隔离

- ✅ [2026-12-14] connection-grants 校验私钥文件类型和 Unix 权限，DirectoryInterop 检查 WPF 的授权范围。Relay 单测 11 项与目录互通通过。

### 聚合会话持续授权

- ✅ [2026-12-14] server.cjs、grant-watch.cjs、目录测试与 OriginalGatewayInterop 接入宿主持续授权与限时续验。显式要求目录时拒绝无挑战网关，监听中断不降级。独立环境验证降级释放、重连拒绝和五通道回收。

### 原协议跨 NAT 与授权中转

- ✅ [2026-12-14] turn-credentials、reverse-rendezvous、server 与 original-nat-lab 增加每端独立限时凭证及隔离双 NAT 验收。
  - 隔离双 NAT 直达、TURN/UDP、TURN/TCP、配额拒绝和切网重连回归通过。原厂音画及真实异网待验。

### 设备授权与限流

- ✅ [2026-12-14] 拆分目录可见和原协议控制，支持登记证书轮换、反向路由降权中止和按来源限额。
  - 更新 directory、server、connection-grants、reverse-rendezvous、stun，新增 request-limits 及自测。10 项测试和五组互操作通过。已有直连控制权与宿主独立授权需分别管理。

### 反向 Relay 网关名称自测

- ✅ [2026-12-06] 扩展隔离网关联调，覆盖不可解析的网关证书 DNS 名称及错误 TLS 名称、Host、端口。
  - 更新 `scripts/test-original-gateway.cjs` 与 `tests/OriginalPluginInterop/OriginalGatewayInterop.cs`；五通道、认证和释放测试通过，实际 Windows 客户端和跨 NAT 尚未验收。

### 反向安全信令

- ✅ [2026-12-06] 增加默认关闭的设备认证反向路由，配对目标宿主后仅转发端到端 TLS 密文，并在权限撤销或宿主连接替换时关闭路由。
  - 新增 `src/reverse-rendezvous.cjs` 及路由测试；Relay 7 项测试和单命名空间真实插件/客户端五通道联调通过。客户端入口、不同 NAT、TURN、公网和真实 Streamer 验证仍待完成。

### 原协议客户端与延迟监听

- ✅ [2026-12-06] 原协议聚合测试改为按需 OPEN；增加假宿主在发现/hello 后才监听、READY 顺序、共享客户端证书及异常回收验证。
  - 更新 `tests/StunInterop/OriginalWorkerInterop.cs`、`tests/OriginalPluginInterop/OriginalGatewayInterop.cs` 及相关测试客户端；不改变原厂局域网直连协议，真实设备和跨 NAT 仍待验收。

### 设备发现与连接授权

- ✅ [2026-12-06] 为已授权设备增加可选的短期原协议连接凭证，绑定控制端证书、目标宿主、一次性网关挑战及期限；宿主同时校验本地设备名单。
  - 新增 `src/connection-grants.cjs`，更新 `src/server.cjs`、目录测试和隔离网关联调；`npm test` 与真实 Relay 签发到五通道网关的隔离测试通过。公网开放、即时撤销和客户端适配仍待完成。

### 局域网设备目录与 STUN

- ✅ [2026-12-06] 增加由插件可选托管的原协议双向 TLS 局域网信令网关，使用本机证书白名单、限定消息和显式宿主令牌。
  - `test:udp:original-gateway` 在隔离网络验证证书、错误指纹、Origin、非法握手与命令、38960/UDP 五通道及进程停止；公网、relay 授权联动和客户端适配仍待完成。

- ✅ [2026-12-06] 将原协议 UDP 聚合接至插件仅本机令牌试验入口，并采用宿主创建可靠有序通道规避 SIPSorcery 远端通道参数缺失。
  - `test:udp:original-worker` 验证双向数据与非法通道拒绝，`test:udp:original-plugin` 在独立网络命名空间验证真实插件信令、38960/UDP、五通道及租约；跨机器认证、客户端与真实 Streamer 尚未完成。

- ✅ [2026-12-06] 在同机真实 WebRTC 会话中验证原协议桥接原语的四路 TCP 与发现 UDP 并行往返。
  - 新增 `tests/StunInterop/OriginalBridgeInterop.cs` 和 `test:udp:original`；测试接线不提供生产入口，也不等同跨 NAT 或 Android 客户端实现。

- ✅ [2026-12-06] 验证单个 WebRTC 连接同时传输双向 DataChannel 与音频 RTP，并定位 SIPSorcery 固定 UDP 端口必须为偶数的约束。
  - 新增 `tests/StunInterop/BundleInterop.cs` 和 `test:udp:bundle`，使用本机实际 UDP；该实验没有实现原协议隧道、APK 聚合或跨 NAT 打洞。

- ✅ [2026-12-06] 实现内网证书设备目录、可见性授权、独立宿主上线代理与基础 STUN Binding 服务。
  - 新增 `src/`、`scripts/`、`tests/`、`package.json`、`docs/usage/local-directory.md`；默认仅回环监听，WPF 可查询经管理员授权可见的宿主。自动化测试及 .NET、Android STUN 互通结果见 `docs/self-test.md`。
  - 目录授权不等于宿主远控授权；宿主可信配对、UDP 控制、跨 NAT 信令和中转仍在待办中，尚未部署或进行 Windows 端到端远控验收。

### 内网 UDP 穿透验证

- ✅ [2026-12-06] 完成内网 STUN/ICE 方案梳理，明确现有插件信令、受影响文件、受限监听、隔离测试和跨 NAT 验证边界。
  - 新增 `docs/design/lan-ice-stun.md`、`docs/spec/lan-ice-stun.md`、任务与待办；只检查现有代码和环境，尚未改代码或运行网络测试。
- ✅ [2026-12-06] 核对当前原协议直连：UDP 38850 用于发现及 hello，消息、数据/输入、视频和音频为四路 TCP；补充 WebRTC UDP 方案不能直接穿透原协议 TCP 的边界。
  - 更新 `docs/design/lan-ice-stun.md`、`docs/spec/lan-ice-stun.md` 和 `docs/todo.md`；静态核对客户端代码，未新增网络实测。
- ✅ [2026-12-06] 完成虚拟桌面局域网直连、UDP 聚合、跨 NAT、信令、中转与 TCP 回退的总体设计，明确 LAN 无需 relay。
  - 新增 `docs/design/transport-aggregation.md`、`docs/spec/transport-aggregation.md` 和任务文档，更新早期方案及待办；对照插件和客户端源码、协议标准完成设计，未改运行代码或执行网络测试。
- ✅ [2026-12-06] 完成 relay 统一设备管理、设备密钥配对、分级授权、离线直连与撤销一致性设计，并记录现有账号名匹配和回环免认证的接入限制。
  - 新增 `docs/design/device-identity-and-authorization.md`、`docs/spec/device-identity-and-authorization.md` 和任务文档，更新传输设计及待办；只读检查现有认证代码，未修改或测试实际认证。
