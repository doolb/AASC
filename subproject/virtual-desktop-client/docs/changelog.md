# 变更记录

### 独立客户端

- ✅ [2026-11-26] 统一 Windows/Android/网页到共享插件界面，保留原生连续视频入口。
  - 新增 web/index.html、UnifiedWindow、UnifiedActivity、FrameFeedback、WakeOnLan 和实际自测；Core 增加原 Net 程序集限定的本机回环通道、私有标准输入描述、原 H.264/fMP4 封装与宿主流截图；视频期间不重复申请 SDK 音频。令牌只放内存，原生桥限制本地来源和消息，失焦/后台/断线清空控制和震动。
  - Core/WPF 发布、输入/元数据/WOL 检查及 Android 9 构建安装通过。Android 真机共享页认证/桥接、独立截图→视频→再次截图通过；实际协商 1920/2400×1080。Windows 服务端实际键鼠/XInput/震动/音频及 Framework 域验证通过，D 盘已补齐微软签名固定版 WebView2 与统一桌面入口。
  - Linux 原视频可解码出 1920×1080，Chromium 单独 MSE 播放通过；完整组合测试受测试机高 I/O 和浏览器进程退出影响未记通过。物理振动、实际睡眠/网卡 WOL、原厂完整直连兼容矩阵仍待硬件验证；同步 design/spec/task/usage/todo，保留既有直连源码与用户改动。
  - Windows 统一窗口加载共享页面、UIAutomation 填写令牌/认证/断开实测通过；桌面 `Virtual Desktop Unified` 已可使用，新增 `test:unified:client:windows` 可重复回归。

- ✅ [2026-11-26] 比较 Streamer `src.exe` 与当前文件：`src.exe` 为二进制备份，定位 4 处 IL 方法差异和 BAML 汉化脚本；验证跳过视频先连音频或数据通道均超时，详细证据及插件/网页中转待确认方案见 `docs/design/streamer-extension.md`。
- ✅ [2026-11-26] 增加 Android 键盘、常用虚拟按键、双摇杆虚拟手柄、实体键鼠手柄、指针/相对鼠标模式、双指缩放平移；WPF 接入聚焦后的物理键鼠和首个 XInput 手柄。两端显示音视频载荷速率并在断开或失焦时释放输入。真实厂商程序集的帧压缩、键鼠、手柄和释放状态本地集成测试通过，Android 真机连接并显示约 5–7 Mbps；Windows 实际注入效果、中文输入和原生多点触控仍待验证或实现。
- ✅ [2026-11-25] Android 和 WPF 请求 60 FPS，移除 WPF FFmpeg 的 30 FPS 强制滤镜；Android 浮层增加协商编码与本机解码队列平均耗时，WPF 将无法可靠测得的解码耗时标为不可用。Android 9 真机连接实际显示 H.264、约 60.9 FPS、解码队列约 20.9 ms；两端普通构建通过。
- ✅ [2026-11-25] Android 连接后自动隐藏连接栏、等比例显示视频，点击画面切换连接栏，并恢复浅色连接界面；Android 和 WPF 增加提交帧率及 ICMP 网络往返时间。Android 真机实测视频视图为 1920×1080、约 30 FPS、往返 1 ms，连接栏可点击切换；WPF 普通构建通过，Windows 实机待验证。
- ✅ [2026-11-25] 建立直连客户端设计、伪代码和任务文档。
- ✅ [2026-11-25] 增加 Windows 直连实验原型：`src/Client.Core/` 接收视频和音频，`src/Client.Wpf/` 显示画面及播放 PCM；Windows 普通构建通过。核心在 Linux 实际连接 `192.168.1.33`，四个通道建立，协商 H.264 并在约 20 秒内解码出 385 帧；测试期间未收到音频包，Windows 窗口和声音播放仍需实机验证。
- ✅ [2026-11-25] 增加 Android 直连实验原型，调试 APK 普通构建并安装到 Android 9 真机；修复厂商程序集后台保存路径为空引起的闪退。复测成功协商 H.264 1920×1080，用户确认画面和声音正常。构建存在 AudioTrack 旧构造方法弃用警告。
