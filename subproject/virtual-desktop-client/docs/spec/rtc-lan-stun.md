# WPF WebRTC 局域网 STUN 配置伪代码

```text
宿主 UDP 端口 = 读取 network.ice 权威配置 → 显示 0 或 1024–65534 的偶数 → 与 STUN 地址一起请求保存 → 宿主确认后更新显示；旧文件奇数可显示但不能保存或启动；仅新会话生效
端口错误 = 宿主发送 media_udp_start_failed_check_port → 在播放器显示固定 UDP 媒体端口启动失败并提示检查端口是否占用
已认证连接 = 接收服务端 config.current → 从权威数据读取 stunServer → 缺失、断线或尚未收到时使用空列表
视频连接 = 开始 WebRTC 时读取本次会话最近权威值 → 非空则加入 RTCConfiguration.iceServers → offer/answer 与候选仍经现有插件会话交换
更新 = 接收 config.current(scope=network.ice) → 只替换后续会话读取的权威值 → 当前连接不静默重启
界面 = 宿主能力配置含 stunServer → 展示权威值与输入框 → 用户保存时发送 type=config.set + scope=network.ice → 等待广播后更新已生效提示 → 断开或旧宿主无字段时禁用设置
浏览器 ICE = 插件初始或 network.ice 权威配置包含字符串 stunServer → 暂存地址 → 下次创建 RTCPeerConnection 使用该 STUN 或空列表 → 断线清空 → 老宿主不提供时空列表
设备目录 = 用户提供 relay WSS 地址、固定的服务端证书 SHA-256 指纹与本机客户端证书 → TLS 校验名称/有效期与固定指纹 → 双向 TLS 完成设备证明 → 查询授权设备列表
选择设备 = 用户显式选择有内网候选的目录项 → 将地址和端口填入既有插件连接表单 → 仍按旧插件方式独立认证 → 目录信息不代表宿主身份绑定或操作授权 → relay 不可用时仍可手工直连
本地密钥 = 用户输入的 PFX 密码只驻留当前操作 → 使用临时密钥加载 → 操作结束清除输入和释放证书 → 不保存到设备偏好或日志
UDP 控制聚合 = WPF(RtcVideoReceiver) 与 Web(index.html) 在 rtc.offer 前创建可靠有序 DataChannel("control") → 通道打开后将实时 input.send/input.release 经单一权威路径发往 DataChannel(上限 4096 B)，未开启或关闭时自动回退 WebSocket(绝不双发) → 界面显式区分显示控制路径(UDP DataChannel / WebSocket)
目录细粒度授权 = RelayDevice 解析并显示可选 scopes 列表 → RelayDirectoryClient.GrantPluginAsync 请求 purpose=plugin.session 短期凭证 → PluginSessionClient.ConnectWithRelayGrantAsync 完成 session.challenge → 取证 → session.authenticate(kind=relay.grant)
双模式服务端证书校验 = RelayDirectoryClient.CertificateValidator(serverFingerprint) → 非空时固定校验叶证书 SHA-256 指纹与有效期；留空或空白时要求系统根 CA 验证通过且主机名匹配（SslPolicyErrors.None），支持标准公网域名证书（如 c.aasc.us）
```
