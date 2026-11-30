# 监听地址与端口拆分

需求已确认：以 listen-address、port 替换 prefix；支持 0.0.0.0，HTTP、回环免令牌及 LAN 令牌不变，插件端口独立。旧 prefix 只读兼容；旧 HTTPS 不静默降级。

```text
已有声明：HostConfig、HostMediaCapabilities、HttpListener、远端插件、WebRTC 进程
新增定义：监听地址与端口可选字段；二者同时存在时优先，缺少一项拒绝；端口范围 1..65535
未提供新字段时读取旧 prefix；空配置默认 127.0.0.1:38890
HTTP 保存时输出 listen-address 与 port，不写 prefix；遗留 HTTPS 保留原格式兼容
0.0.0.0 需要 allowLanHttp，内部 HTTP 前缀映射为 +，实际客户端 URL 使用真实地址或回环
显式 IP 配置继续保留回环入口；不接受域名、星号、IPv6 Any 作为新监听地址
每个媒体连接从请求本地端点取得实际地址，不从 Host 头推断；原生工作进程与 WebRTC 使用该实际地址
SDK 增加管理端口，插件回环来源策略使用配置端口，不硬编码 38890
所有安装/测试脚本兼容新旧配置，0.0.0.0 管理调用改用 127.0.0.1
防火墙 wildcard 模式 LocalAddress=Any，RemoteAddress 保留 LocalSubnet
验证：配置读取/序列化/认证更新、非法端口、通配监听、两本地端点选址、Windows LAN/本机认证与原生/WebRTC
```

## 验收结果（2026-11-28）

工作区与部署候选各通过 198 项 HostTests，整体构建通过。101 已使用 0.0.0.0/38890；默认端口与临时 39891 各 15 项本机/LAN 认证检查通过，之后恢复 38890。令牌长短值/Unicode/重启持久化及恢复均通过，配置不再写 prefix。LAN 与 127.0.0.1 原生播放至少 30 帧/1920×1080/音频，WebRTC 音视频/控制/截图均通过。39 跨机无令牌和错误令牌 401、正确令牌 200、媒体页面 200。

此次部署沿用 c6cc96af 的 PluginManager/ManagementServer，合入当前监听配置、认证快照、媒体能力和 SDK/插件地址改动；完整插件包 API 的未完成代码保留在工作区，不包含在本次候选 Host 中。artifacts/listen-release/source-audit.json 记录构建来源；没有改动原 EXE。Windows PowerShell 5 脚本采用 UTF-8 BOM，并在部署前完成语法解析。
