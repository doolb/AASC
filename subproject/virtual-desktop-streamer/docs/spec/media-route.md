# WebRTC 选路伪代码

```text
宿主读取管理员保护的 media-turn.json → 仅接受 v1 固定的 TURN 服务和密钥，凭据生命周期有界，按开关允许 TCP
v2 委派 media + media.turn + 可用配置 → session.ready 仅声明可用传输
rtc.turn 请求 → 按委派身份限频，检查连接、模式、配置与授权 → 为双方签发不同临时 HMAC → 只返回客户端参数及短时单次 ticket
rtc.offer 携 ticket → 同连接校验时效、授权、管理员配置与使用次数 → 取宿主参数并消费 ticket → 工作进程仅经 stdin 取得该 RTC 配置
ICE → 默认直达，显式中转时双方 relay-only → 验证 selected candidate pair，记录候选类型、TCP/UDP、统计、首个数据与首帧，不记地址和凭证
重选 → 释放全部输入，停止并回收旧 WebRTC、解码与信令，按新编号开始；无回执时终止，过期请求与其他身份不可复用
自动回退 → 仅直达 ICE 失败后按许可尝试中转，最多 UDP、TCP 各一次，不在授权错误时降级
断开 → 清除本次选路和短期凭据，新连接从直达开始。Android 原协议聚合只使用自身反向目录的 TURN，普通插件播放仍按 WebSocket
```

测试替身

```text
新建仅有 lo 的隔离网络命名空间 → 本次虚拟网卡和 coturn → 临时 v2 回环插件、假 IHostDesktopVideoServices 合成 H264 和固定频率 PCM → 真实 WebRtcBridge 和 BrowserMedia → Chromium
核对目标模式与 selected candidate、非零音视频统计、首个显示回调、停止、连接清理。仅向测试进程管道发短期令牌，不记录 SDP 和密钥，不使用屏幕、输入、真实网络
```

```text
浏览器手动切换 → 旧媒体停止 → 新 offer 使用现有授权连接和独立编号
    恢复直达 → 不附带中转 ticket → 确认双方候选不是 relay、音视频非空、上一连接关闭
停止 → 回收本次 Peer 和工作组件，不自动触发回退。网页测试比较切换前后授权握手次数
```
