# 本地证书设备目录与内网 STUN

当前是内网第一阶段：relay 提供证书设备目录、可选 STUN Binding 和可选原协议短期连接凭证；独立宿主代理上报内网地址；WPF 可以用客户端证书查询获授权可见的宿主并填入连接表单。原协议网关可选择同时要求 Relay 授权与宿主本地证书名单；WPF 和 Android 均有反向信令试验入口，宿主逐操作授权待完善。不提供公网信令、穿透成功保证、TURN、媒体中转或公网服务。

## 准备证书

服务端、管理员、每个宿主和每个控制端各自准备证书和私钥，设备证书必须由管理员通过可信渠道核对 SHA-256 证书指纹后登记。服务端证书的 SAN 应包含客户端实际使用的 IP 地址；过期或更换证书需要重新登记。管理员指纹与设备指纹不能相同。私钥和 PFX 应存放在权限受限目录，不纳入 Git、日志和普通配置；本阶段文件证书模式不等同操作系统硬件密钥保护。

查看证书指纹（只输出公钥证书摘要，不输出私钥）：

```sh
openssl x509 -in server.crt -noout -fingerprint -sha256
openssl x509 -in admin.crt -noout -fingerprint -sha256
openssl x509 -in host.crt -noout -fingerprint -sha256
openssl x509 -in client.crt -noout -fingerprint -sha256
```

WPF 设备页使用带私钥的 PKCS#12/PFX；可通过 `openssl pkcs12 -export -inkey client.key -in client.crt -out client.pfx` 交互式设置密码。WPF 操作结束会清空密码框，不写入设备记录；PFX 文件本身仍需由用户妥善保管。

## 启动

在 `subproject/virtual-desktop-relay` 运行 `npm ci` 后，替换以下示例中的地址、路径和指纹：

```sh
npm start -- --listen 192.168.1.39 --port 38970 \
  --cert /安全目录/server.crt --key /安全目录/server.key \
  --admin 管理员证书SHA256指纹 --data /安全目录/directory.json \
  --stun-listen 192.168.1.39 --stun-port 38970
```

不传 `--listen` 默认只绑定 `127.0.0.1`；必须显式指定局域网 IP 才允许其他设备访问。服务不接受公网地址或通配地址作为绑定；STUN 只有显式传入 `--stun-port` 才启动，独立 UDP 端口可以与 TCP 目录端口同号。当前 STUN 限制回环、RFC1918、IPv4 链路本地、IPv6 ULA/链路本地来源；它只处理基础 Binding，请求受限速保护。公网地址、IPv6 GUA、TURN 和穿透成功不在此阶段支持范围。

客户端必须信任服务端证书，不能关闭 TLS 校验。示例自签服务端证书以其自身 `server.crt` 作为 `--ca`；采用机构 CA 时应提供相应 CA 链。证书里的地址必须匹配 `wss://` 地址。

## 设备登记与可见权限

管理员用自己的证书调用设备目录，实际值替换占位符。命令从标准输入读取一条 JSON；`id` 为请求关联 ID：

```sh
printf '%s\n' '{"type":"device.register","id":"1","deviceId":"宿主证书SHA256指纹","name":"主机","role":"host"}' | npm run client -- --url wss://192.168.1.39:38970/devices --ca /安全目录/server.crt --cert /安全目录/admin.crt --key /安全目录/admin.key
printf '%s\n' '{"type":"device.register","id":"2","deviceId":"控制端证书SHA256指纹","name":"客户端","role":"controller"}' | npm run client -- --url wss://192.168.1.39:38970/devices --ca /安全目录/server.crt --cert /安全目录/admin.crt --key /安全目录/admin.key
printf '%s\n' '{"type":"device.permission.set","id":"3","host":"宿主证书SHA256指纹","controller":"控制端证书SHA256指纹","allowed":true}' | npm run client -- --url wss://192.168.1.39:38970/devices --ca /安全目录/server.crt --cert /安全目录/admin.crt --key /安全目录/admin.key
printf '%s\n' '{"type":"device.list","id":"4"}' | npm run client -- --url wss://192.168.1.39:38970/devices --ca /安全目录/server.crt --cert /安全目录/admin.crt --key /安全目录/admin.key
```

`device.permission.set` 把 `allowed` 设为 `false` 可撤销目录可见性并阻止新连接凭证签发；`device.remove` 加 `deviceId` 删除设备并断开该设备的目录连接。删除或撤销目录权限不会自动终止既有宿主远控会话。普通控制端不能新增设备或更改可见性；未登记证书拒绝连接。

## 可选：原协议短期连接授权

在受保护目录创建与 TLS 私钥独立的 RSA 签名密钥（2048 至 4096 位），仅将公钥经可信渠道复制到宿主：

```sh
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out /安全目录/grant-private.pem
openssl pkey -in /安全目录/grant-private.pem -pubout -out /安全目录/grant-public.pem
```

将私钥文件权限限制为 Relay 服务账号和管理员可读，启动命令增加 `--grant-key /安全目录/grant-private.pem`。控制端使用已登记设备证书连接目录，并向宿主网关取得随机 `challenge` 后发送 `{"type":"device.connection.grant","id":"请求ID","host":"宿主证书SHA256指纹","challenge":"网关挑战"}`。Relay 仅对已授权的控制端和宿主签发 30 秒凭证；凭证通过受保护连接传输，不得写入日志或 URL。网关配置和认证报文见 [Streamer 说明](../../../virtual-desktop-streamer/docs/usage/original-tunnel-lan.md)。

宿主始终还要检查本地证书名单；仅配置 Relay 不会自动允许新设备。撤销目录权限立即阻止后续签发，但已签发凭证在过期前仍可能使用，未设监听的旧签名会话在续验时退出；如需立即阻断，需在宿主撤销本地名单并重启插件。Relay 和宿主时钟必须准确。当前功能仍只限内网测试，不能据此将原始发现端口、网关或目录暴露公网。

## 宿主上线与 WPF 查询

已登记宿主可以启动独立代理，向 relay 报告其局域网地址与插件端口：

```sh
npm run agent -- --url wss://192.168.1.39:38970/devices --ca /安全目录/server.crt \
  --cert /安全目录/host.crt --key /安全目录/host.key --address 192.168.1.61 --port 38960
```

代理只上报候选地址，不连接、代理或认证 RemoteGamepad；退出后目录在线状态及地址清除。地址必须是非回环内网 IPv4，同一个宿主身份只保留最新目录连接。

WPF“设备目录”输入 WSS 地址、**服务端证书的** SHA-256 指纹、本机控制端 PFX 路径和密码，查询可见设备；选择在线宿主后填入候选地址，再使用现有插件令牌单独连接。目录结果没有完成宿主证书身份绑定，应核对目标；如果 relay 不可用，可直接在原表单手动连接。

连接支持新版本插件后，可在 WPF“内网 STUN”中填写 `stun:192.168.1.39:38970` 并保存到宿主；清空值关闭。宿主会规范化、持久化并广播权威配置，新的视频会话应用；局域网直连不需要开启它。初版只接受内网 IPv4 STUN 地址，跨公网尚不支持。

同一配置中可以指定媒体 UDP 端口：`0` 让系统选择，固定端口必须为 `1024–65534` 的偶数，也可填写与插件 TCP 相同的 `38960`。旧版保存的奇数端口可以读取，但需要改为偶数或 `0` 才能启动媒体。端口被占用时媒体协商失败；当前只有单会话媒体绑定，控制消息仍走 WebSocket，尚不是多会话 UDP 聚合。

## 自测

运行 `npm test` 检查证书登记、权限、重启恢复及 UDP Binding；运行 `npm run test:directory:interop`、`npm run test:stun:interop` 和 `npm run test:udp:port` 分别验证 .NET 客户端证书目录、SIPSorcery STUN 互通及 TCP/UDP 同号端口独占释放（需要 .NET 10 与 OpenSSL）。这些测试不代表实际 Windows 远控、跨 NAT 或安全审计已完成。

运行 `npm run test:udp:bundle` 可以在本机验证一个 WebRTC 会话同时收发数据通道和音频 RTP；只验证传输，不代表原协议、音频解码或跨 NAT 已实现。

运行 `npm run test:udp:original` 使用本机假原协议服务，验证四个 TCP 与一个 UDP 发现通道通过同一 WebRTC UDP 会话往返；该测试接线不提供生产入口。

插件可选的原协议局域网双向 TLS 信令网关及其客户端协议见 [Streamer 局域网试用说明](../../../virtual-desktop-streamer/docs/usage/original-tunnel-lan.md)。网关可在本地证书授权之外启用目录签发的短期连接凭证，当前未接入 WPF 或 APK。

## 可见权限、控制权限与设备换证

管理员通过既有客户端发送 `device.permission.set`，在原 controller、host 和 allowed 字段外指定 `access`。选 `directory` 只允许目录发现，选 `original.control` 才允许反向路由和申请短期连接凭证。为兼容旧请求，首次授权省略此字段仍授予原控制级别，后续省略保留原级别。降为只读立即关闭该对设备的反向路由，取消可见仍用 allowed=false。存在只读权限时保存目录 v2，不能用旧服务打开。宿主网关仍须核验本地名单，已经签发的短期凭证和独立直连不随反向撤销自动失效。

管理员通过可信渠道核实新证书后，以 `device.rotate` 提交旧指纹 deviceId、新指纹 newDeviceId 和请求 id。该操作保留角色与权限，关闭旧身份的在线会话。新证书需重新上线，并在对应网关及客户端独立更新固定指纹和本地名单。不要把私钥、密码或令牌发到目录。

短期签发每秒每身份最多 12 次、全局 96 次。路由申请每秒每身份 12 次、全局 128 次。内网 STUN 每秒每地址 30 次、全局 200 次，超量丢弃。

启用签名后，已登记的宿主可在 `wss://目录地址:端口/grants/watch` 监听自己的配对。单连接只允许一条 `grant.watch` 文本订阅，字段为 type 和 controller。每四秒确认一次，主动撤权、降级及身份替换会关闭监听。该连接不参与目录在线登记。网关配置见 [持续授权](../../../virtual-desktop-streamer/docs/usage/original-tunnel-lan.md)。
