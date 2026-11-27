# Virtual Desktop 统一客户端

Windows、Android 与网页共用 `web/index.html` 入口，通过 Streamer 插件认证使用宿主音频/控制、截图、震动、监控和电源。网页入口 `http://192.168.1.101:38960/`，普通浏览器点击“WebRTC 视频”接收 H.264/Opus；宿主到插件保留原协议和既有媒体适配。WPF 保留现有 WS/fMP4 原生播放器，Android 保留原生流程。画面采集来自宿主，没有 Linux 中转。详见 [使用与构建](docs/usage.md) 和 [统一设计](docs/design/unified-client.md)。

Windows .NET 10 默认打开 WebView2 统一入口，点击“打开 Windows 原生播放器”使用系统解码；也可运行 `Client.Wpf.exe --native`，直接打开纯 WPF 播放窗口。新 Windows 包不需要客户端 FFmpeg、VirtualDesktop.* DLL 或 Core。Android 保留现有原协议、MediaCodec/AudioTrack 和程序集资源。工程不提交厂商程序集、APK 或运行文件。

## 构建 Windows 版

```sh
npm run publish:native
npm run test:native
```

使用 .NET 10 SDK 发布 Windows x64 自包含包到 `artifacts/native-windows/`，整目录复制后运行。默认统一界面需要 WebView2 Runtime；`--native` 入口直接使用 WPF、Media Foundation 与 D3D11。在原生窗口填写宿主 IP、插件端口（默认 38960）及自己的 Token，声音选项在连接前选择。视频经插件接收宿主 H.264/fMP4，Windows 系统解码并呈现 DXGI 纹理；音频使用 PCM/NAudio，输入及震动复用插件协议。原生窗口不读取原厂账号或程序集目录。

192.168.1.101 已安装到 `D:\AASC-Tools\NativeWpf\64129e6ed362`，桌面提供 `Virtual Desktop Native` 和 `Virtual Desktop Unified`。统一入口保留监控、电源与截图界面，原生播放器关闭后可继续使用插件会话。当前服务端仍使用已验证的 Core 10、协议 DLL 和 FFmpeg 进行宿主原码流接收/封装；客户端去依赖不代表服务端已去依赖。

`npm test` 检查输入、短读、震动字段和 WOL；Linux 只有 .NET 10 时可用 `DOTNET_ROLL_FORWARD=Major npm test`，这不替代真实 .NET 6 兼容验收。`npm run test:native -- <宿主fMP4文件>` 额外验证真实流分块一致。旧 Core 6 与 JPEG WPF 源码保留供历史实验，已从新 WPF 发布依赖与编译项中移除，Core 6 的厂商加密依赖兼容问题尚未解决。

## 构建 Android 版

需要安装 .NET 10 Android workload 和 Android SDK 36。指定本机已有的厂商程序集目录，普通构建调试版：

```sh
dotnet build android/Client.Android.csproj -c Debug -p:VendorAssembliesDir=/你的程序集目录
```

APK 在 `android/bin/Debug/net10.0-android36.0/com.aasc.virtualdesktopclient-Signed.apk`。构建会把用户提供的程序集放入 APK，仅供本机测试使用；不要把这些第三方程序集或 APK 提交到仓库。应用内填写 Streamer IPv4 与账号，直接连接。解码使用系统 MediaCodec，音频使用 AudioTrack。最低 Android 9，实际功能和编码兼容性取决于设备。

菜单中可以打开软键盘、常用虚拟按键或虚拟手柄，并切换触控指针和相对鼠标模式；双指缩放及平移画面。触控目前映射为桌面单指指针，软键盘只支持 PC 基础字符；原生 Windows 直连的完整输入兼容矩阵、中文输入和原生多点触控仍待补测或实现；新版插件输入已另行通过 Windows 实机回归。新 WPF 在画面聚焦后转发键鼠和首个 XInput 手柄，失焦/断开释放输入与震动；实体手柄效果仍需硬件验证。

当前 WPF 使用 .NET 10 自包含包；旧 Core 6 不属于新 Windows 客户端运行条件。插件网页支持 Streamer 本机 127.0.0.1 免令牌及本机管理页查看令牌，其他 LAN 客户端保持令牌认证。
