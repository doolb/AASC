# 使用统一入口

普通网页可选择“300 KB/s（低带宽）”档位，保存后下次启动视频生效；配置会在重连时恢复。视频上限1.5Mbps、声音48kbps、帧率30fps，丢包时降低宿主编码码率；实际分辨率沿用宿主。WPF与Android默认参数不变。网页专用服务端工作组件通过 `npm run publish:browser-core` 构建.NET10自包含版本，与BrowserMedia成套部署；不会替换现有WPF客户端包。

网页打开 `http://192.168.1.101:38960/`，输入管理页设置的 Token；无需打开视频即可使用宿主音频和控制，截图、监控、电源按实际能力启用。普通浏览器点击“WebRTC 视频”，通过 MediaStream 播放 H.264/Opus；“播放系统音频”启用声音。停止、截图和重新连接均可使用。管理页为 `http://192.168.1.101:38890/`。

Windows 使用桌面的 `Virtual Desktop Unified`，认证后点击“打开 Windows 原生播放器”。也可使用 `Virtual Desktop Native`，或直接运行 `Client.Wpf.exe --native`，填写 IP、38960 端口与 Token；声音选项在连接前选择。原生播放不依赖 WebView2、客户端 FFmpeg、厂商 DLL 或 Core；默认统一页面仍需要 WebView2。当前自包含 .NET 10 包在 101 的 `D:\AASC-Tools\NativeWpf\64129e6ed362`，整目录复制即可使用。服务器仍需要现有 Streamer 与媒体适配组件。

原生窗口通过 Media Foundation 解码 H.264、D3D11 呈现，播放 PCM、发送键鼠/XInput 与震动反馈。关闭播放器后统一页继续连接，可使用监控、电源及截图。当前只验收 H.264；HEVC/AV1、物理手柄效果、完整中文输入和长时负载仍待验证或实现。

Android 保持现有 APK 与原生入口，视频用 MediaCodec，声音用 AudioTrack，协议程序集保留。HTTP 网页的实体手柄支持取决于浏览器，可用虚拟手柄或原生客户端。后台、失焦和断线释放控制。

Token 只存在客户端会话内存，重新打开需再次输入；服务端把用户设置保存到私有目录，重启仍使用同一个。设置入口在管理页“设置连接令牌”，支持短值、长值和中文，首尾空格属于令牌内容；没有业务层 min/max，仍受通用消息和 HTTP 容量约束。空字符串暂按未设置处理，LAN 仍需非空 Token。本机 `127.0.0.1:38890` 自动显示插件，可主动查看/复制/隐藏当前 Token；`127.0.0.1:38960` 可留空连接。本机指访问者所在机器，远程即使认证也不能读取 Token。

构建：`npm run publish:native`；拆封自测：`npm run test:native -- <宿主fMP4>`；共享输入等：`npm test`（仅装 .NET 10 的 Linux 可加 `DOTNET_ROLL_FORWARD=Major`）。Android 构建继续用 `npm run build:android` 与已有 VendorAssembliesDir/AndroidSdkDirectory。运行时、厂商 DLL、APK、ZIP 和凭据不提交 Git。

默认统一页需要微软签名 WebView2 Runtime。101 的 `Virtual Desktop Unified` 已使用 D 盘固定版 158.0.4370.45；其他机器可安装 Evergreen，或使用 Streamer 的 `npm run start:unified:windows -- -ClientPath <EXE> -BrowserExecutableFolder <固定版目录>`，只影响本次子进程环境。

服务端构建、部署和真实回归见 [Streamer 使用说明](../../virtual-desktop-streamer/docs/usage/unified-client.md)。

网页需要可协商宿主 H.264 profile 的浏览器；101 默认图形环境已实际通过，禁用 GPU 的测试配置曾缺少 High 编码族而拒绝连接。不要把不兼容的 profile 伪装为 Baseline。新网页视频会话采用 WebRTC，认证、控制和附加功能仍使用 WS；只播放无视频系统音频时仍为既有 PCM/WebAudio。WPF 与 Android 保留现有路径，不需要替换 Windows 发布包或 Android APK。服务端 Core/厂商协议 DLL/FFmpeg 仍为宿主码流桥接组件。
