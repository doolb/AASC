# 聊天系统实现文档

## 流式聊天与Markdown播报实现伪代码（2026-10-22）

```text
已有声明 := LLM增量回调、原GM循环、AASC WebSocket、音色/账号限流、保序调度器、取消代次和临时对话计时
新纯模块 := game-chat-stream + markdown-speech；新增浏览器脚本路由/js/markdown-speech.js
模型chunk → 协议门控{行首前缀,旧尖括号,待GM结果声明} → 可确认普通正文onChunk → 原WS → 两端Markdown DOM
完整调用所在模型轮结束 → 原GM顺序执行多标签 → 成功释放已确认叙述/失败丢弃未发布叙述 → 原续接；不伪造用户坐标/GM结果
无棋局或已有棋局的普通聊天 → 均可逐块转发；疑似操作声明只局部保留
speech原文 → Markdown增量状态{强调,链接,围栏,短动作标记} → 稳定正文后缀 → createSentenceStream → 完整句即时onSentence
自然边界 := 句末/换行/第四逗号/括号；英文点号前瞻；取消120字硬切，未完成尾段等待finish
onSentence → 原MMD有限字典解析/Markdown清洗 → 原TTS队列 → 按音色/账号限制合成 → 原顺序投递；不新增重试或并发层
音频消息 := 保留text和现有字段，追加speech与subtitle{markdown,speech,offset}；offset为规范化朗读前缀字符数
完整文本入口 := splitSpeechSegments先清理Markdown再分句；链接URL不能因括号切分变成第二段朗读
字幕 := lipSync来源身份携带subtitle → 时长比例决定speech字符进度 → 安全渲染Markdown/克隆对应DOM → 匹配失败只显示当前speech
暂停/缓冲/旧音源 := 不前进；ended补尾行；原历史上限/闲置隐藏/旋转/CSS透明度保留
结束 := 最终权威message覆盖；按think/answer已投递句游标仅补尾段，不重放已发片段，不误删连续重复句
取消 := 请求信号/原生成代次挡住迟到正文与音频；原队列停止规则和临时窗口全播放完成后计时保持
自测 := npm run test:chat-streaming 63/63；test:game-chat 70/70；test:mmd-production:tts 24/24；语音兼容19/19、MMD组合33/33
浏览器证据 := 上游Responses仍阻塞完成 → 两端实际DOM已有第一句 → 首段generate已发生 → 放行完成 → 无重复尾句
证据边界 := 本机SSE夹具/音频时钟代理/合成返回stub；未复测生产模型或真机扬声器，不报告新的实体设备延迟
发布 := servicePackage=true，其它状态按现值保留；无Android原生/依赖/任务代码变化，无构建发布
```


## Qwen发行默认普通档（2026-10-21）

```text
已有声明 := 开发映射qwen.defaultTier=flash、tierRequestModel(qwen,flash)=aasc-qwen-flash
发行种子chat.model及Qwen预置profile.model旧值Qwen3.6-Flash → 统一为aasc-qwen-flash → 普通档请求
已有运行配置 → 仍以当前profile.model和Provider记忆为权威，不以出厂默认覆盖用户选择
校验 := JSON可解析、Qwen种子名称识别为flash、Provider默认普通的既有测试通过
```


## LLM 三档与两端快选伪代码（2026-10-19）

已有声明：当前普通 LLM profile.model；PiProfileConfig.snapshot/update；账号选择.selectAccount；豆包请求.buildDoubaoRequest；Responses 原生续接状态。

新增定义：ModelTier { mini 轻量, flash 普通, pro 专业 }；ProviderTierMapping { providerId, tier, model }；ChatModelTierPreference { tiersByProvider }。三档定义中的模型名用于识别旧配置和目标；选档时当前 LLM 配置保存实际提交给 Chat2API 的请求名；Chat2API 映射层决定最终目标；偏好配置只记住各 Provider 上次使用的档位。

```text
Qwen档位目标 := mini → Qwen3.6-Flash；flash → Qwen3.7；pro → Qwen3.7-Max
豆包档位名称 := mini → doubao；flash → doubao-think；pro → doubao-expert
Chat2API默认目标 := doubao → doubao/思考0；doubao-think → doubao/思考0；doubao-expert → doubao-expert/思考3
各Provider初始档位 := qwen → flash（普通/快速）；doubaochat → mini（轻量）
Qwen 选档时当前 profile.model 保存 aasc-qwen-mini/flash/pro；豆包保存 doubao/doubao-think/doubao-expert；旧 Qwen3.6-Flash/Qwen3.7/Qwen3.7-Max 配置名仍可直接识别原档位

服务端读取当前运行的 Chat2API 账号与 Provider 公开目录 → 只发布已启用、有凭据账号且有开发映射的 Provider 标识和名称
控制端或显示端连接 → 从当前普通 LLM profile.model 按开发维护的名称表反查 Provider 与档位 → 由 Provider 与档位生成实际提交给 Chat2API 的请求模型名 → 补发权威配置模型名、请求模型名、档位及可选 Provider；断线时界面禁止提交
旧模型名 Qwen3.6-Flash → 按配置名称识别为 Qwen 轻量，不读取 Chat2API 映射配置；请求时改用内部轻量别名；再次选档后当前 profile.model 保存该请求别名
控制端或显示端切Provider → 读取 tiersByProvider[providerId]，缺省用该Provider开发默认档位
控制端或显示端提交 providerId + tier → 服务端校验当前普通 LLM profile、枚举与账号 → 用 tierRequestModel 生成请求别名 → 在同一次 chat 配置写入中更新当前 profile.model、兼容 model 字段及该 Provider 档位偏好 → 广播 profile 和快选权威快照
手动修改模型名或切换 LLM profile → 重新按当前 profile.model 反查并广播快选状态；识别到三档时显示请求模型名，未知名称不选中档位且显示原配置模型名
当前 profile 为 Agent → 不改 Agent 模型；快选显示不可编辑，角色 Agent 沿用角色配置
发送普通聊天 → 服务端按当前 profile.model 识别请求模型与 Provider；不可用则明确失败，不回退到其它 Provider 或档位；未知名称继续原 profile 调用
旧版 chat 消息入口 → 与普通 chatMessage 共用当前三档解析；角色 Agent 保持自己的配置
Chat2API 任务启动或停止后 → 尝试广播可选 Provider 快照；快照读取失败只记录诊断，不改变任务启停结果
Qwen 三档 → 当前 LLM 配置直接写入 aasc-qwen-mini/flash/pro；聊天请求沿用相同别名；Chat2API 分别映射至 Qwen3.6-Flash/Qwen3.7/Qwen3.7-Max；面板识别不依赖运行时 Chat2API 映射配置
豆包快选 mini 写入 doubao，flash 写入 doubao-think，pro 写入 doubao-expert；Chat2API默认映射将前两档指向 doubao/思考0，保留名称反查；自定义映射优先于默认映射
当前运行的 Chat2API Responses 服务 → 直接建立响应流；response.failed 或缺少 response.completed 时作为失败回报
Responses 续接指纹包含实际 Provider、模型及模式 → 切换后不复用不兼容上游会话
两端快选面板识别到三档时展示实际提交给 Chat2API 的请求模型名、Provider 与档位；Agent 配置显示不适用，未知配置保留原模型名并标注未匹配；档位按钮按 aria-pressed 应用现有主题预览按钮状态：选中使用 accent-secondary 到 accent-color 渐变、白字与 accent-color 外圈，未选中使用 bg-secondary、text-secondary、border-color 且无阴影；浅色主题仍保持中性未选中样式；外部登录保留入口与接口接线，本次不启动登录
```

源码已按以上流程完成；Qwen 网页目标模型的实际可调用性仍待真实账号核实。Chat2API 代理未运行、账号被禁用或 Provider 被删除时，选择保留但发送聊天时明确失败。

验收计划 := 两端档位一致表达及重连补发 → 账号过滤与服务端越权拒绝 → Provider独立映射 → 豆包0/0/3模式 → Qwen旧别名隔离 → 续接隔离 → 旧配置兼容 → Offline APK/ADB实际验证。

## 豆包语音括号与协议错误（2026-10-19，源码完成并通过 Node 实网验收）

```text
已有声明 := 手动朗读清理 Markdown → 共享分句器 → 在线分句有序并发 → Chat2API 豆包 VoiceGenie
现场证据 := 三次手动朗读返回 doubao_speech_protocol；全角括号进入原始请求；日志没有失败分句或事件
新增定义 := 全角括号分句边界；豆包专用朗读文本；脱敏诊断 { 分句序号, 协议阶段, 事件名称, 错误码 }
操作流程 := 分句器遇到全角左括号 → 输出已累积前文 → 丢弃括号字符 → 开始括号内分句
操作流程 := 分句器遇到全角右括号 → 输出已累积括号内文字 → 丢弃括号字符 → 后文继续按现有句末与逗号规则分句
操作流程 := 豆包直接语音请求 → 移除全角括号字符 → 保留括号内正文 → 校验可朗读文本 → 发送 VoiceGenie
操作流程 := 豆包返回不符合协议预期 → 适配器记录协议阶段和已校验事件名 → 手动朗读记录失败分句序号 → 返回原有错误码 → 保持取消与分句播放顺序
验证 := 带全角括号、无括号、纯表情、协议异常、取消、分句顺序
状态 := 全角括号、豆包直连入口及脱敏日志源码完成；半角括号扩展见下节，Node 实网已通过
```

### Node 实网对照与半角括号补充（2026-10-19，已实现）

```text
实测 := 全角括号短句原样发送 → 成功；移除全角括号 → 成功
实测 := 现场原文按当前分句器与表情过滤发送 → 11条可朗读分句中10条成功，末尾半角括号句收到 TTSSentenceEnd 且无音频
实测 := 末尾正文去半角括号 → 成功；保留半角括号 → 同一协议错误
新增定义 := 半角括号分句边界；半角括号直连文本清理
操作流程 := 遇半角左括号或右括号 → 与全角括号相同地结束当前分句并丢弃括号字形 → 保留内部正文
操作流程 := 豆包直接语音请求 → 移除半角和全角括号字形 → 保留内部正文 → 现有校验与发送
验证 := 半角括号分句、无括号正文、豆包直连、现场末尾正文、协议失败诊断和播放顺序
验收 := 现场原文按新分句器与表情过滤、同账号3并发发送 → 11条可朗读分句全部成功
验收 := Chat2API语音服务直接接收带半角括号的末句 → 返回完整WAV
状态 := 用户确认后完成代码和定向测试；Node 实网已通过
```

## Chat2API 错误显示端提示（2026-10-18，待确认伪代码）

```text
已有声明 := Chat2API response.failed → 聊天服务 onError → server-app chatResponse → 控制端；显示端聊天窗处理失败响应；显示端语音弹窗
复测 := 当前保存的Node账号 → 核心适配器发送新流式豆包请求 → doubao_risk_control/403，无完整回复
复测 := 克隆最近ready旧会话nativeState → 核心适配器按绑定账号原生续接 → doubao_risk_control/403，无完整回复；不保存测试状态
复测 := 独立Vivaldi调试实例载入保存的Cookie及User-Agent → 官网输入框发送新会话短消息 → /chat/completion返回HTTP200但SSE含STREAM_ERROR、无正文块；关闭实例并清理临时资料
现场窗口 := DISPLAY=:1可连接 → 有界面Vivaldi使用独立运行时资料载入保存凭据 → 打开官网/chat/且主页面HTTP200 → 保持窗口供现场操作；浏览器退出后清理资料
复测 := 人工完成网页图片拖动验证 → 同一浏览器续接请求收到回复分块及结束事件 → 网页单次聊天成功
复测 := 保存Cookie、刷新六项Cookie、当前浏览器完整Cookie分别从Node发送 → 三次均返回doubao_risk_control/403；不保存测试凭据
诊断边界 := 浏览器实际请求另含动态a_bogus和更多字段；一次后续网页请求仍报STREAM_ERROR；不能由Cookie对照推定唯一风控原因或长期恢复
诊断结论 := 当前Node文字Chat仍被拒绝；语音端点成功不推导文字端点成功；具体风控条件未知
诊断边界 := 移植凭据的隔离Vivaldi实例不等同于用户日常浏览器中的实时登录会话；HTTP200不等同于聊天成功
新增定义 := DisplayChatError { type, action, requestId, text }；本轮相关显示端集合
操作流程 := 全新豆包会话实际请求 → response.created 后 response.failed/doubao_risk_control → 说明无需旧会话引用也可触发安全验证
操作流程 := 从持久化记录选 ready 旧豆包会话 → 克隆 nativeState → 确认请求 client_meta.conversation_id 等于原保存值且 need_create_conversation=false → 实际上游仍返回 doubao_risk_control/403；不得把探测失败写回旧记录
诊断边界 := Node Axios 复用保存的 Cookie/CSRF/nodeProfile 并生成请求参数；官网当前浏览器 fetch 使用自己的实时登录上下文；同一 URL/相似正文不证明两者请求环境相同
诊断结论 := 新旧会话都 403 → 排除仅因旧引用不存在；缺少上游判定字段 → 不猜测是资料过期、环境指纹还是协议变化中的哪一种
操作流程 := 普通聊天失败 → 保持控制端 chatResponse 错误 → 取语音来源或指定的在线显示端 → 仅向相关显示端送公开错误文字
操作流程 := 显示端收到错误 → 以醒目弹窗显示，不隐藏于聊天窗；保持已有显示端聊天窗的 chatResponse 错误提示
操作流程 := 旧请求错误晚于新回复 → 校验请求 ID 与当前轮次，不覆盖新回复
验证 := 新旧会话均已真实复现风控；后续显示端改动需覆盖语音来源定向、控制端指定显示端、无目标、不相关显示端、迟到错误、显示端聊天窗已有错误
状态 := 真实请求和代码链路已核对；运行逻辑待项目规则要求的方案确认
```

## Responses 已开始的 SSE 流返回上游错误（2026-10-18）

```text
已有声明 := Chat2API代理写出Responses事件流；Responses客户端解析response.failed；聊天服务按错误码决定是否重建上游会话
新增定义 := 公开错误 { statusCode, code, message }；流阶段 { 尚未发送响应头, 已发送事件, 客户端已关闭 }
操作流程 := 上游流正常结束 → 写出完成事件与[DONE]
操作流程 := 上游流在已发送事件后报错且客户端仍连接 → 规范化错误 → 写出response.failed并结束HTTP流，不写[DONE]
操作流程 := 上游流在响应头发送前报错 → 保持现有JSON错误响应
操作流程 := 客户端已关闭 → 停止写入，保留取消语义
操作流程 := Responses客户端收到response.failed → 取事件中的原始错误码与HTTP状态 → 交给现有会话恢复判断
操作流程 := 代理记录失败阶段、错误码和状态，不记录请求正文与凭据
验证 := 流开始后上游会话失效、其他业务错误、正常完成、客户端主动关闭
现场观察 := 本机重启后真实请求返回豆包安全验证固定错误 doubao_risk_control / 403 → 对应已开始的流错误码可见；官网验证后的恢复仍待验收
操作流程 := 用户收到一次性验证码 → 在已有官网验证页面输入；选择doubaochat手动账号 → 填完整网页Cookie；文字聊天缺nodeProfile → 使用同账号登录流程采集并保存；Token字段不作为豆包验证码输入通道
诊断边界 := 本地Responses引用不存在 → 404；豆包续接状态不确定/身份冲突 → 409；豆包安全验证 → 403；仅凭403不判定是否携带旧会话ID
```

## Responses 流式连接中断恢复（2026-10-18）

```text
已有声明 := ResponsesClient.stream 的 SSE 事件回调；streamResponsesWithRecovery 的旧引用重建；本地会话历史
新增定义 := 连接中断错误集合 { ECONNRESET, EPIPE, ETIMEDOUT, responses_stream_interrupted }
新增定义 := Responses 完成标记 { response.completed, [DONE] }
操作流程 := HTTP 2xx 流接收完成标记 → 结束本轮；无完成标记即关闭 → 报连接提前结束
操作流程 := 流请求断连或旧引用失效 → 如果携带旧引用，清除该上游引用并保留本地历史
操作流程 := 尚未向客户端输出正文 → 基于本地完整历史建立新上游会话，短暂退避后最多重试一次
操作流程 := 已经输出正文 → 不重发本轮，报告错误；下一轮以完整本地历史新建上游会话
操作流程 := 鉴权、参数、业务错误 → 原样返回；重试再次失败 → 返回错误，不循环重试
验证 := 建连前 socket hang up、SSE 无终止标记、已有部分正文、无引用首轮、旧引用续接和完成后关闭
```

## 豆包失效会话自动恢复（2026-10-17）

已有声明：Responses会话引用；Responses请求；Responses流式请求；聊天历史；豆包错误码。

新增定义：可重建错误集合包含会话引用不存在和 `doubao_session_uncertain`；流式正文已输出标记。

```text
当前聊天消息 + 当前会话历史 → 构造完整 Responses 输入
有效会话引用 → 只发送当前输入和上次响应引用
续接返回可重建错误且存在旧引用 → 清除旧引用及其持久化状态
非流式请求 → 使用完整输入发起一次无引用的新会话请求
流式请求且正文尚未输出 → 使用完整输入发起一次无引用的新会话请求
流式请求且正文已经输出 → 本轮报告失败，下一轮使用完整输入建立新会话
新会话成功 → 保存新的响应引用，继续使用原控制端会话及其历史
新会话仍失败或错误不属于可重建集合 → 返回错误，不再重试
```

豆包上游会话位置不确定时只重建上游会话；控制端会话 ID、显示历史和已完成消息不变。恢复只执行一次，避免输出重复和无限请求。

## 概述

聊天系统支持群聊和私聊模式，统一管理所有角色（系统、AI助手、显示端、控制端）的聊天记录。

## 数据结构

### 聊天记录

```javascript
{
  id: string,           // 唯一标识，时间戳
  timestamp: number,    // 消息时间戳
  role: string,         // 角色: 'system' | 'assistant' | 'display' | 'control'
  name: string,         // 名字: 系统名/助手名/显示端名/控制端名
  ip: string,           // IP地址（显示端/控制端）
  content: string,      // 消息内容
  reasoning?: string,   // 模型 <think>/<thinking> 标签内正文；仅控制端折叠展示
  speech?: string,      // 去除 think 标签、保持模型输出顺序的播报文本
  mode: string,         // 模式: 'group' | 'private'
  target: string,       // 私聊对象（私聊模式）
  sessionId: string,    // 会话ID（私聊多会话支持）
  displayId: string     // 关联的显示端ID
}
```

`reasoning` 和 `speech` 为可选兼容字段。旧历史没有这些字段时，控制端只显示 `content`，回放 TTS 也只播 `content`。reasoning 不进入后续 LLM 上下文。

### 会话状态

```javascript
{
  mode: string,             // 当前模式: 'group' | 'private'
  privateTarget: string,    // 当前私聊对象
  privateSessionId: string, // 当前私聊会话ID（默认 'default'）
  playOnControl: boolean,   // 是否在控制端播放语音
  controlName: string,      // 控制端名字
  displayNames: {}          // 显示端名字映射 { displayId: name }
  commandMode: boolean      // 是否开启指令模式（新增，持久化到 config.json）
  sessions: {}              // 会话元数据 { "小爱": [{ id, name, createdAt }] }
}
```

### 自定义指令

```javascript
{
  commands: {
    "关键词": ["指令1", "指令2", "指令3"]
  }
}
```

### AI助手配置

```javascript
{
  defaultName: string,
  assistants: [{
    id: string,
    name: string,
    template: string,
    enabled: boolean
  }]
}
```

### LLM 配置管理 (多配置切换)

```javascript
{
  activeProfile: string,        // 当前激活的配置名
  llmProfiles: [{               // LLM 配置列表
    name: string,               // 配置名称（唯一标识）
    protocol: string,            // 'openai-responses' | 'openai-completions'
    apiUrl: string,             // Chat Completions API 地址；Responses 模式复用其服务基址
    model: string,              // 模型名称
    maxTokens: number,          // 最大 token 数
    temperature: number,        // 温度参数
    apiKey: string,             // API 密钥（可选）
    promptFormat: string       // 消息格式: 'openai'（标准数组）| 'raw'（纯文本 System:/User:/AI:）
  }]
}
```

配置存储在 config.json 的 chat 段。`protocol`、`apiUrl`、`apiKey` 随当前 `llmProfiles[]` 保存；`openai-responses` 将当前 profile 的 Chat Completions API URL 去掉 `/chat/completions` 后请求 `/responses`，两种协议共用当前 profile 的 API Key。全局聊天配置不再保存 Responses 地址或密钥。

### 聊天传输配置伪代码

```text
默认 profile:
    protocol = 'openai-responses'
    apiUrl = 默认 Chat Completions API URL
    apiKey = ''

loadConfig():
    请求 GET /api/chat/config
    如果返回成功:
        同步 systemPrompt 和 agentBackend
    请求 GET /api/chat/profiles
    同步 llmProfiles 和 activeProfile

showConfig():
    填充 systemPrompt 和 agentBackend
    profile 编辑器填充 protocol、Chat Completions API URL 和 API Key

saveConfig():
    仅读取全局聊天级字段
    globalPatch = pickGlobalChatConfig({ systemPrompt, agentBackend, ... })
    POST /api/chat/config { globalPatch }
    服务端只持久化 globalPatch，并保留当前 config.chat.llmProfiles 和 activeProfile
    成功后只使用服务端权威 config 中的全局字段更新本地状态
    不将返回的 llmProfiles 合并回下一次外部保存请求

pickGlobalChatConfig(input):
    只保留 agentBackend、codexProxy、apiUrl、model、maxTokens、temperature、apiKey、contextCount、systemPrompt、promptFormat
    丢弃 llmProfiles、activeProfile、mode、backend 和其他 profile 字段

saveProfile():
    读取并规范化 protocol、apiUrl、apiKey 和其他 profile 字段
    POST /api/chat/profiles { profiles }
    以服务端返回的 profile 列表更新本地配置

chat(userMessage):
    读取当前 activeProfile
    如果 profile.protocol == 'openai-responses':
        responsesBaseUrl = 去掉 profile.apiUrl 的 '/chat/completions' 后缀
        请求 responsesBaseUrl + '/responses'，Authorization 使用 profile.apiKey
    否则:
        请求 profile.apiUrl（Chat Completions），Authorization 使用 profile.apiKey
```

## 核心模块实现

### 语音修复模式

```text
显示端语音“进入修复模式” -> 服务端等待密码
密码正确 -> 校验 config.repairMode.role 在 aiRoles.list() 中 -> 标记修复会话活动
修复会话文本 -> 暂存原文 -> 要求确认
确认 -> aiRoles.chat(config.repairMode.role, 原文, callbacks)
取消/退出/断开/超时 -> 清理修复状态
修复活动期间 -> 普通 TTS 下发被统一出口抑制，修复响应带 allowRepairModeTts 放行
```

### src/external/llm/llm-service.js

```
常量:
    HISTORY_DIR: ~/.config/aasc-user  (USER_CONFIG_DIR)
    HISTORY_FILE_BASE: 'chat-history'
    SESSION_FILE: ~/.config/aasc-user/chat-session.json
    COMMANDS_FILE: ~/.config/aasc-user/chat-commands.json
    MAX_HISTORY_PER_SESSION: 100

变量:
    chatConfig: 聊天配置
    chatHistories: 按会话分组的消息历史 { 'group': [], 'private:妲己': [], ... }
    chatSession: 会话状态
    chatCommands: 自定义指令
    chatTemplates: 聊天模板
    llmProfiles: LLM 配置列表
    activeProfile: 当前激活的配置名

辅助函数:
    sessionKey(mode, target, sessionId):
        私聊且有 target → 'private:{target}:{sessionId || "default"}'
        否则 → 'group'

init(config):
    加载聊天配置
    如果 config.llmProfiles 存在:
        设置 llmProfiles = config.llmProfiles
    否则:
        从现有 chatConfig 创建默认 profile
    如果 config.activeProfile 有效:
        调用 applyProfile(config.activeProfile)
    否则:
        使用第一个 profile 或 'default'
    加载聊天历史
    加载会话状态
    加载自定义指令
    加载聊天模板

applyProfile(name):
    查找 llmProfiles 中名为 name 的 profile
    如果找到:
        更新 chatConfig 的当前运行时字段
        设置 activeProfile = profile.name

getConfig():
    返回 chatConfig 副本

pickGlobalChatConfig(input):
    只复制全局聊天字段
    丢弃 llmProfiles、activeProfile 以及 profile 协议、地址、模型、密钥

setConfig(newConfig):
    更新 chatConfig 字段
    如果 newConfig.llmProfiles 存在:
        更新 llmProfiles
    如果 newConfig.activeProfile 存在:
        调用 applyProfile(newConfig.activeProfile)
    返回 chatConfig

getProfiles():
    返回 llmProfiles 副本

setProfiles(profiles):
    设置 llmProfiles = profiles
    如果 activeProfile 不在列表中:
        使用第一个 profile
    调用 applyProfile(activeProfile)
    返回 llmProfiles

switchProfile(name):
    查找名为 name 的 profile
    如果找到:
        调用 applyProfile(name)
        返回 true
    返回 false

getActiveProfile():
    返回 activeProfile

getProfileByName(name):
    返回指定 profile 的副本或 null

chat(userMessage, options, callbacks):
    读取 activeProfile 的 protocol、apiUrl、apiKey 和模型参数
    按 profile.protocol 调用 Responses 或 Chat Completions API
    其余逻辑不变

chatStream(userMessage, options, callbacks):
    读取 activeProfile 的协议、地址和密钥进行流式调用
    其余逻辑不变
    加载聊天配置
    加载聊天历史
    加载会话状态
    加载自定义指令
    加载聊天模板

loadHistory():
    扫描 HISTORY_DIR 下所有 chat-history*.json 文件
    逐个读取、解析 JSON、合并到 chatHistory
    按 timestamp 排序
    如果无任何文件: 返回空数组

saveHistory():
    按会话分组 chatHistory:
        group 消息 → chat-history.json
        私聊角色 X 的消息 → chat-history-X.json
    逐个写入对应文件
    清理已不存在的会话对应的历史文件

loadSession():
    读取 SESSION_FILE
    返回默认值如果文件不存在

saveSession():
    序列化 chatSession
    写入 SESSION_FILE

mergeSessionEntries(existing, incoming):
    按 id 合并两个会话列表
    incoming 只有已有 id 的字段更新，不删除 existing 中未出现的条目
    返回去重后的会话列表

recoverSessionsFromHistory(target, sessions):
    保留 sessions 中已有条目
    扫描 chatHistories 中 mode='private' 且 target 匹配的消息
    对历史出现但元数据缺失的 sessionId 添加恢复条目
    恢复条目名称优先使用已知名称，否则使用 sessionId
    确保 default 会话存在
    返回恢复后的列表

loadCommands():
    读取 COMMANDS_FILE
    返回默认值如果文件不存在

saveCommands():
    序列化 chatCommands
    写入 COMMANDS_FILE

addMessage(data):
    创建消息记录，包含 sessionId:
        sessionId: data.sessionId || chatSession.privateSessionId || 'default'
    按 sessionKey(msg.mode, msg.target, msg.sessionId) 推入 chatHistories
    调用 trimHistory()
    调用 saveHistory()
    返回消息记录

getHistory():
    合并 chatHistories 所有会话的消息
    按 timestamp 排序后返回

clearHistory(options):
    校验 mode=group，或 mode=private 且同时存在 target/sessionId
    私聊只删除 target + sessionId 对应的历史，不删除同一助手其他会话
    群聊只删除群聊范围的历史
    清空前创建历史备份
    标记受影响历史文件并调用 saveHistory()
    在 Responses 续接引用中匹配同一 mode、target、sessionId 的所有 profile/template 键
    删除匹配引用并保存引用文件；其他会话的续接引用保持可用
    后续模型请求使用清空后的本地历史创建新上游会话，不携带旧 previous_response_id 或 conversation
    返回 getHistory()

deleteConversationRound(messageId, options):
    在 activeProfile 和 options.mode/target/sessionId 对应历史中查找 messageId
    仅接受用户消息或旧式同时包含 user/assistant 的记录
    如果是用户消息:
        删除该消息
        如果下一条仍属于同一会话且 role == 'assistant'，同时删除下一条
    如果是旧式 user/assistant 记录:
        删除该条记录
    调用 saveHistory()
    通知 Pi Runtime 重置相同 profile/template/conversation 的内存会话
    返回 { success, history: getHistory() }

trimHistory():
    对 chatHistories 中每个会话:
        如果超过 MAX_HISTORY_PER_SESSION:
            截断至最近 MAX_HISTORY_PER_SESSION 条

setMode(mode, target):
    设置 chatSession.mode = mode
    如果 mode === 'private':
        设置 chatSession.privateTarget = target
    否则:
        清空 chatSession.privateTarget
    调用 saveSession()

setSession(session):
    更新模式、目标、当前会话和播放设置
    如果 session.sessions 存在:
        按 target 调用 mergeSessionEntries()
        不用不完整客户端快照删除服务端已有会话
    调用 saveSession()

getMode():
    返回 chatSession.mode 和 chatSession.privateTarget

setPlayOnControl(enabled):
    设置 chatSession.playOnControl = enabled
    调用 saveSession()

getPlayOnControl():
    返回 chatSession.playOnControl

loadTemplates():
    读取 TEMPLATES_FILE
    解析 JSON
    如果文件不存在:
        使用 DEFAULT_TEMPLATES 作为默认模板
        调用 saveTemplates() 保存
    如果解析失败:
        使用 DEFAULT_TEMPLATES

saveTemplates():
    将 chatTemplates 写入 TEMPLATES_FILE

getTemplates():
    返回 chatTemplates 副本

setTemplates(templates):
    设置 chatTemplates = templates
    调用 saveTemplates()
    返回模板列表

addTemplate(template):
    查找是否存在同名模板
    如果存在:
        更新 content 和 updatedAt
    否则:
        创建模板对象 { id: name, name, content, createdAt }
        添加到 chatTemplates
    调用 saveTemplates()
    返回模板列表

removeTemplate(name):
    从 chatTemplates 删除指定名字的模板
    调用 saveTemplates()
    返回模板列表

getTemplateByName(name):
    查找并返回指定名字的模板
    用于私聊时匹配系统提示词

setCommands(commands):
    如果 commands 包含 commands 字段:
        设置 chatCommands.commands = commands.commands
    否则:
        设置 chatCommands.commands = commands
    调用 saveCommands()

getCommands():
    返回 chatCommands.commands

addCommand(keyword, actions):
    设置 chatCommands.commands[keyword] = actions
    调用 saveCommands()

removeCommand(keyword):
    删除 chatCommands.commands[keyword]
    调用 saveCommands()

辅助函数:
    estimateTokens(text):
        粗略估算 token 数: Math.ceil(text.length / 2)

    trimHistoryToBudget(recentHistory, budget):
        计算所有历史条目的 token 数
        如果总 token 超出 budget:
            从最旧的条目开始逐条删除，直到 ≤ budget
        返回修剪后的数组

buildMessages(userMessage, options):
    inputBudget = maxTokens（作为上下文上限）
    计算固定部分（system + template + 当前消息）的 token 数
    历史可用 token = inputBudget - 固定部分
    获取历史消息后调用 trimHistoryToBudget() 按 token 预算修剪
    根据 chatConfig.promptFormat 选择输出格式:
        'openai'（默认）:
            构建标准 messages 数组 [{role, content}, ...]
        'raw':
            构建纯文本 prompt: System:...\nUser:...\nAI:...

chat(userMessage, options, callbacks):
    调用 buildMessages()
    发送请求到AI API
    处理响应
    调用 addMessage() 添加用户消息
    调用 addMessage() 添加助手消息
    返回结果

chatStream(userMessage, options, callbacks):
    流式调用AI API
    每收到一个chunk:
        追加到 pendingText
        调用 callbacks.onChunk()
        用 splitIntoSentences() 拆分 pendingText:
            分句规则: 句末标点(。！？.!?～~…)、或逗号(，,)累积≥4个
            如果有 ≥2 个句子:
                发出前 n-1 个完整句子（调用 onSentence）
                仅保留最后一个（可能不完整）片段
    完成后:
        若 pendingText 还有剩余内容，发出（调用 onSentence）
        调用 addMessage()
    调用 callbacks.onComplete()

### 普通 LLM WebSocket 流式回包

```text
控制端 sendMessage():
    requestId = 生成本次请求唯一标识
    发送 chatMessage(requestId, content, mode, target)
    创建 streamingContent 临时节点

服务端 handleChatMessage(options):
    读取 requestId = options.requestId
    调用 chat.chatStream(content, ...):
        onChunk(chunk, fullMessage):
            sendToControl({ type: 'chatChunk', requestId, chunk, message: fullMessage })
        onComplete(fullMessage, history):
            保存助手历史
            sendToControl({ type: 'chatResponse', requestId, success: true, message: fullMessage, history })
        onError(error):
            sendToControl({ type: 'chatResponse', requestId, success: false, error })

控制端 WebSocket:
    收到 chatChunk/chatResponse
    仅当 data.requestId === Chat.activeRequestId 时更新当前流式节点
    请求号匹配时立即更新文本和滚动位置，不依赖刷新页面重新加载历史
```

### 控制端 Markdown 渲染

```text
ChatMarkdown.render(markdown):
    将输入转换为字符串并统一换行符
    按空行和块级标记解析:
        标题 -> h1-h6
        无序/有序列表 -> ul/ol/li
        引用 -> blockquote
        表格 -> table/thead/tbody
        三个反引号代码块 -> pre/code
        分隔线 -> hr
        其他连续文本 -> p
    行内解析:
        代码行 -> code
        粗体/斜体/删除线 -> strong/em/del
        链接 -> 先校验协议，再生成带 noopener noreferrer 的 a
        其他文本 -> HTML 转义
    返回只包含渲染器白名单标签的 HTML 字符串

控制端 Chat.renderHistory():
    读取历史消息 content/user/assistant 字段
    调用 ChatMarkdown.render(content)
    将结果写入聊天气泡

控制端 Chat.showStreamingMessage(userMessage):
    调用 ChatMarkdown.render(userMessage) 渲染用户临时消息

控制端 Chat.handleChunk(data):
    校验 requestId 匹配当前请求
    调用 ChatMarkdown.render(data.message) 更新助手流式消息
    追加流式光标

控制端 Chat.handleResponse(data):
    校验 requestId 匹配当前请求
    调用 ChatMarkdown.render(data.message) 固化助手最终消息
    保留原有历史写入、语音播放和失败提示逻辑
```

`src/apps/web-mediacenter/ui/public/js/chat-markdown.js` 使用原生 JavaScript 实现，避免控制端依赖 CDN 或前端构建流程；`upload.html` 必须在 `chat.js` 之前加载该渲染器。

onSentence 外部使用注意事项:
    onSentence 内部调用 tts.generateTTS() 是异步的
    必须用 ttsQueue 链式调用保证 TTS 生成与音频发送顺序
    即: ttsQueue = ttsQueue.then(() => generateTTS(sentence))
    防止句子2 的 TTS 先于句子1 完成导致播放顺序错乱
```

### src/apps/web-mediacenter/modules/voice/voice-command-app-service.js 更新

```
变量:
    searchHistory: 搜索历史数组
    pendingConfirmations: 待确认操作 Map
    assistantConfig: AI助手配置
    displayClients: 显示端客户端引用
    sendToDisplay: 发送消息到显示端函数
    broadcastToControls: 广播到控制端函数

现有函数:
    init(config):
        初始化助手配置
        加载搜索历史
    
    setClients(clients, sendFunc, broadcastFunc):
        设置客户端引用和通信函数
    
    parseTimeExpression(text):
        解析时间表达式:
            - "X分钟后" -> 相对时间
            - "X秒后" -> 相对时间
            - "X小时后" -> 相对时间
            - "X点X分" -> 绝对时间
        返回 { targetTime, timeDescription }
    
    parseRepeatRule(text):
        解析重复规则:
            - "每天" -> daily
            - "每周" -> weekly
            - "每月" -> monthly
            - "每年" -> yearly
            - 默认 -> once
    
    extractReminderContent(text):
        提取提醒内容，移除时间表达式和重复规则
    
    handleReminderCommand(text, displayId):
        解析时间和重复规则
        生成确认文本
    创建待确认记录 (30秒过期)
        生成 TTS 语音播放确认
        发送确认弹窗到显示端
    超时不自动确认，直接清理待确认记录
    
    executeReminderConfirmation(confirmationId, confirmed):
        如果确认: 调用 reminder.addReminder()
        删除待确认记录
    
    handleCancelCommand(text, displayId):
        取消待确认操作
        返回是否成功取消
    
    handleTimeAnnounceCommand(text, displayId):
        如果包含 "关闭报时": 关闭报时功能
        如果包含 "开启报时": 开启报时功能
        否则: 立即报时
    
    handleSearchCommand(text, displayId):
        提取搜索关键词
        语音播放 "正在搜索..."
        调用 performSearch(query) 执行搜索
        保存搜索历史
        广播搜索历史到控制端
        语音播放搜索结果
    
    performSearch(query):
        使用 axios 请求 Bing 搜索
        使用 cheerio 解析 HTML
        尝试获取 AI 回答 (#b_pole)
        否则获取第一个搜索结果
        返回搜索结果
    
    findAssistant(name):
        在 assistants 中查找匹配的助手
        如果没找到: 返回默认助手
    
    processVoiceCommand(text, displayId, callbacks):
        处理语音命令入口:
            // 指令模式检查（新增）
            if chatSession.commandMode == true:
                if chatSession.mode == "private":
                    if text in ["退出私聊", "退出"]:
                        调用 setMode('group', null)
                        添加系统消息 '已退出私聊模式'
                        追加广播 privateMode/groupMode 到控制端
                        返回空（命令已被处理）
                    else:
                        assistant = findAssistant(session.privateTarget)
                        return { type: 'chat', message: text, systemPrompt: assistant.template }
                
                if text 包含 assistantConfig.defaultName:
                    message = text.replace(defaultName, '').trim()
                    if message:
                        return { type: 'chat', message, systemPrompt: defaultAssistant.template }
                    else:
                        return
                
                // 非内置命令且无助手名字 → 忽略
                if 不是任何内置命令关键词:
                    return
            
            1. 检查系统指令
            2. 检查取消命令
            3. 检查静音/取消静音命令
            4. 检查今日/明日提醒命令
            5. 检查提醒命令
            6. 检查报时命令
            7. 检查天气命令 (传递 callbacks)
            8. 检查搜索命令
            9. 检查播放命令 (传递 callbacks)
            10. 检查播放选择 (第几个)
            11. 检查助手名字
            12. 默认返回聊天
        
        callbacks 参数说明:
            onResult(text): 成功时调用，用于发送结果到控制端
            onError(text): 失败时调用，用于发送错误消息到控制端

新增函数:
    handleSystemCommand(text, displayId):
        处理系统指令:
        
        私聊模式检查:
            如果 session.mode === 'private':
                如果 text === '退出私聊':
                    调用 setMode('group', null)
                    添加系统消息 '已退出私聊模式'
                    返回 true
                
                如果 text === '系统' 或 text 以 '系统' 开头:
                    提取实际命令 (去掉 '系统' 前缀)
                    递归调用 handleSystemCommand(实际命令)
                
                返回 false (私聊模式不响应其他系统命令)
        
        如果 text === '系统':
            调用 showHelp() 显示 HTML 弹窗
            返回 true
        
        如果 text 以 '私聊' 开头:
            提取助手名字
            检查助手是否存在
            返回 { type: 'privateMode', target: name }
        
        如果 text === '退出私聊':
            返回 { type: 'groupMode' }
        
        检查自定义指令:
            遍历 chatCommands.commands
            如果 text 匹配关键词:
                返回 { type: 'commands', keyword, actions: [...] }
        
        返回 null (不是系统指令)

    handleWeatherCommand(text, displayId, callbacks):
        处理天气查询:
        
        提取城市名称:
            移除 "天气"、"今天"、"明天"、"后天" 等关键词
        
        调用 wttr.in API 获取天气:
            URL: https://wttr.in/{city}?format=j1&lang=zh
            超时: 10秒
        
        解析天气数据:
            cityName = data.nearest_area[0].areaName[0].value
            temp = data.current_condition[0].temp_C
            weather = data.current_condition[0].lang_zh[0].value
            humidity = data.current_condition[0].humidity
        
        生成天气文本:
            "{cityName}当前天气：{weather}，温度{temp}度，湿度{humidity}%"
        
        发送结果:
            如果 callbacks.onResult 存在:
                调用 callbacks.onResult(weatherText)
            否则如果 displayId 存在:
                生成 TTS 音频
                发送到显示端:
                    type: 'voiceCommand'
                    action: 'weatherResult'
                    text: weatherText
                    audioUrl: '/uploads/tts/{fileName}'
        
        错误处理:
            如果请求失败:
                如果 callbacks.onError 存在:
                    调用 callbacks.onError('获取天气失败，请稍后再试')
                否则如果 displayId 存在:
                    生成错误语音发送到显示端:
                        type: 'voiceCommand'
                        action: 'response'
                        text: errorText
                        audioUrl: '/uploads/tts/{fileName}'
    
    handlePlayCommand(text, displayId, callbacks):
        处理播放媒体命令:
        
        提取文件名:
            移除 "播放" 关键词
        
        如果文件名为空:
            生成提示 "请问您要播放什么文件？"
            如果 callbacks.onResult 存在:
                调用 callbacks.onResult(responseText)
            否则发送到显示端
            返回
        
        搜索媒体文件:
            调用 searchMediaFiles(fileName)
        
        如果没有匹配:
            生成提示 "没有找到名为'{fileName}'的文件"
            如果 callbacks.onResult 存在:
                调用 callbacks.onResult(responseText)
            否则发送到显示端
            返回
        
        如果只有一个匹配:
            生成提示 "正在播放{file.name}"
            如果 callbacks.onResult 存在:
                调用 callbacks.onResult(responseText)
            否则发送语音到显示端
            发送媒体到显示端:
                type: 'media'
                url: file.url
                mediaType: file.mediaType
                name: file.name
        
        如果有多个匹配:
            生成选择提示 "找到N个匹配的文件：1.xxx，2.xxx。请说第几个来选择"
            保存待确认信息到 pendingConfirmations
            如果 callbacks.onResult 存在:
                调用 callbacks.onResult(responseText)
            发送选择列表到显示端
    
    handlePlaySelection(confirmationId, selection, displayId):
        处理播放选择:
        
        获取待确认信息:
            从 pendingConfirmations 获取
        
        验证选择序号:
            index = selection - 1
            如果 index 超出范围: 返回 false
        
        获取选中的文件:
            file = confirmation.data.matches[index]
        
        生成播放提示:
            responseText = "正在播放{file.name}"
        
        处理语音提示:
            如果 confirmation.callbacks.onResult 存在:
                调用 callbacks.onResult(responseText)
            否则发送语音到显示端
        
        发送媒体到显示端:
            type: 'media'
            url: file.url
            mediaType: file.mediaType
            name: file.name
        
        返回 true

    executeCommands(actions, displayId, callbacks):
        执行指令组合:
        
        遍历 actions:
            如果 action === '今天天气':
                调用 handleSearchCommand('搜索今天天气', displayId)
            
            如果 action === '今日提醒':
                获取今日提醒列表
                生成提醒文本
                TTS播放
            
            如果 action 以 '搜索' 开头:
                调用 handleSearchCommand(action, displayId)
            
            如果 action 包含 '提醒':
                调用 handleReminderCommand(action, displayId)
            
            如果 action 包含 '报时':
                调用 handleTimeAnnounceCommand(action, displayId)
            
            其他:
                作为聊天消息处理
                调用 callbacks.onChat(action)

修改:
    processVoiceCommand(text, displayId):
        先检查系统指令:
            result = handleSystemCommand(text, displayId)
            如果 result:
                返回 result
        继续现有逻辑
```

## 前端模块实现

### public/js/chat.js 重构

```
const Chat = {
    history: [],
    session: {
        mode: 'group',
        privateTarget: null,
        playOnControl: false
    },
    commands: {},
    assistants: [],
    isLoading: false,
    isListening: false,
    recognition: null,
    voiceParts: [],
    
    init():
        调用 loadHistory()
        调用 loadSession()
        调用 loadCommands()
        调用 loadAssistants()
        调用 loadConfig()
        调用 initVoiceRecognition()
        调用 render()
    
    onWebSocketOpen():
        WebSocket 连接成功后调用
        重新调用 loadHistory()
        重新调用 loadSession()
        重新调用 loadCommands()
        确保数据在连接成功后正确加载
    
    loadSession():
        请求 GET /api/chat/session
        更新 this.session
    
    saveSession():
        请求 POST /api/chat/session
        只发送模式、目标、当前会话和播放设置
        不发送 sessions 元数据，避免尚未加载完成的空快照覆盖服务端列表
    
    loadCommands():
        请求 GET /api/chat/commands
        更新 this.commands

    loadConfig():
        请求 GET /api/chat/config
        更新 this.config.systemPrompt、agentBackend
        不从全局配置读取 protocol、responsesBaseUrl、responsesApiKey

    showConfig():
        打开聊天设置弹窗
        填充 systemPrompt、agentBackend
        加载 LLM profile 列表

    saveConfig():
        仅保存全局聊天级字段
        POST /api/chat/config 保存全局聊天配置
        服务端先筛选允许的全局聊天字段
        调用 chat.setConfig(globalPatch)
        保存 config.chat 时合并 globalPatch，保留原有 llmProfiles 和 activeProfile
        返回完整权威 config 供展示，但客户端只回填全局字段
    
    saveCommands():
        请求 POST /api/chat/commands
        发送 this.commands
    
    loadAssistants():
        请求 GET /api/chat/assistants
        更新 this.assistants
    
    setMode(mode, target):
        this.session.mode = mode
        this.session.privateTarget = target
        调用 saveSession()
        调用 render() 刷新整个界面和消息列表
    
    togglePlayOnControl():
        this.session.playOnControl = !this.session.playOnControl
        调用 saveSession()
        更新UI
    
    render():
        渲染左侧页签:
            群聊页签，并绑定 click -> setMode('group', null)
            各助手私聊页签 (从模板列表生成)
            各工作 AI 角色页签 (从角色列表生成)
        渲染聊天主区域:
            头部: 标题 + 模式指示 + 操作按钮
            消息区域: 聊天记录列表
            输入区域: 语音按钮 + 输入框 + 发送按钮
            底部: 播放位置选项
        调用 renderHistory()
        调用 renderModeIndicator()
        注: 已移除模板下拉框，改用左侧页签切换
    
    renderModeIndicator():
        modeText = ''
        如果 session.commandMode == true:
            modeText += '[指令模式] '
        如果 session.mode === 'group':
            modeText += '群聊'
        如果 session.mode === 'private':
            modeText += '私聊({session.privateTarget})'
        如果 session.mode === 'role':
            modeText += '工作组({session.roleTarget})'
        显示 "当前模式: {modeText}"
        如果 session.mode === 'private':
            添加 "退出私聊" 按钮
        如果 session.mode === 'role':
            添加 "退出工作组" 按钮

    群聊页签点击:
        调用 setMode('group', null)
        清空 privateTarget、roleTarget 和 privateSessionId
        刷新群聊历史和模式指示
    
    addSystemMessage(content):
        使用 toast 提示显示系统消息
        不再添加到聊天历史
    
    renderHistory():
        创建 indexedHistory = history.map((item, index) => ({ item, originalIndex: index }))
        如果是私聊模式且有目标:
            过滤 indexedHistory: 只显示 mode='private' 且 target 匹配的消息
        否则:
            过滤 indexedHistory: 只显示 mode !== 'private' 的消息
        遍历过滤后的 indexedHistory
        使用 originalIndex 作为播放按钮的索引参数
        根据角色生成不同样式:
            system: 系统消息样式
            assistant: 
                如果是私聊消息 (mode='private' 且有 target):
                    显示 target 作为名字
                否则:
                    显示 name 或 '助手'
            display: 显示端消息样式，显示名字和IP
            control: 控制端消息样式，显示名字和IP
        每条消息添加时间戳
        助手消息添加播放按钮
    
    formatMessage(item):
        根据角色格式化:
            system: "系统: {content}"
            assistant: "{name}: {content}"
            display: "{name}({ip}): {content}"
            control: "{name}({ip}): {content}"
    
    sendMessage():
        获取消息内容
        初始化 displayMessage = message, sendMessage = message, multiHandlerKeywords = []
        
        如果是私聊模式:
            调用 handleSystemCommand(message)
            如果返回 true:
                清空输入框
                返回
        
        如果是群聊模式:
            调用 handleSystemCommand(message)
            如果返回 true:
                清空输入框
                返回
            
            检查多处理器关键词:
                调用 checkMultiHandlerKeywords(message)
                返回匹配的关键词列表
            
            遍历模板列表:
                如果消息以模板名字开头:
                    设置 templateTarget = 模板名字
                    sendMessage = 去掉助手名字前缀后的内容
                    如果 sendMessage 为空:
                        toast 提示进入私聊模式
                        返回
                    break
            如果没有匹配到助手名字且有模板:
                设置 templateTarget = 第一个模板的助手名字
        
        设置 isLoading = true
        更新发送按钮状态
        
        如果是群聊模式且有匹配的多处理器关键词:
            调用 executeMultiHandlers(message, multiHandlerKeywords)
            同时执行系统命令和发送给AI助手
        
        计算助手名字:
            如果是私聊模式且有 target:
                assistantName = target
            否则如果 templateTarget 存在:
                assistantName = templateTarget
            否则:
                assistantName = '助手'
        调用 showStreamingMessage(displayMessage, assistantName)
        发送 WebSocket 消息:
            type: 'chatMessage'
            content: sendMessage (发送给AI的内容，不含助手名字前缀)
            displayContent: displayMessage (显示和保存的内容，含助手名字前缀)
            mode: mode (私聊时为 'private'，群聊时为 'group')
            target: target (私聊时为助手名字，群聊时为 null)
            templateTarget: templateTarget (群聊时用于系统提示词)
            displayId: currentDisplayId
            playOnControl: this.session.playOnControl
    
    checkMultiHandlerKeywords(message):
        检查消息是否包含多处理器关键词:
        
        如果 message 包含 '天气' 且不是 (routing.weather == 'llm' 且 activeProfile.mode == 'agent' 且 activeProfile.backend == 'pi'):
            添加 'weather' 到关键词列表
        如果 message 包含 '提醒':
            添加 'reminder' 到关键词列表
        如果 message 包含 '报时' 或 '现在几点':
            添加 'time' 到关键词列表
        如果 message 包含 '搜索' 且不是 (routing.search == 'llm' 且 activeProfile.mode == 'agent' 且 activeProfile.backend == 'pi'):
            添加 'search' 到关键词列表
        遍历自定义指令关键词:
            如果 message 包含关键词:
                添加 'command:{keyword}' 到关键词列表
        
        返回关键词列表
    
    executeMultiHandlers(message, keywords):
        执行多个处理器:
        
        遍历关键词列表:
            如果是 'weather':
                调用 handleWeatherCommand(message)
            如果是 'reminder':
                调用 handleReminderCommand(message)
            如果是 'time':
                调用 handleTimeAnnounceCommand(message)
            如果是 'search':
                调用 handleSearchCommand(message)
            如果以 'command:' 开头:
                提取关键词
                获取对应的指令列表
                调用 executeCommands(actions)
    
    showStreamingMessage(userMessage, assistantName):
        显示用户消息
        显示助手消息占位符，助手名字使用 assistantName 参数
    
    handleSystemCommand(text):
        处理聊天框输入的系统指令:
        
        如果 text === '系统':
            调用 showHelp() 显示 HTML 弹窗
            返回 true
        
        如果 text 以 '私聊' 开头:
            提取助手名字
            如果名字存在:
                在模板列表中查找
                找到则进入私聊模式
            否则如果模板列表不为空:
                使用第一个模板作为默认助手
                进入私聊模式
            返回 true
        
        如果 text === '退出私聊':
            调用 setMode('group', null)
            添加系统消息
            返回 true
        
        检查自定义指令:
            遍历 commands.commands
            如果 text 匹配关键词:
                调用 executeCommands(actions)
                返回 true
        
        检查内置指令:
            包含 '提醒' -> handleReminderCommand(text), 返回 true
            包含 '报时' 或 '现在几点' -> handleTimeAnnounceCommand(text), 返回 true
            包含 '天气' -> handleWeatherCommand(text), 返回 true
            包含 '搜索' -> handleSearchCommand(text), 返回 true
            等于 '静音' 或 包含 '全部静音' -> handleMuteCommand(), 返回 true
            包含 '取消静音' 或 等于 '恢复音量' -> handleUnmuteCommand(), 返回 true
            包含 '今日提醒' 或 '今天提醒' -> handleTodayReminders(), 返回 true
            包含 '明日提醒' 或 '明天提醒' -> handleTomorrowReminders(), 返回 true
            包含 '播放' -> handlePlayCommand(text), 返回 true
        
        返回 false (不是系统指令，交给聊天处理)
    
    handlePlayCommand(text):
        处理播放媒体命令:
        
        检查显示端:
            如果 window.currentDisplayId 不存在:
                显示错误 "请先选择显示端"
                返回
        
        提取文件名:
            移除 "播放" 关键词
        
        如果文件名为空:
            显示提示 "请输入要播放的文件名"
            返回
        
        显示 "正在搜索: {fileName}"
        
        发送 voiceCommand 到服务端:
            type: 'voiceCommand'
            displayId: window.currentDisplayId
            text: text
            playOnControl: false
    
    handleMuteCommand():
        发送 { type: 'mute' } 到服务端
        显示 "正在静音所有显示端..."
    
    handleUnmuteCommand():
        发送 { type: 'unmute' } 到服务端
        显示 "正在取消静音..."
    
    handleTodayReminders():
        发送 { type: 'todayReminders', displayId: currentDisplayId } 到服务端
    
    handleTomorrowReminders():
        发送 { type: 'tomorrowReminders', displayId: currentDisplayId } 到服务端
    
    // 前端不再独立处理语音命令
    // 功能由服务器端统一处理，控制端仅展示识别文本

    setMode(mode, target):
        设置 this.session.mode = mode
        设置 this.session.privateTarget = target
        调用 render() 刷新界面
    
    executeCommands(actions):
        执行指令组合:
        
        遍历 actions:
            如果 action === '今天天气':
                调用 handleWeatherCommand('')
            如果 action === '今日提醒':
                调用 handleTodayReminders()
            如果 action 以 '搜索' 开头:
                调用 handleSearchCommand(action)
            如果 action 包含 '提醒':
                调用 handleReminderCommand(action)
            如果 action 包含 '报时':
                调用 handleTimeAnnounceCommand(action)
            其他:
                调用 sendVoiceMessage(action)
    
    handleTodayReminders():
        显示 "正在查询今日提醒..."
        发送 { type: 'getReminders' } 到服务端
        服务端查询今日提醒并播报
    
    handleWeatherCommand(text):
        处理天气查询:
        
        提取城市名称:
            移除 "天气"、"今天"、"明天"、"后天" 等关键词
            默认 "Beijing"
        
        显示 "正在查询{城市}天气..."
        发送 voiceCommand 到服务端
        服务端调用 wttr.in API 获取天气
        返回天气结果并播报
    
    handleChunk(data):
        更新流式消息内容
    
    handleResponse(data):
        完成流式消息
        更新历史记录
        调用 playMessage() 播报消息
    
    handleNewMessage(data):
        接收新消息
        添加到历史
        判断是否需要渲染:
            私聊模式: 消息的 target 匹配当前私聊对象且 mode='private'
            群聊模式: 消息的 mode !== 'private'
        如果需要渲染:
            更新UI
            调用 playMessage() 播报消息
    
    playMessage(indexOrData):
        获取消息内容
        如果是对象:
            content = data.content
            displayId = data.displayId
            playOnControl = data.playOnControl
        否则:
            从历史记录获取消息
            displayId = currentDisplayId
            playOnControl = this.session.playOnControl
        
        调用 playText(content, displayId, playOnControl)
    
    playText(text, displayId, playOnControl):
        播放文本到指定设备:
        
        如果 noInterruptMode 为 true 且 isListening 为 true:
            wasListeningBeforePlayback = isAlwaysListening
            调用 stopListening()
        
        发送 TTS 请求到服务器:
            type: 'tts'
            displayId: displayId
            action: 'play'
            text: text
            playOnControl: playOnControl
    
    playOnControlDevice(audioUrl, text):
        在控制端播放语音:
        
        添加到 audioQueue
        调用 processAudioQueue()
    
    processAudioQueue():
        如果 isPlayingAudio 或 audioQueue 为空:
            如果 audioQueue 为空:
                如果 noInterruptMode 且 wasListeningBeforePlayback 且非加载中且非播放中:
                    wasListeningBeforePlayback = false
                    延迟 500ms 后 startListening()
                否则如果 isAlwaysListening 且非 noInterruptMode:
                    延迟 500ms 后 startListening()
            返回
        
        isPlayingAudio = true
        从 audioQueue 取出音频
        创建 Audio 元素播放
        播放完成/失败后:
            isPlayingAudio = false
            递归调用 processAudioQueue()
    
    handlePlayOnControl(data):
        接收服务器发来的控制端播放音频:
        
        如果 noInterruptMode 为 true 且 isListening 为 true:
            wasListeningBeforePlayback = isAlwaysListening
            调用 stopListening()
        
        调用 playOnControlDevice(data.audioUrl, data.text)
    
    handleResponse(data):
        LLM 响应完成:
        
        isLoading = false
        
        如果 noInterruptMode 且 wasListeningBeforePlayback 且非 isPlayingAudio:
            wasListeningBeforePlayback = false
            延迟 3000ms 后（等待显示端 TTS 播放完成）:
                如果非 isPlayingAudio 且非 isListening:
                    startListening()
    
    showConfig():
        显示聊天设置弹窗:
            系统提示词 (textarea)
            LLM 服务器配置:
                配置列表 (profileSelector):
                    每个配置项显示: 名称、模型名
                    点击配置名切换 (switchProfile)
                    ✓ 当前 标识活跃配置
                    ✎ 编辑按钮 (editProfile)
                    ✕ 删除按钮 (deleteProfile)
                + 添加配置 按钮 (showAddProfile)
            配置编辑表单 (profileEditor):
                    配置名称 (input)
                    调用协议 (select)
                    Chat Completions API URL (input)
                    模型 (input)
                    最大 Tokens (number input)
                    温度 (number input, 0-2, step 0.1)
                    API Key (password input, 可选)
                    保存配置 按钮 (saveProfile)
                    取消 按钮 (cancelEditProfile)
        保存设置 按钮 (saveConfig) 仅保存 systemPrompt

    showAddProfile():
        清空编辑表单并将 protocol 默认设为 openai-responses
        显示配置编辑表单

    editProfile(name):
        根据 name 查找 profile
        填充编辑表单字段（含 protocol、apiKey）
        显示配置编辑表单

    cancelEditProfile():
        隐藏配置编辑表单

    saveProfile():
        验证必填字段 (name, protocol, apiUrl, model)
        Responses 模式将 apiUrl 规范化为对应的 Responses 服务基址，不单独读取全局地址或密钥
        如果 name 已存在 → 更新
        否则 → 新增
        请求 POST /api/chat/profiles { profiles }
        更新成功后刷新列表

    deleteProfile(name):
        confirm 确认
        从 profiles 列表中移除
        请求 POST /api/chat/profiles { profiles }
        更新成功后刷新列表

    loadProfiles():
        请求 GET /api/chat/profiles
        更新 this.profiles 和 this.activeProfile
        调用 renderProfileSelector()
    
    addCommand():
        获取关键词和指令列表
        调用 saveCommands()
        更新UI
    
    removeCommand(keyword):
        删除指令
        调用 saveCommands()
        更新UI
    
    clearHistory():
        获取当前模式 mode、privateTarget 和 privateSessionId
        如果 mode=private 且 privateTarget 为空:
            显示“当前私聊助手未就绪”并返回
        sessionId = privateSessionId 或 'default'
        显示确认对话框 (区分群聊/私聊)
        请求 POST /api/chat/clear
        发送 { mode, target, sessionId }
        解析 HTTP 和业务状态
        如果失败:
            显示服务端错误原因，不静默忽略
        否则:
            更新 this.history
            调用 renderHistory()
}
```

### public/js/websocket.js 更新

```
handleMessage(data):
    ...
    如果 data.type === 'chatMessage':
        调用 Chat.handleNewMessage(data)
    
    如果 data.type === 'chatMode':
        调用 Chat.setMode(data.mode, data.target)
    
    如果 data.type === 'systemMessage':
        调用 Chat.handleSystemMessage(data)
    
    如果 data.type === 'playOnControl':
        调用 Chat.playOnControl(data.text)
    
    如果 data.type === 'muteResult':
        调用 Chat.addSystemMessage(data.message)
    
    如果 data.type === 'muteState':
        显示静音状态消息
    
    // 新增: 指令模式/私聊模式同步
    如果 data.type === 'commandMode':
        设置 Chat.session.commandMode = data.enabled
        调用 Chat.renderModeIndicator() 更新 UI 显示
    
    如果 data.type === 'privateMode':
        调用 Chat.setMode('private', data.target)
    
    如果 data.type === 'groupMode':
        调用 Chat.setMode('group', null)

sendChatMessage(content, options):
    发送 {
        type: 'chatMessage',
        content: content,
        mode: options.mode,
        target: options.target,
        displayId: currentDisplayId,
        playOnControl: options.playOnControl
    }
```

## 服务端实现

### server.js 更新

```
WebSocket 消息处理:

如果 data.type === 'chatMessage':
    获取会话状态
    计算消息模式:
        messageMode = data.mode || session.mode
        messageTarget = messageMode === 'private' ? data.target : null
    添加用户消息到历史:
        content: data.displayContent || data.content (优先使用完整显示内容)
        mode: messageMode
        target: messageTarget (群聊时为 null)
    获取系统提示词和历史配置:
        templateTarget = data.templateTarget || data.target
        如果 templateTarget 存在:
            获取模板作为系统提示词
            如果 mode === 'private':
                includeHistory = true
                contextCount = 100  // 私聊时包含全部历史
            否则:
                contextCount = config.contextCount || 0  // 群聊时读取配置
                if contextCount > 0: includeHistory = true
        否则（无模板）:
            contextCount = config.contextCount || 0
            if contextCount > 0: includeHistory = true
    调用 chat.chatStream() 发送消息
    添加助手消息到历史:
        mode: messageMode
        target: messageTarget
        name: templateTarget || '助手'
    广播消息到控制端
    
    所有消息都进行语音播报:
        如果 playOnControl === true:
            发送 { type: 'playOnControl', text: messageContent } 到控制端
        否则如果 displayId 存在:
            生成 TTS 音频
            发送 { type: 'tts', action: 'play', text: messageContent, audioUrl: url } 到显示端
        否则:
            发送 { type: 'playOnControl', text: messageContent } 到控制端

如果 data.type === 'chatMode':
    调用 chat.setMode(data.mode, data.target)
    广播模式变更

如果 data.type === 'getChatSession':
    发送 { type: 'chatSession', session: chat.getSession() }

如果 data.type === 'setChatSession':
    调用 chat.setSession(data.session)
    广播会话更新

如果 data.type === 'getChatCommands':
    发送 { type: 'chatCommands', commands: chat.getCommands() }

如果 data.type === 'setChatCommands':
    调用 chat.setCommands(data.commands)
    广播指令更新

如果 data.type === 'mute':
    调用 muteAllDisplays()
    发送 { type: 'muteResult', success, message, isMuted }

如果 data.type === 'unmute':
    调用 unmuteAllDisplays()
    发送 { type: 'muteResult', success, message, isMuted }

如果 data.type === 'voiceCommand':
    获取 playOnControl 和 targetDisplayId
    
    构建 callbacks:
        如果 playOnControl:
            onResult: 生成 TTS 音频，发送 { type: 'playOnControl' } 到控制端
            onError: 生成 TTS 音频，发送 { type: 'playOnControl' } 到控制端
        否则:
            callbacks = null
    
    调用 voiceCommand.processVoiceCommand(text, targetDisplayId, callbacks)
    
    处理返回结果:
        如果 result.type === 'showHelp':
            发送 { type: 'showHelp' }
        如果 result.type === 'commands':
            执行指令组合
        如果 result.type === 'chat':
            发送聊天消息
        如果 result.type === 'privateMode':
            广播到所有控制端: { type: 'privateMode', target }
        如果 result.type === 'groupMode':
            广播到所有控制端: { type: 'groupMode' }

如果 data.type === 'todayReminders':
    调用 voiceCommand.handleTodayReminders(displayId)

如果 data.type === 'tomorrowReminders':
    调用 voiceCommand.handleTomorrowReminders(displayId)

HTTP API 新增:

GET /api/chat/session:
    返回 { status: 'success', session: chat.getSession() }

POST /api/chat/session:
    调用 chat.setSession(body)
    返回 { status: 'success' }

GET /api/chat/commands:
    返回 { status: 'success', commands: chat.getCommands() }

POST /api/chat/commands:
    调用 chat.setCommands(body)
    返回 { status: 'success' }

GET /api/chat/assistants:
    返回 { status: 'success', assistants: chat.getAssistants() }

POST /api/chat/assistants:
    调用 chat.setAssistants(body)
    返回 { status: 'success' }

新增 LLM 配置管理 API:

GET /api/chat/profiles:
    返回 { status: 'success', profiles: chat.getProfiles(), activeProfile: chat.getActiveProfile() }

POST /api/chat/profiles:
    调用 chat.setProfiles(body.profiles)
    保存 llmProfiles 和 activeProfile 到 config.json
    返回 { status: 'success', profiles, activeProfile }

POST /api/chat/profiles/switch:
    调用 chat.switchProfile(body.name)
    保存 activeProfile 到 config.json
    广播 profileSwitched 到所有控制端
    返回 { status: 'success', activeProfile, config: { apiUrl, model } }
```

## 显示端实现

### public/display.html 更新

```
新增:
    handleChatMessage(data):
        如果 data.type === 'chatMessage':
            显示消息文本
            如果有音频:
                播放音频
    
    showMessageText(text):
        创建或更新消息显示元素
        设置文本内容
        5秒后淡出

修改:
    handleTTS(data):
        如果 data.text 存在:
            调用 showMessageText(data.text)
        继续现有播放逻辑
    
    handleVoiceCommand(data):
        处理语音命令结果:
        
        如果 data.action === 'confirm':
            显示确认弹窗
            播放音频
        
        如果 data.action === 'response':
            播放音频
            显示响应弹窗
        
        如果 data.action === 'searchResult':
            播放音频
            显示搜索结果弹窗
        
        如果 data.action === 'weatherResult':
            播放音频
            显示响应弹窗 (天气文本)
        
        如果 data.action === 'playChoices':
            播放音频
            显示播放选择弹窗
            列出匹配的文件列表
    
    showPlayChoicesPopup(confirmationId, matches, text):
        显示播放选择弹窗:
        
        创建弹窗元素:
            类名: 'play-choices-popup'
            内容: 提示文本 + 文件列表
        
        文件列表:
            遍历 matches:
                显示 "序号. 文件名"
        
        30秒后自动关闭
```

## 消息类型汇总

### WebSocket 消息类型

| 类型 | 方向 | 说明 |
|------|------|------|
| chatMessage | 双向 | 聊天消息 |
| chatInput | 服务端->控制端 | 显示端语音普通聊天的即时输入展示，不触发再次发送 |
| chatMode | 双向 | 模式切换 |
| chatSession | 服务端->控制端 | 会话状态 |
| chatCommands | 服务端->控制端 | 自定义指令 |
| systemMessage | 服务端->控制端 | 系统消息 |
| playOnControl | 服务端->控制端 | 控制端播放语音 |
| mute | 控制端->服务端 | 静音所有显示端 |
| unmute | 控制端->服务端 | 取消静音 |
| muteResult | 服务端->控制端 | 静音操作结果 |
| muteState | 服务端->控制端 | 静音状态变化 |
| todayReminders | 控制端->服务端 | 查询今日提醒 |
| tomorrowReminders | 控制端->服务端 | 查询明日提醒 |
| commandMode | 服务端->控制端 | 指令模式状态变更（新增） |
| privateMode | 服务端->控制端 | 进入私聊模式（新增） |
| groupMode | 服务端->控制端 | 退出私聊模式（新增） |
| switchProfile | 控制端->服务端 | 切换 LLM 配置（新增） |
| profileSwitched | 服务端->控制端 | LLM 配置已切换（新增） |
| listPrivateSessions | 控制端->服务端 | 列出私聊会话（新增） |
| createPrivateSession | 控制端->服务端 | 创建私聊会话（新增） |
| deletePrivateSession | 控制端->服务端 | 删除私聊会话（新增） |
| switchPrivateSession | 控制端->服务端 | 切换私聊会话（新增） |
| privateSessions | 服务端->控制端 | 私聊会话列表（新增） |
| privateSessionCreated | 服务端->控制端 | 私聊会话已创建（新增） |
| privateSessionDeleted | 服务端->控制端 | 私聊会话已删除（新增） |
| privateSessionSwitched | 服务端->控制端 | 私聊会话已切换（新增） |

## 文件列表

| 文件 | 说明 |
|------|------|
| src/external/llm/llm-service.js | 聊天核心模块 |
| src/apps/web-mediacenter/modules/voice/voice-command-app-service.js | 语音命令处理 |
| public/js/chat.js | 前端聊天模块 |
| public/js/websocket.js | WebSocket客户端 |
| public/css/chat.css | 聊天样式 |
| public/upload.html | 控制端页面 |
| public/display.html | 显示端页面 |
| server.js | 服务端 |
| ~/.config/aasc-user/chat-history.json | 聊天历史 |
| ~/.config/aasc-user/chat-session.json | 会话状态 |
| ~/.config/aasc-user/chat-commands.json | 自定义指令 |

## LLM Agent 实现伪代码

```text
handleChatMessage(message):
    先执行控制端/服务端已有的确定性内置命令识别
    如果命令已识别:
        执行已注册服务器命令并返回
    否则:
        调用 chat.chatStream(message, templateTarget, sessionId)

chat.chatStream(message, options, callbacks):
    profile = normalizeProfile(activeProfile)
    如果 profile.mode == 'agent':
        template = 从服务端模板表读取 templateTarget
        policy = resolvePermissionPolicy(template.permissionProfile)
        prompt = 当前 profile/template 历史 + 当前系统提示词 + 当前消息
        continuationPrompt = 当前消息
        conversationKey = encode(mode, target, sessionId)
        PiRuntimeManager.chatStream(profile, template, prompt, callbacks, { continuationPrompt, conversationKey })
        Pi 失败时返回失败，不回退到普通 LLM HTTP
    否则:
        沿用现有 OpenAI 兼容 SSE 请求
```

`PiRuntimeManager` 为 `(profileName, templateId, permissionProfile, conversationKey)` 维护服务器拥有的 RPC 子进程，并在服务器重启、SIGTERM/SIGINT、删除单轮历史或单次异常时清理对应进程。首次请求初始化必要历史，后续请求只发送当前消息。模板请求中的任意 `tools` 字段不参与策略计算；高权限策略暂由控制端配置，服务器仍执行固定策略校验。

语音会话路由补充：群聊固定使用 `mode=group,target=null,sessionId=default`，私聊按助手角色使用独立的 `mode=private,target,sessionId=default`。`setMode()` 在模式或私聊目标变化时回收旧 Pi 会话，`switchSession()` 在私聊 sessionId 变化时回收旧会话，均保留应用层历史；下一次输入创建新进程。语音 `chat` 结果必须显式携带模式、目标、会话 ID 和模板目标，服务端据此构造 Pi 会话键。

## 模板持久化隔离伪代码

```text
setTemplates(templates, options):
    chatTemplates = normalize(templates)
    如果 options.persist 不是 false:
        saveTemplates()  // 生产控制端默认持久化
    返回 chatTemplates

Agent 测试:
    setTemplates(testTemplates, { persist: false })
    测试结束恢复内存模板
    不写入 ~/.config/aasc-user/chat-templates.json

服务器启动:
    加载 chat-templates.json
    加载 chat-history-*.json
    控制端根据模板生成私聊入口
    模板入口缺失时，历史文件仍保留，不删除历史消息

getGroupSystemPrompt():
    basePrompt = chatConfig.systemPrompt
    templates = chatTemplates 中 name 和 content 均非空的模板
    如果 templates 为空:
        返回 basePrompt
    rolePrompts = 按模板顺序拼接 "角色名 + template 内容"
    返回 basePrompt + 群聊角色说明 + rolePrompts

群聊请求:
    如果 mode == 'group':
        systemPrompt = getGroupSystemPrompt()
        templateTarget = null
        content 保持用户原始消息，不删除角色名前缀
        historyKey 使用统一 group/default 会话

私聊请求:
    如果 mode == 'private':
        继续使用 templateTarget 对应的单一模板和私聊历史

群聊历史异常（暂不处理）:
    统一 group/default 历史可能包含旧工具调用流程留下的未闭合 Chat2API 文本
    上游流式接口返回 [Error: write after end] 时，当前实现可能将其作为普通 assistant 内容
    记录问题来源和影响，但暂不清理历史或修改流式错误处理
```
### 显示端语音普通聊天回包

```text
服务端接受已通过语音门控的普通显示端语音:
    effectiveRequestId = options.requestId 或生成唯一请求号
    sendToControl({
        type: 'chatInput',
        requestId: effectiveRequestId,
        content: displayContent 或 content,
        displayId: voiceOriginDisplayId,
        mode: messageMode
    })
    只调用一次 handleChatMessage/chat.chatStream()

控制端收到 chatInput:
    设置 Chat.activeRequestId = data.requestId
    复用 showStreamingMessage(data.content, 助手名)
    不发送 chatMessage，避免同一语音请求重复进入服务端

服务端流式完成:
    若为临时会话:
        assistantMessageRecord 写入 messages 快照时保留 reasoning 和 speech
        chatResponse 同时携带完整 temporaryConversation 快照
    控制端收到成功 chatResponse:
        若携带临时会话快照，先用快照更新当前临时会话
        用服务端 history 或临时会话 messages 重绘消息列表
        不保留独立的流式 DOM 顺序作为最终显示顺序

服务端流式完成且 voiceOriginDisplayId 存在:
    向来源显示端发送:
        { type: 'voiceCommand', action: 'response', text: fullMessage, detailText: fullMessage }
    TTS 按 voiceOriginDisplayId 优先、在线 voicePlayback 能力兜底的单目标动态规则发送
    voiceOriginDisplayId 同时用于来源显示端的弹窗回传和 TTS 播放首选目标

显示端收到 voiceCommand(response):
    detailText = data.detailText 或 data.text
    用 detailText 打开语音回复详情弹窗
    音频仍由现有 TTS 播放队列处理

## 聊天历史安全持久化伪代码

```text
普通消息写入:
    将消息加入 chatHistories
    标记该消息所属的 chat-history 文件为 changed
    防抖 2 秒后保存
    写入当前非空文件和 changed 的空文件
    不删除其他未出现在内存快照中的文件

clearHistory(options):
    要求 mode=group，或 mode=private 且同时提供 target/sessionId
    范围无效时拒绝，不执行全量清空
    清空前备份当前历史
    只删除范围内消息
    标记受影响文件并保存

dailyBackup():
    按 Asia/Shanghai 计算昨天日期
    递归复制 aasc-user 下所有持久化配置到上一天快照目录
    删除旧的上一天快照，只保留一份

exportHistory():
    返回带 format/version/exportedAt/messages 的 JSON

importHistory(payload, mode):
    校验并标准化 messages
    merge 模式按 id/稳定指纹去重追加
    replace 模式先备份再整体替换
    保存受影响文件并刷新控制端历史
```

## 模式切换审计日志伪代码

```text
formatModeName(mode):
    返回 mode 非空值，否则返回 group

logModeChange(previousSession, nextSession, metadata):
    如果 mode 和 privateTarget 都没有变化:
        返回 false
    输出 [Chat] 模式切换日志:
        previousMode -> nextMode
        previousTarget -> nextTarget
        source
        displayId（存在时）
    返回 true

setMode(mode, target, metadata):
    previousSession = getSession()
    更新 chatSession.mode/privateTarget/privateSessionId
    logModeChange(previousSession, chatSession, metadata)
    保存 chatSession
    返回当前会话

setSession(session, metadata):
    previousSession = getSession()
    合并允许的会话字段
    logModeChange(previousSession, chatSession, metadata)
    保存 chatSession
    返回当前会话

控制端 Chat.setMode(mode, target, source):
    更新本地模式
    saveSession(source)

控制端 saveSession(source):
    发送 setChatSession:
        session = 当前会话（不包含 sessions）
        source = source 或 controlManual
        displayId = 当前选中的显示端 ID

控制端收到 privateMode/groupMode:
    调用 Chat.setMode(..., source=serverSync)
    服务端已记录的状态不变时不重复打印

显示端语音状态机切换:
    调用 setMode(..., source=displayVoice, displayId=来源显示端)

## 临时角色选择消息注册伪代码

服务端初始化控制端消息:
    controlTypes 必须包含 startTemporaryConversation
    为该类型注册统一 handleControlMessageFallback

控制端发起角色切换:
    发送 { type: startTemporaryConversation, roleName, displayId }
    等待 temporaryConversation 快照或 temporaryConversationError
    收到任一结果后解除角色选择器的 pending 状态

回归约束:
    Fallback 分支存在但 controlTypes 未注册时，视为协议不完整
    必须通过源代码契约测试确认消息类型已进入注册表

## 聊天配置与历史兼容伪代码

服务器启动:
    读取 config.chat.llmProfiles 和 config.chat.activeProfile
    如果 activeProfile 存在于 llmProfiles:
        应用该 profile 的当前 API/模型参数
    否则:
        使用第一个 profile，并将其作为规范化 activeProfile
    从 ~/.config/aasc-user/chat-history*.json 加载全部消息

getHistory():
    合并所有已加载会话并按 timestamp 排序
    不因为消息 profileName 与当前 activeProfile 不同而隐藏已持久化消息
    返回历史消息，控制端按当前模式/会话做展示范围筛选

恢复旧聊天 profile:
    只更新 config.chat.activeProfile 和 config.chat.llmProfiles 中对应条目
    保留 config.json 其他模块配置
    通过现有 config.set/WebSocket 配置广播权威值
    重启后再次读取同一 profile 和历史文件

兼容删除/编辑历史:
    删除单轮时仍按明确的 profile、mode、target、sessionId 定位
    没有明确清空指令时不得删除其他 profile 的历史文件
```
```

## 临时对话单角色绑定伪代码

```text
temporaryConversation:
    服务端只保留一个全局实例
    {
        id,
        startedAt,
        displayId,
        roleName,
        templateId,
        messages[]
    }

resolveTemporaryRole(roleName):
    从 chat.getTemplateByName(roleName) 查找模板
    模板存在且 content 非空时返回规范化 name/templateId
    否则返回空值

replaceTemporaryConversation(displayId, roleName):
    role = resolveTemporaryRole(roleName)
    保留旧 temporary 历史
    生成新 conversation id
    保存 role.name 和 role.id
    清空 messages
    广播 temporaryConversation reset 快照
    返回新 id

startTemporaryConversation(WebSocket data):
    role = resolveTemporaryRole(data.roleName)
    role 不存在时回传 temporaryConversationError，不替换当前会话
    role 存在时调用 replaceTemporaryConversation(null, role.name)

handleChatMessage(options):
    如果请求是 temporary:
        只接受服务端当前 temporaryConversation.id
        systemPrompt = chat.getTemplateSystemPrompt(temporaryConversation.roleName)
        mode = temporary
    否则如果请求是普通 group:
        systemPrompt = chat.getGroupSystemPrompt()  // 保留全部角色定义
    控制端请求不得传入或覆盖 temporary role prompt

控制端临时页签:
    收到 temporaryConversation 快照后保存 roleName/templateId/messages
    角色选择变化时发送 { type: startTemporaryConversation, roleName }
    连续显示所有现存临时消息，不按历史组切换
    清空前明确提示删除全部临时聊天记录
    普通发送只发送 { mode: temporary, temporaryConversationId: id }
    id 或 roleName 缺失时禁用发送按钮并提示先选择角色
```

## 聊天输入区上下文统计补充（2026-10-21）

```text
已有声明 := 聊天管理buildMessages、实际历史筛选/预算裁剪、现有WebSocket与会话范围
新增定义 := contextUsage { estimated, inputTokens, budgetTokens, percent, historyCount, historyLimit, imageCount }；独立统计请求编号与范围
组装实际模型请求 → 使用相同的最终消息文本和裁剪后历史 → 计算本地估算token/当前输入预算百分比及有效历史条目数/当前contextCount → 向调用方回传统计
私聊、群聊与临时聊天 → 共用实际聊天选项解析；私聊当前有效上限100，其他模式读取其实际配置；不修改历史容量、不换算成Chat2API会话轮数
查询统计 → 当前权威profile、对象、会话、模板、游戏提示及临时历史 → 调用同一组装入口，不请求模型 → 现有WebSocket回传匹配requestId与范围的chatContextUsage
实际聊天/游戏GM往返 → 每次请求组装后推送对应聊天requestId的统计；只发送数字和范围，不发送提示词正文
两端输入框上方 → 上下文≈百分比、对话历史计数/上限；无可用数据为—；独立Agent上下文不可由LLM聊天预算代算
加载历史、完成回复、清空、切换对象/会话/profile、重连 → 刷新统计；只应用当前请求及范围的快照；清空后的旧聊天推送不复活
验证 := raw/OpenAI同一请求组装、裁剪和上限、清空与跨会话隔离、GM往返、两端显示与迟到回包
```

## 已确认伪代码：媒体能力和图片续聊（2026-10-23）

```text
已观察 := 参考图IDs变化 → systemPrompt变化 → fingerprint变化 → 无previous_response_id；同ID第三轮正常复用
独立禁用 := buildResponsesPayload发现input_image/image_url时忽略旧引用，当前也导致媒体新开会话
配置 := supportsImageUpload缺省true、supportsVideoUpload缺省false，显式布尔值保留；随现有LLM profile权威流程保存和初始化补发
身份 := 稳定角色/模型/协议/服务地址仍控制会话；本轮参考图清单不充当会话身份
续聊 := 合法旧引用 + 本轮新增文字/附件 → previous_response_id，不因媒体存在强制新会话
媒体上下文 := 原生同会话保留上游已有图；独立SubAI结果/恢复所需图片从本地资产读取并按后端协议传入，排除本地路径泄漏和重复上传
原始格式 := 保留raw System/User规范，不新增system角色消息；动态参考图信息随本轮上下文更新，不丢用户原话
入站 := Responses/Chat2API保留图片类型，Provider能力检查后上传/引用；不再先转空文字；不支持时明确错误
开关 := 默认允许，关闭媒体阻止相应发送并给出说明；既有聊天图片存储/显示不因关闭而删除
视频 := 本轮只做默认false的能力开关和配置保存，实际上传入口后续接入
验证计划 := 生成图→下一轮同会话，图IDs变化仍续接，恢复本地图片、能力默认/关闭/旧配置迁移、WS权威同步、失败与不静默丢媒体
```

```text
能力规范化 := normalizeLlmProfile中图片缺省true、视频缺省false，显式布尔值保留，非布尔值拒绝；旧配置读取与保存均补齐
raw附件 := 保留原System/User/AI文字，input_text后加input_image；Chat Completions使用text/image_url
当前图片关闭 := 在保存用户记录/上传前给出明确错误，前端保留未发送草稿；历史图片显示不删除，SubAI独立生图不受此开关限制
会话身份 := SubAI桥提供不含参考图清单的稳定systemPromptIdentity，本轮参考图清单由动态上下文传递
图片续接 := 不再因input_image/image_url禁用previous_response_id，当前新增图片和文字一起构造增量input
本地历史 := 从当前会话图片资产读取原图，不直接传本地相对URL；同一原生会话自己生成图优先沿用上游上下文
```

```text
附件选择 := 当前会话contextImages + 本次images按稳定本地ID去重；关闭上传时拒绝当前显式附件、跳过历史图传送
附件补齐 := 同上游复用时只传尚未知的外部图片；本配置主模型原生生成图片已在上游，沿原会话直接使用
已知图片 := Responses私有引用额外保存sentImageIds，不存图片字节；成功完成后更新，失败不提前标记
重建补图 := 引用失效/无输出断连重建时重新调用媒体准备，读取配置范围内本地图并重建完整请求，不使用仅增量附件冒充恢复
动态信息 := SubAI桥提供systemPromptIdentity和turnContext；实际raw正文保留，动态参考图清单进入本轮增量input
旧引用兼容 := 仅识别本应用SubAI固定说明中的参考图ID行变化，其他角色/模型/服务变更仍不复用
官网已观察 := GLM /file/chat_upload后，user.content为text + image[]，含file_id/image_url/file_name/file_size/order/width/height
```

### 网页图片入站适配（官网现场验证后）

```text
Chat2API聊天输入:
  校验text和image片段；拒绝尚未接入的audio/video
  input_image保留为image_url片段，不压成空字符串
  Native Provider仅豆包/Qwen/GLM接入图片；其他Native明确报不支持
  Data URL解码并校验大小；Native图片入口要求Data URL，HTTPS链接明确报错而非静默丢图
  附件限32张、单图20MiB、总计40MiB；豆包现有上传器单图另限10MiB
豆包:
  在请求总时限内上传图片，取得uri
  在10000文本消息前放10052附件消息
  签名补发复用同一已上传附件，不重复上传
Qwen:
  复用公开SDK校时/注册/刷新令牌流程；workspace_api使用独立场景
  对完整请求查询字段（按插入顺序）加nonce/timestamp后签名
  oss_token -> PUT字节 -> 已签名oss/callback取得ws_gid和CDN URL
  image/url.resource_infos放在text/plain消息前
GLM:
  使用刷新后的账号token调用chat_upload
  同一user.content保留text，追加image数组(file_id,image_url,file_size)
```


### 视频上传默认关闭（2026-10-23，覆盖之前默认值）

```text
已有声明 := profile.supportsVideoUpload与现有配置保存/广播/表单
默认值 := 视频false，图片true；仅在字段缺省时采用，不覆盖用户显式true/false
规范化 := 校验字段为布尔值，缺省按各自默认值填充
表单 := 初始HTML/新增/编辑旧配置/缺控件回退均使用视频false
验证 := 新旧配置缺省false；显式true和false均保留；实际DOM与WS保存一致
```

## 2027-01-02 模型快选与连接参数

```text
快照 ← 现有聊天档位 + 网关就绪模型和图像能力 + 当前实例可登录提供商与实例 ID
控制端选未登录项 → 暂存候选 → 调用原登录流程 → 成功后刷新并校验再选
本地 → 服务端重新检查运行状态及就绪模型 → 实际协议和端口的回环 /v1（客户端追加 /responses）
网页 → 复查启用账号和档位 → 代理监听地址 /v1，推理仍使用实例内部客户端
连接参数 ← 服务端构造，Responses、空密钥、图像按能力、普通视频仅 GLM
原配置有密钥 → 复制为不重名快选配置并激活，原配置不变
保存 → 一次提交 profiles 和偏好 → 广播权威快照
本地聊天 → 走普通 LLM 客户端，禁止匹配为网页别名
```

```text
Responses 增量 → 按原路径输出并记录已发文本
结束 → 取 completed 正文或 output_text.done 文本；已发内容为前缀时只推送缺失后缀
无文字且无媒体或任务 → 报错；否则保存成功的会话引用
WS 结果日志 → 关联请求号、内置提供商、模型和文字长度
```

## 本地 LLM 推理性能（2027-01-02）
```text
chatModelTierConfig -> localPerformanceEnabled := chat.localPerformanceEnabled != false
setChatModelTierSelection(purpose=localPerformance) -> 校验当前及请求 Provider 为 local、enabled 为布尔，config.set，广播快照
handleChatMessage -> 本地且开启才传 onInferenceMetrics
每轮 Responses 请求创建独立计时器
    非空 delta -> 首次记录首字，按分片间隔估速，随 chatChunk 更新
    网关完成 -> 只附带有效 decodeMs，沿用 usage
    成功完成 -> 输入输出数、首字、总耗时，速度 := 输出数 * 1000 / decodeMs
    无解码计时 -> 用输出数减一除以首字后时长估算，缺数据省略
    记录日志，将最终指标附在 chatResponse 和 assistant 历史，双端在正文外展示
```

## 单行思考预览（2027-01-02）

```text
每个普通聊天请求创建独立计时状态
    收到已过滤的非空 reasoning -> 记录首个思考片段时间，随 chatChunk 更新
    标签闭合、结构化思考结束或正文到达 -> 停止计时，补发折叠状态
    响应结束 -> reasoningMs 随最终回复和历史保留；语音只取正文，跳过 think 分句
两端按请求节点绑定 details
    思考中 -> summary 单行展示最新尾部，展开时展示完整纯文本，增量更新不重建节点
    思考结束 -> 仅状态切换时关闭，保留用户后续展开；历史默认收起
    失败或清空 -> 移除临时状态，隔离其他请求
```
