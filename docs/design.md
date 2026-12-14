- [Android 动画 WebP VP8 硬解](design/android-webp-vp8-hard-decode.md)
- [服务端LLM开关与媒体库索引搜索](design/server-llm-media-search.md)
- [设备级移动语音与统一识别接口](design/device-speech-inference.md)
- [正式服务端 GPU 推理接入：桌面图像与移动语音](design/desktop-gpu-inference.md)
- [独立 Qwen3.5 MNN 测试 APK](../3rd/mnn-llm-test/docs/design.md)

- [独立 ASR 日光界面](design/standalone-asr.md)

- [显示端快捷控制](design/display-quick-control.md)
# Web MediaCenter - 项目设计文档

- [Retop 肩甲经纬走线](../subproject/retop/docs/design/retop-orthogonal-flow.md)

- [个人 Agent 第一阶段](../subproject/aasc-agent/docs/design/aasc-agent.md)

- [桌面浏览器媒体服务](design/browser-media-service.md)

- [视频黑边检测与有效画面填充](design/video-black-borders.md)

- [SubAI专用工作AI与对话动作接入（首版实现，待设备验收）](design/sub-ai-actions.md)

- [Chat2API远程交互登录](design/chat2api-remote-login.md)

- [Node子显示端常驻mpv跨平台播放（源码完成，待设备验收）](design/node-display-mpv.md)

- [Node子显示端退出与mpv回收（待构建）](design/node-display-exit.md)

- [HMR2 Node代码入3rd与模型获取/服务启动（代码与CPU自测完成，DML实屏待窗口）](<../3rd/hmr2-node-onnx/docs/design/hmr2-node-onnx-project-service.md>)

- [ASR 内容过滤](design/asr-content-filter.md)

- [五子棋游戏协议与本地显示](design/game-gomoku.md)

- [显示端右侧设置面板互斥](design/display-stage-panel-coordination.md)

- [Android 颜色选择器对齐 PC](design/android-color-picker.md)

- [Android显示页60FPS与APK系统栏策略](design/android-display-frame-policy.md)

- [控制端服务器面板重选Android SAF目录](design/android-saf-reselect.md)

- [Offline自动升版、按需出包与发布命令](design/offline-release-cli.md)

- [Offline首装、热更、模型与可热更JS启动器与网页UI](design/android-offline-js-launcher.md)

- [Provider按应用统一模型与音色目录（设计待确认）](design/chat2api-application-model-catalog.md)

- [豆包Chat音色快选与显示端回复播放](design/doubao-chat-voice-selection.md)

- [独立任务代码 ZIP 同步机制（源码已实现，待出包迁移）](design/task-code-sync.md)

- [Offline Node 子显示端独立 ZIP（手工分发，不接入自动更新）](design/offline-voice-display-node-package.md)

- [完整 Offline APK 同步与重建](design/offline-full-apk-sync.md)

- [全量配置与聊天数据 ZIP 备份](design/full-config-backup.md)

- [AI模型发布与同步（TTS/LLM外置源码完成，实物发布待验收）](design/ai-model-sync.md)

- [MMD-AR统一灯光预设（已实现，本地构建）](../3rd/mmd-ar-test/docs/design/mmd-ar-lighting-presets.md)


- [MMD Human控制、正式手势优化与PMX全身IK（源码已实现，发布状态见模块文档）](design/mmd-human-interface.md)

- [独立MMD-AR AI回复表情与分层动作](../3rd/mmd-ar-test/docs/design/mmd-ar-ai-reply.md)

- [正式显示端 TTS 口型同步](design/mmd-display-lipsync.md)

- [MMD-AR文字口型预览](../3rd/mmd-ar-test/docs/design/mmd-ar-lipsync.md)

- [正式显示端 MPL 历史迁移（已撤回调试功能）](design/mmd-display-mpl.md)

- [正式显示端 PMX 表情历史迁移（已撤回调试面板）](design/mmd-display-expressions.md)

- [独立MMD-AR手动表情面板](../3rd/mmd-ar-test/docs/design/mmd-ar-expressions.md)

- [独立 MMD-AR MPL 动作输入](../3rd/mmd-ar-test/docs/design/mmd-ar-mpl.md)

- [TTS Provider 与播报配置](design/tts-providers.md)

- [显示端监听开关与语音状态按钮](design/display-voice-controls.md)

## 项目概述

基于 WebSocket 的实时媒体展示控制系统，支持多显示端连接和统一控制。

## 系统架构

```
┌─────────────────────────────────────────────────────────────┐
│             Server (src/apps/server/boot/server-app.js)      │
│  ┌─────────────┐  ┌─────────────┐  ┌─────────────────────┐  │
│  │   Express   │  │  WebSocket  │  │  File Management    │  │
│  │   HTTP API  │  │   Server    │  │  (res/uploads/)     │  │
│  └─────────────┘  └─────────────┘  └─────────────────────┘  │
└─────────────────────────────────────────────────────────────┘
         │                    │                    │
         ▼                    ▼                    ▼
┌─────────────────┐  ┌─────────────────┐  ┌─────────────────┐
│   Control UI    │  │   Display 1     │  │   Display N     │
│  (upload.html)  │  │ (display.html)  │  │ (display.html)  │
└─────────────────┘  └─────────────────┘  └─────────────────┘
```

## 功能模块设计

| 模块 | 文档 | 说明 |
|------|------|------|
| MMD-AR PMX文件导出 | [mmd-ar-pmx-export.md](../3rd/mmd-ar-test/docs/design/mmd-ar-pmx-export.md) | 网页刚体/关节修改导出新PMX、原始段保留与跨段索引同步 |
| MMD刚体XPBD WebGL2 | [mmd-xpbd-webgl.md](../3rd/mmd-ar-test/docs/design/mmd-xpbd-webgl.md) | 测试版WebGL2 ping-pong刚体后端、碰撞/约束并行、骨骼读回与CPU回退 |
| 六轴IMU共享3D测试网页 | [imu-six-axis-test.md](../3rd/imu-six-axis-test/docs/design/imu-six-axis-test.md) | 手机/模拟六轴、双轨查询、磁航向、保持积分量的固定延迟降噪、时速轨迹/快停及原生显示死区分离 |
| 显示端摄像头与 AI 图片聊天 | [display-camera-chat.md](design/display-camera-chat.md) | 摄像头能力开关、单摄像头拍照、实时预览和聊天图片输入 |
| 显示端 | [display.md](design/display.md) | 媒体展示、画面适配、旋转裁剪、PMX进度提示与选择模式 |
| 显示端代码变化检测远端配置 | [display-version-remote-config.md](design/display-version-remote-config.md) | 控制端通过 AASC 远端配置显示端代码检测间隔 |
| 显示端背景光晕 | [display-background-glow.md](design/display-background-glow.md) | 全局调节显示端媒体空白区域的中心亮度与扩散范围 |
| 显示端 TTS 字幕背景透明度 | [display-tts-background-opacity.md](design/display-tts-background-opacity.md) | 控制端配置 TTS 字幕背景峰值透明度并通过 WebSocket 同步 |
| 控制端服务器端口设置 | [server-port-config.md](design/server-port-config.md) | 通过远端配置修改服务端监听端口并托管重启 |
| 显示端状态栏独立开关 | [display-status-bar.md](design/display-status-bar.md) | 控制端按 displayId 独立控制状态提示显示，保留时间和媒体名称 |
| 控制端主导航响应式布局 | [control-sidebar.md](design/control-sidebar.md) | 横屏左侧纵向导航、竖屏底部横向导航 |
| 控制端 | [control.md](design/control.md) | 媒体管理、显示控制、裁剪预览 |
| 控制端运行版本显示 | [runtime-version-display.md](design/runtime-version-display.md) | APK、服务代码、依赖包和显示端版本来源及服务器面板展示 |
| 控制端主题与 UI 控件分类 | [control-ui-theme.md](design/control-ui-theme.md) | 控制端主题切换、交互控件语义分类与统一样式 |
| 媒体库 | [media-library.md](design/media-library.md) | 多媒体库管理、多协议支持、文件操作 |
| 提醒功能 | [reminder.md](design/reminder.md) | 定时提醒、语音播报、弹窗提示 |
| 聊天系统 | [chat-system.md](design/chat-system.md) | 群聊/私聊、AI助手、系统指令、语音播报 |
| 聊天 TTS 打断与 Offline 定时更新 | [chat-tts-interruption-and-offline-update.md](design/chat-tts-interruption-and-offline-update.md) | 聊天会话 TTS 代次/think 阶段打断、显示端停止按钮和 Offline 前台更新轮询 |
| 显示端聊天与 VRM/MMD 同位分层 | [display-chat-mmd.md](design/display-chat-mmd.md) | 浏览器显示端聊天、角色会话、VRM/MMD 同位舞台、动作控制与角色鼠标/触屏变换 |
| MMD 图片基准图 AR | [mmd-image-ar.md](design/mmd-image-ar.md) | 普通图片拍照、手动四角选区、本地图像目标跟踪和 MMD 姿态叠加 |
| 正式 Offline MMD AR 同步 | [mmd-ar-production-offline.md](design/mmd-ar-production-offline.md) | 正式MindAR/物理与TAA/FSR2、SSGI、接触阴影、Canvas倍率及code-only发布边界 |
| MMD AR 独立测试 APK / HTTPS 网页 | [mmd-ar-test-apk.md](../3rd/mmd-ar-test/docs/design/mmd-ar-test-apk.md) | 3rd 下独立运行的 APK 与 HTTPS 静态页、默认米娅 PMX、当前 JS/MindAR A/B 跟踪器及网页动作播放开关 |
| MMD-AR Blender 工程工作区 | [mmd-ar-blender-workbench.md](../3rd/mmd-ar-test/docs/design/mmd-ar-blender-workbench.md) | `.blend` 原生工程目录选择、Blender WASM 按需加载、静态站点文件接口适配 |
| MindAR Basic 独立 HTTPS 测试页 | [mindar-basic-web.md](../3rd/mind-basic/docs/design/mindar-basic-web.md) | 官方/自定义目标、IMU/视觉融合与定位质量估算 |
| PMX 模型、VMD 动作与 Offline 静态代理 | [mmd-pmx-vmd-local.md](design/mmd-pmx-vmd-local.md) | 本地 PMX/VMD、布料首载稳定预热、灯光与物理，以及 Offline Node 静态资源版本缓存 |
| 聊天 think 分流与私聊清空交互 | [chat-output-filter.md](design/chat-output-filter.md) | 控制端折叠 think、显示端展示 think、TTS 播报去标签内容和私聊清空错误反馈 |
| 聊天历史安全持久化 | [chat-history-persistence.md](design/chat-history-persistence.md) | 历史文件保护、aasc-user 上一天完整快照、聊天/配置导入导出 |
| 搜索频道与独立 Pi 搜索进程 | [search-channel.md](design/search-channel.md) | 搜索状态/历史独立展示、LLM 搜索上下文隔离与临时进程回收 |
| WebSocket | [websocket.md](design/websocket.md) | 通信协议、消息类型 |
| 服务器 API 使用与命令行工具 | [api-usage.md](design/api-usage.md) | HTTP API 目录、跨平台 Node.js 调用和 AI 输出契约 |
| AASC架构 | [aasc.md](design/aasc.md) | 消息总线架构、执行者模型、用户模型、能力继承 |
| Auto-Brain 架构 | [auto-brain.md](design/auto-brain.md) | 独立决策分层、LLM 策略规划、Guard 把关回滚 |
| 分层架构 | [layered-architecture.md](design/layered-architecture.md) | Core/Framework/External/App 分层与依赖规则 |
| DataSnapshot | [data-snapshot.md](design/data-snapshot.md) | 数据快照、内存数据持久化、调试友好 |
| ViewBind | [viewbind.md](design/viewbind.md) | 视图绑定、数据驱动UI更新、与DataSnapshot集成 |
| 地图可视化 | [map-visualization.md](design/map-visualization.md) | 执行者能力可视化、2D地图渲染、PixiJS渲染器 |
| 子服务器 | [sub-server.md](design/sub-server.md) | 子服务器分发器、负载均衡、健康检查 |
| Android Termux服务器节点 | [android-termux-server.md](design/android-termux-server.md) | Termux Node.js 服务器试运行、节点运行边界与后续演进 |
| APK 内置 Node.js 子服务器 | [android-embedded-node-server.md](design/android-embedded-node-server.md) | APK 前台 Service、arm64 Runtime、AASC 主动连接和能力裁剪 |
| 正式 Android 显示端完整离线 APK | [android-display-offline-apk.md](design/android-display-offline-apk.md) | 独立min首装与LLM外置源码完成，正式出包/部署与真机待验收 |
| 服务端语音识别 | [sherpa-asr.md](design/sherpa-asr.md) | ASR 串行识别、native 资源释放、临时文件清理 |
| ASR 内存上传与 VAD 参数统一 | [asr-memory-upload-vad-unification.md](design/asr-memory-upload-vad-unification.md) | ASR Buffer 输入、无临时文件处理、网页与 Node 子显示端 VAD 参数同步 |
| 服务端 TTS | [tts.md](design/tts.md) | 外部 TTS 调用保护、内置 tts.server Wine/Linux HTTP 服务与统一路由 |
| 独立 Android 离线语音识别 APK | [android-asr-apk.md](../3rd/tts-server/docs/design/android-asr-apk.md) | 内置 SenseVoice、录音/文件识别、HTTP 测试和 CPU 核心模式 |
| Android ASR 测试 APK 网页版 | [android-asr-web-test.md](../3rd/tts-server/docs/design/android-asr-web-test.md) | Apache 同源模型目录、浏览器离线识别、临时声纹与 Android 原生/网页真机性能对比 |
| 独立 Android RapidOCR HTTP 测试 APK | [android-rapidocr-apk.md](../3rd/tts-server/docs/design/android-rapidocr-apk.md) | 内置 RapidOCR、图片 HTTP 上传和网页测试 |
| 独立 Android YOLO11 五模型测速 APK | [android-yolo-apk.md](../3rd/tts-server/docs/design/android-yolo-apk.md) | 五个 YOLO11 模型、图片 HTTP 检测、网页测试和手机端速度对比 |
| Linux TTS 服务 | [tts-linux.md](../3rd/tts-server/docs/design/tts-linux.md) | Embedded Speech Linux TTS HTTP 服务与 NaturalVoice 运行时解耦 |
| 独立 Android 离线 TTS APK | [android-offline-tts-apk.md](../3rd/tts-server/docs/design/android-offline-tts-apk.md) | 内置 Xiaoxiao 模型、离线生成、播放和耗时显示 |
| Android TTS CPU 核心模式 | [android-tts-cpu-affinity.md](../3rd/tts-server/docs/design/android-tts-cpu-affinity.md) | 自动/大核/小核选择、JNI affinity 和自动回退 |
| 显示端分布式能力 | [display-capability.md](design/display-capability.md) | 显示端能力声明、能力路由、分布式协调 |
| 显示端语音唤醒与监听控制 | [display-voice-conversation.md](design/display-voice-conversation.md) | 按显示端监听开关、唤醒状态、TTS完成后3分钟超时 |
| Windows子显示端语音转文字输入 | [windows-voice-text-input.md](design/windows-voice-text-input.md) | Windows 前台窗口 Unicode 文本注入、全局快捷键和语音输入状态 |
| 显示端录音模式与控制端回放 | [display-recording.md](design/display-recording.md) | ASR、单次录音、实时回传三种模式及控制端播放 |
| 同一注册声纹跨显示端 ASR 去重 | [same-speaker-asr-dedup.md](design/same-speaker-asr-dedup.md) | 同一说话人被多个显示端同时听到时只保留一次处理 |
| 全局播放时暂停录音 | [global-voice-playback-recording-pause.md](design/global-voice-playback-recording-pause.md) | 控制端声纹面板统一配置所有显示端播放期间是否暂停普通 ASR |
| 控制端一键暂停所有录音 | [global-recording-pause.md](design/global-recording-pause.md) | 控制端右下角圆形浮动按钮统一暂停或恢复所有显示端录音 |
| 天气识别日期 | [weather-command-date.md](design/weather-command-date.md) | 今天、明天、后天天气识别和按日期输出 |
| 服务端统一处理显示端 ASR 与声纹结果 | [server-side-asr-voice-input-processing.md](design/server-side-asr-voice-input-processing.md) | 服务端合并分段、处理声纹门控和命令，显示端只上传并回显 |
| 日志筛选与系统监控 | [log-viewer.md](design/log-viewer.md) | 结构化日志缓冲区、多维度筛选、CPU/内存监控 |
| 日志大脑 | [log-brain.md](design/log-brain.md) | 类人脑日志摘要、模式提取、LLM诊断上下文 |
| 资源目录 | [resource-layout.md](design/resource-layout.md) | res 目录分层、路径边界、统一资源规范 |
| 工程目录结构 | [project-structure.md](design/project-structure.md) | 根目录分层、模块归位策略、文档同步规则 |
|| 远程任务系统 | [remote-task-system.md](design/remote-task-system.md) | 远程 JS 代码执行、任务生命周期、三种运行时 |
|| 显示端模型推理任务 | [model-inference-task.md](design/model-inference-task.md) | ModelManager 通用推理架构、LFM-VL 适配器、内置任务集成 |
|| 硬件监控系统 | [monitor-system.md](design/monitor-system.md) | 任务链采集→渲染、通用渲染任务协议 |
| Android显示端监控 | [android-display-stats.md](design/android-display-stats.md) | APK 自身资源监控 + render-display 横条化 |
| Android显示端 | [android-display.md](design/android-display.md) | WebView 显示端、原生桥、部署后自动恢复服务器地址 |
| render-display 文字内嵌与高 DPI 缩放 | [render-display-inline-text.md](design/render-display-inline-text.md) | 条内文字、GPU/显存布局及 DPR 反向缩放/视口约束 |
| Android显示端 GPU Compute | [android-compute-bridge.md](design/android-compute-bridge.md) | 离屏 EGL 3.1 compute 桥、SSBO/image2D 数值与图像读回 |
| Android原生语音识别 | [android-native-asr.md](design/android-native-asr.md) | sherpa-onnx AAR 原生加载 SenseVoice、模型按需下载、服务器中转接入 |
| Android原生语音生成 | [android-native-tts.md](design/android-native-tts.md) | Microsoft Embedded Speech 离线合成 Xiaoxiao、模型按需下载、显示端生成与服务端回退 |
| Android原生声纹识别 | [voiceprint.md](design/voiceprint.md) | 外部声纹模型加载、说话人匹配与 APK 端声纹门控 |
| Android MNNChat 本地 LLM 与模型分流 | [android-mnnchat-llm.md](design/android-mnnchat-llm.md) | APK 本地 MNN-LLM 推理、OpenAI 协议网关、模型到多显示端最短队列分流 |
| Android offline 模型资产按需加载 | [android-offline-model-assets.md](design/android-offline-model-assets.md) | LLM 权重保留 APK asset，显示端按需物化，Node 服务端不释放模型 |
| Android Offline APK 服务热更新与原生增量 APK | [android-offline-hot-update.md](design/android-offline-hot-update.md) | code-only/all 服务更新、签名清单、allserver-min 原位更新与模型数据保留 |
| Offline 通用数据修复包 | [offline-data-repair.md](design/offline-data-repair.md) | 修复包/release种子同源提交、数据基线、真实结果与失败去重；源码完成待出包 |
| 任务 URL 路由注册 | [task-url-route-registration.md](design/task-url-route-registration.md) | 任务实例复用 AASC 8081 路由、显示端 WebSocket 请求转发和生命周期清理 |
| 正式 Android 原生 OCR 与 YOLO11n | [android-native-ocr-yolo.md](design/android-native-ocr-yolo.md) | 正式显示端单小核 RapidOCR/YOLO11n、服务器路由和任务面板 |
| 正式 Android 统一模型分发 | [android-model-distribution.md](design/android-model-distribution.md) | 正式 APK 全模型服务器按需下载、hash 校验、缓存和 YOLO 尺寸扩展 |
| 独立 Android 声纹对比测试 APK | [android-voiceprint-test-apk.md](../3rd/tts-server/docs/design/android-voiceprint-test-apk.md) | 通过浏览器访问 APK，测试 Sherpa 声纹及流式 ASR 流程 |
| 显示端睡眠模式 | [display-sleep-mode.md](design/display-sleep-mode.md) | 按时段媒体遮罩/深度 UI 全屏遮罩/60s 临时激活，控制端可配 |
| 音频媒体播放 | [audio-media.md](design/audio-media.md) | WAV/OGG/MP3 普通播放、批量播放、控制端进度与睡眠手动切换 |
| 纯文本分页 TTS 播放 | [text-media.md](design/text-media.md) | txt/md 分页显示、显示端分句 TTS、单文档控制与批量播放 |
| 文本 TTS 路由与批量类型筛选 | [text-media-routing.md](design/text-media-routing.md) | 服务器媒体类型筛选、手动语音能力路由、下一句预生成 |
| AI 执行规则 | [ai-rules.md](design/ai-rules.md) | 工作 AI 重启服务器时仅允许使用控制端接口 |
| 服务器重启命令 | [server-restart-script.md](design/server-restart-script.md) | 通过控制端接口重启服务器，绕过 HTTPS 代理 |
| 工作 AI 角色 | [ai-roles.md](design/ai-roles.md) | 控制端 AI 角色、角色定义自管理与任务历史 |
| LLM 配置 Agent 模式 | [llm-agent-mode.md](design/llm-agent-mode.md) | 普通 LLM profile 的 Pi Agent 模式、只读工具与服务器进程管理 |
| 私聊聊天 Agent 系统工具 | [private-chat-agent-tools.md](design/private-chat-agent-tools.md) | 私聊 Agent 调用受限系统工具、修复模式安全边界与 Pi/Codex 统一适配 |
| 豆包网页内置任务与 Chat2API | [chat2api-doubao-web.md](design/chat2api-doubao-web.md) | 浏览器内聊天、媒体、文件、Android WebView 与账号边界；朗读 TTS 沿用现有实现 |
| Chat2API 核心内置任务 | [chat2api-builtin-task.md](design/chat2api-builtin-task.md) | Provider、OAuth、账号、API Key 和 OpenAI 兼容代理内置为常驻任务 |
| Android Chat2API 登录与控制端开放 | [android-chat2api-login-control.md](design/android-chat2api-login-control.md) | Android APK 隔离 WebView 登录捕获、Provider 验证和按显示端开放控制端 |
| Chat2API 账号凭证导入导出与 Android 外部网页恢复 | [android-chat2api-credential-transfer.md](design/android-chat2api-credential-transfer.md) | 账号凭证明文 JSON 导入导出、按账号 ID 合并和 Android 隔离 WebView 登录状态恢复 |
| Offline Pi SDK 与 Chat2API Responses 修复 | [android-offline-pi-sdk-and-chat2api-responses.md](design/android-offline-pi-sdk-and-chat2api-responses.md) | Offline Pi SDK hidden manifest 资源恢复、Runtime 健康检查和 Responses 回归契约 |
| Chat2API 普通网页手动外部认证 | [chat2api-manual-external-auth.md](design/chat2api-manual-external-auth.md) | 普通网页控制端粘贴外部登录 Cookie，按 Provider 规则提取、验证并保存账号 |
| Chat2API 全局 Responses 协议 | [chat2api-global-responses.md](design/chat2api-global-responses.md) | 普通聊天、语音、搜索/系统任务和 Pi Agent 统一使用内置 Responses 代理 |
| Chat2API 日志简洁模式 | [chat2api-raw-traffic-log-modes.md](design/chat2api-raw-traffic-log-modes.md) | 原始流量完整/简洁日志模式和控制端配置 |
| OpenSpec 文档转换技能 | [openspec-to-aasc-docs.md](design/openspec-to-aasc-docs.md) | 将 OpenSpec 变更文档转换为项目 design/spec 与伪代码格式 |
| 动态画面填充模式 | [dynamic-fit-mode.md](design/dynamic-fit-mode.md) | 适应与铺满循环过渡、控制端时间配置 |
| 服务器发布包 | [server-release.md](design/server-release.md) | npm 显式生成服务器发布包、清单读取和子服务器更新边界 |
| Node Offline min 跨平台热更新入口 | [offline-node-min-runtime.md](design/offline-node-min-runtime.md) | Windows/Linux 单文件入口、签名下载 release 种子与 code 更新、失败回滚 |
| Release 配置与 APK 构建 profile | [release-build-profiles.md](design/release-build-profiles.md) | release 服务器配置、任务结果恢复、三种 APK profile、模型选择与构建产物忽略边界 |
| Chat2API 四路统一模型与应用分流 | [chat2api-multimodal-routing.md](design/chat2api-multimodal-routing.md) | 既有文字＋四路TTS、默认音色映射、受控系统指令及媒体拒绝；首批已实现 |

- [GLM认证兼容](design/chat2api-glm-auth.md)

- [多Provider生图与模型选择](design/chat2api-image-generation.md)

- [聊天视频生成与主AI原生视频展示](design/chat-video.md)

- [聊天附件上传](design/chat-attachments.md)

- [HIE 子工程与游戏任务桥接](../subproject/aasc-hie/docs/design/subprojects-hie.md)
- [显示端界面优化](design/display-ui.md)
