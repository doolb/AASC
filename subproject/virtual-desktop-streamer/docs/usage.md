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

## 单入口版本（2026-11-27）

设备页进入会话后，通过画面边缘的“控制中心”按钮打开播放、声音、输入和设备工具。视频区域可直接点击、拖动、滚轮；收起工具恢复画面空间。WPF和Android使用原生控件，网页使用WebRTC。

WPF已安装101的`D:\AASC-Tools\NativeWpf\b1e3cc80d238\Client.Wpf.exe`，桌面Native/Unified均已更新。单文件包含.NET运行时，首次启动仍会在临时目录解包原生库。服务端各辅助EXE可单文件发布，但动态插件和厂商运行依赖继续独立保留。

复现发布：在对应子工程执行`dotnet publish <csproj> -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:DebugType=None -p:DebugSymbols=false -o <全新产物目录>`。不启用裁剪；WPF为src/Client.Wpf，服务端为tools/BrowserMedia、tools/PluginFeatures，以及客户端src/Client.BrowserCore。发布到新版本目录并实测后才清理旧目录。

## 迁移到另一台 Windows 电脑

先安装版本受限补丁对应的原版 Streamer 1.34.19.0（仍校验 README 所列原始 SHA-256），以便安装服务、驱动和资源；孤立复制修改版 EXE 不足以运行。部署补丁 EXE、Host/SDK DLL、patch-manifest.json、plugins/plugin-dashboard.dll 与 plugins/remote-gamepad.dll，以及当前有效的 StreamerPlugins、BrowserMedia 成套运行目录。插件宿主目标 .NET Framework 4.7.1，辅助组件使用当前自包含发布，无需开发 SDK/Node.js。

配置放在新用户的 `%LOCALAPPDATA%\AASC\VirtualDesktopStreamer`；更新 host.json 的新 IP、remote-gamepad.json 中组件实际路径及账号、插件 enabled.json，设置局域网令牌。开放 TCP 38890/38960；网页 WebRTC 按 BrowserMedia 程序和 LocalSubnet 开放 UDP，端口由 ICE 协商。不要迁移旧日志、临时测试插件、历史版本；备份原文件。当前脚本主要用于已补丁安装的升级，首次安装必须补齐原版安装和初始补丁步骤，不能把现有升级脚本描述为全新机器的一键安装器。
