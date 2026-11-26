# Virtual Desktop 统一客户端

Windows、Android 与网页共用 `web/index.html` 入口，通过 Streamer 插件令牌认证使用宿主音频/控制、截图、震动、监控和电源功能。网页入口 `http://192.168.1.101:38960/`；画面采集来自宿主，连续视频使用原协议，网页只在 Windows 插件内把宿主 H.264 封装为 fMP4。没有 Linux 中转。详见 [使用与构建](docs/usage.md) 和 [统一设计](docs/design/unified-client.md)。

Windows 默认窗口为 WebView2 统一入口，Android 默认 Activity 为共享网页；“打开原生视频客户端”保留原来的 WPF/MediaCodec 直连界面。以下原生直连说明只适用于该入口。工程不提交厂商程序集、APK 或运行文件。

## 构建 Windows 版

```sh
npm run build
npm run publish:core
npm run publish:windows
```

`build` 需要本机 .NET 10 Desktop Runtime；自带运行时的发布包位于兄弟工程 `virtual-desktop-streamer/artifacts/unified-workers/windows/`，运行 Client.Wpf.exe。统一窗口需要 WebView2 Runtime。与 Streamer 的 `package:unified` 配合可打包原生 Core 与用户已有程序集。

在窗口填写 Streamer IPv4、对应账号、Virtual Desktop 客户端程序集目录及 FFmpeg 可执行文件路径。程序集可从用户已有的 `VirtualDesktop_1.34.19.0_dwgx/VirtualDesktop-LAN-Monitor/simulator-files/assemblies/` 复制；FFmpeg 可指定用户已有的 Windows `ffmpeg.exe`。两者都必须在运行客户端的 Windows 上可访问。

当前使用厂商网络程序集完成发现及连接，实时视频经本地 FFmpeg 解码为 JPEG，音频按 48 kHz 立体声 PCM 播放。连接可能占用头显会话，先确保 Streamer 空闲。实验路径的编码兼容性、速度及授权行为需实际验证。

Android 连接后自动隐藏连接栏，点击画面左上角“菜单”可显示或隐藏连接栏；画面按视频比例居中。Android 与 WPF 显示提交画面的帧率、ICMP 网络往返时间和收到的音视频载荷速率；网络往返不是完整视频延迟，目标不响应时显示不可用，载荷速率不含协议头。

客户端请求 60 FPS，实际显示帧率取决于 Streamer 和客户端。Android 同时显示协商编码与本机解码器输入到输出的平均耗时，该耗时包含解码器排队，不代表端到端延迟；WPF 的中转链路暂不显示不可靠的解码耗时。

## 构建 Android 版

需要安装 .NET 10 Android workload 和 Android SDK 36。指定本机已有的厂商程序集目录，普通构建调试版：

```sh
dotnet build android/Client.Android.csproj -c Debug -p:VendorAssembliesDir=/你的程序集目录
```

APK 在 `android/bin/Debug/net10.0-android36.0/com.aasc.virtualdesktopclient-Signed.apk`。构建会把用户提供的程序集放入 APK，仅供本机测试使用；不要把这些第三方程序集或 APK 提交到仓库。应用内填写 Streamer IPv4 与账号，直接连接。解码使用系统 MediaCodec，音频使用 AudioTrack。最低 Android 9，实际功能和编码兼容性取决于设备。

菜单中可以打开软键盘、常用虚拟按键或虚拟手柄，并切换触控指针和相对鼠标模式；双指缩放及平移画面。触控目前映射为桌面单指指针，软键盘只支持 PC 基础字符；原生 Windows 直连的完整输入兼容矩阵、中文输入和原生多点触控仍待补测或实现；新版插件输入已另行通过 Windows 实机回归。WPF 点击画面聚焦后可转发键鼠和第一个 XInput 手柄，使用 Ctrl+滚轮缩放并可通过“重置缩放”恢复。
