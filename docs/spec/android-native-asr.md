# Android 原生语音识别（sherpa-onnx AAR）实现文档（伪代码）

## 当前GPU执行入口（2026-12-03）

```text
AsrModelManager验证已有SenseVoice模型 → AsrEngine.load → GpuAudioNative.createAsr
本地缺配置 → OpenGL MRT4-FP16、smooth=false
权威gpuInferenceConfig → 异步桥串行configureGpu → 锁内建立替代引擎 → 交换句柄 → 释放旧资源
AsrPcm解码与既有降噪 → AsrEngine锁内recognize → GPU特征/模型/CTC → 既有异步结果桥
推理与配置互斥；失败保存实际错误，不创建CPU ASR工作槽
旧CPU policy协议 → 仅保留读取兼容；ASR实际workers为空，以gpuInferenceStatus报告实际GPU
```

当前集成详见[正式GPU伪代码](desktop-gpu-inference.md)。本文下方CPU线程池、共享权重及AAR识别器段落是已替代的历史实现，保留供独立测试与旧版本回溯，不作为正式ASR执行路径。

## 桥接口（window.NativeDisplay）

APK 通过 `addJavascriptInterface` 注入，display.html 探测到 `window.NativeDisplay` 后新增 ASR 能力（与 compute 桥共用同一对象）。

```
asrStatus() -> String JSON            # {"state":"ready|downloading|not_ready|error","progress":0-100,"error":"..."}
asrEnsureModel() -> String            # "ready" | "downloading" | {"error":"..."}；异步下载经 onNativeAsrModel 回调
asrRecognizeAsync(requestId, pcmBase64, useVoiceprint, multiSpeaker) -> String JSON # 立即返回 accepted；结果经 onNativeAsrResult 回调
asrRecognize(pcmBase64) -> String JSON # 旧 APK 兼容入口；同步阻塞≤60s
window.onNativeAsrModel({state,progress,error})  # 原生→JS：downloading(进度)/ready/error
window.onNativeAsrResult({requestId,text,error,speaker,segments}) # 原生→JS：异步识别结果
```

## AsrPcm（纯逻辑，JVM 单测）

```
decodeS16(bytes: ByteArray) -> FloatArray   # s16le → [-1,1] Float32；奇数长度忽略末字节；空输入→空数组
encodeS16(samples: FloatArray) -> ByteArray # Float32 → s16le；越界 clamp[-1,1]
```

## AsrModelFiles（纯逻辑，JVM 单测）

```
MIN_MODEL_SIZE_BYTES = 50MB
needsDownload(model, tokens) -> Boolean  # 缺文件或模型 <50MB（视为损坏）→ true
purge(model, tokens)                     # 删除模型/tokens/.tmp
```

## AsrModelManager（Kotlin 单例）

```
状态机: not_ready → downloading → ready | error
ensureModel(baseUrl, onModelEvent):
  已 ready → return "ready"；已 downloading → return "downloading"
  置 downloading → 立即在主线程回调 onModelEvent({state:"downloading",progress:0}) → 后台线程:
    serverHashes = 读取 model.int8.onnx.sha256 和 tokens.txt.sha256；读取失败返回 null
    localVerified = 模型、tokens、本地两个 .sha256 都存在 且 (serverHashes=null 或本地 hash 等于 serverHashes)
    localVerified → 跳过模型 hash 计算和模型下载，直接加载
    非 localVerified 且 serverHashes=null → 返回“无法获取模型校验 hash”，不下载无校验模型
    非 localVerified 且 serverHashes存在:
      okTokens = 下载 tokens.txt 到 .tmp，完成后计算 hash 并与 serverHashes.tokens 比较，成功才改名
      okModel  = okTokens && 下载 model.int8.onnx 到 .tmp，完成后计算 hash 并与 serverHashes.model 比较，成功才改名
      okModel → 保存两个本地 .sha256；任一步 hash 不匹配则删除临时/模型/hash 文件
    loadOk = okModel && hasEnoughMemory(availMem>400MB) && AsrEngine.load(context, model, tokens)
    成功 → ready
    失败 → error；三分支：
      下载失败      → AsrModelFiles.purge（模型/tokens/.tmp 全清）
      内存不足      → 保留已下载文件（内存释放后可重试加载），仅清 .tmp
      加载自检失败  → AsrModelFiles.purge（清损坏文件）
statusJson(): {"state","progress","error"}
```

## AsrEngine（Kotlin 单例，sherpa-onnx OfflineRecognizer）

```
load(context, model, tokens) -> Boolean
  当前 ASR CpuPolicy = 已配置 policy 或 CpuCluster.detect().policy(1, 1)
  newPool = AsrEnginePool.configure(policy, model, tokens, sherpaFactory)
  newPool 构造成功 -> 原子替换 currentPool；旧池 retireAfterUse
  newPool 构造失败 -> 保留旧池；返回 false
configurePolicy(policy):
  保存最新 ASR policy
  currentPool 不存在 -> 仅保存 policy，等待模型加载时生效
  currentPool 存在 -> 使用当前 model/tokens 构造 newPool；成功后替换并 retire 旧池；失败则保留旧池
recognize(samples):
  空输入 -> 抛 IllegalArgumentException
  currentPool 不存在 -> 抛 IllegalStateException
  retain currentPool -> currentPool.recognize(samples) -> release retain
```

## NativeBridge（异步识别桥）

```
asrStatus()             → asrModelManager.statusJson()
asrEnsureModel()        → serverBaseUrl=主线程缓存的 origin；asrModelManager.ensureModel{ 事件→主线程 evaluateJavascript onNativeAsrModel }
cpuConfigure(configJson):
  cfg = JSON.parse(configJson)
  topology = CpuCluster.detect()
  asrPolicy = topology.policy(cfg.asr.bigCoreCount, cfg.asr.littleCoreCount)
  AsrEngine.configurePolicy(asrPolicy)
  返回 {ok:true, asr:{bigCpus,littleCpus,cpuMask,totalCoreCount,fallback}, topology:{...}}
  # Task 3 只应用 ASR policy，不创建 TTS pool；TTS 字段保留到后续 Task 4/5
asrRecognizeAsync(requestId, pcmBase64, useVoiceprint, multiSpeaker):
  未 ready → 立即返回 error
  accepted → asrExecutor 并发提交 Base64.decode→AsrPcm.decodeS16→纯 ASR 或声纹流程
  完成/异常/超过 60s → mainHandler.evaluateJavascript(onNativeAsrResult)
旧 APK 没有 asrRecognizeAsync → display.html 使用同步 asrRecognize 兼容回退
updateServerOrigin(url) → ServerOrigin.fromUrl(url) 写入 @Volatile serverOrigin
serverBaseUrl()         → 只读 serverOrigin，不访问 WebView
```

## AsrEnginePool（Task 3 ASR 并发池）

### 2026-12-02 原生权重共享与核组调度（源码已完成，APK待更新）

```text
已有声明 := CPU policy、当前池、每请求stream、retain/retire、语言配置、60秒桥超时
固定依赖 := Sherpa 1.12.35 / revision 21473b6bd2f3ed317426b05f27bab09fd160d0a0；ORT 1.23.2
新增 SharedWeights := 只读文件映射 + 原始initializer视图 + 预打包缓存 + session初始化锁
新增 WorkerPlan := {group, cpuMask, numThreads}
规划核组:
  每选中大核 -> 一个单核mask、numThreads=1的槽
  非空选中小核集合 -> 一个集合mask、numThreads=小核数的槽
  无可用核心 -> 一个mask=0、numThreads=1自动调度槽
  请求实例数 := 核组数；2大核+4小核 -> 3槽，线程数1/1/4
内存准入:
  预算 := 一份共享基础400MiB + 每额外工作组192MiB + 每个组内额外推理线程16MiB
  基础预算只计一次；2大核+4小核对应3组/3个组内额外线程，总预算832MiB
  不能承载全部实例 -> 一个槽；单槽预算不足 -> 加载失败
  构造OOM -> 先释放已创建槽，再按现有路径尝试单实例
  单小核组不降为单线程；连该组内部线程预算也不足时报告内存不足
槽初始化:
  创建专属单线程executor -> 在线程内应用组mask -> 创建该组线程数的recognizer
  ORT内部worker继承创建线程的CPU范围；实测检查/proc/self/task允许CPU集合
  初始化Future异常保留原始Error/Exception；失败关闭executor；中断等待不提前泄漏模型
共享加载:
  open普通模型文件，拒绝符号链接 -> fstat身份 -> 只读mmap
  全局weak缓存按设备号/inode/大小/纳秒mtime归并；清除过期索引
  有界读取Model.graph.initializer；验证varint、wire、维度乘积、raw_data大小、重复名称
  支持的raw_data -> OrtValue直接引用只读映射；生成仅供session加载的轻量元数据
  轻量元数据将这些initializer改为合法external_data，location指向原文件、offset/length指向真实原始权重
  原文件不改写，不新增权重副本；不支持的initializer及全部图节点/模型metadata保留原样
  session加载设置原模型目录作为external initializer目录；真实文件和偏移合法，不伪造文件
  同一资源的session初始化串行 -> Clone options -> interOp=1/图顺序执行
  AddInitializer注入共同OrtValue -> 用轻量元数据和共同PrepackedWeightsContainer创建session
  session初始化结束 -> 对只读文件映射MADV_DONTNEED，回收仅用于模型解析/预打包的驻留页
  保留映射地址及文件身份；真正需要原始权重的读取仍可按需缺页，不munmap、不改权重内容
每次识别:
  AsrEngine锁内选当前池并retain -> idleQueue.take一个空闲槽
  该槽worker应用mask -> createStream -> 接收本条音频 -> decode -> 返回本请求结果 -> finally释放stream
  小核槽内部多线程协作同条音频；其他小核请求等待，不复制为多条任务
  native执行未真正结束时，不因外层中断提前归还槽
预热:
  AsrEngine锁内retain当前池 -> 每槽静音decode -> finally releaseRetain
配置换代/退休:
  load/configurePolicy/configureLanguage互斥创建和发布新池，避免CPU与语言并发覆盖彼此
  构造新池成功后替换；旧池不接纳新请求，继续服务已retain请求和队列
  最后一个旧请求结束 -> 释放槽session/executor -> 最后一个模型引用释放initializer与预打包缓存 -> munmap
  JNI构造的std::bad_alloc -> Java OutOfMemoryError；其他native异常 -> Java RuntimeException
状态:
  保留原cpuPolicy字段
  runtime := {slotCount, threadCount, workers:[{group,cpuMask字符串,numThreads}], sharedWeights}
  sharedWeights := 原生实际读取的available/modelCount/initializerBytes/initializerCount
  服务端校验核组、mask字符串与有界整数；不相信客户端自报的总数，按workers重新计算
构建:
  校验固定源码归档/原AAR/ORT头文件归档SHA -> 固定NDK编译补丁JNI -> 去除调试信息 -> 生成AAR与摘要清单
  输入指纹绑定准备脚本、原生header/JNI、NDK；复用固定工作目录进行增量编译
  build-apk先运行prepare:android-asr-shared；Gradle拒绝旧指纹或损坏AAR；生成文件只在build/android-asr-shared
发布:
  原生改动标记minApk=true；服务端状态协议改动标记servicePackage=true
  当前不构建或发布APK，不把生成依赖AAR视为min APK已出包
```

### 验证与历史时延口径

```text
native解析测试 -> 截断/溢出/重复initializer/字节不匹配/文件原子替换/符号链接/并发复用/引用归零释放
真实模型 -> 单线程与四线程共享session对独立加载完整logits逐元素对照，已通过maxAbsDiff=0
内存基准 -> 独立组加载完成立即解除临时源映射，不保留额外源模型抬高PSS；共享组保留实际需要的权重映射
手机测试 -> app_process隔离进程，真实AAR+WAV，逐线程mask、输出、耗时、PSS和关闭后共享资源状态
无效样本 -> 早期独立进程缺少 libc++_shared.so，加载失败，不计入有效性能结果
历史基线 -> 2026-10-12 SM-N9500/Android9，独立测试APK，SenseVoice INT8热态numThreads=1
你好小爱 -> BIG平均1409ms；LITTLE平均2970ms
妲已妈妈 -> BIG平均1266ms；LITTLE平均2669.7ms
边界 -> 历史单线程结果不推算四小核协作成绩；桌面PSS不替代手机长音频压测
```

## CpuCluster / CpuAffinity（Task 2 共享原语）

```
CpuCluster.detect(reader):
  possibleText = reader("/sys/devices/system/cpu/possible")
  onlineText = reader("/sys/devices/system/cpu/online")
  possibleIds = parseCpuRangeList(possibleText)
  onlineIds = parseCpuRangeList(onlineText)
  candidateIds = onlineIds 非空 ? onlineIds : possibleIds
  对 candidateIds 按 cpuId 升序读取 cpu/cpuId/cpufreq/cpuinfo_max_freq
  频率可读且 >0 -> 记录 CpuInfo(id, maxFreq)
  没有可用频率但有 candidateIds -> 返回 CpuTopology(candidateIds freq=0, fallback=true, reason="no_freq")
  没有 candidateIds -> 返回 CpuTopology(empty, fallback=true, reason="no_cpu")
  否则返回 CpuTopology(cpuInfos, fallback=false)

CpuTopology(cpuInfos):
  cpus = 按 cpuId 升序去重后的 CpuInfo
  frequencyGroups = 按 maxFreq 升序分组
  bigCpus = 存在多个频率层级 ? 最高频组 cpuId 升序 : empty
  littleCpus = 存在多个频率层级 ? 非最高频组 cpuId 升序 : 全部 cpuId 升序
  fallback = cpuInfos 为空 或 只有一个频率层级

CpuTopology.policy(bigCoreCount, littleCoreCount):
  requestedBig = max(0, bigCoreCount)
  requestedLittle = max(0, littleCoreCount)
  supportedCpuIds = 0..62
  # Long 是有符号类型，bit63 会变成负数；Kotlin/JNI 统一不生成 CPU 63 或更高 ID 的 mask
  supportedBig = bigCpus.filter(id in supportedCpuIds)
  supportedLittle = littleCpus.filter(id in supportedCpuIds)
  selectedBig = supportedBig.take(requestedBig)
  selectedLittle = supportedLittle.take(requestedLittle)
  如果 selectedBig+selectedLittle 为空 且 requestedBig+requestedLittle > 0:
    fallbackPool = cpus.filter(id in supportedCpuIds) 按 maxFreq 降序、cpuId 升序
    selectedLittle = fallbackPool.take(1).cpuId
  selected 仍为空 -> 返回空 CpuPolicy(cpuMask=0, fallback=true, reason="clamped")
  mask = selectedBig + selectedLittle 按 cpuId 升序转换为正 Long bit mask
  fallback = topology.fallback 或 selected 数量小于 requested 数量 或请求包含不支持的 CPU 63+
  返回 CpuPolicy(bigCpus, littleCpus, cpuMask, effectiveBigCount, effectiveLittleCount, fallback, reason)

CpuAffinity.applyCurrentThread(cpuMask):
  cpuMask <= 0 -> 记录日志并返回 false
  调 nativeApplyCurrentThread(cpuMask)
  JNI 使用同一 supportedCpuIds=0..62 解析 mask，并对当前 native 线程调用 sched_setaffinity
  sched_setaffinity 成功 -> true
  syscall 不可用、权限拒绝、mask 非法或 native library 加载失败 -> 记录日志并返回 false
  不向 ASR 请求路径抛出异常
```

## AsrEngine（外部模型加载）

```
load(context, modelFile, tokensFile):
  组装 SenseVoice OfflineRecognizerConfig
  modelFile 和 tokensFile 使用 APK 私有目录的绝对路径
  recognizer = OfflineRecognizer(assetManager=null, config)
  # 绝对路径模型不是 APK assets；传入非空 AssetManager 会导致 AAR 错误读取 tokens
  成功返回 true；构造异常返回 false
```

## display.html（接入点）

```
全局: nativeAsrAvailable = !!(window.NativeDisplay?.asrStatus)；nativeAsrReady = false
onNativeAsrModel(payload):
  downloading → updateVoiceTextDisplay("语音模型下载中 N%")；N 缺省按 0 处理
  ready       → nativeAsrReady=true；updateVoiceTextDisplay("语音识别已就绪")；重新上报 capabilities.voiceRecognition=true
  error       → nativeAsrReady=false；提示失败
detectCapabilities.voiceRecognition:
  nativeAsrAvailable → JSON.parse(nativeBridge.asrStatus())；ready→true；downloading→立即显示当前进度并保持 false；not_ready/error→触发 asrEnsureModel() 报 false
  非 APK → false（录音端仍通过 /api/asr/status 判断公共 ASR 可用性）
detectCapabilities.webgpu:
  先以独立变量 webgpuDiag 保存异步探测诊断信息；完成 capabilities 对象初始化后再写入 capabilities._webgpuDiag
  # WebGPU 探测不得在对象字面量的 await 表达式中直接访问 capabilities，避免触发 JavaScript 暂时性死区异常
checkAsrStatus:
  所有显示端 → GET /api/asr/status；ready → voiceSupported=true
startVoiceRecording: getUserMedia → PcmAudioCapture → POST /api/asr/recognize
handleAsrAudio（仅服务器选择的 APK 提供端）:
  WAV/PCM → NativeDisplay.asrRecognizeAsync/asrRecognize
  结果 → asrResult 回服务器
录音显示端:
  不调用 NativeDisplay.asrRecognize/asrRecognizeAsync
  不调用 SherpaASR.recognizeBuffer/startStreaming
asrConfig:
  录音显示端 → GET /api/asr/status 判断 voiceSupported
  APK 提供端 → 原生模型 ready/error 更新 voiceRecognition
```

## 服务器（server-app.js）

```
GET /api/asr/model/:filename
  filename ∈ 白名单 {model.int8.onnx, model.int8.onnx.sha256, tokens.txt, tokens.txt.sha256}，否则 400
  ASR_MODEL_DIR = res/models/sensevoice；文件不存在 404
  .txt/.sha256 返回 text/plain，其余模型文件返回 application/octet-stream
  流式返回 + Content-Length（fs.createReadStream）
  stream.on('error') → 未发头 500 / 已发头 res.end()；res.on('close') → stream.destroy()（客户端断开清理）

## 真机测试记录（2026-08-19）

使用 SenseVoice 测试 WAV 通过 `/api/asr/recognize` 调用 APK；服务器 hash 接口可用，修复 origin 后模型已完成下载和本地 hash 保存，修复 AssetManager 参数后 APK 可进入 `ready`。

诊断结果：连续请求反复触发 `asrEnsureModel()`，模型目录未创建且没有 `ModelDownloader` 日志；`serverBaseUrl()` 在 JavaBridge 线程读取 `webView.url` 时持续产生线程告警。

修复设计：`MainActivity.onPageStarted/onPageFinished` 在主线程调用 `updateServerOrigin(pageUrl)`；JavaScript bridge 线程只读取缓存 origin，避免跨线程读取 WebView URL。下载和缓存复用实测已通过；`AsrEngine` 加载外部文件时传入空 AssetManager，避免 sherpa-onnx 将绝对路径文件按 Asset 读取。最终真机验证：`zh.wav` 返回“开饭时间早上9点至下午5点。”；串接 `zh.wav + en.wav` 返回一段完整 zh 文本“开放时间早上9点至下午5点。”，en 片段被声纹门控过滤。

本轮压测补充（2026-08-25）：模型自动下载、hash 校验、加载和 `asrStatus().state=ready` 均通过；服务器路由的 5 次串行 `zh.wav` 请求均到达 APK，但 `NativeDisplay.asrRecognize()` 返回 `{}`，服务器统一报告“显示端 ASR 识别失败”。调试声纹匹配路径另出现 `VoiceprintEngine.match` native 崩溃并导致 APK 进程退出。速度、P95 和长稳内存结论待原生识别结果链路修复后补测。
```

## Task 6 集成验证（伪代码）

```
runNodeIntegrationTests():
  执行 CPU 配置、display 消费、TTS 路由、重连、异步桥和 ASR native load focused tests
  断言 22 项全部通过

runAndroidBuild():
  执行 Android JVM tests + assembleDebug
  断言 BUILD SUCCESSFUL

deployDisplay2():
  npm run upload:apk
  npm run start:apk:display -- 2
  断言 APK 进程存活
  断言 WindowManager 存在 displayId=2 的 MainActivity

verifyAsrRuntime():
  读取服务器 cpuAffinity.asr
  默认值为 1 big + 1 little
  记录设备 CPU 拓扑与进程允许 CPU
  未观测到 affinity syscall 日志 -> 不宣称 syscall 已成功
  affinity 失败 -> 保持系统默认调度 fallback
```

## 录音权限与启动时序

```text
APK Manifest:
  声明 RECORD_AUDIO（运行时权限）
  声明 MODIFY_AUDIO_SETTINGS（普通安装权限，供 WebView 音频采集创建录音设备）

MainActivity 启动:
  先完成共享存储授权流程
  启动本地 display 页面
  请求 RECORD_AUDIO 运行时权限
  RECORD_AUDIO 授权完成 -> reload display WebView，重新执行 getUserMedia 能力探测

DisplayWebView.onPermissionRequest(request):
  允许 RESOURCE_AUDIO_CAPTURE 和 RESOURCE_VIDEO_CAPTURE
  其他资源拒绝

display.html:
  detectCapabilities 使用 getUserMedia 探测 voiceRecording
  checkAsrStatus 使用 /api/asr/status 探测公共 ASR
  两项均满足且服务端下发 voiceRecording=true -> 自动启动默认 ASR 监听
```

`MODIFY_AUDIO_SETTINGS` 不是用户可见的运行时授权项，但 Android WebView 的录音设备创建依赖它；缺少该权限时即使 `RECORD_AUDIO` 已授权，Chromium 仍会返回“无可用录音设备”，页面必须显示为未就绪。

## 2026-09-14 offline APK 录音未就绪修复验证

```text
offline APK 构建与安装:
  构建产物 = src/apps/android-display/app/build/outputs/apk/offline/aasc-display-offline.apk
  APK Manifest 包含 RECORD_AUDIO 和 MODIFY_AUDIO_SETTINGS
  安装到 SM-N9500（Android 9/API 28）并使用 am start --display 2 启动

验证本地服务:
  GET https://127.0.0.1:8081/api/asr/status
  断言 status=success
  断言 ready=true
  断言 device=display
  断言 serverEnabled=false
  断言 mode=embedded

验证显示端录音:
  读取 Display 2 的 voiceStatus
  断言 voiceStatus = "监听中 · 等待唤醒"
  观察 offline 进程日志
  断言不存在 "No audio device will be available for recording"
  断言不存在 "Unable to select audio device"
  断言底噪检测完成且 VAD 配置成功下发
```

实现回归：`node --test tests/android-offline-apk.test.js` 为 12/12；Android `:app:testDebugUnitTest` 为 `BUILD SUCCESSFUL`。

## 2026-08-28 正式 APK ASR 增强接入伪代码

```text
配置页：
  GET/POST /api/config/asr 读取或保存 languageMode、denoise
  GET/POST /api/voiceprint/config 读取或保存 multiMode、speakerCount
  服务端保存配置后向 display 广播 asrConfig/voiceprintConfig

display.html：
  收到 asrConfig -> 缓存 languageMode、denoise
  收到 voiceprintConfig -> 缓存 multiMode、speakerCount，并调用 voiceprintConfigure
  收到 asrAudio：
    webm/wav -> 16kHz mono PCM
    调 NativeBridge.asrRecognizeAsync(requestId, pcm, useVoiceprint,
      multiSpeaker, denoise, languageMode, multiMode, speakerCount)
  旧 APK 缺少扩展参数时使用旧四参数入口

NativeBridge：
  denoise=true 且降噪引擎已加载 -> DenoiseAudioPolicy.prepare(rawSamples)
  否则直接使用 rawSamples
  languageMode.parse；非法值回退 AUTO
  不使用声纹 -> AsrEngine.recognize(preparedSamples, languageMode)
  普通单段声纹 -> 对 preparedSamples 提取 embedding、匹配，再对同一音频 ASR
  快速多段声纹 ->
    VoiceprintEngine.diarize(preparedSamples, speakerCount)
    按 speakerIndex 合并相邻区间
    每个 cluster 选择最长片段提取一次 embedding
    匹配声纹后按相邻人名合并时间区间
    对每个合并区间执行 ASR，并只清理首尾空白
  返回 text 或 segments，并携带 denoise/languageMode/multiMode 元数据

AsrEnginePool：
  recognizerFactory.create(modelFile, tokensFile, language, workerPlan.numThreads)
  language 变化时串行构造新 pool，成功后替换旧 pool并延迟释放
  同一时刻只发布一个当前语言 pool；旧请求持有旧 pool直到结束，同一文件身份共享权重

SherpaDenoiseEngine：
  从 APK assets/speech-enhancement/gtcrn_simple.onnx 安装到 filesDir 临时目录
  OfflineSpeechDenoiser.run(samples, 16000) -> DenoisedAudio
  每次请求最多运行一次；引擎按 APK 生命周期复用

VoiceprintEngine：
  load(..., multiMode, speakerCount)
  FastClusteringConfig.numClusters = AUTO 或 1..5
  普通多段兼容入口仍可读取旧配置，但正式 UI 只暴露快速多段

  服务端结果边界：
  收到 display asrResult 后，对 text 和每个 segment.text 执行中英过滤
  过滤后为空的 segment 丢弃；保持原有 speaker 门控和错误语义
```

## 2026-08-28 内存不足重连与正式 APK 准确度修复伪代码

```text
plans = AsrWorkerPlanner.plan(currentCpuPolicy)
requestedSlots = plans.size
effectiveSlots = AsrMemoryPolicy.chooseSlots(
  availableBytes = ActivityManager.MemoryInfo.availMem,
  requestedSlots = requestedSlots,
  sharedModelBudgetBytes = 400MiB,
  additionalInferenceThreads = sum(plans.numThreads) - plans.size
)
# 每额外组192MiB，每组内额外线程16MiB；2大核+4小核预算832MiB

if effectiveSlots == 0:
  state = error("设备内存不足，无法加载语音模型")
else:
  AsrEnginePool.configure(slotCount = effectiveSlots)
  # 内存充足时保留全部核组；不足则保留首组，只有小核组时保留其全部线程

AsrEnginePool.configure:
  for index in 0 until slotCount:
    try create recognizer
    catch OutOfMemoryError:
      release all already-created slots
      rethrow memory error

display.html APK 录音:
  getUserMedia(audio: { echoCancellation:false, noiseSuppression:false })
  native APK -> AudioContext ScriptProcessor 采集原始 Float32
  按实际采样率重采样为 16kHz mono，封装 WAV
  非 APK -> 同样使用 PCM/WAV，不创建 MediaRecorder/WebM 录音上传路径

全端录音统一:
  控制端 chat.js -> PcmAudioCapture.start(stream) -> stopWav() -> /api/asr/recognize
  控制端 voiceprint-panel.js -> PcmAudioCapture.start(stream) -> stopWav() -> /api/voiceprint/register
  display.html -> PcmAudioCapture.start(stream) -> takeWav() -> /api/asr/recognize
  Node 子显示端 -> 现有 AudioRecorder/PvRecorder 的 16kHz PCM -> encodeWAV
  Go/C# 子显示端 -> 仅上传 WAV 文件名和 audio/wav Content-Type
  3rd/ttslive -> WebAudio 原始 Float32 -> 16kHz mono WAV -> /audio
  禁止新的 MediaRecorder/WebM 录音上传路径

内存错误:
  display.html 停止录音并上报 voiceRecognition=false
  后续普通 asrAudio 只返回错误，不再次调用 asrEnsureModel
```

## 2026-08-29 移除其他文字过滤伪代码

```text
asrOptions:
  兼容读取/保存 denoise
  languageMode 固定为 zh
  不读取、不保存、不广播 filterOtherText

display.html:
  收到 asrConfig -> 固定 languageMode='zh'，缓存 denoise
  调 NativeBridge.asrConfigure('zh', denoise)

NativeBridge:
  asrConfigure('zh', denoise) -> 保存固定中文和降噪配置
  普通 ASR、单段声纹、多段声纹 -> AsrEngine.recognize(准备后的音频, languageMode)
  结果只执行首尾空白清理，不执行 Unicode 脚本过滤

测试 APK HTTP:
  /api/asr 和 /api/voiceprint/test 的 language 只接受 auto、zh、en
  普通网页和声纹测试网页继续固定发送 language=zh
```

## 2026-09-14 offline 原生 ASR/TTS 模型复用伪代码

```text
NativeBridge(offlineMode):
  bundledRoot = filesDir/aasc-server/res/models
  asrDirectory = offlineMode ? bundledRoot/sensevoice : null
  ttsDirectory = offlineMode ? bundledRoot/tts : null
  AsrModelManager(context, asrDirectory)
  TtsModelManager(context, ttsDirectory)

AsrModelManager.ensureModel(offlineDirectory):
  if offlineDirectory is provided:
    require model.int8.onnx, tokens.txt, two sha256 files are present
    load directly from offlineDirectory
    on validation/load failure: state=error, preserve bundled files
  else:
    continue existing server hash/download flow under files/models/sensevoice

TtsModelManager.ensureModel(offlineDirectory):
  if offlineDirectory is provided:
    read offlineDirectory/manifest.json
    require every declared file exists and matches manifest sha256
    load directly from offlineDirectory
    on validation/load failure: state=error, preserve bundled files
  else:
    continue existing server manifest/download flow under files/models/tts
```


## 2026-12-03 整端PSS与CPU配置核查伪代码（修复前快照）

```text
读取当前普通APK内存:
  adb dumpsys meminfo -> 按PSS/SwapPSS读取，不将Heap Alloc当作物理内存
  应用UID = u0_a368
  main5549 = 1199707KiB
  WebView5605 = 258946KiB；AMS owner=u0a368i120 -> 计入
  Node6070/6116 = 111036KiB -> 计入
  登录/浏览器辅助6051/6072 = 60689KiB -> 计入
  WebView5730 owner=u0a345i119 -> 属于其他应用，不计入
  整端PSS = 1630378KiB = 1592.17MiB，约1.55GiB
  整端SwapPSS = 308274KiB = 301.05MiB，单独列出
  main.Graphics = 492936KiB；main.NativeHeap = 431180KiB
  不把整端/NativeHeap全部归因于ASR；不与独立ASR进程355MiB直接比较

读取现有权威CPU接口GET /api/config/cpuAffinity:
  asr = bigCoreCount1 + littleCoreCount1 + preferBigCores true
读取NativeDisplay.cpuStatus:
  实际bigCpus=[4,5]，littleCpus=[]，slotCount2
  sharedWeights.modelCount1，initializerCount917，initializerBytes236688124
解释现有CpuCluster策略:
  preferBigCores true -> 先计算总名额，再优先填大核 -> 1+1请求实际为2大核
  preferBigCores false -> 分别按请求核数取big/little -> 才是实际1大1小
本轮操作 -> 只读配置与内存，不发送配置修改，不改代码
记录限制 -> 当前页面/任务的瞬时PSS；不是ASR独立占用、峰值或长稳均值
```


## 2026-12-03 优先大核含义核查与待修正约束（历史核查，已由下述修复落实）

```text
当前代码核查:
  CpuTopology.policy(preferBigCores=true) -> 合并请求总核数，再优先挑大核
  配置1大1小 -> 实际2大核
  AsrEnginePool.idleSlots -> LinkedBlockingQueue
  归还槽位 -> offer到队尾，不是严格大核优先派单
用户澄清的目标（不得当作当前已实现行为）:
  保留配置选择的大核数和小核数，不因派单偏好替换小核
  开启优先大核:
    有空闲大核槽 -> 原子领取大核槽
    大核无空闲槽但小核组空闲 -> 原子领取小核组
    所有槽都忙 -> 等待可用槽，不忙轮询
  关闭优先大核 -> 不施加额外的大核优先派单规则
  每大核独立音频、小核组协作单条、共享只读权重 -> 保持
  预热每槽一次、旧请求退休排空、请求并发上限 -> 必须保持
  共享CpuTopology对TTS/LLM的影响 -> 实施方案明确后处理
现阶段 -> 只完成语义核查，代码/配置未修改
关闭现有开关 -> 仅临时保留核数量，不能认为已修好任务优先级
```


## 2026-12-03 ASR 选核与优先派单修复伪代码（已实现）

```text
AsrWorkerPlanner.selectCpus(topology, bigCount, littleCount):
  topology.policy(bigCount, littleCount, preferBigCores=false) -> 固定按请求类别选核
NativeBridge.applyCpuConfig:
  asrPolicy = AsrWorkerPlanner.selectCpus(topology, config.asr.big, config.asr.little)
  preferBig = readPreferBigCores(config.asr)，缺失默认false
  AsrEngine.configurePolicy(asrPolicy, preferBig)
  TTS/LLM沿用原拓扑选核路径

AsrSlotScheduler<T>:
  initialSlots + isBig selector + prefer flag -> 空闲ArrayList
  take -> interruptible lock；空队列则condition.await
  flag为true且存在空闲大核 -> 移除第一个空闲大核
  其他情况 -> 移除队首；锁内一次完成选择与移除
  offer -> 锁内追加；signal等待者
  setPreferBigCores -> 锁内更新flag，不改空闲槽内容、不重建资源
  drainTo -> 锁内转移并清空，供退休释放

AsrEngine.configurePolicy(policy, preferBig):
  physical policy相同 -> 更新当前池调度偏好和快照，复用session
  尚未加载 -> 记住policy与prefer，供后续load使用
  physical policy变化 -> 以新prefer创建新池，成功后一起发布、退休旧池
  load/语言切换/OOM回退 -> 都向新池传递当前prefer
AsrEngine.runtimeSnapshot -> policy + workers + 当前prefer的原子快照
NativeBridge.asrCpuStatus.runtime -> 增加preferBigCores
服务端normalizeAsrRuntime -> 仅当原字段是boolean才保留；缺失时不添加

AsrEnginePool.warmupRetained:
  warmupLock串行化同池预热
  leased=[]
  try repeat actualSlotCount:
    slot=scheduler.take；leased追加slot；在本槽真实推理
  finally leased逐一returnOrRelease
  每次预热每槽恰好一次，优先标志不能导致重复只预热大核
  识别、异常、退休、retain排空 -> 保持原契约

验收:
  1大1小+true -> CPU4和CPU0，两个工作组；空闲时连续请求均选大核
  大核被占 -> 第二条立即用小核；都占 -> 第三条等待
  关闭偏好 -> FIFO轮换；原位切换不增加factory创建次数
  只有小核/拓扑fallback -> 仍可派单；预热异常/并发预热/退休 -> 不丢槽、不死锁
  2大4小 -> 仍三个音频槽、1/1/4推理线程；共享权重不变
```


```text
设备集成验收（SM-N9500，普通withserver，2026-12-03）:
  权威配置仍1大1小/true -> 实际CPU4/CPU0，两个槽各1线程，preferBigCores=true
  线程21850/21859 -> 内核Cpus_allowed_list分别4/0
  sharedWeights -> available=true，modelCount=1，initializerCount=917，initializerBytes=236688124
  同时提交3份2.56秒16kHz单声道PCM -> 三份均返回“你好，小爱。”
  回调asrElapsedMs = 1765/3150/3408 -> 并发调用阶段耗时，不据此归属大小核或估计独立时延
  安装包摘要 = 本地产物摘要；数据/服务地址保留；原显示屏2重启并页面就绪
  TTS仍CPU0，LLM仍CPU4/CPU5 -> 现行策略兼容
```
