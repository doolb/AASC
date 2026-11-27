# Virtual Desktop 统一客户端

Windows、Android 与网页采用一致的设备首页、远控工作台和可收起控制中心。Windows 使用 WPF XAML 控件，Android 使用 .NET Android 原生 View，网页使用 `web/index.html`，两端原生界面均不依赖 WebView。网页入口 `http://192.168.1.101:38960/`，视频继续 WebRTC；WPF 保留 WS/fMP4 与 MF/D3D11，Android 保留原协议与 MediaCodec/AudioTrack。画面来自宿主，无 Linux 中转。详见 [使用说明](docs/usage.md)、[界面设计](docs/design/unified-ui.md) 和 [自测](docs/self-test.md)。

## 构建 Windows 版

```sh
npm run package:native
npm run test:ui
npm run test:native
```

使用 .NET 10 SDK 发布 Windows x64 自包含包，`package:native` 使用全新目录并生成版本/文件摘要清单；不包含 WebView2、厂商协议程序集、FFmpeg 或 Core。整目录安装后在设备页认证，工作台按需开启原生视频或仅使用声音与控制。视频仍经插件接收宿主 H.264/fMP4，系统解码并呈现 DXGI 纹理。服务器保留既有 Core/厂商协议 DLL/FFmpeg 适配组件。

`npm test` 检查输入、短读、震动字段和 WOL；Linux 只有 .NET 10 时可用 `DOTNET_ROLL_FORWARD=Major npm test`，这不替代真实 .NET 6 兼容验收。`npm run test:native -- <宿主fMP4文件>` 额外验证真实流分块一致。旧 Core 6 与 JPEG WPF 源码保留供历史实验，已从新 WPF 发布依赖与编译项中移除，Core 6 的厂商加密依赖兼容问题尚未解决。

## 构建 Android 版

需要安装 .NET 10 Android workload、Android SDK 36 和 JDK 21。指定本机已有的厂商程序集目录，普通构建调试版：

```sh
npm run build:android -- -p:VendorAssembliesDir=/你的程序集目录 -p:AndroidSdkDirectory=/你的AndroidSDK目录 -p:JavaSdkDirectory=/你的JDK21目录
```

APK 在 `android/bin/Debug/net10.0-android36.0/com.aasc.virtualdesktopclient-Signed.apk`。构建会把用户提供的程序集放入 APK，仅供本机测试使用；不要把这些第三方程序集或 APK 提交到仓库。原生设备页区分插件 Token 和原厂视频账号，按需连接控制或进入视频工作台。解码使用系统 MediaCodec，音频使用 AudioTrack。最低 Android 9，实际功能和编码兼容性取决于设备。

菜单中可以打开软键盘、常用虚拟按键或虚拟手柄，并切换触控指针和相对鼠标模式；双指缩放及平移画面。触控目前映射为桌面单指指针，软键盘只支持 PC 基础字符；原生 Windows 直连的完整输入兼容矩阵、中文输入和原生多点触控仍待补测或实现；新版插件输入已另行通过 Windows 实机回归。新 WPF 在画面聚焦后转发键鼠和首个 XInput 手柄，失焦/断开释放输入与震动；实体手柄效果仍需硬件验证。

当前 WPF 使用 .NET 10 自包含包；旧 Core 6 不属于新 Windows 客户端运行条件。插件网页支持 Streamer 本机 127.0.0.1 免令牌及本机管理页查看令牌，其他 LAN 客户端保持令牌认证。
