# 使用说明

构建、修改副本、Windows 部署、配置、认证管理 API 和自测命令见 [README](../README.md)。

- 插件状态：`http://192.168.1.101:38890/`，登录查看安装、启用、运行及错误状态。
- Windows 本机入口：`http://127.0.0.1:38960/`，当前已在本机浏览器打开。
- 无视频音频/控制：`http://192.168.1.101:38960/`，或管理路由 `/web/remote-gamepad/`；使用相同管理令牌认证，点击播放音频，使用鼠标、可选键盘和虚拟手柄。
- 令牌：Windows `%LOCALAPPDATA%\AASC\VirtualDesktopStreamer\admin-token.txt`；网页不持久化令牌。回环入口仍可用，局域网 HTTP 和 LocalSubnet 防火墙已开启。

当前音频与控制由插件直接调用宿主能力，无需独立 remote-gamepad 服务端或 Linux 中转。无视频媒体与原生完整媒体互斥；新版已接入震动、宿主截图、原协议网页视频、监控和电源状态机。Windows/Android/网页统一入口及构建部署见[统一客户端](usage/unified-client.md)。旧 TCP 客户端与多显示器选择仍不在本次兼容范围。
