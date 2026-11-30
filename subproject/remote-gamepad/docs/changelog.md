# 变更记录

### Linux 网页远程桌面

- ✅ [2026-11-25] Android 和 WPF 新增 Linux 桌面入口，Linux 服务使用 SDDM 原始授权并监听所有 IPv4 网卡。
  - `linux/x11.js` 自动探测原始授权并以 sddm 运行受控子进程，`linux/server.js` 默认监听 `0.0.0.0:26800`；Android WebView、WPF WebView2 复用网页桌面，网页增加触屏键盘。运行中服务验证令牌登录、原始授权、GPU JPEG 与 XTest 初始化，浏览器验证 display 切换及触屏键盘；Android 调试 APK、WPF EXE 和 WPF 自测项目构建通过，未执行 publish；实际 Android、Windows WebView2 尚待真机验证。
- ✅ [2026-11-25] 新增 X11 网页远程桌面，支持手动切换 display 和显示器、键鼠控制及 CPU/Intel VA-API JPEG。
  - `linux/` 包含令牌登录、WebSocket 画面、XTest 输入和授权文件映射；浏览器实测 `:0` 的 HDMI1 使用 GPU 编码、切换 `:1` 的 VNC-0 使用 CPU 编码，隔离 X11 验证键鼠与断线释放；自动测试通过。Wayland、音频、剪贴板和游戏手柄待后续支持。
- ✅ [2026-11-25] 普通构建 Windows x64 控制端 EXE。
  - `src/Sender.Wpf/bin/Release/net6.0-windows/win-x64/Sender.Wpf.exe`；未执行 publish，Windows 实机运行尚未验证。

### 多方式采集与 GPU JPEG

- ✅ [2026-11-25] 增加 BitBlt、DXGI、WGC 采集选择与 CPU/NVIDIA nvJPEG 编码路径。
  - `src/ScreenWorker/`、`ScreenCaptureBackend.cs`、`ScreenServer.cs`、`Server.Wpf/`、`tools/capture-frame.py` 与 `tools/prepare-screen-cuda.py`；独立组件使用自包含 .NET 10 和 ScreenCapture.NET，CUDA 12.3 运行库按 NVIDIA 官方 SHA-256 校验，既有 .NET 6 服务端继续可用。协议及编译测试通过；Windows/NVIDIA 的实际画面与 GPU 编码尚未实机验证。

### 服务端窗口与聚合画面

- ✅ [2026-11-25] 构建 Windows x64 服务端窗口 EXE 运行目录。
  - `publish/exe/server-wpf/Server.Wpf.exe`；包含自包含截图组件及经 SHA-256 校验的 NVIDIA CUDA/nvJPEG 运行库。发布构建成功，Windows 实机运行尚未验证。
- ✅ [2026-11-25] 新增 WPF 服务端窗口，并将现有 JPEG 单帧接入聚合端口。
  - `src/Server.Wpf/`、`ServerHost.cs` 共用服务生命周期；`MultiplexSession.cs`、`AggregateServer.cs`、`AggregateClient.cs` 增加 VGM3 画面通道与 VGM2 回退。聚合测试验证慢速接收 2 MB 图片、旧客户端连接新服务端以及新客户端回退旧服务端；WPF 和控制端构建通过，Windows 实机运行待验证。Windows 运行目录分别为 `publish/dll/server-wpf/` 和 `publish/dll/sender-screen/`。

### Android 客户端

- ✅ [2026-11-25] 新增局域网控制与音频客户端。
  - `android/` 实现 VGP2 虚拟手柄、VGK3 基础键鼠和 VGA1 音频播放；更新 `README.md` 及对应设计、伪代码和任务文档。调试 APK 构建成功，协议测试通过；真实 Android 与 Windows 设备尚需联调。

### 远程画面

- ✅ [2026-11-25] 编译 Release 服务端。
  - `src/Server/bin/Release/net6.0/` 构建成功；未执行 publish，Windows 实机运行未验证。
- ✅ [2026-11-25] 构建 Windows x64 服务端运行目录。
  - `src/Server/bin/Release/net6.0/win-x64/publish/`；框架依赖发布构建成功，Windows 实机运行未验证。
- ✅ [2026-11-25] 新增独立端口按需获取 JPEG 单帧及命令行客户端。
  - `ScreenServer.cs`、`GdiCapture.cs`、`Program.cs`、`capture-frame.py` 和协议测试；服务端构建及协议测试通过，Windows 游戏画面待实机验证。GPU 编码和视频流仅预留能力协商。
