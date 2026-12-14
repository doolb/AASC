- [Android 动画 WebP VP8 硬解伪代码](spec/android-webp-vp8-hard-decode.md)
- [服务端LLM与媒体索引搜索伪代码](spec/server-llm-media-search.md)
- [设备级移动语音与统一识别接口伪代码](spec/device-speech-inference.md)
- [正式服务端 GPU 推理接入伪代码：桌面图像与移动语音](spec/desktop-gpu-inference.md)
- [独立 Qwen3.5 MNN 测试 APK 伪代码](../3rd/mnn-llm-test/docs/spec.md)

- [独立 ASR 伪代码](spec/standalone-asr.md)

- [显示端快捷控制](spec/display-quick-control.md)
# Web MediaCenter - 项目实现文档

- [Retop 肩甲经纬走线伪代码](../subproject/retop/docs/spec/retop-orthogonal-flow.md)

- [个人 Agent 伪代码](../subproject/aasc-agent/docs/spec/aasc-agent.md)

- [桌面浏览器媒体服务伪代码](spec/browser-media-service.md)

- [视频黑边检测、有效画面填充与配置伪代码](spec/video-black-borders.md)

- [控制端媒体循环区间伪代码（单轨双手柄已实现）](spec/control-media-loop.md)

- [SubAI与对话动作实现伪代码](spec/sub-ai-actions.md)

- [Chat2API远程登录伪代码](spec/chat2api-remote-login.md)

- [Node子显示端常驻mpv跨平台播放伪代码](spec/node-display-mpv.md)

- [Node子显示端退出回收mpv伪代码](spec/node-display-exit.md)

- [HMR2 Node项目服务/模型获取实现（原图代码、模型准备与CPU验收完成）](<../3rd/hmr2-node-onnx/docs/spec/hmr2-node-onnx-project-service.md>)

- [ASR 内容过滤伪代码](spec/asr-content-filter.md)

- [五子棋游戏协议与本地显示伪代码](spec/game-gomoku.md)

- [显示端右侧设置面板互斥伪代码](spec/display-stage-panel-coordination.md)

- [Android 颜色选择器伪代码](spec/android-color-picker.md)

- [Android帧调度与窗口策略伪代码](spec/android-display-frame-policy.md)

- [Android SAF目录重选伪代码](spec/android-saf-reselect.md)

- [Offline自动升版、按需出包与发布命令伪代码](spec/offline-release-cli.md)

- [Provider按应用统一模型与音色目录伪代码（待确认）](spec/chat2api-application-model-catalog.md)

- [豆包Chat音色快选与显示端回复播放伪代码](spec/doubao-chat-voice-selection.md)

- [独立任务代码 ZIP 同步伪代码（源码已实现，待出包迁移）](spec/task-code-sync.md)

- [Offline Node 子显示端独立 ZIP 伪代码（手工分发，不接入自动更新）](spec/offline-voice-display-node-package.md)

- [完整 Offline APK 同步伪代码](spec/offline-full-apk-sync.md)

- [全量配置与聊天数据 ZIP 备份伪代码](spec/full-config-backup.md)

- [AI模型发布与同步伪代码（TTS/LLM外置已实现）](spec/ai-model-sync.md)

- [MMD-AR统一灯光预设伪代码（已实现）](../3rd/mmd-ar-test/docs/spec/mmd-ar-lighting-presets.md)


- [MMD Human控制、正式手势/躯干避让与PMX全身IK伪代码](spec/mmd-human-interface.md)

- [独立MMD-AR回复识别与动作调度](../3rd/mmd-ar-test/docs/spec/mmd-ar-ai-reply.md)

- [正式显示端 TTS 口型实现](spec/mmd-display-lipsync.md)

- [MMD-AR文字口型实现](../3rd/mmd-ar-test/docs/spec/mmd-ar-lipsync.md)

- [正式显示端 MPL 历史实现（调试功能已撤回）](spec/mmd-display-mpl.md)

- [正式显示端表情历史实现（仅保留口型底层）](spec/mmd-display-expressions.md)

- [独立MMD-AR手动表情实现](../3rd/mmd-ar-test/docs/spec/mmd-ar-expressions.md)

- [独立 MMD-AR MPL 编译播放](../3rd/mmd-ar-test/docs/spec/mmd-ar-mpl.md)

## 项目概述

基于 WebSocket 的实时媒体展示控制系统，采用客户端-服务器架构。

## 功能模块实现

| 模块 | 文档 | 说明 |
|------|------|------|
| 显示端监听开关与语音状态按钮 | [display-voice-controls.md](spec/display-voice-controls.md) | 模式权威同步、单次识别与六状态归约 |
| MMD-AR PMX文件导出 | [mmd-ar-pmx-export.md](../3rd/mmd-ar-test/docs/spec/mmd-ar-pmx-export.md) | 原文件扫描、来源基线、物理段写入及冲量/软体引用重排伪代码 |
| MMD刚体XPBD WebGL2 | [mmd-xpbd-webgl.md](../3rd/mmd-ar-test/docs/spec/mmd-xpbd-webgl.md) | 测试版WebGL2 ping-pong刚体后端、碰撞/约束并行、骨骼读回与CPU回退 |
| 六轴IMU共享3D测试网页 | [imu-six-axis-test.md](../3rd/imu-six-axis-test/docs/spec/imu-six-axis-test.md) | 六轴/时速轨迹、磁场/快停、瞬时角增量、连续低通区间矩及守恒平滑、显示/积分信号分离伪代码 |
| HTTP API | [api.md](spec/api.md) | 文件上传、媒体管理、TTS、提醒、聊天、整点报时等 API |
| 显示端摄像头与 AI 图片聊天 | [display-camera-chat.md](spec/display-camera-chat.md) | 摄像头能力远端配置、请求转发、单次拍照、实时预览和多模态聊天伪代码 |
| API 使用与命令行工具 | [api-usage.md](spec/api-usage.md) | 服务器 HTTP API 目录、Bash 调用器和安全测试伪代码 |
| WebSocket | [websocket.md](spec/websocket.md) | 连接处理、消息类型、广播函数、前端客户端 |
| 配置管理 | [config.md](spec/config.md) | 配置文件、API、显示端状态、播放列表 |
| 提醒功能 | [reminder.md](spec/reminder.md) | 提醒数据结构、触发逻辑、定时检查 |
| 时间监听 | [timeListener.md](spec/timeListener.md) | 时间变化事件监听、事件类型、API接口 |
| 侧边栏导航 | [sidebar.md](spec/sidebar.md) | 横屏左侧/竖屏底部响应式布局、面板切换和方向滚动伪代码 |
| 控制端运行版本显示 | [runtime-version-display.md](spec/runtime-version-display.md) | 运行版本读取、AASC 节点状态返回和服务器面板渲染伪代码 |
| 控制端主题与 UI 控件分类 | [ui-theme.md](spec/ui-theme.md) | 主题持久化、主题应用和控件语义标记伪代码 |
| 媒体库 | [media-library.md](spec/media-library.md) | 媒体库提供者、管理器、前端模块实现 |
| 聊天系统 | [chat-system.md](spec/chat-system.md) | 群聊/私聊、AI助手、系统指令、语音播报 |
| 聊天 TTS 打断与 Offline 定时更新 | [chat-tts-interruption-and-offline-update.md](spec/chat-tts-interruption-and-offline-update.md) | 聊天 TTS 会话代次/阶段协议、前端队列清理和 Android 前台轮询伪代码 |
| 显示端聊天与 VRM/MMD 同位分层 | [display-chat-mmd.md](spec/display-chat-mmd.md) | 显示端聊天会话、WebSocket 同步、VRM/MMD 分层、动作与角色手势伪代码 |
| render-display 监控覆盖层 | [render-display.md](spec/render-display.md) | DPR 缩放、旋转包围盒、媒体名避让和视口约束伪代码 |
| MMD 图片基准图 AR | [mmd-image-ar.md](spec/mmd-image-ar.md) | 拍照校准、四角选区、本地目标跟踪、姿态平滑和 MMD 绑定伪代码 |
| 正式 Offline MMD AR 同步 | [mmd-ar-production-offline.md](spec/mmd-ar-production-offline.md) | 正式定位/物理/渲染合成、TAA/FSR2输入输出尺寸、配置隔离及code-only发布伪代码 |
| MMD AR 独立测试 APK / HTTPS 网页 | [mmd-ar-test-apk.md](../3rd/mmd-ar-test/docs/spec/mmd-ar-test-apk.md) | APK 本地页面与 HTTPS 静态页、PMX/MindAR 资源校验、网页动作播放开关及 tracker A/B 对比伪代码 |
| MMD-AR Blender 工程工作区 | [mmd-ar-blender-workbench.md](../3rd/mmd-ar-test/docs/spec/mmd-ar-blender-workbench.md) | 用户点击后加载 Blender WASM、选择本地工程目录、打开/预览/保存 `.blend` 的适配伪代码 |
| MindAR Basic 独立 HTTPS 测试页 | [mindar-basic-web.md](../3rd/mind-basic/docs/spec/mindar-basic-web.md) | 目标生命周期、IMU/视觉融合、质量观测及传感器降级伪代码 |
| PMX/VMD 与 Offline 静态代理 | [mmd-pmx-vmd-local.md](spec/mmd-pmx-vmd-local.md) | PMX/VMD 加载、Offline MMD 静态资源本地持久缓存与版本化 HTTP 缓存伪代码 |
| 聊天 think 分流与私聊清空交互 | [chat-output-filter.md](spec/chat-output-filter.md) | think/正文/播报文本分流、控制端弹窗、显示端展示和私聊清空错误伪代码 |
| 聊天历史安全持久化 | [chat-history-persistence.md](spec/chat-history-persistence.md) | 历史文件保护、aasc-user 上一天完整快照、聊天/配置导入导出伪代码 |
| 语音命令 | [voiceCommand.md](spec/voiceCommand.md) | 语音状态显示、提醒、报时、搜索、AI助手响应 |
| 搜索 | [search.md](spec/search.md) | 搜索频道、搜索历史同步和独立 Pi 搜索会话 |
| AASC系统 | [aasc.md](spec/aasc.md) | 消息总线、执行者模型、消息路由、消息过滤 |
| Auto-Brain | [auto-brain.md](spec/auto-brain.md) | 独立分层决策流程、策略草案把关、AASC 主题协作 |
| 分层架构 | [layered-architecture.md](spec/layered-architecture.md) | 分层装配流程、依赖约束、模块组装伪代码 |
| DataSnapshot | [data-snapshot.md](spec/data-snapshot.md) | 数据快照、IFile/IFileSystem接口、RealFileSystem/JsonFile实现 |
| ViewBind | [viewbind.md](spec/viewbind.md) | 视图绑定、数据驱动UI更新、与DataSnapshot集成 |
| 显示端选择 | [display-selection.md](spec/display-selection.md) | 单选、全选、自适应选择模式 |
| 显示端代码变化检测远端配置 | [display-version-remote-config.md](spec/display-version-remote-config.md) | 显示端代码版本检测间隔的 WebSocket 远端配置伪代码 |
| 显示端背景光晕 | [display-background-glow.md](spec/display-background-glow.md) | 全局光晕参数的 WebSocket 配置与显示端 CSS 应用伪代码 |
| 显示端 TTS 字幕背景透明度 | [display-tts-background-opacity.md](spec/display-tts-background-opacity.md) | TTS字幕背景透明度的WebSocket配置、持久化与CSS应用伪代码 |
| 控制端服务器端口设置 | [server-port-config.md](spec/server-port-config.md) | 服务端口校验、权威广播、控制端跳转与托管重启伪代码 |
| 显示端状态栏独立开关 | [display-status-bar.md](spec/display-status-bar.md) | 按 displayId 持久化状态栏显隐、初始化补发和控制端同步伪代码 |
| 设备列表 | [device-list.md](spec/device-list.md) | 设备列表组件，合并 DisplayList 和 DeviceTree |
| 设备树 | [device-tree.md](spec/device-tree.md) | 树状结构设备列表（已合并到 device-list） |
| 地图可视化 | [map-visualization.md](spec/map-visualization.md) | 执行者能力可视化、PixiJS渲染器、数据模型 |
| 子服务器管理 | [sub-server.md](spec/sub-server.md) | 子服务器分发器、负载均衡、健康检查 |
| Android Termux服务器节点 | [android-termux-server.md](spec/android-termux-server.md) | Termux 服务目录、依赖安装、启动监督和验证伪代码 |
| APK 内置 Node.js 子服务器 | [android-embedded-node-server.md](spec/android-embedded-node-server.md) | APK Runtime 安装、launcher 进程、主服务器连接和能力裁剪伪代码 |
| 正式 Android 显示端完整离线 APK | [android-display-offline-apk.md](spec/android-display-offline-apk.md) | 独立min首装、模型来源/缓存、空LLM更新与打包实现；正式产物未出 |
| Android MNNChat 本地 LLM 与模型分流 | [android-mnnchat-llm.md](spec/android-mnnchat-llm.md) | APK 本地 MNN-LLM 推理、OpenAI 协议网关、模型到多显示端最短队列分流 |
| Android offline 模型资产按需加载 | [android-offline-model-assets.md](spec/android-offline-model-assets.md) | LLM asset 与 Node Runtime 安装边界、显示端按需物化伪代码 |
| Android Offline APK 服务热更新与原生增量 APK | [android-offline-hot-update.md](spec/android-offline-hot-update.md) | 签名更新清单、code/dependencies 原子切换、update-only APK 与模型保留伪代码 |
| Offline 通用数据修复包 | [offline-data-repair.md](spec/offline-data-repair.md) | release基线/配置事务、首装恢复、兼容迁移与真实结果伪代码 |
| 任务 URL 路由注册 | [task-url-route-registration.md](spec/task-url-route-registration.md) | 任务 URL 路由注册器、显示端请求/响应协议和生命周期伪代码 |
| 本地语音识别 | [sherpa-asr.md](spec/sherpa-asr.md) | sherpa-onnx-wasm懒加载、流式识别、服务端兜底 |
| ASR 内存上传与 VAD 参数统一 | [asr-memory-upload-vad-unification.md](spec/asr-memory-upload-vad-unification.md) | ASR Buffer 识别、独立进程传递和 500ms VAD 配置伪代码 |
| 服务端 TTS | [tts.md](spec/tts.md) | TTS 请求保护、内置 tts.server 服务任务与通用 HTTP URL |
| TTS Provider 与播报配置 | [tts-providers.md](spec/tts-providers.md) | 模板继承、AI/Agent、文本阅读、系统播报及权威配置伪代码 |
| 独立 Android 离线语音识别 APK | [android-asr-apk.md](../3rd/tts-server/docs/spec/android-asr-apk.md) | SenseVoice 模型、音频输入、识别耗时和 HTTP 服务伪代码 |
| Android ASR 测试 APK 网页版 | [android-asr-web-test.md](../3rd/tts-server/docs/spec/android-asr-web-test.md) | Apache 模型目录、浏览器离线 ASR、临时声纹与原生/网页对比伪代码 |
| 独立 Android RapidOCR HTTP 测试 APK | [android-rapidocr-apk.md](../3rd/tts-server/docs/spec/android-rapidocr-apk.md) | RapidOCR 模型、图片 HTTP 上传和网页测试伪代码 |
| 独立 Android YOLO11 五模型测速 APK | [android-yolo-apk.md](../3rd/tts-server/docs/spec/android-yolo-apk.md) | 五个 YOLO11 ONNX 模型、目标检测、HTTP/网页和测速伪代码 |
| Linux TTS 服务 | [tts-linux.md](../3rd/tts-server/docs/spec/tts-linux.md) | Linux Embedded Speech TTS HTTP 服务、队列与独立运行时路径 |
| 独立 Android 离线 TTS APK | [android-offline-tts-apk.md](../3rd/tts-server/docs/spec/android-offline-tts-apk.md) | 内置模型离线合成、WAV 播放和耗时显示伪代码 |
| Android TTS CPU 核心模式 | [android-tts-cpu-affinity.md](../3rd/tts-server/docs/spec/android-tts-cpu-affinity.md) | CPU 核心识别、JNI affinity、回退和状态显示伪代码 |
| 语音显示端 | [voice-display.md](spec/voice-display.md) | Go实现纯语音交互显示端、ASR、音频播放 |
| 显示端UI旋转 | [display-ui-rotation.md](spec/display-ui-rotation.md) | UI四角布局、PMX进度层旋转、重力方向调整、设备事件防抖与 Offline DPI 字幕边距校准 |
| 显示端分布式能力 | [display-capability.md](spec/display-capability.md) | 显示端能力声明、能力路由、能力编辑 |
| 显示端语音唤醒与监听控制 | [display-voice-conversation.md](spec/display-voice-conversation.md) | 监听开关、唤醒状态、TTS结束计时和声纹独立语义 |
| Windows子显示端语音转文字输入 | [windows-voice-text-input.md](spec/windows-voice-text-input.md) | Windows 前台窗口文本注入、快捷键、语音命令和 ASR 旁路伪代码 |
| 显示端录音模式与控制端回放 | [display-recording.md](spec/display-recording.md) | 三种录音模式、WebSocket 音频回传和控制端播放伪代码 |
| 同一注册声纹跨显示端 ASR 去重 | [same-speaker-asr-dedup.md](spec/same-speaker-asr-dedup.md) | 同一注册声纹跨显示端短时重复语句抑制伪代码 |
| 全局播放时暂停录音 | [global-voice-playback-recording-pause.md](spec/global-voice-playback-recording-pause.md) | 全局配置播放 TTS 时普通 ASR 录音的暂停与恢复 |
| 控制端一键暂停所有录音 | [global-recording-pause.md](spec/global-recording-pause.md) | 全局运行时录音暂停、临时录音终止和在途 ASR 丢弃伪代码 |
| 天气识别日期 | [weather-command-date.md](spec/weather-command-date.md) | 天气日期解析、目标日选择和按日期输出伪代码 |
| 服务端统一处理显示端 ASR 与声纹结果 | [server-side-asr-voice-input-processing.md](spec/server-side-asr-voice-input-processing.md) | 服务端合并显示端 ASR/声纹结果并复用语音命令链路伪代码 |
| 日志筛选与系统监控 | [log-viewer.md](spec/log-viewer.md) | 结构化日志缓冲区、多维度筛选、CPU/内存监控 |
| 日志大脑 | [log-brain.md](spec/log-brain.md) | 日志摘要、记忆体构建、LLM判断上下文接口 |
| 资源目录 | [resource-layout.md](spec/resource-layout.md) | 资源路径规范、目录整理、清理伪代码 |
| 工程目录结构 | [project-structure.md](spec/project-structure.md) | 目录扫描、分类归位、文档索引同步伪代码 |
| 远程任务系统 | [remote-task-system.md](spec/remote-task-system.md) | 远程 JS 代码执行、任务生命周期、三种运行时 |
| 上传功能 | [upload.md](spec/upload.md) | 普通上传 + 临时模式 base64 中转 |
| test-echo 用户任务 | [test-echo.md](spec/test-echo.md) | 测试用户任务参数定义与读取流程 |
| WebGPU 用户任务 | [webgpu-render.md](spec/webgpu-render.md) | 显示端 WebGPU 渲染图片并持久化到服务端 |
| Android GPU Compute 桥 | [android-compute-bridge.md](spec/android-compute-bridge.md) | 离屏 EGL 3.1 compute、SSBO/image2D 读回、NativeCompute JS 封装 |
| Android 显示端 | [android-display.md](spec/android-display.md) | APK WebView 显示端、Intent 注入服务器地址与自动连接 |
| Android 原生语音识别 | [android-native-asr.md](spec/android-native-asr.md) | sherpa-onnx AAR 原生推理、模型按需下载、服务器中转接入 |
| Android 原生语音生成 | [android-native-tts.md](spec/android-native-tts.md) | Embedded Speech 离线合成 Xiaoxiao、模型按需下载、显示端生成与回退伪代码 |
| Android 原生声纹识别 | [voiceprint.md](spec/voiceprint.md) | 说话人识别、多人分割、服务器权威库、声纹门控 |
| 正式 Android 原生 OCR 与 YOLO11n | [android-native-ocr-yolo.md](spec/android-native-ocr-yolo.md) | 正式显示端单小核 OCR/YOLO11n、NativeBridge 和网页伪代码 |
| 正式 Android 统一模型分发 | [android-model-distribution.md](spec/android-model-distribution.md) | 正式 APK 全模型服务器下载、清单、校验、缓存和构建约束伪代码 |
| 独立 Android 声纹对比测试 APK | [android-voiceprint-test-apk.md](../3rd/tts-server/docs/spec/android-voiceprint-test-apk.md) | APK HTTP 网页、Sherpa 声纹和流式 ASR 接口伪代码 |
| 3D 视图 | [viewer3d.md](spec/viewer3d.md) | 执行者 3D 可视化、动画循环、场景管理 |
| 显示端睡眠模式 | [display-sleep-mode.md](spec/display-sleep-mode.md) | 时段判定/媒体遮罩/深度 UI 遮罩/临时激活/控制端配置 |
| 音频媒体播放 | [audio-media.md](spec/audio-media.md) | audio 类型识别、服务器 MIME/WS、显示端播放与批量控制 |
| 纯文本分页 TTS 播放 | [text-media.md](spec/text-media.md) | txt/md 分页、显示端分句、单句 TTS 协议与批量控制伪代码 |
| 文本 TTS 路由与批量类型筛选 | [text-media-routing.md](spec/text-media-routing.md) | 批量类型上报、服务器筛选、手动语音路由和预生成伪代码 |
| AI 执行规则 | [ai-rules.md](spec/ai-rules.md) | 工作 AI 重启服务器时仅允许使用控制端接口 |
| 服务器重启命令 | [server-restart-script.md](spec/server-restart-script.md) | 原生 HTTP/HTTPS 调用控制端重启接口 |
| 工作 AI 角色 | [ai-roles.md](spec/ai-roles.md) | 控制端 AI 角色、角色定义自管理与任务历史 |
| LLM 配置 Agent 模式 | [llm-agent-mode.md](spec/llm-agent-mode.md) | 普通 LLM profile 的 Pi RPC 分流、历史隔离与只读权限伪代码 |
| 私聊聊天 Agent 系统工具 | [private-chat-agent-tools.md](spec/private-chat-agent-tools.md) | 私聊 Agent 工具注册、服务端校验和 Pi/Codex 统一调用伪代码 |
| Chat2API 核心内置任务 | [chat2api-builtin-task.md](spec/chat2api-builtin-task.md) | Chat2API 核心代理、Provider、OAuth、账号和任务生命周期伪代码 |
| Android Chat2API 登录与控制端开放 | [android-chat2api-login-control.md](spec/android-chat2api-login-control.md) | Android WebView 登录捕获、Provider 验证和显示端控制端开放协议伪代码 |
| Chat2API 账号凭证导入导出与 Android 外部网页恢复 | [android-chat2api-credential-transfer.md](spec/android-chat2api-credential-transfer.md) | 账号凭证包、按 ID 预览合并、一次性网页会话和 WebView 恢复伪代码 |
| Offline Pi SDK 与 Chat2API Responses 修复 | [android-offline-pi-sdk-and-chat2api-responses.md](spec/android-offline-pi-sdk-and-chat2api-responses.md) | Pi SDK hidden manifest 打包恢复、Runtime 健康检查和 Responses 回归伪代码 |
| 豆包网页内置任务与 Chat2API 伪代码 | [chat2api-doubao-web.md](spec/chat2api-doubao-web.md) | 浏览器内请求、流解析、媒体、文件、Android 隔离 WebView 及账号边界 |
| Chat2API 普通网页手动外部认证 | [chat2api-manual-external-auth.md](spec/chat2api-manual-external-auth.md) | 普通网页粘贴 Cookie、Provider 专属字段提取、校验和账号保存伪代码 |
| Chat2API 全局 Responses 协议 | [chat2api-global-responses.md](spec/chat2api-global-responses.md) | 全局 Responses transport、聊天会话映射、Pi Provider 和外部实例停用伪代码 |
| Chat2API 日志简洁模式 | [chat2api-raw-traffic-log-modes.md](spec/chat2api-raw-traffic-log-modes.md) | 原始流量日志模式、摘要字段和控制端配置伪代码 |
| OpenSpec 文档转换技能 | [openspec-to-aasc-docs.md](spec/openspec-to-aasc-docs.md) | OpenSpec 输入解析、design/spec 转换和任务追踪伪代码 |
| 动态画面填充模式 | [dynamic-fit-mode.md](spec/dynamic-fit-mode.md) | 动态阶段控制器、显示端动画与控制协议伪代码 |

## 核心模块

| 模块 | 文件 | 说明 |
|------|------|------|
| 服务器 | src/apps/server/boot/server-app.js | Express + WebSocket 主入口 |
| 配置 | src/apps/server/modules/config/config-app-service.js | 配置加载、保存、获取 |
| 连接 | src/framework/transport/ws/connection.js | WebSocket 连接管理 (备用) |
| 时间监听 | src/apps/web-mediacenter/modules/time/time-listener-app-service.js | 时间变化事件监听 |
| 提醒 | src/apps/web-mediacenter/modules/reminder/reminder-app-service.js | 提醒逻辑处理 |
| TTS | src/external/tts/tts-service.js | 语音合成功能 |
| 聊天 | src/external/llm/llm-service.js | AI 聊天功能 |
| 整点报时 | src/apps/web-mediacenter/modules/time/time-announce-app-service.js | 整点报时功能 |
| 语音命令 | src/apps/web-mediacenter/modules/voice/voice-command-app-service.js | 语音命令处理模块 |
| 媒体库 | src/apps/web-mediacenter/modules/media/media-library-app-service.js | 媒体库管理和多源访问 |
| 子服务器 | src/framework/cluster/sub-server-manager.js | 子服务器管理、负载均衡 |
| 日志缓冲区 | src/framework/observability/log-buffer.js | 结构化日志存储和筛选 |
| 系统监控 | src/framework/observability/system-monitor.js | CPU和内存监控数据采集 |
| 任务引擎 | src/apps/server/modules/task-engine/task-manager.js | 远程任务生命周期管理、分支分发 |

## 前端模块

| 模块 | 文件 | 说明 |
|------|------|------|
| 控制端主页面 | src/apps/web-mediacenter/ui/public/upload.html | 控制端界面，包含侧边栏导航 |
| 显示端主页面 | src/apps/web-mediacenter/ui/public/display.html | 显示端界面 |
| WebSocket 客户端 | src/apps/web-mediacenter/ui/public/js/websocket.js | WebSocket 连接管理 |
| 控制逻辑 | src/apps/web-mediacenter/ui/public/js/controls.js | 播放控制、画面控制 |
| 裁剪功能 | src/apps/web-mediacenter/ui/public/js/crop.js | 裁剪框拖拽、缩放 |
| 媒体库 | src/apps/web-mediacenter/ui/public/js/media-library.js | 媒体库列表、文件管理、播放控制 |
| 提醒界面 | src/apps/web-mediacenter/ui/public/js/reminder.js | 提醒管理界面 |
| 聊天界面 | src/apps/web-mediacenter/ui/public/js/chat.js | AI 聊天界面 |
| 搜索界面 | src/apps/web-mediacenter/ui/public/js/search.js | 搜索历史管理、手动搜索 |
| 主入口 | src/apps/web-mediacenter/ui/public/js/main.js | 初始化、导航切换 |
| 上传功能 | [upload.md](spec/upload.md) | 普通上传 + 临时模式 base64 中转 |
| 显示端列表 | src/apps/web-mediacenter/ui/public/js/device-list.js | 设备列表组件，支持列表/树形视图切换 |
| TTS控制 | src/apps/web-mediacenter/ui/public/js/tts.js | TTS 前端控制 |
| 本地ASR | src/apps/web-mediacenter/ui/public/js/sherpa-asr.js | sherpa-onnx-wasm 本地语音识别 |
| Toast提示 | src/apps/web-mediacenter/ui/public/js/toast.js | 消息提示组件 |
| 日志查看器 | src/apps/web-mediacenter/ui/public/js/log-viewer.js | 日志筛选、系统监控显示 |
| 远程任务面板 | src/apps/web-mediacenter/ui/public/js/task-panel.js | 远程任务提交、实时日志、实例列表 |

## 配置文件

| 文件 | 说明 |
|------|------|
| config/config.json | 主配置文件 (服务器端口、TTS 等静态配置) |
| ~/.config/aasc-user/userconfig.json | 私人运行状态 (显示端播放状态、设备语音事件) |
| ~/.config/aasc-user/chat-history.json | 聊天历史记录 |
| ~/.config/aasc-user/media-libraries.json | 媒体库配置 |
| ~/.config/aasc-user/reminders.json | 提醒数据 |

## 数据流

```
控制端 (upload.html)
    ↓ WebSocket (/control)
服务器 (server.js)
    ↓ WebSocket (/display)
显示端 (display.html)

远程任务数据流:
控制端 → task:submit → 服务器 TaskManager → NodeJsRunner/PuppeteerRunner/显示端
                                                    ↓
                              task:progress / task:log / task:result → 控制端
```

## 消息流程

1. **控制端发送媒体**
   - 控制端调用 `WebSocketManager.sendMedia()`
   - 服务端接收并转发到指定显示端
   - 显示端接收并播放媒体

2. **控制端发送控制指令**
   - 控制端调用 `WebSocketManager.sendControl()`
   - 服务端更新显示端状态
   - 服务端转发指令到显示端

3. **提醒触发**
   - 服务端定时检查提醒
   - 触发时发送消息到所有显示端
   - 显示端播放语音/显示弹窗

## 页面结构

### 控制端 (upload.html)

```
侧边栏 (60px)
├── 媒体管理 (media)
│   ├── 显示端选择
│   ├── 上传文件
│   ├── URL上传
│   └── 服务器资源
├── 显示控制 (display)
│   ├── 显示端选择
│   ├── 画面填充
│   ├── 播放控制
│   ├── 音量控制
│   ├── TTS播报
│   ├── 整点报时设置
│   └── 画面裁剪
├── 提醒设置 (reminder)
│   ├── 提醒表单
│   └── 提醒列表
├── AI助手 (chat)
│   └── 聊天界面
└── 远程任务 (task)
    ├── 任务类型/目标/环境选择
    ├── 文件上传
    ├── 实时日志
    └── 任务实例列表
```

### 显示端 (display.html)

```
全屏媒体展示
├── 图片/GIF显示
├── 视频播放
├── 提醒弹窗
└── 语音播报
```

## 技术栈

- **后端**: Node.js, Express, WebSocket (ws)
- **前端**: 原生 JavaScript, CSS3
- **存储**: JSON 文件
- **外部服务**: TTS API, AI Chat API

## 相关文档

| 文档 | 说明 |
|------|------|
| [design.md](design.md) | 项目设计文档索引 |
| [usage.md](usage.md) | 项目使用说明 |
| [rules.md](rules.md) | 代码规范、文件结构 |
| [todo.md](todo.md) | 项目未完成任务列表 |
| 服务器发布包 | [server-release.md](spec/server-release.md) | npm 显式生成发布包、清单读取和子服务器更新伪代码 |
| Node Offline min 跨平台热更新入口 | [offline-node-min-runtime.md](spec/offline-node-min-runtime.md) | 从签名清单下载 release 种子和 code ZIP、npm 依赖安装及代码回滚伪代码 |
| Release 配置与 APK 构建 profile | [release-build-profiles.md](spec/release-build-profiles.md) | release 路径解析、任务 results 恢复、三种 APK profile、模型选择和构建产物忽略伪代码 |
| Chat2API 四路统一模型与应用分流 | [chat2api-multimodal-routing.md](spec/chat2api-multimodal-routing.md) | 既有文字＋四路TTS、默认音色映射、受控系统指令及媒体拒绝；首批已实现 |
| 模型推理任务与按需依赖 | [model-inference-task.md](spec/model-inference-task.md) | 任务声明依赖、独立签名包、首次执行准备和显示页懒加载 |
- [Offline可热更JS启动器与本地网页UI](spec/android-offline-js-launcher.md)

- [GLM认证签名伪代码](spec/chat2api-glm-auth.md)

- [多Provider生图协议伪代码（待确认）](spec/chat2api-image-generation.md)

- [聊天视频任务实现伪代码](spec/chat-video.md)

- [聊天附件上传伪代码](spec/chat-attachments.md)

- [HIE 子工程与游戏任务桥接](../subproject/aasc-hie/docs/spec/subprojects-hie.md)
- [显示端界面优化伪代码](spec/display-ui.md)
