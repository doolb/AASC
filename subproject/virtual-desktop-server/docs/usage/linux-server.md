# Linux 仅端口转发宿主

本页介绍无头转发和入网。如果需要控制画面，请同时阅读[独立桌面](standalone-desktop.md)。只启用下列配置不会开放屏幕和输入。

`vd-server` 面向使用 glibc 的 Linux x64 与 ARM64。无需显示会话、GPU 或预装 .NET 运行时。控制端支持 TCP 和 UDP，宿主只启动用户显式选择的入口。请使用同一普通用户完成初始化和运行。每条命令都可加 `--dir` 指定专属目录，默认 `~/.config/aasc-vd-server/`。

## 安装

使用已生成的 `vd-server-linux-x64.tar.gz` 和同名的 `.sha256` 文件。ARM64 将下方 `rid` 改为 `linux-arm64`。在包所在目录执行，首次安装请使用空的安装目录。

```sh
rid=linux-x64
sha256sum -c "vd-server-$rid.tar.gz.sha256"
install -d -m 0755 "$HOME/.local/share/aasc-vd-server"
tar -xzf "vd-server-$rid.tar.gz" --strip-components=1 -C "$HOME/.local/share/aasc-vd-server"
export PATH="$HOME/.local/share/aasc-vd-server:$PATH"
vd-server --help
```

从源码构建时保留同一仓库内的 `virtual-desktop-client` 和 `virtual-desktop-streamer`。在仓库根目录用 .NET 10 SDK 与 npm 执行以下命令。产物放在 `subproject/virtual-desktop-server/artifacts/`，包含许可、依赖清单、本文和用户服务模板。构建仅生成本地包。

```sh
npm --prefix subproject/virtual-desktop-server run restore -- --locked-mode
npm --prefix subproject/virtual-desktop-server run build
npm --prefix subproject/virtual-desktop-server run publish:linux
```

## 1. 不联网使用

下文 `CONTROLLER_PIN` 代表控制端证书的完整 SHA-256 指纹，`RELAY_ACCOUNT` 代表账号名。请先设置示例使用的变量。

```sh
vd-server setup --lan-address 192.168.1.20 --lan-port 38961 --lan-auth pins
vd-server status
vd-server lan-trust add --pin "$CONTROLLER_PIN"
vd-server lan-trust list
vd-server run
```

1. 宿主生成网关身份并显示网关证书 SHA-256 指纹。无需注册账号、扫码或下载授权公钥。
2. 在 WPF 左侧或 Android 底部打开“转发”，找到“局域网直连”。保持目录授权关闭，复制界面显示的控制端指纹。通过可信渠道双向核对完整指纹。将**控制端指纹**加入宿主名单，给控制端填写**网关指纹**。
3. 控制端选择 `192.168.1.20:38961`，填写网关指纹。示例中的地址需替换为宿主的实际私网地址。连接后配置本机监听和远端目标。例如控制端 `127.0.0.1:18080/TCP` → Linux `127.0.0.1:8080/TCP`，访问控制端的 `18080` 即可使用宿主上的服务。另一台内网设备需填写 Linux 所在网络可达且策略允许的目标 IP。
4. 删除信任用 `vd-server lan-trust remove --pin "$CONTROLLER_PIN"`。运行中的服务复核名单并断开该指纹的静态会话。空名单拒绝所有连接。

离线 LAN 不依赖 Relay。若希望账号停用时连接一同终止，可在完成下节的宿主登记后改用 `--lan-auth relayGrant`。该模式由控制端直连宿主，双方仍需在线访问目录授权服务，不能在断网时自动切换到 `pins`。

## 2. 公网接入

以下方式三选一。推荐使用手机审批，`--name` 为目录显示名。

```sh
vd-server setup --join --relay wss://c.aasc.us/vd-relay/devices --pin ca --name my-linux
```

服务在终端显示审批二维码、申请编号和 4 位确认码。手机确认角色为宿主机后批准。服务向同一 Relay 取回一次性绑定码和可选授权公钥，核对来源后完成登记。若 Relay 未返回授权公钥，需另行提供管理员确认的公钥。

已有 `role=host` 绑定码时，从标准输入读入，不把码写进命令行。使用账号时交互输入口令与 TOTP。这两种方式都需事先取得对应 Relay 的授权公钥，或使用本机已固定的同源公钥。

```sh
vd-server setup --bind-uri-stdin --grant-pub ./grant.pub.pem --name my-linux
vd-server setup --relay wss://c.aasc.us/vd-relay/devices --pin ca --account "$RELAY_ACCOUNT" --grant-pub ./grant.pub.pem --name my-linux
```

运行 `vd-server run` 后在 WPF 或 Android 的“公网”页核对宿主，点击卡片上的“仅转发”。可在[控制端转发页](../../../virtual-desktop-client/docs/usage.md)管理规则。切换页签保留隧道，用完后请点“断开转发”。同一宿主只能占用一条反向路由。两种入口同时启用时分别监听私网 IP 和回环 IP。公网登记不改变已选的 LAN 鉴权方式。`relay.enabled` 仅控制反向路由，已登记的宿主也可单独使用 LAN 目录授权。除静态指纹名单外，入口和策略变更在服务重启时生效。

## 3. 本机运行约定

| 项目 | 实际行为 |
|---|---|
| `server.json` | `lan.enabled`、`lan.address`、`lan.port`、`lan.auth`、`lan.allowedControllerPins`、`relay.enabled`、`relay.devicesUrl`、`relay.pin`、`relay.stun`、`relay.allowTurn`、`gatewayName`、`gatewayPort`、`maxSessions`、`forwardPolicy`。仅本机可写 |
| 默认值 | LAN 和反向连接分别显式启用。LAN 端口与反向网关端口默认均为 38961，网关名 `gateway.local`，总会话数 2，宿主 TURN 回退默认关。若需回退，宿主、控制端和 Relay 三方均需允许 |
| 目标收窄 | 默认沿用 Phase 4B 私网和回环范围并应用 Linux 固定拒绝项。只需访问上例时可设置 `forwardPolicy.loopbackOnly=true` 和 `forwardPolicy.allowedPorts=[8080]`。`allowedCidrs` 可限制私网范围。IPv6 链路本地目标另需指定 `forwardPolicy.linkLocalInterface` |
| 本地身份 | `gateway.pfx` 用于内层 WSS。`host.pfx` 用于 Relay。`grant.pub.pem` 用于验签。初始化默认保留已有身份，新证书需重新核对指纹 |
| 文件与日志 | 专属目录 0700，配置、证书、密码文件 0600，从创建开始限制权限。拒绝符号链接、非普通文件与错误所有者，采用同目录临时文件原子替换。日志排除口令、绑定码、令牌、证书私钥、SDP 和转发数据 |
| 运维 | `status` 在本机显示入口、配对所需的公开指纹及运行状态，区分“已配置”“已监听”“反向在线”。不开放 HTTP 管理端口。建议以独立非 root 用户运行，systemd 与 setup 使用相同账号和目录 |

Linux 的 [进程命令行](https://man7.org/linux/man-pages/man5/proc_pid_cmdline.5.html) 可能包含启动参数。敏感输入使用无回显终端或受保护的标准输入。路径保护覆盖所有层级，可参考 [openat2 的路径解析限制](https://man7.org/linux/man-pages/man2/openat2.2.html)。

## 4. 同时启用两个入口

假设已经用上面的任一方式登记宿主。以下设置保留宿主证书和网关指纹，不重复入网。部署环境如只需要回环服务，建议限定目标和端口。

```sh
vd-server setup --lan-address 192.168.1.20 --lan-port 38961 --lan-auth pins \
  --relay-enabled true --gateway-port 38961 --max-sessions 2 \
  --loopback-only true --allowed-ports 8080,8443
vd-server status
```

- 两个入口分别绑定 `192.168.1.20:38961` 和 `127.0.0.1:38961`。若在同一台机器以回环测试 LAN，请给它不同的端口。允许 LAN 来源访问指定 TCP 端口及协商选出的动态 UDP 端口。公网入口由宿主主动连出，不要求把 `38961` 映射到互联网。
- `vd-server setup --lan-auth relayGrant` 把现有 LAN 监听切换到目录授权。控制端勾选“使用已绑定的 Relay 账号授权”，另填 `status` 中的 `relay.hostId`，不使用静态名单。`--relay-enabled false` 可只关闭反向路由。`--lan-enabled false` 可只保留公网。至少启用一个入口。
- `--allow-turn true` 允许已获授权的公网会话在客户端也允许时申请中转。默认关闭。`--stun stun:c.aasc.us:443` 仅影响公网，不对 LAN 生效。
- `--allowed-cidrs 127.0.0.0/8,::1/128,192.168.1.0/24` 限制目标网段，`--link-local-interface eth0` 指定链路本地 IPv6 接口。多种限制同时生效。要恢复默认名单，停止服务后将相应的 `allowedPorts` 或 `allowedCidrs` 改为 `null`，空数组会禁止全部。不要在控制端将监听范围扩大到所有网卡，除非确实需要其他设备访问。
- `setup` 要求服务已停止。`lan-trust add/remove` 可以在运行时使用，每秒复查。`status` 显示配置、网关指纹、运行锁和最近 30 秒内的运行快照，`reverseOnline` 只代表反向信令已连接。

## 5. systemd 用户服务

初始化完成后执行。以下模板使用默认安装位置和默认数据目录，自定义目录时同时修改 `ExecStart` 与 `ReadWritePaths`。

```sh
install -Dm644 "$HOME/.local/share/aasc-vd-server/virtual-desktop-server.service" \
  "$HOME/.config/systemd/user/virtual-desktop-server.service"
systemctl --user daemon-reload
systemctl --user enable --now virtual-desktop-server.service
systemctl --user status virtual-desktop-server.service
journalctl --user -u virtual-desktop-server.service -n 40
```

用户服务随用户管理器启动。若需要在没有登录会话时也运行，由机器管理员按本机策略配置用户驻留。更改配置或更换程序前先执行 `systemctl --user stop virtual-desktop-server.service`，完成后用 `systemctl --user start virtual-desktop-server.service` 启动。

## 6. 常见故障

| 现象 | 核对项 |
|---|---|
| `unsafe_permissions` 或 `invalid_directory_component` | 检查专属目录归属和 0700 权限，确认各级路径均无链接。目录内的文件应为同一用户所有的 0600 普通文件 |
| `unassigned_address` 或 `listener_conflict` | 使用已分配给本机的私网 IP，检查 LAN 和反向网关是否占用同一端点 |
| `grant_key_required` 或 `grant_key_mismatch` | 向同一 Relay 管理员核对授权公钥。计划轮换时先在本机原子替换为同时含新旧公钥的 PEM，签发切换完成后再移除旧公钥 |
| 认证失败 | 核对双方证书指纹、时间及 `lan.auth`。动态授权还需同一目录中的 `original.control` 和 `port.forward`。静态指纹与目录证书 ID 可能不同 |
| 已连接但服务不可用 | 核对控制端规则是否已启用、本地端口是否被占用、目标是否在宿主允许范围内，并确认宿主可直接访问目标。目标只能填写 IP |
| 点击桌面连接收到 `forward_only_host` | 一期只支持仅转发。请在公网设备列表点击“仅转发”或使用局域网入口 |
