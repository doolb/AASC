# 使用说明

构建、修改副本、Windows 部署、配置、认证管理 API 和自测命令见 [README](../README.md)。

- 插件状态：`http://192.168.1.101:38890/`，登录查看安装、启用、运行及错误状态。
- Windows 本机入口：`http://127.0.0.1:38960/`，当前已在本机浏览器打开。
- 无视频音频/控制：`http://192.168.1.101:38960/`，或管理路由 `/web/remote-gamepad/`；使用相同管理令牌认证，点击播放音频，使用鼠标、可选键盘和虚拟手柄。
- 令牌：Windows `%LOCALAPPDATA%\AASC\VirtualDesktopStreamer\admin-token.txt`；网页不持久化令牌。回环入口仍可用，局域网 HTTP 和 LocalSubnet 防火墙已开启。

当前音频与控制由插件直接调用宿主能力，无需独立 remote-gamepad 服务端或 Linux 中转。无视频媒体与原生完整媒体互斥；新版已接入震动、宿主截图、原协议网页视频、监控和电源状态机。Windows/Android/网页统一入口及构建部署见[统一客户端](usage/unified-client.md)。旧 TCP 客户端与多显示器选择仍不在本次兼容范围。

管理页已提供“设置连接令牌”，用户可输入自己的非空 Token，支持短值/长值/中文且保留首尾空格。保存通过已认证 WS config.set，管理与媒体共用新值，服务端重启仍不变；已有连接可继续，新连接需新值。客户端不记住 Token，重新打开需再输入。本机 127.0.0.1 自动登录及主动查看仍有效，远程不能读取原文。空值不自动放开 LAN，通用 HTTP/WS 容量仍有效。

Windows 回归可执行 `npm run test:authentication:windows -- -ReportPath <报告.json> -RestartStreamer`，会临时修改 Token、按校验路径重启 Streamer 并在 finally 恢复原值；桌面需空闲。`test:web:streamer:windows` 包含实际页面短值/中文/长值保存与恢复。

管理页自动刷新与网络失败重试间隔为 3 分钟；登录后立即加载，仍可点击“立即刷新”。令牌轮换后旧页面会提示失效，请使用新值重新登录。

普通浏览器视频现已使用 WebRTC H.264/Opus，点击“WebRTC 视频”后可启用声音、截图并停止/重连；认证和控制仍用既有 WS，独立无视频音频保留 PCM。WPF 和 Android 现有播放器保持不变，部署与自测见 [统一客户端](usage/unified-client.md#普通网页-webrtc)。
