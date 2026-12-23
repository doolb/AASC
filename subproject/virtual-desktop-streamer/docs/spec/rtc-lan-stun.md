# 插件 WebRTC 局域网 STUN 配置伪代码

```text
输入 = 已认证控制端 config.set(scope=network.ice, stunServer, 可选 mediaUdpPort) → 校验 STUN 地址及 UDP 端口（0 或 1024–65534 的偶数）→ 原子保存权威值 → 广播 config.current；旧客户端未传端口时保留当前值；旧文件中已有的奇数允许读取但拒绝启动并提示修改
初始化 = 读取 remote-options.json 的 stunServer → 缺失或空值使用空列表 → session.ready/config.current 补发当前值
媒体 = 插件启动 BrowserMedia → 传递已校验的 stunServer 与 mediaUdpPort → WebRTC 设置 iceServers 并绑定指定 UDP 端口（0 为系统选端口）→ 与原有租约和 rtc.ice 信令协作；端口冲突报错不静默切换
兼容 = 未配置 STUN 时保持原有局域网 host 候选行为 → 停止/重连释放媒体进程与 UDP socket
控制通道 = BrowserPeer 接受首个可靠有序 DataChannel("control"，单帧上限 4096 B) → 收到控制 JSON 后经私有管道发 rtc.control → 插件校验 protocol=2、access.Allows(仅限 input.send/input.release，排除非输入与超长文本) 与连续指针单调 sequence 后执行；通道关闭或断开上报 rtc.control.closed 并立即 ReleaseInput
RTCP PLI = BrowserPeer 监听 OnReceiveReport 中视频 PSFB(PLI/FIR) → 500 ms 节流 → 发送 rtc.encoding(bitrate=当前或0, forceKeyFrame=true) → 宿主编码器强制生成 IDR，bitrate=0 仅出关键帧不修改当前码率
插件短期凭证 = /session 接受 session.challenge 生成单连接 32 字节随机挑战(5 秒单次) → session.authenticate(protocol=2, kind=relay.grant, token) 读取本地 relay-plugin-grant.json 与固定公钥 PEM(1–2 枚，禁符号链接) → 验签 aasc-plugin-grant-v1 并核对 aud/challenge/时效 → 取 token.scopes ∩ 本地 controller.allow 交集 → 失败直接 unauthorized 绝不回退回环免认证或旧令牌
```
