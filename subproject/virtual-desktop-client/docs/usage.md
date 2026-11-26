# 使用统一入口

- 网页打开 `http://192.168.1.101:38960/`，输入原管理令牌。默认无需开启视频即可使用宿主音频、键鼠和虚拟手柄；截图、性能监控、睡眠和原协议视频按实际能力启用。
- Windows 运行自带运行时发布包中的 Client.Wpf.exe，默认打开同一公共界面；原生桥提供 XInput/振动/WOL。“打开原生视频客户端”保留旧 WPF 原协议入口，需要原厂账号、原厂程序集与 FFmpeg。本机回环播放优先使用插件原协议视频入口。
- Android 安装 Client.Android APK，默认打开同一公共界面，保留原生 MediaCodec/AudioTrack 视频 Activity。原生桥支持实体手柄、设备振动器和 WOL；Android 9 的设备振动器只能按该硬件能力合并输出幅度。后台、失焦和断线释放控制。
- 令牌只放内存，认证后清空。地址/原厂账号/MAC 为非敏感本地设置。HTTP 下浏览器实体手柄 API 可能不可用，可用虚拟手柄或原生客户端。

npm run build 构建 Core/WPF，npm test 检查输入、振动字段和 WOL 格式。npm run build:android 接收 VendorAssembliesDir/AndroidSdkDirectory，可用 VD_ANDROID_DOTNET 指定 Android workload。独立 DLL、APK、运行时和厂商程序集不提交 Git。

服务端、协议、打包部署与真实验证脚本见 [Streamer 使用说明](../../virtual-desktop-streamer/docs/usage/unified-client.md)。

Windows 101 已在 D 盘配置微软签名固定版 WebView2 158.0.4370.45，桌面入口为 `Virtual Desktop Unified`。没有可用 Evergreen 注册时，可执行 Streamer 的 `npm run start:unified:windows -- -ClientPath <Client.Wpf.exe> -BrowserExecutableFolder <固定运行时目录>`；脚本只设置本次子进程环境并校验微软签名，不修改系统注册。默认直接运行 EXE 仍需要已注册的 WebView2 Runtime。
