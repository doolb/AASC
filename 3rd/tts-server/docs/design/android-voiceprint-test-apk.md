# 独立 Android 声纹对比测试 APK设计

## 模型仓库存储边界（2026-10-12核查）

当前Gradle白名单与本地Debug APK均包含7个ONNX。Zipformer三个流式模型、ERes2Net-base FP32、Pyannote分段及GTCRN降噪共6个已作为真实模型文件提交Git；普通ASR的SenseVoice主模型239,233,841字节只在本地，由`.gitignore`忽略，词表与校验文件已提交。仅检出源码不足以完整构建该测试APK，需另行准备SenseVoice模型。本轮只核对已有模型与仓库状态，不改变打包白名单或提交模型。

## 目标

在 `3rd/tts-server/android-asr` 独立 APK 中增加声纹对比测试能力，保留现有原生 ASR 页面，并通过 APK 内置 HTTPS 服务向电脑或手机浏览器提供测试网页。

本次测试保留两条 Sherpa 基础链路和一个针对已知人数的快速入口：

1. Sherpa 单段 `SpeakerEmbeddingExtractor + SpeakerEmbeddingManager` 匹配。
2. Sherpa `OfflineSpeakerDiarization` 多人分段匹配。
3. Sherpa 快速多人 `SHERPA_MULTI_FAST`，按已知人数和 cluster 复用 embedding。

WeSpeaker 测试入口、模型、运行时和网页模式全部移除；此前的 WeSpeaker 真机结果只作为历史记录保留。

## 边界

- 第一版支持本地 WAV 选择和网页录音。
- 测试音频在 APK 本地执行，不经过主项目服务器，不依赖 WebSocket。
- 网页通过 `https://APK_IP:端口/` 访问；APK 不自动打开内部 WebView。
- 三个入口统一使用 16 kHz、单声道、Float32 PCM 输入。
- 每次测试返回文本 JSON，包含模式、模型状态、耗时、匹配结果、分段和错误信息。
- 不改变主项目 `src/apps/android-display` 的生产 APK 和服务器声纹链路。

## 方案

独立 APK 的 `AsrHttpServer` 继续提供网页和 HTTP 接口。网页增加模式选择、声纹注册音频、待测音频、开始测试和结果面板。服务端收到测试请求后，由 `VoiceprintTestCoordinator` 根据模式分派到 Sherpa 单段或 Sherpa 多段实现。注册声纹保存在 APK 进程内存中，重启 APK 后清空。

## 结果与观测

每次请求返回：

- `mode`：`SHERPA_SINGLE`、`SHERPA_MULTI` 或 `SHERPA_MULTI_FAST`；
- `embeddingDim`：embedding 维度；
- `matchedSpeaker`：单段模式的匹配人名或 null；
- `segments`：多人模式的起止时间、聚类编号、匹配人名；
- `similarity`：Sherpa 原生 manager 未暴露分数时返回 null；
- `elapsedMs`：总耗时和阶段耗时；
- `error`：模型、音频、推理或匹配异常。

网页展示每次测试结果并保留最近结果，避免只依赖 logcat 判断 APK 是否成功。

## 风险控制

- 多人模式的未知说话人保留为 `speaker: null`，测试页面显示但不静默丢弃，便于判断是分段失败还是匹配阈值失败。
- 模型只加载一次，声纹任务串行执行；测试结束释放临时音频和 stream，异常通过 JSON 返回，不让 HTTP 工作线程崩溃。
- 现有 ASR HTTP 接口和原生页面行为保持不变。

## 原生 APK 页面接入 Sherpa 测试 UI（2026-09-11）

独立 ASR 测试 APK 的原生 `MainActivity` 原来只提供普通 ASR、录音、音频选择、播放和 HTTPS 服务控制；同一 APK 的 `AsrWebPage` 已经提供 Sherpa 声纹测试网页。为方便直接在手机 APK 页面上完成测试，将网页中的 Sherpa 测试相关 UI 和操作接入原生页面。

- 原生页面新增 Sherpa 声纹状态和已注册名称展示、注册名称输入框、声纹注册按钮、声纹降噪开关、Sherpa 单段/多段/快速多段按钮、多人模式人数选择和详细结果区域。
- 普通 ASR 文字降噪开关与声纹降噪开关分别保留，注册只使用声纹降噪开关；声纹测试同时将两个开关传入既有 `VoiceprintTestCoordinator.test`。
- 所有操作复用当前已选择或刚录制的 `selectedSamples`，直接调用 APK 内已有协调器，不经过本机 HTTPS 页面，不重复解码音频。
- 原生按钮操作使用现有后台线程；运行期间禁用注册和三种测试按钮，完成后恢复；异常显示在声纹结果区域，注册成功后刷新已注册名称。
- 结果至少显示模式、ASR 文本、匹配名称、`similarityScore`、`threshold`、阶段耗时和各分段的说话人/分数/文字/错误，便于与网页测试结果对照。
- 本次不新增模型、不改变 Sherpa 推理流程、不持久化声纹库、不新增 HTTP 路由；声纹阈值继续使用当前 `SherpaVoiceprintEngine.matchThreshold`。
- 已完成原生页面接入：`UiStatus` 负责可测试的注册/测试结果格式化，`MainActivity` 直接调用现有 coordinator；普通 ASR 的 `asrDenoise` 与声纹测试的 `voiceprintDenoise` 分开传递。
- 注册结果额外记录原生操作总耗时；`VoiceprintUiRequest` 集中归一单段 AUTO、多人数量和两个降噪参数，避免按钮入口之间的参数漂移。
- 已完成 Debug APK 构建、Node 契约测试和 Android JVM 测试，并覆盖安装到 `192.168.1.6:5555` 启动验证；未修改模型资源或 HTTP 网页接口。

## 流式 ASR 扩展

- 独立 APK 增加 Sherpa `OnlineRecognizer`，使用官方小型双语 Zipformer int8 模型，支持中文和英文。
- 浏览器通过 WebSocket `/api/asr/stream` 发送 16 kHz、单声道、16-bit PCM 二进制帧；服务端按帧解码并返回 partial/final 文本 JSON。
- 页面同时提供“流式发送当前 WAV”入口，避免普通 HTTP 页面因浏览器安全上下文限制无法调用麦克风时无法验证流式链路；麦克风入口仍支持 HTTPS/localhost。
- 流式 ASR 与现有离线 SenseVoice、Sherpa 声纹模型独立加载；每个连接使用一个 stream，结束或断开时显式释放 native stream。
- 暂不实现流式声纹；声纹仍在完整语音段或 diarization 分段上执行。

## 原生 ASR 录音输入设备选择（2026-09-19）

独立 ASR 测试 APK 的原生录音页增加输入麦克风选择，解决蓝牙麦克风连接后仍固定使用手机内置 `MIC` 的问题。

- 录音设备来源使用 Android `AudioManager.GET_DEVICES_INPUTS`，仅展示系统当前暴露的输入设备，并保留“系统默认”选项。
- 原生录音使用 `AudioRecord.Builder` 创建实例，并在启动前通过 `setPreferredDevice` 指定用户选择的 `AudioDeviceInfo`；未选择具体设备时继续由系统路由。
- 下拉框显示设备名称和输入类型，支持系统暴露的蓝牙、USB、有线耳机和内置麦克风等输入设备，不对设备类型写死为某一种蓝牙协议。
- 选择结果按 Android 音频设备 ID 保存；设备重新连接后若 ID 仍可用则恢复选择，设备断开或不可用时自动回退到系统默认并在页面状态区提示。
- 设备列表支持手动刷新，并注册 `AudioDeviceCallback` 监听连接/断开；录音期间锁定选择控件，避免录音线程与设备选择同时变化。
- Android 12 及以上声明并按需申请 `BLUETOOTH_CONNECT`，权限被拒绝时仍可使用系统默认、内置或其他已暴露输入设备。
- 本次只改变原生 APK 页面和 `AudioRecorder` 路由；内置 HTTPS 网页的 `getUserMedia` 属于浏览器设备链路，不与原生选择器共享状态。

实现状态：已完成设备选择初版；蓝牙 SCO 录音建链与 8 kHz 兼容修复见 `20260919_ASR蓝牙SCO录音修复.md`。

蓝牙 SCO 修复状态：已完成 `BluetoothScoController`、8 kHz 采集到 16 kHz 重采样、录音状态校验和失败提示；每次蓝牙录音都会清理旧 SCO 状态并重新建链。Debug APK 已覆盖安装到 SM-N9500，设备 ID 922 已现场确认录音有声音。

## 原生 ASR 蓝牙 SCO 无数据修复（2026-09-20）

- 已确认测试 APK 的 SCO 控制器与正式 APK 不一致：测试 APK 等待到 SCO CONNECTED 后没有设置 `AudioManager.isBluetoothScoOn=true`，导致 `AudioRecord` 可能启动但实际没有蓝牙输入数据；失败后 MainActivity 又自动回退到了系统默认内置麦克风。
- 测试 APK 现在保存录音前的 SCO 开关状态，连接成功后同步打开 SCO 开关，并在停止时仅恢复由测试 APK 修改的标志和音频模式。
- SCO 状态接收器将 `ERROR`、`DISCONNECTED` 和超时统一视为失败，避免把未建立的蓝牙链路交给 `AudioRecord`。

## 原生 ASR 内置麦克风无声诊断修复（2026-09-20）

- 针对 SM-N9500 暴露的两个内置输入源，主内置麦克风（设备 ID 10、地址 `bottom`）显示为“内置主麦克风（底部）”，后置输入源（设备 ID 11、地址 `back`）显示为“内置后置麦克风”，并在名称中显示设备 ID，避免现场无法区分多个麦克风。
- 首次运行优先选择主内置麦克风；用户已保存的设备选择继续优先，设备不可用时才回退。
- 原生录音使用 `READ_BLOCKING` 读取，录音结束前读取 `AudioRecord` 实际路由设备，并统计样本数、PCM16 峰值和 RMS。
- 当录音线程正常运行但 PCM 全零时，页面明确提示“没有有效声音”并展示实际路由和音量统计，用于区分路由成功但无输入、路由错误和录音启动失败。

## 2026-08-27 首轮真机验证结论

- 使用 SM-N9500（Android 9，arm64-v8a）和 `zh.wav`、`en.wav`、`zh-en.wav`、`zh-en-mix.wav` 完成四流程对照；注册库固定使用 `zh.wav → ZH`、`en.wav → EN`。
- WeSpeaker 单段四个音频均能完成文字识别和余弦匹配；相同音频相似度约为 1.0，串接音频匹配为 ZH（0.731），混合音频匹配为 EN（0.670）。
- WeSpeaker 多段滑窗 embedding 四个音频均在重复提取阶段触发 `OutOfMemoryError`；不加载 234MB ASR 模型的最小隔离测试仍复现，优先怀疑多次 native embedding 提取的内存增长或 AAR/运行时边界，暂不进入 APK 接入。
- Sherpa 单段四个音频均完成文字识别和 `SpeakerEmbeddingManager` 匹配；Sherpa 多段四个音频均返回分段，串接音频能分出 ZH/EN，混合音频返回重叠的 ZH/EN 段，但文字内容以 EN 为主。
- 本轮只验证算法和模型行为，未改变生产 APK、服务器或网页；临时 instrumentation 测试和设备临时文件已清理。

## Sherpa-only APK 实现验收（2026-08-27）

- 独立 APK 已内置 Sherpa embedding 模型和 pyannote 分割模型，HTTPS 页面提供 `SHERPA_SINGLE`、`SHERPA_MULTI`、`SHERPA_MULTI_FAST`。
- `zh.wav`、`en.wav`、中文后串接英文、中文与英文混合四个 WAV 均完成基础两种流程测试；注册 `ZH/EN` 成功，embedding 维度为 512。
- 单段四个文件均返回文字和匹配名称；多段四个文件均返回成功，串接音频分出 ZH/EN，混合音频保留重叠分段。
- 非法模式和错误音频类型均返回明确 400 JSON；原有 `/api/asr` 和 `/health` 路由保留。

## 流式 ASR 实现验收（2026-08-27）

- APK 内置 `encoder.int8.onnx`、`decoder.int8.onnx`、`joiner.int8.onnx` 和 `tokens.txt`，启动时独立加载 `OnlineRecognizer`。
- `GET /api/asr/stream` 在 WebSocket 握手后接受 masked binary PCM16 帧，逐帧返回 `partial`；收到 `{ "type": "end" }` 后追加尾部静音、flush 并返回 `final`。
- 网页通过 `getUserMedia` 采集麦克风，重采样到 16 kHz 后发送 PCM16；停止按钮发送结束命令并展示最终文本。
- 真机验证：SM-N9500 Android 9 / arm64-v8a 返回 `streamingReady:true`；`zh.wav` 分片收到 29 个 partial/final 帧，WebSocket 握手和 native stream 释放正常；离线 SenseVoice `/api/asr` 返回“开放时间早上9点至下午5点。”。
- 说明：本次确认了流式链路可用；小型双语流式模型对 `zh.wav` 的识别文本为“太放九鼎鼎”，属于模型识别质量表现，不影响链路回包测试。

## HTTPS/WSS 扩展

- 测试 APK 的网页服务默认使用 `SSLServerSocket`，浏览器页面从 HTTPS 同源地址建立 `wss://` 流式连接。
- 证书使用独立测试 TLS 证书，不复用 display APK 的 Android 签名证书；证书 SAN 包含测试真机 IP `192.168.1.6` 和 `localhost`。
- APK 中的私钥仅用于局域网测试，打包后可被提取，不作为生产安全凭据；浏览器首次访问仍需安装/信任该自签名证书。
- 原有明文 HTTP 测试构造和服务类兼容保留，便于 JVM 单元测试及 WAV 流式回归。

## HTTPS 启动时序保护（2026-09-15）

- `MainActivity` 在后台完成模型和 `TlsMaterial` 加载前，禁用 HTTPS 服务按钮；证书加载失败时保持禁用并显示明确原因。
- `MainActivity` 点击启动服务时再次校验证书状态，避免按钮状态刷新与后台加载存在竞态时传入空 TLS 上下文。
- `AsrHttpServer` 默认要求非空 `SSLContext`；TLS 未就绪时返回启动失败，不创建明文 `ServerSocket`，也不把地址报告为 `http://`。
- `allowInsecureHttp=true` 只用于 JVM 单元测试中的本地明文回归，生产 `MainActivity` 固定使用默认的安全行为。
- 已经以明文启动的旧进程不会自动升级；用户需要停止并重新启动服务，重新创建 `SSLServerSocket`。

## HTTPS 启动时序修复验收（2026-09-15）

- 根因确认为服务按钮早于后台 `TlsMaterial` 加载完成被点击，旧实现把空 `SSLContext` 传给 `AsrHttpServer` 后创建了明文 `ServerSocket`。
- 修复后，APK 首次启动时按钮禁用；模型和证书完成加载后才启用。真机加载期间显示“HTTPS 服务未就绪：正在加载模型和证书”，就绪后显示“HTTPS 服务已就绪：可启动服务”。
- 真机 `192.168.1.6:5555` 启动服务后显示 `https://192.168.1.6:18080`；HTTPS `/health` 返回 200，HTTP 明文请求被重置，确认生产 APK 不再静默降级。
- 构建产物继续包含 `assets/tls/android-asr-cert.pem` 和 `assets/tls/android-asr-key.pem`；Android JVM、Node ASR 契约测试和 APK 构建均通过。

## HTTPS/WSS 实现验收（2026-08-27）

- 使用 `res/certs/android-asr-cert.pem` 和 `android-asr-key.pem` 作为测试证书资产；证书 SAN 覆盖 `192.168.1.6`、`localhost`、`127.0.0.1`。
- `TlsMaterial` 将 PEM 证书和 PKCS#8 RSA 私钥加载到内存 KeyStore，`AsrHttpServer` 使用 `SSLServerSocket` 接受 TLS 连接。
- 真机地址为 `https://192.168.1.6:18080/`；`/health` 返回正常，网页中流式 WebSocket 自动切换为 `wss://`，加密 WebSocket partial/final 回包正常。
- 由于证书为测试自签名证书，电脑或手机浏览器首次访问需手动信任/继续访问；APK 内私钥可被提取，仅限本地测试使用。

## 2026-08-29 过滤功能移除

独立测试 APK 不再提供“过滤其他文字”选项和 `zh-en-filter` 参数。普通网页和声纹测试网页继续固定使用 `zh`；直接 HTTP 调用只接受 `auto`、`zh`、`en`，识别结果不再执行 Unicode 脚本过滤。

## 流式 ASR 真机复测（2026-08-27）

- 通过 `wss://192.168.1.6:18080/api/asr/stream`，按 3200 样本分片发送 16 kHz PCM16。
- `zh.wav`：28 个 partial，final 为“太放九鼎鼎”，端到端约 1.26 秒。
- `en.wav`：36 个 partial，final 为“THE DRIVE THEM GOD FOR THE BOY AND PRESENTED HIM THAT FIFTY PIECES OF GOOD”，端到端约 1.65 秒。
- 结论：WSS、分片接收、增量回包和 final flush 正常；当前小型双语 Zipformer 的中文、英文识别准确率需要后续单独优化。

## Sherpa 单段/多段速度复测（2026-08-27）

- 测试设备为 SM-N9500（Android 9，arm64-v8a），CPU 模式为 `BIG`；注册库为 `zh.wav → ZH`、`en.wav → EN`。
- 单段在四个 WAV 上的 APK 内部总耗时分别为：`zh.wav 5745ms`、`en.wav 7290ms`、`zh-en.wav 14335ms`、`zh-en-mix.wav 8097ms`。
- 多段在四个 WAV 上的 APK 内部总耗时分别为：`zh.wav 5553ms`、`en.wav 7050ms`、`zh-en.wav 31683ms`、`zh-en-mix.wav 14249ms`。
- 单语音频被多段流程合并为一个分段，因此与单段耗时接近；中英串接和混合音频产生多个分段，多段流程额外执行 diarization，并按分段重复 embedding 和 ASR，耗时约为单段的 `1.76–2.21` 倍。
- 当前速度瓶颈在多段的 diarization 和分段 ASR；阶段耗时已通过 `diarizationMs`、`embeddingMs`、`asrMs` 返回，后续优化应优先减少分段数量或避免过短分段。

## Sherpa 快速多段人数上限（2026-08-27）

- 在通用 `SHERPA_MULTI` 之外增加 `SHERPA_MULTI_FAST`，人数参数支持 `AUTO` 或实际人数 `1–5`。
- `AUTO` 使用 Sherpa 动态聚类；明确人数时设置 `FastClusteringConfig.numClusters`，适用于已知本段实际说话人数的场景。注册库人数不自动等同于音频中的实际人数。
- 快速模式在 diarization 后按 cluster 选择最长代表片段，每个 cluster 只执行一次 embedding 和匹配；每个输出时间段仍单独执行 ASR，保持文本分段信息。
- 网页默认使用 `AUTO`，人数超过 5 或格式非法由 HTTP 接口返回 400；通用模式继续作为混合、未知人数音频的兼容路径。

## Sherpa 快速多段真机复测（2026-08-27）

- 设备：SM-N9500，Android 9，arm64-v8a；注册 `ZH/EN`，输入 `zh-en.wav`，排除 `zh-en-mix.wav`。
- 通用 `SHERPA_MULTI`：`elapsedMs=35268`，其中 diarization `19226ms`、embedding `5977ms`、ASR `10053ms`，6 个分段。
- 快速 `SHERPA_MULTI_FAST&speakerCount=2`：`elapsedMs=33113`，其中 diarization `19224ms`、embedding `3883ms`、ASR `9998ms`，6 个分段，匹配结果为 ZH/EN 交替。
- 快速模式总耗时约降低 `6.1%`；主要减少 embedding，当前最大瓶颈仍是 diarization 和逐段 ASR。
- `speakerCount=AUTO` 本轮同样为 `33113ms`；人数参数主要影响聚类约束，不能单独消除分割模型推理成本。

## zh-en-mix 混合语音真机复测（2026-08-27）

- `SHERPA_SINGLE` 将整段混合语音作为一个输入，匹配结果为 `EN`，ASR 文本也以英文为主；该模式不区分重叠说话人。
- `SHERPA_MULTI` 检测出两个时间重叠的分段：`EN 1.077–6.376s`、`ZH 1.077–5.009s`；两个分段的 ASR 文本都主要输出英文。
- `SHERPA_MULTI_FAST` 在 `speakerCount=2` 下得到相同的两个重叠分段和匹配名称，耗时 `11920ms`，与普通多段 `11955ms` 基本相同。
- 结论：Sherpa diarization 能给重叠语音打上不同 cluster/声纹标签，但不执行语音源分离；混合波形送入 ASR 后，较强或较清晰的英文会主导识别结果。快速模式在此类仅有两个分段的输入上收益很小。

## 降噪开关设计（2026-08-27）

- 测试网页增加“ASR/声纹降噪”开关，默认关闭；开关对 Sherpa 单段、普通多段、快速多段和声纹注册生效，流式 ASR 不接入。
- 关闭开关时，原始 16 kHz 单声道 Float32 音频同时用于 diarization、embedding 提取、声纹匹配和 ASR。
- 开启开关时，先使用 Sherpa `OfflineSpeechDenoiser` 对完整音频执行一次 GTCRN 降噪，再将降噪音频同时用于 diarization、embedding 提取、声纹匹配和 ASR，避免注册与匹配使用不同的声学域。
- 注册接口和测试接口都通过 `denoise=1` 传递开关状态；注册库只保存在进程内存中，启用降噪后需要使用同样的开关重新注册声纹。
- 结果增加 `denoise` 和 `denoiseMs`，用于确认实际使用的音频链路和降噪耗时；降噪模型加载失败时返回明确错误，不静默回退到原始音频。

## 降噪开关验收（2026-08-27）

- 测试 APK 内置 `gtcrn_simple.onnx`，启动状态显示 Sherpa GTCRN 降噪模型已就绪。
- 真机 SM-N9500 上以 `zh.wav` 验证降噪注册、单段、普通多段和快速多段，四个请求均成功返回 `denoise: true`。
- 降噪注册耗时 `1556ms`；单段测试降噪耗时 `1536ms`、匹配 `ZH`；普通多段 `1542ms`、匹配 `ZH`；快速多段 `1615ms`、匹配 `ZH`。
- 单段、多段和快速多段的 ASR 均实际使用降噪音频；流式 ASR 未增加降噪参数或处理。

## 当前音频播放与中英混合过滤设计（2026-08-28）

- 原生 APK 在选择音频/录音后增加“播放当前音频”入口，使用已解码的 16 kHz 单声道 PCM 播放；切换音频、停止播放和页面销毁时释放 `AudioTrack`。
- 测试网页增加当前音频播放器，选择 WAV 或完成网页录音后更新播放器资源；切换文件时撤销旧的 object URL，避免浏览器资源泄漏。
- 网页增加离线 ASR 语言模式：自动（不限制语言）、中英混合并过滤其他文字、中文、英文。中英混合模式底层仍使用 SenseVoice `auto`，因为模型不接受 `zh,en` 双语言参数。
- `/api/asr` 和 `/api/voiceprint/test` 接收 `language` 查询参数；语言模式只影响 ASR，不影响声纹 embedding、diarization 和匹配。声纹注册不需要语言参数。
- 中英混合过滤在 ASR 返回后执行：保留中文 Han 字符、ASCII 英文字母、数字、空白和常用中英文标点，删除日文假名、韩文等其他脚本。日文 Kanji 与中文 Han 共用字符范围，过滤器不承诺区分两者。
- 流式 ASR 本轮保持当前固定双语 Zipformer 识别路径，不增加后处理过滤，以免 partial 文本和最终文本规则不一致。

## 三个 Sherpa 声纹模型对比测试（2026-09-12）

独立 ASR 测试 APK 仅增加声纹模型对比，不更换或增加任何 ASR、流式 ASR、降噪和分割模型。声纹 embedding 模型提供三个选项：现有 `ERes2Net-base`、`ERes2Net-large` 和 `ERes2NetV2`。

- 原生 APK 页面和内置测试网页均提供同一组三选一模型选项，并显示当前模型名称、embedding 维度、匹配分数和阶段耗时。
- 同一时间只加载一个 embedding 模型；切换模型时释放旧 Sherpa native 引擎并清空进程内已注册声纹，要求切换后重新注册，避免不同模型的 embedding 混用。
- 三个 embedding 文件和现有 Pyannote segmentation 文件随 APK 资源打包；模型选择只影响 `SpeakerEmbeddingExtractor` 及 `OfflineSpeakerDiarization` 的 embedding 文件。
- 网页通过测试 APK 的本地模型选择路由切换模型，选择不持久化；APK 重启后默认使用 `ERes2Net-base`，不新增生产端或控制端远端配置。
- 模型加载失败时保留明确的未就绪状态并禁用注册/测试按钮；切换过程串行执行，不允许与注册、单段或多人测试并发。

实现状态：已完成。三个 ONNX 文件和 Pyannote 文件已纳入 APK 资源复制任务；原生页面与内置网页共用模型 ID，HTTP 状态/切换接口和注册、测试结果均返回当前模型信息。

真机验证（SM-N9500，Android 9/API 28，arm64-v8a）：三个模型均可加载并完成注册、单段声纹匹配和 ASR；切换模型后注册库清空，未发现 OOM、崩溃或 native 模型加载错误。

## 声纹 FP32/INT8 A/B 对比（2026-09-12）

在三个 Sherpa embedding 模型之外增加精度选择，用于在同一 APK、同一设备和同一批语音上比较 FP32 与 INT8，不替换已经验证的 FP32 模型。

- 原生页面和内置网页各增加 FP32/INT8 精度选择，默认 FP32；模型和精度组合共同标识一个运行变体。
- 三个 INT8 文件使用离线静态校准生成，校准输入使用 Sherpa 声纹前端的 80 维 Fbank 特征；ASR、Pyannote、流式 ASR 和 GTCRN 降噪模型不量化。
- 同一时间只加载一个模型变体。切换模型或精度时串行释放旧 native 引擎并清空注册库，避免不同精度的 embedding 混用；每个变体从独立的空注册库开始，阈值初始仍为 Sherpa 默认值 0.5。
- 注册、单段、多段和快速多段结果均返回模型、精度、变体 ID、embedding 维度和耗时，便于 A/B 记录；选择不持久化，重启回到 FP32/base。
- 量化文件必须先通过主机 ONNX Runtime 推理校验，再安装 APK 到 SM-N9500 真机，使用 `妲已妈妈.wav` 注册为 `妲己妈妈`，使用 `你好，小爱.wav`、`你好啊你好啊你好啊.wav` 和 `zh.wav` 做单段测试。
- 量化只作为测试选项；若真机出现加载失败、速度不升反降或匹配分数明显退化，保留 FP32 作为默认，不影响生产声纹链路。

实现状态：已完成。三个 `_int8.onnx` 文件由静态校准脚本生成并随 Debug APK 打包；原生页面和内置网页均可切换六种模型/精度组合。主机校验四段音频的 FP32/INT8 embedding 余弦为 `0.967–0.990`。

真机验证（SM-N9500，Android 9/API 28，arm64-v8a）：三个 INT8 变体均可加载、注册和单段推理，无崩溃、OOM 或 native 加载错误。以 `妲已妈妈.wav` 注册为“妲己妈妈”后，`你好，小爱.wav` 和 `你好啊你好啊你好啊.wav` 在三个 INT8 模型上均匹配成功；`zh.wav` 三个模型均低于默认 `0.5` 阈值，未匹配。对应 FP32/INT8 分数变化小，暂不调整阈值，INT8 仅保留为 A/B 测试选项。

## INT8 分段速度与行为复测（2026-09-12）

使用普通 `SHERPA_MULTI`、`speakerCount=AUTO`、不启用降噪，仍以 `妲已妈妈.wav` 注册“妲己妈妈”，在每个模型/精度组合启动独立 APK 进程后测试三段输入。

- Pyannote 分段耗时主要在 `0.23–0.31s`，INT8 与 FP32 基本相当，因为分段模型没有量化或替换；速度收益主要来自分段后的 embedding 提取。
- 三段测试的平均 `embeddingMs`：base INT8/FP32 为 `563/1299ms`，large 为 `1833/4465ms`，V2 为 `1653/3041ms`。本轮 INT8 分别约减少 `57%`、`59%`、`46%`；总 `elapsedMs` 还受到分段 ASR 波动影响，不能只用总耗时判断量化收益。
- `你好，小爱.wav` 三个模型/精度均得到 1 段并匹配注册人；重复“你好啊”时 base/large 得到 2 段，V2 得到 1 段，属于模型分段行为差异；`zh.wav` 均得到 1 段且未越过 0.5 阈值。
- 连续运行多个大模型后直接切换到 large FP32 曾触发 Android `lmkd` 的 `signal 9` 回收 APK 进程；单模型/精度独立重启后均可完成测试。因此性能结论采用独立进程数据，长时间连续切换仍需避免或继续做 native 内存释放优化。

## 测试 APK 临时精简声纹模型包（2026-09-20）

为优先验证录音链路并降低测试 APK 体积，当前测试 APK 暂时只打包 `ERes2Net-base FP32` 声纹 embedding 模型；多人分段依赖的 `pyannote_segmentation_3_0_int8.onnx` 保留。large、V2 及所有 INT8 embedding 文件暂不进入 APK，原生页面、内置网页和 HTTP 状态接口也只暴露 base + FP32，避免用户选择到不存在的资源。

该限制只作用于独立 ASR 测试 APK，不改变正式 APK、服务器模型目录和历史模型对比设计。后续恢复其他模型时，需要同步恢复 Gradle 白名单、VoiceprintModel/VoiceprintPrecision 枚举、页面选项、HTTP 校验和对应回归测试。

验收状态（2026-09-21）：APK 资源清单、构建、Android JVM 单测、Node 契约测试和 SM-N9500 覆盖安装均通过；主内置麦克风 ID 10 及蓝牙设备 ID 922 均已完成现场录音验证。

## 测试 APK 体积诊断（2026-09-21）

当前 Debug APK 约 `503,520,540 bytes`。模型和原生库是主要体积来源：SenseVoice ASR `model.int8.onnx` 约 239 MB，流式 ASR 模型约 51 MB，base FP32 声纹模型约 40 MB，ONNX/Sherpa 原生库约 32 MB，Pyannote 和降噪模型约 2 MB。

此前旧构建产物在资源表前存在约 223 MB 的全零填充区；重新执行完整 APK 构建后已消失。当前 APK 有效压缩内容和文件大小均约 280 MB，主要体积仍来自 ASR、流式 ASR、base FP32 声纹模型和原生库。

体积诊断验收（2026-09-21）：重新构建后的 APK 大小为 `280,663,752 bytes`，ZIP 完整性通过，已安装并上传到 LAN/WAN。

## 原生录音悬浮控制与音量折线图（2026-09-21）

原生录音页的录音切换按钮从滚动内容中移到根布局的底部悬浮层，始终显示在屏幕底部中央，并通过底部内边距避免遮挡滚动内容。录音线程复用每次约 100 ms 的 PCM 读取块，计算每块归一化峰值作为音量包络；录音结束后由原生自定义视图绘制完整时间轴折线，不新增录音通道、不影响蓝牙 SCO 路由和既有峰值/RMS 统计。

实现状态（2026-09-21）：已完成底部悬浮按钮、开始/结束文案切换、音量折线图、单元测试、APK 构建、SM-N9500 真机验证和 LAN/WAN 上传。


## 2026-12-03 正式GPU集成共享内核

GLES ASR/声纹内核被主工程正式GPU入口按白名单复用。各运行时只释放自己的纹理、程序、上下文和surface，不终止与WebView/其他引擎共享的EGLDisplay；ASR补齐调用前后EGL上下文恢复。声纹GLES支持防卡顿的小批次提交/低优请求，着色器提取至vp_gles_shaders.h供正式Vulkan graphics MRT4生成器复用。独立APK既有CPU对照功能保持；正式端行为见主工程GPU设计。
