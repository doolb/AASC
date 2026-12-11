# 插件 WebRTC 局域网 STUN 配置伪代码

```text
输入 = 已认证控制端 config.set(scope=network.ice, stunServer, 可选 mediaUdpPort) → 校验 STUN 地址及 UDP 端口（0 或 1024–65534 的偶数）→ 原子保存权威值 → 广播 config.current；旧客户端未传端口时保留当前值；旧文件中已有的奇数允许读取但拒绝启动并提示修改
初始化 = 读取 remote-options.json 的 stunServer → 缺失或空值使用空列表 → session.ready/config.current 补发当前值
媒体 = 插件启动 BrowserMedia → 传递已校验的 stunServer 与 mediaUdpPort → WebRTC 设置 iceServers 并绑定指定 UDP 端口（0 为系统选端口）→ 与原有租约和 rtc.ice 信令协作；端口冲突报错不静默切换
兼容 = 未配置 STUN 时保持原有局域网 host 候选行为 → 停止/重连释放媒体进程与 UDP socket
```
