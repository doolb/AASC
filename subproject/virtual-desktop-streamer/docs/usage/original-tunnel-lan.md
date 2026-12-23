# 原协议 UDP 聚合：局域网服务端试用

当前服务端可在局域网使用双向 TLS 信令协商原协议 UDP 聚合。WPF 和 Android 已增加独立试验入口，网页尚未接入；现阶段仅有隔离网络假服务测试，不能认为外网打洞、原厂 Streamer 或 Android APK 已经验收。原有局域网原协议直连入口保持独立，不需要 relay、STUN 或本网关。

## 本机配置

使用包含最新 `remote-gamepad` 和 `BrowserMedia` 的配套构建，在插件数据目录创建 `original-gateway.json`。该文件由宿主本机管理员维护；缺失或 `enabled: false` 时网关不启动。以下 Windows 路径只是示例，应替换为本机实际文件：

```json
{
  "enabled": true,
  "listenAddress": "192.168.1.61",
  "port": 38961,
  "certificatePath": "D:\\AASC-Data\\tls\\server.pfx",
  "certificatePasswordFile": "D:\\AASC-Data\\tls\\server-password.txt",
  "controllerFingerprints": "客户端证书SHA256指纹",
  "pluginTokenFile": "D:\\AASC-Data\\tls\\plugin-token.txt",
  "allowedOrigin": "-"
}
```

`listenAddress` 必须是宿主已分配的回环或私有 IPv4，不接受公网或通配地址；`port` 是信令 TCP 端口，必须与插件 TCP 端口不同。`controllerFingerprints` 填写客户端公钥证书的 SHA-256 指纹，多个指纹用英文逗号分隔；它是本机网关授权名单，与 relay 设备可见性独立。名单中的证书获得完整原协议隧道权限，包括输入通道，目前不能单独授予只看画面权限；修改名单后需重启插件，才能断开旧会话并生效。服务端 PFX 需包含私钥及与访问地址匹配的 SAN。客户端必须验证服务端证书的信任或固定指纹、名称和有效期。

证书密码文件与插件令牌文件使用**原始 UTF-8 内容**，不自动去除换行；令牌必须与插件宿主令牌完全一致。证书私钥、密码和令牌应由操作系统文件权限限制给宿主服务账号及管理员，不能提交 Git 或写入日志。完成本机配置后重启插件；已认证连接的 `session.ready` 可检查 `originalGatewayRunning`，失败时 `originalGatewayError` 为 `gateway_start_failed`。普通插件连接仍可使用。

原协议聚合 UDP 端口通过现有 `config.set(scope="network.ice")` 设置 `mediaUdpPort`：`0` 为系统自动分配，固定值必须是 1024–65534 的偶数，例如 `38960`。修改只影响新会话。TCP 信令端口与 UDP 数据端口需分别按局域网防火墙规则放行。

`allowedOrigin: "-"` 只允许没有 Origin 的原生客户端；网页必须将它设为允许网页的完整 HTTPS Origin，例如 `https://192.168.1.39:8443`。浏览器还需要本机可用的客户端证书及可信服务端证书；是否自动选择证书取决于浏览器和系统。不得将网关暴露到公网，当前本地证书名单与即时撤销尚未与 Relay 同步，也未经过独立安全审计。

### 可选 Relay 连接授权

在上述 JSON 中同时增加 `"relayGrantPublicKeyFile": "D:\\AASC-Data\\tls\\grant-public.pem"` 和 `"hostDeviceId": "宿主证书SHA256指纹"`，重启插件后网关还会要求 Relay 签名凭证。两项必须一起配置，公钥必须是管理员通过可信渠道固定的 RSA 公钥；不要把 Relay 签名私钥放在宿主。Relay 的签名密钥和设备授权配置见 [设备目录说明](../../../virtual-desktop-relay/docs/usage/local-directory.md)。

启用后，网关首先发送 `gateway.challenge`，客户端用当前证书身份、目标宿主和该挑战向 Relay 请求 `device.connection.grant`，再向网关发送 `{"type":"gateway.authenticate","token":"收到的凭证"}`；成功后才收到 `gateway.ready`。凭证有效 30 秒且只对当前挑战和证书有效，时钟偏差会导致拒绝。宿主名单仍必须允许该证书；未启用监听时，网关在剩余授权期的一半发起新挑战，拒绝或逾期终止。旧客户端不支持续验时将断开。

需要实时撤权时，原网关 JSON 增加 `relayWatchFile`，指定管理员保护的绝对路径。可复用已启用的 original-relay.json，或使用只含 enabled=true、relayUrl（WSS 的 /grants/watch）、relayFingerprint、certificatePath、certificatePasswordFile 的独立 JSON。配置的宿主证书指纹必须等于 hostDeviceId。先升级 Relay 和客户端，再升级网关。监听授权通过才接入插件，配对被撤、换证或监听关闭立即退出，静默超过 12 秒同样退出。监听异常不会自动退回其他认证模式。

## 协议客户端

连接 `wss://<listenAddress>:<port>/original` 并提供已登记的客户端证书。收到 `gateway.ready` 后，创建一个无业务数据的 `Bootstrap` DataChannel 以生成 SCTP 协商节，发送 `rtc.original.offer`，其中 `id` 是本会话标识、`data` 是 JSON 字符串形式的 SDP offer。之后使用相同 `id` 交换 `rtc.original.ice` 和插件返回的 `rtc.answer` / `rtc.ice`；停止使用 `rtc.original.stop`，等待 `original.stopped`。信令不接受其它业务命令，客户端提交的绑定地址不会覆盖宿主配置。

`gateway.ready.protocol` 为 `2`。宿主主动创建可靠有序的 `Messaging`、`Input`、`Video`、`Audio`、`Discovery` 五条 DataChannel。发现通道打开后先收到单字节 `2`（READY），此时即可转发原协议发现和 hello。客户端需要使用某条 TCP 通道时发送单字节 `3`（OPEN）；宿主连接对应本机 TCP 服务，成功后回复单字节 `2`（READY），客户端必须等待 READY 后才能发送数据。业务消息首字节 `0` 后跟最多 16384 字节数据；TCP 通道单字节 `1` 表示对应发送方向结束，发现通道不接受 FIN 或 OPEN。每条 TCP 通道中的字节必须保持顺序和流控；发现通道中的每条 DATA 保留一个 UDP 报文边界。客户端必须正确处理半关闭、断线释放、拒绝及超时。该试验协议与旧版协议 1 不兼容；实际厂商发现响应的地址、hello 与四路连接时序仍需原厂实机验证。

测试：在具备 .NET 10、OpenSSL、`ip` 和 Linux 用户/网络命名空间的环境中，先构建 `BrowserMedia`，再在 relay 子项目执行 `npm run test:udp:original-gateway`；测试只使用隔离命名空间及假原协议服务。Windows 真机、真实游戏流、Android APK 和不同 NAT 仍待验证。
