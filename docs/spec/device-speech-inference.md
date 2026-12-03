# 设备级语音推理与统一接口伪代码

状态：2026-12-03代码实现、自动回归及DeX真机验收已完成，2026-12-04普通APK的LAN/公网完整下载校验通过；包内模型直接读取继续暂缓。

#skill: ai-code-translation

目标：现有src/apps/server及web-mediacenter的JavaScript、android-display的Kotlin/JNI；复用项目目录和运行时，不另建平台根目录。

## 已有声明

```text
POST /api/asr/recognize
sendAudioForRecognition、sendAudioToDisplayAsr、handleAsrAudio
asr.recognize、findDisplayWithAsr、findDisplayWithVoiceprint
persistDisplayState、config.updateDisplayStateById、config.getDisplayStateById
gpuInferenceConfig.snapshot、gpuInferenceConfig.handle
NativeBridge.gpuInferenceConfigureAsync、AsrEngine、VoiceprintEngine
```

## 新增定义

```text
DeviceSpeechInferenceConfig { enabled, asr { backend, smooth }, voiceprint { backend, smooth } }
SpeechExecutor { executorId, connection, kind, enabled, ready, capabilities, recognize }
SpeechRequest { requestId, audio, sourceDisplayId, options, timing, signal }
SpeechResult { requestId, text, segments, speaker, similarityScore, threshold, timing, error }
```

## 设备配置与模型生命周期

```text
设备稳定displayId、已保存设备状态 → 读取独立语音推理配置
缺少设备配置、历史全局GPU参数 → 补齐enabled默认值和合法参数 → 首次迁移保存
控制端type、displayId、config → 校验控制权限及目标 → 严格规范化
规范化配置 → 原设备状态保存流程 → config.set持久化成功
权威配置、目标displayId → 全部控制端同步 + 仅目标显示端应用
保存失败 → 回传原权威值和错误 → 不广播成功
设备重连 → 补发该设备快照；控制端重连 → 补发按设备区分的配置集合
旧全局无目标写入 → 明确拒绝；旧值只作为首次迁移种子

设备能力中的语音识别人工开关 → 同一设备enabled权威字段；运行ready不修改用户启用意图
配置禁用生效 → 服务端立即筛除目标；旧ready上报也不恢复派单资格
原生配置与模型任务 → 共享启用代次校验；只在实际仍启用时发布ready
APK启动未收到权威配置 → 原生默认enabled=false → 不自动准备ASR/声纹
原生protocolVersion=2、enabled、模型管理器ready和引擎ready → 上报真实能力
ASR管理状态为ready但原生句柄已释放 → 对外返回not_ready，允许重新准备；旧内置模型准备退休 → 同时清除管理状态
旧APK缺少版本2启停协议 → 显示升级提示，不作为移动语音执行器
录音能力设置携带整份快照 → 使用GPU启用意图替代瞬时ready；声纹ready不保存为人工覆盖

配置未确认 → 阻止自动准备模型
设备enabled为false → 立即取消新派单资格、清除就绪能力
关闭状态、自动预热/下载/加载/推理请求 → 页面与原生分别校验 → 拒绝新增本地任务
已有下载结束、旧配置异步任务完成 → 再查enabled及配置代次 → 不创建过期引擎
在途推理结束、关闭状态 → 安全释放原生模型；磁盘模型保留
设备重新enabled → 应用独立后端和防卡顿参数 → 按需准备 → 实际ready后上报可用
录音、上传、播放、LLM → 保留各自配置和生命周期
```

## 统一语音识别

```text
任意录音端音频、来源displayId、选项、时间 → POST /api/asr/recognize
请求输入 → 沿用音频校验、来源绑定与规范化 → SpeechRequest
桌面GPU真实状态、设备配置与原生ready状态 → 同一执行器候选集合
管理员server/display优先策略、请求所需能力 → 排序及筛选启用且在线就绪执行器
需声纹的服务端单段请求 → GPU提取512维embedding → 权威库余弦匹配及阈值门控
首选类别无可用候选 → 选择另一类别合格执行器
候选全部缺失 → 统一不可用错误；队列已满 → 沿用忙碌错误
SpeechRequest、选中执行器 → 桌面GPU适配或AASC内部asrAudio协议
执行器响应 → 统一SpeechResult → 原有内容过滤、声纹门控及聊天处理
结果、来源上下文 → 回显原录音端；执行器ID不覆盖来源displayId
已开始任务遇到关闭/断线 → 完成或明确失败，不自动重播
长音频排队到达队首 → 再检查原执行器配置、连接与ready → 失效则明确失败，不重播
旧连接关闭 → 只释放绑定旧连接的等待请求
```

## 模型加载范围

```text
APK内已声明模型 → 沿用现有模型准备与解包流程 → 实际文件目录
已有完整并通过相应校验的模型缓存 → 复用本地文件
已准备模型文件 → 现有原生引擎路径入口 → 推理
APK包内直接映射、不解包改造 → 用户明确暂缓 → 不进入本轮实现
```

## 自测

```text
网页自测 → 只读查询统一ASR状态、检查设备设置模块及已同步设备配置 → 不切换开关、不加载模型
专用Node自测 → 真实multipart处理器与浏览器设备面板 → 双设备隔离、来源绑定和失败回退
专用JVM自测 → 启用代次、在途推理、过期准备退休及关闭前取消下载
正式服务自测 → 双控制端与第三控制端重连 → 同一HTTP接口分别由手机及服务端执行
服务专项断言手机派单 → 等待原生ready与服务端能力快照共同生效，不能仅等待原生状态
真机专项 → ADB非流式推送安装 → 校验已安装APK全包SHA → 实际推理报告记录APK摘要
DeX关闭后重启 → 原生ASR/声纹均未就绪、模型文件尺寸及mtime不变 → 重新启用复用缓存
两台设备、不同后端和开关 → 保存及重连 → 配置互不覆盖
配置修改 → 全控制端收到同一权威值 → 非目标设备不接收应用指令
关闭设备、伪造ready或旧能力缓存 → 服务端仍拒绝选择该执行器
关闭设备、自动下载/回调/预热 → 无新增下载和引擎加载
A录音/B推理、A录音/服务端推理 → 相同HTTP契约及结果字段 → 结果绑定A
首选执行器不可用、另一类别可用 → 新请求正常派单
全部关闭、声纹能力缺失、超时或断线 → 明确错误且请求清理
在途任务关闭、下载完成晚到、重新启用 → 不重播、不复活过期引擎
DeX屏2真实APK → 独立开关、后端、防卡顿、语音/声纹及CPU LLM回归
```
