# Android 原协议 UDP 聚合接入

- 任务：在 Android 原协议原生播放器增加独立聚合入口，保留原有局域网直接发现与直连。
- Design：`../design/original-tunnel-client.md`；用户通过系统文件选择器授权 PFX，密码仅留在页面内存，不经 Intent 传递；复用经过身份认证的共享隧道与原窗口播放。
- Spec：`../spec/original-tunnel-client.md`；动态端点转发发现、hello 和四条原协议 TCP，异常和退出释放输入、证书及连接。
- 模块：Android 设备页/播放器 Activity、DirectSession、Android 项目依赖与共享客户端；不修改现有局域网服务器协议。
- 自测：Android 编译；共享客户端与真实 Relay、网关及假原协议服务的握手、五通道、证书拒绝和释放；PFX 选择与 Android 真实音画/输入需实机验收。
- 兼容性：旧局域网入口、旧账户、视频/音频和触控不需要证书、Relay、STUN 或聚合模式。
- 性能：有界数据通道和动态本地端口，实际移动端弱网与功耗另测。
- 风险：Android 系统文件选择器与设备密钥能力因系统不同而异；没有部署 APK 到手机或完成真实 Streamer/跨 NAT 测试前，不宣称可用性验收。
- 预计工时：1 个工作日。
