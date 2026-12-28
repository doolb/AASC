# 公网 Relay 多账号 2FA 部署与使用指南（c.aasc.us）

## 1. 目录与网络边界原则（重要）

- **公开下载目录**：`~/a/virtual-desktop/`（对应公网 `https://c.aasc.us/mnt/virtual-desktop/`），仅放客户端/服务端安装包、单页网页与 `manifest.json`。
- **Relay 私有运行目录**：`~/vd-relay-service/`（`chmod 700`，位于 Web 根目录之外），存放 Relay 代码、`data/auth-accounts.json`、`data/directory.json`、独立签名私钥 `data/grant.key`、反代共享密钥 `data/proxy.secret` 与内置 TURN 密钥 `data/turn.secret`。**严禁把任何私钥或 `data/` 目录放入 `~/a/`。**
- **同域名复复用 443 端口（无需 `coturn`）**：
  - `443/TCP`：复用 `c.aasc.us` 现有 Apache 2.4 与 Let's Encrypt 证书，仅将 `/vd-relay/*` 反向代理至本机回环 `127.0.0.1:38970`。
  - `443/UDP`：由 Relay 内置 STUN + TURN 服务（`--builtin-turn enabled --stun-port 443`）直接监听，免部署 `coturn`，且在停用账号或撤权时毫秒级销毁活动 TURN 分配。

---

## 2. 本机 CLI 初始化与查看 2FA 二维码（唯一绑定入口）

登录服务器 `ssh as@c.aasc.us`，在 `~/vd-relay-service/` 下通过 CLI 管理账号与二维码（公网不开放任何注册、查码或 2FA 初始化接口）：

```sh
cd ~/vd-relay-service
mkdir -p data && chmod 700 data

# 1. 创建账号（如 alice）：设置 ≥10 位口令 → 终端直接渲染高对比二维码，手机验证器扫码 → 输入当前 6 位动态码确认 → 离线抄录 8 个一次性恢复码
npm run account:init -- --data ./data/auth-accounts.json --account alice --issuer AASC-Relay

# 2. 需要第二个独立隔离账号（如 bob）时重复执行
npm run account:init -- --data ./data/auth-accounts.json --account bob --issuer AASC-Relay

# 3. 换手机/重新查看 2FA 二维码（必须先通过本机口令核验，不暴露任何网络接口）
npm run account:show-2fa -- --data ./data/auth-accounts.json --account alice --issuer AASC-Relay

# 4. 为手机/电脑生成 5 分钟有效的一次性扫码绑定二维码（不含口令与永久 TOTP 密钥，用过即毁）
npm run account:bind-qr -- --data ./data/auth-accounts.json --account alice --relay wss://c.aasc.us/vd-relay/devices
# 若为 Windows 宿主（Streamer）生成绑定码，加 --role host：
npm run account:bind-qr -- --data ./data/auth-accounts.json --account alice --relay wss://c.aasc.us/vd-relay/devices --role host

# 常用本机管理命令
npm run account:list -- --data ./data/auth-accounts.json
npm run account:disable -- --data ./data/auth-accounts.json --account bob   # 立即踢掉 bob 全部在线设备、反向路由与内置 TURN 分配
npm run account:enable -- --data ./data/auth-accounts.json --account bob
npm run account:reset-2fa -- --data ./data/auth-accounts.json --account alice  # 重置 TOTP 密钥与恢复码并重新打印二维码
```

---

## 3. 准备独立密钥与启用 `c.aasc.us` 同域名 443/TCP + 443/UDP（推荐，免 `coturn`）

### 3.1 生成三组相互独立的 `0600` 密钥

```sh
cd ~/vd-relay-service
# 1. 独立 RSA-2048 短期授权签名私钥（严禁复用 TLS 私钥）
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out ./data/grant.key
chmod 600 ./data/grant.key
openssl pkey -in ./data/grant.key -pubout -out ./data/grant.pub.pem

# 2. Apache ↔ 本机回环 Relay 的受信任反代共享密钥（32-64 位随机串）
openssl rand -hex 32 > ./data/proxy.secret
chmod 600 ./data/proxy.secret

# 3. Relay 内置 TURN 限时凭证共享密钥
openssl rand -hex 32 > ./data/turn.secret
chmod 600 ./data/turn.secret
```

### 3.2 启动 Relay（本机回环信令 + 443/UDP 内置 STUN/TURN）

> `c.aasc.us` 使用 [systemd 用户级守护](relay-systemd.md)。以下命令展示前台进程的参数，已托管的实例不要再启动第二份。既有用户级环境依赖 Node 的低端口绑定能力，新机器也可使用系统级模板仅给该服务授权。安装单元不会修改 Node 或系统端口策略。

```sh
PUBLIC_IP=120.79.245.103   # 替换为 c.aasc.us 公网 IPv4
node src/server.cjs \
  --listen 127.0.0.1 \
  --port 38970 \
  --base-path /vd-relay \
  --trusted-proxy-secret-file ./data/proxy.secret \
  --allow-enroll enabled \
  --auth-accounts ./data/auth-accounts.json \
  --data ./data/directory.json \
  --grant-key ./data/grant.key \
  --admin <管理员证书64位SHA256指纹> \
  --rendezvous enabled \
  --builtin-turn enabled \
  --stun-listen 0.0.0.0 \
  --stun-port 443 \
  --turn-public-ip "$PUBLIC_IP" \
  --turn-url "turn:c.aasc.us:443?transport=udp" \
  --turn-secret-file ./data/turn.secret \
  --turn-min-port 49152 \
  --turn-max-port 49400 \
  --turn-realm c.aasc.us
```

- `--trusted-proxy-secret-file` 启用时，Relay 代码**强制仅允许监听回环地址**（`127.0.0.1` / `::1`），防止公网绕过反代直连。
- `--builtin-turn enabled` 启用时，内置 STUN/TURN 共用 `443/UDP`，内置 SSRF 黑名单自动阻断 `127.0.0.0/8`、`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`、`100.64.0.0/10`、`169.254.0.0/16`（云元数据 `169.254.169.254`）、组播及 IPv6 ULA/LL；同服务器双端中继支持内存桥接，避免云主机 EIP 回环发卡问题；防火墙/安全组仅需放行 `443/TCP`、`443/UDP` 与中继端口段 `49152-49400/UDP`。
- 不再需要绑定新设备时，可将 `--allow-enroll` 设为 `disabled`。

### 3.3 Apache 2.4（`c.aasc.us:443`）反向代理配置片段

先按需启用代理与 WebSocket 模块（需管理员执行）：
```sh
sudo a2enmod proxy proxy_http proxy_wstunnel headers rewrite ssl
```

在 `/etc/apache2/sites-available/default-ssl.conf` 的 `<VirtualHost *:443>` 内加入以下片段（`SSLVerifyClient optional_no_ca` 必须放在 `<VirtualHost>` 级而非 `<Location>` 内，以在 TLS 1.3 初始握手阶段请求客户端证书，兼容 Windows SChannel / Android BoringSSL / `.NET ClientWebSocket` / Node.js，同时因是 `optional_no_ca` 不会阻断普通浏览器和 `curl` 访问 `/mnt/`）：

```apache
# 在初始 TLS 握手阶段以 optional_no_ca 请求可选客户端证书（避免 TLS 1.3 Post-Handshake Auth 兼容问题）
SSLVerifyClient optional_no_ca
SSLVerifyDepth 1

<Location "/vd-relay">
    SSLOptions +ExportCertData

    # 先清除外部请求可能伪造的头，再写入本机共享密钥、真实客户端 IP 与 TLS 握手实测客户端证书
    RequestHeader unset X-AASC-Proxy-Secret
    RequestHeader unset X-AASC-Client-Cert
    RequestHeader unset X-AASC-Client-IP
    RequestHeader unset X-Real-IP
    RequestHeader set X-AASC-Proxy-Secret "<与 ./data/proxy.secret 完全一致的随机密钥>"
    RequestHeader set X-AASC-Client-IP "%{REMOTE_ADDR}s"
    RequestHeader set X-AASC-Client-Cert "%{SSL_CLIENT_CERT}s"

    ProxyPreserveHost On
    ProxyPass        "ws://127.0.0.1:38970/vd-relay" upgrade=websocket timeout=3600
    ProxyPassReverse "ws://127.0.0.1:38970/vd-relay"
</Location>
```

校验并重载 Apache：
```sh
sudo apache2ctl configtest && sudo systemctl reload apache2
```

---

## 4. 客户端与宿主连接参数（同域名 443 模式）

- **Relay 目录地址（Client）**：`wss://c.aasc.us/vd-relay/devices`
- **首次 2FA 绑定地址（Client `EnrollAsync`）**：直接传 `wss://c.aasc.us/vd-relay/devices`（自动派生 `/vd-relay/enroll`）或显式 `wss://c.aasc.us/vd-relay/enroll`
- **宿主反向代理地址（Streamer `original-relay.json`）**：`wss://c.aasc.us/vd-relay/rendezvous/host`（自动派生 `/vd-relay/rendezvous/data`、`/vd-relay/grants/watch`、`/vd-relay/rendezvous/ice`）
- **Relay 证书指纹（`relayFingerprint` / 目录指纹）**：填写 `ca`（决策 3B：公网域名自动使用系统根 CA 链校验 `c.aasc.us` 证书；内网或纯 IP 仍强制 64 位 SHA-256 指纹）
- **STUN 地址（可选）**：`stun:c.aasc.us:443`

---

## 5. 首次 2FA 绑定设备与账号内自助管理

- **首次入网（一次性）**：新设备本地生成独立客户端证书后，通过 `wss://c.aasc.us/vd-relay/enroll` 发送 `device.enroll`（附 `account`、`password`、`totp`、`name`、`role`）。Relay 从 mTLS 客户端证书计算指纹并登记到 `owner = account`，按决策 1B 自动在**同账号内部**建立控制端 ↔ 宿主默认授权（绝不跨账号）。绑定后客户端立即清空口令与动态码，此后日常上线和连线全部走 mTLS 证书，免输 2FA。
- **账号内自助管理**：已绑定控制端连上 `/vd-relay/devices` 后，发送 `auth.2fa.verify`（口令 + 6 位 TOTP）获得 10 分钟本账号管理提权，可对**自己名下**设备执行 `device.permission.set`（可随时撤销或收紧 `scopes`/`expiresAt`）、`device.rename`、`device.rotate`、`device.remove`，对其他账号设备一律返回 `forbidden`。
- **独立直连端口备用方案**：如果不经过 Apache 443 反代，也可去掉 `--base-path` 与 `--trusted-proxy-secret-file`，直接以 `--listen 0.0.0.0 --port 38970 --public-bind enabled --cert /etc/ssl/certs/c.aasc.us.fullchain.pem --key /etc/ssl/private/c.aasc.us.key` 启动直连模式（此时内置 TURN 仍可照常使用 `--builtin-turn enabled --stun-port 443`）。

## 同账号远程唤醒

使用新版 Relay 和支持唤醒登记的反向宿主。控制端对目标和代发电脑均须拥有有效的 original.control 授权。唤醒不使用 TURN，普通账号也可唤醒已授权电脑。每台目标 15 秒内只受理一次，等待发送回执最多 5 秒。唤醒网卡 MAC、网段和出口的匹配摘要随设备目录保存，限制目录文件读取权限，移除设备时删除对应资料。旧宿主没有登记能力，升级后需重新上线。
