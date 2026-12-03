# Android 显示端原生声纹识别实现文档（伪代码）

## 当前GPU执行层（2026-12-03）

```text
桌面注册音频 → 公共16k音频层 → 常驻Vulkan Compute进程 → 512维向量 → 原权威库
移动注册/匹配/分段音频 → GpuAudioNative → 默认OpenGL MRT4-FP16或Vulkan graphics MRT4-FP16
双后端、防卡顿 → gpuInference权威配置；默认smooth=false
VoiceprintEngine锁内换代 → 保留SpeakerEmbeddingManager、注册向量与阈值
多人音频 → ORT Pyannote仅分割 → 每段GPU embedding → 余弦聚类 → 原匹配后处理
长embedding音频 → 5秒有界分窗、长度加权聚合；GPU卷积/池化后沿用小型seg1尾部计算
旧SpeakerEmbeddingExtractor和OfflineSpeakerDiarization不再由正式引擎创建
```

旧CPU提取器相关段落为历史记录，当前实现以[正式GPU伪代码](desktop-gpu-inference.md)为准；512维库格式和既有业务接口保持。

## 桥接口（window.NativeDisplay）

```
voiceprintStatus() -> String JSON          # {"ready":bool,"dim":512,"speakers":["妲己"],"threshold":0.3}
voiceprintConfigure(configJson) -> String  # {"enabled":bool,"threshold":0.3,"multiSpeaker":bool}；触发模型下载+引擎加载；异步经 onVoiceprintModel 回调
voiceprintMatch(pcmBase64) -> String JSON  # 单段匹配：{"speaker":人名|null,"similarityScore":数值|null,"threshold":0.3} 或 {"error":""}；同步阻塞≤20s
voiceprintDiarize(pcmBase64) -> String JSON# 多人分割：{"segments":[{start,end,text,speaker,similarityScore,threshold}]} 或 {"error":""}；同步阻塞≤30s
voiceprintExtract(pcmBase64) -> String JSON# 注册中转：{"dim":512,"embedding":[...]} 或 {"error":""}
voiceprintSyncDb(dbJson) -> String         # 接收 display.html 拉取的权威库 JSON，重建本地库；结果经 onVoiceprintDb 回调
window.onVoiceprintModel({state,progress,error,engineReady})  # 模型下载/引擎加载
window.onVoiceprintDb({state:'ready'|'error', speakers, error})  # 声纹库同步结果
```

模型就绪状态分为三层：

```
modelReady   = 内置或下载模型文件校验通过
engineReady  = VoiceprintEngine.load 成功
dbReady      = VoiceprintEngine.setDb 完成
registerReady = engineReady
matchReady    = engineReady 且 dbReady
diarizeReady  = engineReady 且 dbReady 且 AsrEngine.ready
```

## VoiceprintDbCodec（纯逻辑，JVM 单测）

```
speakersFromDb(dbJson) -> Map<String,FloatArray>  # 解析 {version,dim,speakers:{name:[...]}}
toJson(speakers) -> JSONObject                    # 序列化
```

## VoiceprintModelManager（Kotlin）

```
模型: embedding 3dspeaker eres2net(512维, 必下) + segmentation pyannote int8(multiSpeaker 才下)
ensureModel(baseUrl, needSegmentation, onEvent):
  ready/downloading 短路；后台线程 ModelDownloader.download（SSL-trust）→ ready|error
```

## VoiceprintEngine（Kotlin 单例，synchronized）

```
load(context, embeddingModel, segmentationModel?, threshold=0.3, multiSpeaker) -> Boolean
  # embeddingModel/segmentationModel 是 APK 私有目录绝对路径
  # SpeakerEmbeddingExtractor(null, config) + SpeakerEmbeddingManager(dim) + 可选 OfflineSpeakerDiarization(null, config)
  # 外部文件不能传非空 AssetManager，否则 sherpa-onnx 会按 APK assets 读取并加载失败
setDb(speakers: Map<String,FloatArray>)  # 全量重建 manager
extract(samples) -> FloatArray           # createStream → acceptWaveform(16000) → inputFinished → compute → stream.release
match(embedding) -> {speaker, similarityScore, threshold}
  # manager.search(embedding, threshold) 负责命中判定；对注册 embedding 计算最高余弦分数用于诊断
diarize(samples) -> [{start,end,speakerIndex}]  # OfflineSpeakerDiarization.process
```

## VoiceprintSegmentPostProcessor（正式 APK 纯逻辑）

```
resolve(matchedSegments, rematch) -> matchedSegments
  # 输入已按 cluster 合并的原始时间区间及首次声纹匹配结果
  # 当前片段是短未知段且相邻存在已知注册说话人时，生成候选合并区间
  # 候选合并区间重新切片 → extract → match
  # 只有重匹配 speaker 等于目标说话人时才替换原区间
  # 相邻同一注册说话人也按同样规则合并
  # 不同已知说话人之间的短未知段不合并；未知段合并失败则保留未知结果
```

## NativeBridge（6 桥方法）

```
voiceprintStatus()            → VoiceprintEngine.ready/dim/speakers/threshold
voiceprintConfigure(json)     → 校验并保存 enabled/threshold/multiSpeaker → ensureModel → VoiceprintEngine.load
voiceprintMatch(pcm)          → decode→extract→match → {speaker|null,similarityScore,threshold,dim}
voiceprintDiarize(pcm)        → diarize→按 cluster 合并→逐区间 extract/match→VoiceprintSegmentPostProcessor.resolve
                                 → 对最终区间 ASR 一次→{segments:[{start,end,text,speaker,similarityScore,threshold}]}
voiceprintExtract(pcm)        → extract → {dim, embedding:[]}
voiceprintSyncDb(dbJson)      → VoiceprintDbCodec.speakersFromDb→VoiceprintEngine.setDb→onVoiceprintDb
```

## display.html（接入点）

```
全局: nativeVoiceprintAvailable/nativeVoiceprintEnabled/voiceprintEngineReady/voiceprintDbReady/voiceprintReady/nativeVoiceprintMultiSpeaker
onVoiceprintModel:
  downloading → 记录加载状态并提示进度
  ready 且 engineReady=true → voiceprintEngineReady=true，释放等待提取请求
  error 或 ready 且 engineReady=false → voiceprintEngineReady=false，拒绝等待请求
onVoiceprintDb:
  ready → voiceprintDbReady=true；仅当 voiceprintEngineReady 同时为 true 才设置 voiceprintReady=true
  error → voiceprintDbReady=false，voiceprintReady=false
detectCapabilities: voiceprintAvailable = nativeVoiceprintAvailable
WS asrConfig/voiceprintConfig → 在显示页初始化阶段分别触发 ASR 和声纹预热；两个 ready 状态独立上报
WS voiceprintConfig → 存 enabled/multiSpeaker → voiceprintConfigure + fetch('/api/voiceprint/db')→voiceprintSyncDb
WS speakerDbUpdated → fetch db → voiceprintSyncDb（静默）
WS voiceprintExtract:
  nativeVoiceprintAvailable=false → 回 voiceprintExtracted{embedding:[],error:'声纹桥不可用'}
  voiceprintConfig 尚未到达 → 等待配置，最多 60 秒
  voiceprintEngineReady=false → 等待 engineReady，最多 60 秒
  ready → 调用 voiceprintExtract(audioBase64) → 回 voiceprintExtracted{embedding}
  error/超时/断线 → 回 voiceprintExtracted{embedding:[],error}
handleAsrAudio 原生路径:
  voiceprint enabled+ready:
    multiSpeaker → voiceprintDiarize → asrResult{segments}
    单段 → asrRecognize + voiceprintMatch → asrResult{text, speaker, similarityScore, threshold}
  否则 → 纯 asrRecognize → asrResult{text}（speaker 缺省放行）
sendAudioForRecognition:
  data.segments → 逐段发 voiceInput{text, speaker}；分数保留在 ASR 接口响应中供诊断
  data.speaker !== undefined → voiceInput 带 speaker；分数保留在 ASR 接口响应中供诊断
```

## 服务器（server-app.js）

```
GET  /api/voiceprint/model/<file>       # 白名单 {embedding, pyannote int8}；流式 + Content-Length + error/close 清理
GET  /api/voiceprint/config             # {enabled, extraction, threshold=0.3, multiSpeaker}
POST /api/voiceprint/config             # 校验 + 保存 + 广播 voiceprintConfig
GET  /api/voiceprint/db                 # {version, dim, speakers}
POST /api/voiceprint/remove             # 删除某 name 声纹
POST /api/voiceprint/register           # multipart(audio+name)；extraction='server'→voiceprint-service 提取 / 'display'→中转 APK；display 等待声纹引擎最多 60 秒
WS  voiceprintExtract(requestId, audioBase64) → APK 回 voiceprintExtracted{embedding}
WS  speakerDbUpdated                     # 库变更广播
asrResult resolve 升级: {text, speaker?, segments?}
/api/asr/recognize display 分支:
  segments → 过滤 speaker null 段 → 空 ignored / 有则 {status:'success', segments:[{text,speaker,similarityScore,threshold}]}
  speaker 字段存在且 null → ignored('未识别到已注册声纹')；非 null → success{text,speaker,similarityScore,threshold}；缺省 → success{text}
voiceInput: speaker===null → 丢弃（防御性）；否则转发（带 speaker）
```

## VoiceprintSegmentMerger（Android 纯逻辑）

```
merge(classifiedSegments):
  按 diarization 原顺序遍历 {start,end,speakerIndex}
  speakerIndex 相同且相邻 → 合并原始 start/end 区间
  speakerIndex 不同 → 创建新的原始音频区间
voiceprintDiarize:
  diarize → VoiceprintSegmentMerger.merge
  VoiceprintFastPath.representatives → 每个 cluster 的最长区间 extract/match 一次
  VoiceprintSegmentPostProcessor.resolve → 短未知/相邻同名候选合并后重新 extract/match
  只有重匹配仍为目标 speaker 才接受合并；否则保留未知/原始分段
  最终分段 → AsrEngine.recognize 一次
  返回 {start,end,text,speaker,similarityScore,threshold}
```

## 真机验证记录（2026-08-19）

```text
注册：POST /api/voiceprint/register，audio=3rd/ttslive/models/sensevoice/zh.wav，name=测试声纹 → success，dim=512
识别：POST /api/asr/recognize，audio=同一个 zh.wav
结果：success，segments[0].text="开饭时间早上9点至下午5点。"，segments[0].speaker="测试声纹"
混合测试：串接 zh.wav + en.wav → 仅返回一段完整 zh 文本“开放时间早上9点至下午5点。”，en 片段未返回
重叠混音：zh.wav 与 en.wav 同时叠加 → ignored("未识别到已注册声纹")，segments=[]
原始片段合并复测：zh.wav → 单段“开饭时间早上9点至下午5点。”；zh.wav + en.wav → 单段“开放时间早上9点至下午5点。”，speaker 均为“测试声纹”
```

## voiceprint-service（服务器，extraction='server' 注册用）

```
懒加载 SpeakerEmbeddingExtractor(3dspeaker eres2net) → extractEmbedding(audioPath) → Array(512)
```

## 控制端（upload.html + voiceprint-panel.js）

```
输入名字 + getUserMedia 录音(3-10s) → POST /api/voiceprint/register → 列表刷新
当前显示端单次录音结果 -> 控制端保存 WAV Blob -> 在“已收到录音”后输入名字并点击注册
    -> 复用 VoiceprintPanel.submitRegistration(name, Blob) -> POST /api/voiceprint/register -> 列表刷新
    -> 原录音卡片显示成功或错误；重录后只使用最新 Blob，不要求显示端再次录音
GET /api/voiceprint/db → 列表显示 + 删除
GET/POST /api/voiceprint/config → enabled/multiSpeaker/extraction/threshold 切换；threshold 默认 0.3
chat.js: sendAudioForRecognition → data.segments 逐段 / data.speaker 归属
```

## 数据流

```
识别（单段）: 录音→/api/asr/recognize→asrAudio→display.html [asrRecognize+voiceprintMatch]
  → asrResult{text,speaker,similarityScore,threshold}→服务器: speaker null→ignored；非 null→success{text,speaker,similarityScore,threshold}→上传端 voiceInput{text,speaker}→voiceCommand
识别（多人）: asrAudio→voiceprintDiarize→asrResult{segments}→服务器过滤 null 段
  → success{threshold,segments:[{text,speaker,similarityScore,threshold}]}→上传端逐段 voiceInput→逐段命令
注册（server）: 控制端录音→/api/voiceprint/register→voiceprint-service 提取→store.add→持久化+广播
注册（display）: 控制端录音→register→中转 APK voiceprintExtract→回 embedding→store.add→广播
库同步: APK connect/变更→fetch /api/voiceprint/db→voiceprintSyncDb→本地重建
```

## 服务包切换后的固定持久化（2026-10-10，已确认）

用户最终要求不处理声纹恢复，仅修正存储目录。

```text
PROJECT_ROOT = resolve(AASC_PROJECT_ROOT or code directory上溯5级)
DB_PATH = PROJECT_ROOT/res/voiceprint/db.json
load / 注册防抖保存 / 删除防抖保存 -> 同一个DB_PATH
未设置AASC_PROJECT_ROOT -> 完全保留现有非Android默认目录
显式数据根 -> 与服务端已有配置及其他资源的根一致
不扫描旧版本、不复制旧库、不创建恢复标记或备份
测试:
    从code-vA注册 -> 从code-vB启动仍读取固定数据根
    删除并从下一版本启动 -> 保持删除
    默认桌面根、显式根、旧目录不自动恢复/不变
```

2026-10-10 发布验证：本轮对应功能已纳入code56，最终21文件93项定向通过、无跳过；LAN/WAN签名清单及全部组件HTTP大小/哈希、精确旧版本清理通过。手机实际交互另验收。


## 2026-12-03 模型与历史耗时核查伪代码

```text
读取VoiceprintModelFiles和VoiceprintEngine:
  embedding = ERes2Net-base FP32，512维，numThreads=1
  文件字节 = 39593761（37.76MiB）
  segmentation = pyannote_segmentation_3_0_int8.onnx，可选
  文件字节 = 1540506（1.47MiB）
  文件总量 = 41134267（39.23MiB），不能推导实际PSS
读取2026-09-12独立APK声纹INT8对照任务:
  SM-N9500/Android9，SHERPA_MULTI/AUTO，两路降噪关闭，三个样本均值
  base FP32 -> embedding1299ms，diarization251ms，含ASR总耗时4106ms
  base INT8 -> embedding563ms，diarization244ms，含ASR总耗时3387ms
  INT8文件10507249字节（10.02MiB），只作历史测试对照
  不将分段阶段均值当作当前正式APK固定单段耗时
  声纹独立PSS、大小核分别测速 -> 本轮未测
```


## 2026-12-03 历史准确度记录核查伪代码

```text
读取2026-09-12独立APK对照记录:
  注册 = 妲已妈妈.wav -> 妲己妈妈；历史匹配阈值 = 0.5
  样本 | base FP32分数 | base INT8分数 | 两种精度单段判定
  你好，小爱 | 0.7108 | 0.6854 | 命中
  你好啊你好啊你好啊 | 0.5456 | 0.5414 | 命中
  zh.wav | 0.0492 | 0.0370 | 未命中
  另一次分段复测 -> base INT8重复“你好啊”两段分数0.4944/0.2198，均未过当次0.5阈值
解释记录:
  相似度不是准确率，也不是正确概率
  当前正式匹配阈值默认0.3；历史0.5不能覆盖当前服务端权威值
  缺少充分人工标签与独立样本 -> 不计算总体准确率/FAR/FRR/EER
  本轮只复核历史记录，不推断哪种精度整体更准
```


```text
GPU分段embedding → VoiceprintGpuClustering平均连接聚类 → 连续编号与相邻片段合并
已知人数1—5 → 固定簇数（不超过实际区域数）；AUTO → 0.5相似度阈值自动停止
纯JVM向量用例 → 验证AUTO、固定人数、单人、空区域及区域数不足
```
