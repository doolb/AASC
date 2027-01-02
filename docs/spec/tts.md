# 服务端 TTS 稳定性实现文档

## 晓晓通用英文与韵律扩展伪代码

```text
请求 voice -> 校验晓晓 -> 使用现有真实模型与音素表 -> 异步文本前处理
英文片段 -> 本地有界 eSpeak NG 纯音素进程 -> 重音/音节划分 -> 模型音素名称
中文片段 -> 全文上下文读音 -> 词组及变调 -> 标点韵律边界
长段 -> 优先已有词组和标点边界分块 -> 保留词完整性与句末标记
任务携带编号分句 -> worker 复用晓晓模型 -> 合成
授权缺失或加载失败 -> 明确失败
用户已取消多音色扩展，其他音色校验维持原行为
```

## 独立 CPU 替换 Wine 的 AASC 接入（已验收并切换默认，2026-12-08）

```text
tts.server 内置任务：
  DEFAULT_ENGINE = 'cpu'（options = ['cpu', 'wine', 'linux']，保留 wine/linux 回退）
  cpu 实例启动 3rd/tts-server/tts-cpu.js：
    - 优先使用预解密 ONNX 模型包（3rd/tts-server/models/onnx-cpu/）与原生 C++17 worker（native_cpu_worker），
      运行时零 Python、零 AASC_TTS_MODEL_LICENSE 依赖；未编译原生二进制时自动回退 Python cpu_worker.py
    - /api/tts/status 返回 { engine: 'cpu', experimental: false, winSaturate, ready, ... }
    - /api/tts 同时支持 plain text 与显式 ssml 字段（互斥），沿用 /api/voices 与主服务器 TTS 客户端
```

独立模型和前处理伪代码见 `3rd/microsoft-tts-vulkan-test/docs/spec/cpu-wine-model-replay.md`；队列与进程协议见 `3rd/tts-server/docs/spec/tts-cpu.md`。

## 2026-09-30 内存音频下发（已实现）

```text
已有声明:
  tts.generateTTS、generateTtsWithFallback、/api/tts/generate、uploads静态路由
  下发消息中的audioUrl、basename音频引用、有序调度、播放目标/完成回执
新增定义:
  AudioEntry { name, buffer, expiresAt }
  AudioCache { entries, totalBytes, ttlMs=10分钟, maxBytes=128MiB默认, maxAudioBytes=16MiB, maxEntries=1024 }
  AudioCacheConfig { audioCacheMaxMiB=128默认, 范围16..1024, 整数MiB }
  容量规范化 -> 有限数字或非空数字字符串取整并限制16..1024，其余回退128
  启动 -> getTtsConfig读取并规范化持久化容量 -> configure缓存（含Android禁用外部TTS场景）
  tts.init完整配置 -> 热应用容量；外部服务启用策略不影响缓存配置加载
  部分tts.init不携带容量 -> 保留当前缓存上限
  控制端连接/重连 -> 服务端补发ttsAudioCacheConfig当前容量
  控制端语音生成设备卡片 -> 容量输入/保存 -> setTtsAudioCacheConfig {maxMiB, requestId}
  服务端仅接受控制端 -> 规范化maxMiB -> config.set(tts.audioCacheMaxMiB)
    保存失败 -> 回传旧权威容量和错误；不改变缓存运行值
    保存成功 -> configure缓存 -> 广播ttsAudioCacheConfig {maxMiB, requestId}
  控制端仅在回包后应用权威值；自己的请求回包显示成功/失败，其他端静默同步
  断线取消等待；10秒无回包显示未收到结果并解除等待；重连初始化恢复持久化值
  不新增HTTP配置入口
  降低容量 -> 保留有效音频，超过新上限时拒绝新增，直到自然过期释放
操作流程（用户确认服务端和Node一起改）:
  外部TTS成功响应 -> 限长收集Buffer；错误/超时/截断 -> 清理请求与收集引用
  显示端回传base64 -> 校验解码大小 -> 同一缓存入口
  缓存入口 -> 删除过期项 -> 单段/总量超限则失败 -> 随机name -> 缓存完整音频
  generateTTS/统一fallback -> 返回字符串音频引用，保持basename调用方式
  原发送逻辑 -> /uploads/tts/name -> 保持目标、句序、队列及打断信息
  uploads静态路由前:
    GET/HEAD内存音频 -> 查询缓存，返回audio/wav、长度、no-store
    单段Range有效 -> 206/Content-Range；范围不可满足 -> 416
    HEAD -> 只返回头；GET -> 发送Buffer/切片，响应持有引用直到发送结束
    不因首次读取删除 -> 多端/重试在有效期内继续读取
    旧磁盘WAV -> 兼容静态路由；过期内存引用 -> 明确失败
  清理 -> 释放过期Buffer与总量计数；旧文件清理仅处理已有历史WAV
  历史目录不存在或所有旧WAV已过期清理 -> 后续周期仅清内存，不再扫描磁盘
  Node播放无文件:
    URL下载 -> Buffer -> 系统播放器标准输入；直接Buffer同一入口
    Windows -> stdin -> MemoryStream/SoundPlayer；Linux -> aplay stdin
    保留队列/打断/回执/PCM-AEC，macOS使用ffplay
  Windows数据通过stdin传base64，不嵌入命令行；Linux stdin传WAV
  下载设置AbortController/长度上限，停止取消下载并杀当前播放器
  播放与队列携带代次，旧任务完成不得覆盖新播放/空闲状态
  stop同步通知当前队列播放结束以恢复录音，旧回调不重复通知
  缓存条数最多1024；满额只拒绝新增，不重新触发已经完成的显示端合成
  WAV解析遍历RIFF块，确认16位PCM后才给AEC回调
  macOS Buffer使用ffplay stdin；显式本地文件播放仍可用afplay
  Offline servicePackage=true；不执行测试、重启或发布
```

## Provider 选择边界

### 2026-10-11 多 Provider 已接入

完整伪代码与自测流程见 [tts-providers.md](tts-providers.md)。

```text
已有声明:
  normalizeChatTemplate、config.get/setTtsProviderSettings、createProviderRegistry
  createTtsProviderService、createTtsProviderWs、generateTtsWithFallback、原内存音频缓存
操作流程:
  模板省略provider -> AI默认；模板显式provider -> 覆盖
  AI/Agent -> 来源模板或AI默认；群聊 -> AI默认；临时会话 -> 当前角色模板
  文本媒体 -> textMedia；报时/状态/任务/自定义 -> systemBroadcast
  voice -> 模板显式 -> 相同Provider的业务默认 -> 最终Provider默认
  非AI -> 拒绝qwen-chat
  WebSocket配置 -> 校验候选 -> 用户Provider参数与config业务选择持久化
    成功 -> 脱敏权威广播；失败 -> 旧值回滚；初始化/重连 -> 当前脱敏配置
  system -> 原display/server生成与回退；显示端使用已加载音色
  qwen-api -> 官方HTTP合成 -> WAV下载；doubao-api -> HTTP完成事件 -> PCM转WAV
  国内qwen-chat -> 官方网页签名SDK -> WebSocket文本/结束包 -> 完整PCM转WAV
  cloud完整WAV校验 -> 原缓存引用 -> 原playAudio/playOnControl/textSentenceTts
  错误/超时/超限/缺完成 -> 明确失败，不切换Provider，不缓存半成品
  原聊天代次/取消检查 -> 丢弃迟到音频；保持队列/目标/回执
待现场验收:
  真实账号、音色权限、设备声音、网页版本兼容、长队列与延迟
```

## 模块位置

- `src/external/tts/tts-service.js`
- `src/external/tts/tts-audio-cache.js`
- `src/external/tts/tts-audio-cache-config.js`
- `src/apps/server/modules/tts/tts-audio-http.js`
- `src/apps/voice-display-node/audio-player.js`
- `src/apps/server/modules/config/config-app-service.js`
- `src/apps/server/boot/server-app.js`
- `src/apps/server/modules/media/ordered-task-scheduler.js`
- `src/apps/server/modules/chat/agent-chat-tts.js`

## 配置结构

```
tts:
    serviceUrl: string
    defaultVoice: string
    defaultSpeed: number
    requestTimeoutMs: number
    maxErrorBytes: number
```

## 核心流程伪代码

### 显示端实际 CPU 并发

```text
显示端连接或 CPU 配置应用成功:
    APK 读取当前 topology 和 TTS policy
    通过 WS 发送 cpuStatus

服务端生成文本 TTS:
    读取目标显示端 tts.totalCoreCount
    并发上限 = max(1, min(2, tts.totalCoreCount))
    创建有序 TTS 调度器
    普通 Chat、旧版 Chat、手动 TTS、Agent 流式 TTS 将每句生成任务按顺序入队
    如果句子 trim 后仅包含 Unicode 标点和波浪号:
        直接跳过，不调用 TTS，不发送失败回退
    最多同时生成两句
    某句生成完成后先放入按 sentenceIndex 排序的完成表
    只有前序句已完成时才发送当前句音频
    调度器空闲后才结束本次 Chat/TTS 请求

实测复测:
    当前 Android 显示端 cpuStatus=null 时，文本“喵呜……？！（耳朵瞬间变得通红”跳过“？”后只生成两段
    两段生成到播放下发耗时约为 211ms、448ms，播放端按顺序播放
    从服务端收到请求到最后一段播放结束约 2966ms，不再触发第二段失败回退

有序 TTS 调度器:
    enqueue(task):
        为任务分配递增 sentenceIndex
        active < concurrency 且有待处理任务时立即启动
        task 只负责生成 WAV，不直接发送音频
        生成完成后保存结果，按连续 sentenceIndex 依次 resolve

选择并发上限:
    如果目标是控制端播放:
        返回 1
    如果 tts.device != display:
        返回 1
    找到目标显示端的 ttsGeneration 能力和 cpuStatus:
        返回 max(1, min(2, cpuStatus.tts.totalCoreCount))
    否则:
        返回 1
```

### 省略号句间停顿

```text
splitIntoSentences(text):
    连续两个及以上英文句点的最后一个字符作为句末边界
    连续中文省略号的最后一个字符作为句末边界
    例如“你好......世界” -> [“你好......”, “世界”]
    如果当前分句和前一个分句都只包含标点:
        丢弃当前分句
    例如“喵呜……？！ （耳朵瞬间变得通红” ->
        [“喵呜……”, “？”, “（耳朵瞬间变得通红”]

isPunctuationOnly(text):
    trim text
    如果非空且全部为 Unicode 标点或波浪号:
        返回 true
    否则返回 false

所有 TTS 入口:
    分句入队或单句生成前调用 isPunctuationOnly
    true -> 直接跳过该句
    false -> 继续统一 TTS 路由

normalizeTtsPauseText(text):
    如果 text 不是字符串:
        原样返回
    将句子末尾的连续英文句点或中文省略号替换为一个英文句点
    返回合成输入文本

TTS 生成:
    先按原始文本分句
    保留原始句子用于显示消息
    每个句子单独调用统一 TTS 路由
```

省略号会改变 TTS 句子数量，但不会修改界面展示文本。

### 应用层长文本分段伪代码

```text
splitIntoSentences(text):
    先按句末、换行得到自然句；累计到第 4 个逗号时也输出当前句
    对超过 120 个 Unicode 字符的自然句继续按可读边界或字符上限切开
    返回按原文顺序排列的有界分段，不切断代理对，保留语音所需的文字
语音命令与提醒等主动播报入口:
    保持完整原文用于结果、弹窗和业务记录
    对 splitIntoSentences(原文) 中的每段依次生成音频并送入原播放队列
    同一播报批次的末段设置结束标记；停止或取消后不再提交后续分段
天气语音:
    控制端与显示端均使用完整 detailText 作为分段播报输入
    弹窗继续显示完整 detailText 与结构化 weather
单音频生成 API:
    /api/tts/generate 仍按一次请求生成一个音频；其调用方负责对长播报分段
```

### 所有服务端 TTS 统一路由

```text
generateTtsWithFallback(text, voice, speed, preferredDisplayId):
    if config.tts.device == display:
        display = 优先查找 preferredDisplayId，否则查找任意支持 ttsGeneration 的显示端
        if display 存在:
            下发 ttsGenerate
            3 秒内未收到 ttsGenerating → 判定失败并回退
            收到 ttsGenerating 后等待 WAV
            成功 → 校验并缓存 WAV Buffer，返回音频引用字符串
            失败/超时 → 继续服务端生成；缓存满额则直接失败，不重复合成
    return generateTTS(text, voice, speed)

服务端入口:
    API / 聊天 / Agent / 文本媒体 / 语音指令 / 提醒 / 整点报时
    → generateTtsWithFallback

TTS 显示端回包:
    ttsGenerating(requestId) → 表示显示端已接受生成任务
    ttsResult(requestId,audioData) → 成功
    ttsResult(requestId,error) → 失败
    未收到 ttsGenerating(3 秒) → 失败

TaskManager:
    注入 generateTtsWithFallback 到内置任务上下文
    time.announce 使用 context.generateTTS

显示端语音输入 TTS:
    sourceDisplayId = voiceInput.displayId
    preferredDisplayId = sourceDisplayId
    每句 TTS 在生成开始和发送前读取 getOnlineVoicePlaybackDisplayIds()
    targetDisplayId = resolveVoicePlaybackTarget(preferredDisplayId, availableDisplayIds)
    如果 sourceDisplayId 在线且 voicePlayback == true:
        targetDisplayId = sourceDisplayId
    否则:
        targetDisplayId = availableDisplayIds[0]
    如果 targetDisplayId 存在:
        只向 targetDisplayId 发送 {
            type: 'tts',
            action: 'playAudio',
            audioUrl: audioPath,
            text: text
        }
    否则:
        跳过当前 TTS，并记录没有可用语音播放显示端

语音触发的普通对话:
    使用 sourceDisplayId 优先的单目标语音路由
    每句生成完成时重新解析唯一 targetDisplayId

控制端定向语音:
    preferredDisplayId = 显式 targetDisplayId
    targetDisplayId 在线且 voicePlayback == true 时优先该目标
    否则按在线 voicePlayback 列表第一个目标兜底
    TTS 生成仍调用 generateTtsWithFallback

停止播报:
    记录当前语音会话实际 targetDisplayId
    只向实际目标发送 tts.stop
    不向全部 voicePlayback 显示端广播
```

### 显示端 TTS 下发睡眠检查

```text
sendToDisplay(displayId, message, options={}):
    if options.checkSleep == true:
        display = displayClients.get(displayId)
        if display.state.sleepState 为 sleep/deep:
            return false
    发送 message
    return true

time.announce:
    生成一次音频
    对每个 displayId:
        sendToDisplay(displayId, message, { checkSleep: true })

聊天/Agent/其他 TTS:
    sendToDisplay(displayId, message, { checkSleep: false })
```

`tts.generateTTS()` 不负责睡眠判断；睡眠策略属于目标显示端的服务器发送接口。

### generateTTS

```
generateTTS(text, voice, speed):
    if text 为空:
        throw 错误

    audioBuffer = await callExternalTTS(text, voice, speed)
    audioReference = cache.storeAudio(audioBuffer)
    返回audioReference字符串（供basename/URL使用，不是磁盘路径）

```

### callExternalTTS

```
callExternalTTS(text, voice, speed):
    初始化settled、chunks和received
    创建POST请求，保留按排队数量增加的请求超时
    非200响应 -> 最多收集maxErrorBytes，截断或结束时失败
    200响应 -> Content-Length或累积大小超过16MiB则销毁连接并失败
    data -> 保存有限chunk；aborted/error/超时 -> 清除chunks与连接，失败
    end且响应完整 -> 合并为Buffer并清除chunks引用，成功
    生成入口再校验RIFF/WAVE并存入缓存，返回字符串引用
```

## 配置 API 伪代码

### GET /api/tts/config

```
返回:
    serviceUrl
    defaultVoice
    defaultSpeed
    requestTimeoutMs
    maxErrorBytes
```

### POST /api/tts/config

```
从 body 读取 serviceUrl/defaultVoice/defaultSpeed/requestTimeoutMs/maxErrorBytes
调用 config.setTtsConfig()
调用 tts.init(config.getTtsConfig())
返回 success
```

## 内存与资源回收要点

- 请求超时后立即销毁 socket，避免连接悬挂
- HTTP响应在内存收集，成功结束后才发布；连接/响应错误和超时统一收敛
- 失败路径释放连接和收集Buffer，不发布半成品；历史磁盘文件仅按原有效期清理
- 错误响应体读取做字节上限控制

## Wine TTS 队列实现索引

`3rd/tts-server/docs/spec/tts-wine-queue-stability.md` 描述 Wine worker 显式派发、FIFO 队列、断连/排队超时和 100 字稳定性测试伪代码。

`3rd/tts-server/docs/spec/tts-wine-rss-stability.md` 描述 Embedded Speech SDK synthesizer 的每请求释放、worker 请求数上限回收和 RSS 回归测试伪代码。

## Linux TTS 服务

Linux TTS 的 HTTP、队列、CLI 和运行时路径伪代码见 `3rd/tts-server/docs/spec/tts-linux.md`。

## tts.server 内置服务任务

```text
tts.server:
    id = 'tts.server'
    target = 'server'
    mode = 'service'
    params = [engine, port]
    engine 默认 'wine'
    port 默认 3001

run(context):
    engine = 校验 params.engine，只允许 wine、linux 或显式实验 cpu
    port = 校验 params.port，为 1024..65535 的整数
    如果 engine == wine:
        entry = 3rd/tts-server/tts-wine.js
        环境变量 PORT = port
        环境变量 WINEPREFIX = 3rd/tts-server/wine/runtime/prefix
        环境变量 WINE_BIN_DIR = 3rd/tts-server/wine/bin
    如果 engine == linux:
        entry = 3rd/tts-server/tts-linux.js
        环境变量 PORT = port
        环境变量 TTS_LINUX_BIN = 3rd/tts-server/linux/bin/tts_linux
        环境变量 TTS_LINUX_MODEL_DIR = 3rd/tts-server/models/extracted
        环境变量 TTS_LINUX_SDK_DIR = 3rd/tts-server/linux/lib
    如果 engine == cpu:
        entry = 3rd/tts-server/tts-cpu.js
        环境变量 TTS_CPU_MODEL_DIR = 共享模型目录
        环境变量 TTS_CPU_PYTHON = 独立项目虚拟环境解释器或运维指定解释器
        授权沿用进程环境 AASC_TTS_MODEL_LICENSE，不进入任务参数、日志或状态
        生成本次实例标识，经环境传给子服务
        HTTP 状态必须同时声明 engine=cpu、ready=true 及本次实例标识才接管通用 URL

    启动 process.execPath + entry，绑定 stdout/stderr 日志
    轮询 http://127.0.0.1:port/api/tts/status，直到 HTTP 200 或启动超时
    服务未就绪:
        终止子进程
        返回启动失败
    服务已就绪:
        setTtsServiceUrl('http://127.0.0.1:port/api/tts')
        推送 widget 状态 { engine, port, status: 'running' }
        返回 { type: 'service', stop }

stop():
    发送 SIGTERM，超时后发送 SIGKILL
    恢复任务启动前的通用 TTS serviceUrl
    推送 widget 状态为 stopped
```

自动恢复流程:

```text
任务索引中存在一个 tts.server server service 实例且 status == 'running'
    -> TaskManager.restoreAutoStartServices()
    -> submit(instance) 保留 instanceId、params 和 builtinId
    -> runInstance(instance)
    -> tts.server.run(context)
    -> 更新主服务器内存中的通用 serviceUrl
```

## TTS 压测脚本 (src/scripts/tts-stress-test.js)

```
main():
    解析命令行参数:
        --url 服务端地址
        --text 合成文本
        --voice 音色
        --speed 语速
        --total 总请求数
        --concurrency 并发数
        --timeout 单请求超时
        --output-every 输出频率
        --stats-interval 服务端指标采样间隔
        --no-system-stats 关闭服务端指标采样

    如果启用服务端指标采样:
        周期拉取 /api/system-stats
        记录并输出服务端 CPU 与进程内存指标

    启动 worker 并发请求 /api/tts/generate:
        统计 success / failed
        统计平均延迟与最大延迟
        周期输出压测进度和本地进程内存

    压测结束后:
        输出汇总结果
        输出服务端峰值与 RSS/External/ArrayBuffers ASCII 曲线
```

## 晓晓 Wine 行为对齐增量

```text
已有声明 = textToPhonemeChunksAsync、normalizeText、contextualReadings、wordTones、CpuPool
参考输入 = 隔离 Wine 采集的多个中文声调/量词/序数/数字及中英文语境
读取全部编码器输入，逐段比较规范化、音素内容、声调及边界
新增定义 = 基于多语境验证的分组/数值规则，以及可重复运行的参考差分自测
先规范化中文音色的数值和明确单位，再将拉丁词交给独立英语 G2P
按上下文读音和词法组生成音素；第三声处理使用最终词法组而不是任意 ICU 误分组
新规则必须同时验证原有样本与新语境；不能覆盖整句、丢弃输入或回退至运行时 Wine
通过有界前处理进入原 CPU 服务，保持错误、并发、断连及状态契约
质量门槛未全部通过 -> 默认 engine=wine，CPU 仍 experimental
```

```text
解析 PE/RTTI/函数引用 -> 定位 ChineseToneHandler、Lexicon、TextNormalizer 等实现
以原 DLL 和本机授权资源为只读参考，隔离 Wine 只做验证
将经过确认的算法或资源读取规则落为独立实现及合成/差分测试
不导出授权、不修改原 DLL、不在 CPU 运行时加载 DLL 或微软 Linux SDK
```

独立前端采用已定位 DLL 函数的第三声状态机；通过专用隔离探针验证，仍需区分上游词组边界与该局部算法。详细伪代码见独立项目 spec。

## 原生词典能力接入约束

```text
从已确认 DLL 的词典资源装载及查询方法得到独立有界解析器
对照原函数验证词条序号及返回数据 -> 仅接入已验证的前端能力
原 API、音色、队列、取消及模型 worker 保持原调用链
普通服务运行不加载原 DLL，不启动 Wine，不读取微软 Linux SDK
完整文本/韵律/稳定性未验收 -> 默认 Wine，不宣称 CPU 等价
```

```text
正式资源存在 -> loadPhoneTable 绑定独立原词典/LTS -> 异步英语前端优先原查询/预测
原词典音节及重音直接映射；未登录词后续音节化仍为独立实现
复用原三 API、池/取消/错误处理；不增加 HTTP 配置入口
禁用兼容 eSpeak 的真实模型验证通过 -> 仅证明覆盖文本不依赖该进程
保留剩余整体音素差异，不据局部函数一致切换 Wine 默认
```

### 原前端续接约束（伪代码）

```text
原 DLL 隔离参考 -> 独立上游模块逐项验证 -> 既有 textToPhonemeChunksAsync
保留 API/队列/取消/worker 契约；不通过生产质量门槛 -> engine 默认 wine，cpu experimental
受影响服务代码包保持待打包；模型/授权/参考数据不提交
```

### 原音节化接入与分词门槛（伪代码）

```text
正式 EnUS -> loadNativeSyllables -> 原LTS标签/重音 -> 原音节化 -> 现有音素编号 -> CPU worker
可选资源缺失 -> 旧音节化兼容，坏资源 -> 初始化失败
中文原分词模块 -> 仅隔离验证；完整韵律组词未通过 -> 不用语言词界替换br1
维持原HTTP/任务契约、Wine默认及CPU实验标记，服务包仍待出包
```

### 2026-12-06 句内中文与服务关闭伪代码

```text
CPU现有请求 -> textToPhonemeChunksAsync(text,table,signal)
    正式资源且纯汉字1–127字 -> 可取消上下文线程 -> 完整声学ids
    未覆盖状态 -> 既有422；超时/线程故障 -> 既有503
    其他输入 -> 现有实验路径；不宣称原完整前端已复刻
closeCpuService:
    取消正在前处理的请求并关闭声学池
    若音素表由本服务加载：await closePhoneTable(table)回收前处理线程
    关闭HTTP；不改变Wine默认和experimental状态
```

```text
服务关闭资源表后：新异步前处理立即503；尚未创建线程的表也标为closed
不在HTTP关闭窗口重建线程，借入表仍不由本服务关闭
```

```text
专项结果：Python29 +Node372 +HTTP10 +任务6 +59次真实合成 -> 通过
42条原中文模型输入对照通过；127字HTTP边界/取消恢复通过
任意规范化/完整韵律/原语速/音频数值及长期门槛未通过 -> 保留wine默认/experimental
```

### 2026-12-06 普通单句与原语速服务接入伪代码

```text
现有textToPhonemeChunksAsync：正式资源且命中有界普通中文/数字/ASCII英文单句
    -> 同一可取消工作线程 -> 独立原分词/TN来源/POS/发音/默认韵律 -> 原编号队列
数字入口排除中途句号，内部ASCII小数点必须位于数字之间；未知分支明确422
CPU worker启动：校验Sonic必要符号 -> 正式模型内存加载 -> ready
各独立文本段推理 -> 分别Sonic quality1/原21档float32比例 -> 拼接PCM -> fmt18 WAV
缺库/符号或模型初始化失败 -> 固定fatal，不回传底层诊断或授权
原默认Wine及CPU experimental保持；任意文本/复杂拆段/音频质量未全部通过不切换默认
```

### 2026-12-06 普通混语与原文POS伪代码

```text
已验证的混语单句谓词 -> 同一原文本线程 -> mixedContextEncoder
原post词链 -> 全原文POS -> 实体规范化来源/单输出POS继承 -> 每个成功规范化组独立POS
整链来源/分类 -> 中文FCS/RNN/CRF与英文整句tag下的源发音 -> 原默认韵律 -> 编号
英文源发音先于中文FCS准备；属性20按原当前语言定义查询其源编号，不误当空串
复用相同请求id/取消/超时/重建/close与原三项API，不新增配置
完整原断句/其他字符及韵律未全部验收 -> Wine仍默认，CPU experimental
```

```text
混语初始英文源与最终编码分别保存：中文FCS读取初始词典/前置提供器源
最终声学使用后续拼读/混语覆盖结果，不把阶段不同误当错误或空值
原字符串谓词按C locale只折叠ASCII，334793原人工项严格通过
```

```text
原句界研究新增字符/词元机器 -> 仅隔离研究验证
    实际语言/Unicode和mode0词内状态已研究验证；外层及其他模式继续恢复 -> 不替换服务分段
    原服务实验开关、三项HTTP契约、Wine默认保持
```

```text
独立mode0 scanner研究：原六字段、全部词元轨迹、连续/reset引号括号与500边界严格对照通过
    仍需恢复原请求生产器/DOM来源范围与其他前端 -> 尚不替换服务拆段
    API/远端配置、Wine默认和CPU experimental保持
```

### 原plain多段线程接入伪代码

```text
textToPhonemeChunksAsync(text):
  已验收原单段语法 -> 既有单段线程入口
  原plain请求候选 -> 同一线程客户端.prepareChunks(text, abortSignal)
worker.prepareChunks:
  每请求新建原DOM生产器；保持请求内scanner状态
  对每段保留原start/end，计算sourceBase并独立编码
  全部段/总音素数/速度均合法 -> 原子回传chunks与unitSpeed
client.receive:
  校验原请求id、全部段、总长度和unitSpeed；任何损坏终止并重建线程
  保持现有取消、排队、503/422和服务关闭规则
CPU服务:
  继续逐段独立声学状态和原Sonic语速；HTTP和内置任务不新增配置接口
```

原plain多段验收（2026-12-06）：实际old接口为148520/148680/148820/148830/148850/1484d0/148840，old=1/alternate=0。结构前缀kind7、kind6再进入kind0文本；不是丢失首调用。实际CR逐码元转空格、LF保留，实体还原为原字符。生产器7成功请求（含500前导空白）通过；完整前端6请求/61段包括250码元/50段的来源、POS、类别、FCS、后端、韵律、第三声与全部编号/速度张量均一致。引号样本尚未覆盖；499个甲的500字首段原SDK自身返回80048028，不能计为质量通过。

多段服务已接现有可取消线程和HTTP链，来源基址允许显式传入，单段接口兼容。正式模型80次回归通过，长文本74.5秒音频耗时10.87秒；单次本机观测不代表部署保证。Python31/Node441及HTTP10/任务6通过。普通多段完成项已移出待办，复杂韵律、未覆盖输入和声学差仍阻止Wine默认切换。

引号/连续标点接续范围：在原plain多段流程内恢复实际声学有序标点表、原冒号词表解析、原连续消费，以及本地quote patterns和quote-chain。服务候选语法拟扩展至已验证的双引号/圆括号、连续终止标点及点串/省略号；内部单点缩写、其他结构和非ASCII英文仍继续研究，不据句内成功泛化。

```text
候选准入：原producer分段 -> 每段长度/字符/内部点号规则验证
工作线程：原表映射与连续消费 -> 原quote范围/状态 -> 最终声学词表首命中
全部张量对照及真实回归通过后记录此范围；Wine默认及experimental保持
```

本阶段验收（2026-12-06）：实际标点表24项、声学名称193项从既有资源独立加载并与原进程逐项一致，原序重复/MISS/priority及解析细节保留。28请求/92段的原DOM、来源、POS、类别、后端、quote前后/范围/标点状态、第三声和全部模型输入通过；188份既有参考全部一致。Python31/Node451、HTTP10/任务6、95次真实合成与并发/全速/长文本/断连/强杀/原客户端通过。长文本74.5秒音频耗时7.66秒仅为本机一次观测。

完整原首静音新追踪证明不能固定把前缀放在索引0；首候选与插入位置已独立核验。后续调用仍可插其他kind3静音词；当前只检查这些调用已有词身份/新增种类和最终模型输入，没有独立预测其具体位置/时长。完整韵律、其他结构/规范化作用域和声学差继续实施，不切换Wine默认，不去除experimental。

### 新会话续接伪代码

```text
续接本任务:
  先读goal/tts.md、AGENTS和Git状态；保留未提交实现及无关改动
  区分已提交95次真实回归与最新未提交英文5/6专项
  优先查café单候选分支，再补专项及全部回归
  验证后接服务；四类剩余缺口未关闭前不得切换Wine默认
```

## Windows x64 服务端 TTS
```text
出包 → 静态交叉编译 aasc_tts_worker.exe → 校验 Windows 可执行文件、配套模型与词典
     → 将固定 HTTPS 版本、逐项大小和 SHA-256 随代码签名，模型和程序独立发布
Windows x64 非 Android 启动、保存语音开关、修改地址 → 核对服务器语音开关和默认地址
  关闭或自定义服务 → 取消自动准备，关闭自动实例，保留已验证缓存
  开启且默认地址 → 去重，等待上轮清理，异步检查每个文件
    缺失或摘要不符 → HTTPS 限长下载到独占暂存目录，逐文件校验，退避重试至多三次，同盘重命名
    全部校验成功且无额外高优先级权重清单 → 启动仅监听 127.0.0.1 的 CPU 服务，子进程以资源目录为工作目录，模型用相对路径
    原生前端就绪 → 仅系统服务端语音走本机端口，沿用语速、音量、超时和音频缓存
    未就绪或失败 → 显示可操作错误，不发送到旧默认局域网地址
  serverVoiceChanged → 推送准备状态与进度，重连下发权威快照，忽略已取消回调
Windows 手工 tts.server → 复用同一安装流程，共用同一管理器并临时切换任务端口，停止恢复原地址
其他平台、外部地址和显示端 → 沿用现有路由
```
