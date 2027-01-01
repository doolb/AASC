# Chat2API 全局 Responses 协议实现规范（历史实现记录）

## API到显示端增量交付伪代码（2026-10-22）

```text
Responses output_text.delta → 原LLM输出 → game-chat-stream局部门控 → WS累计message/增量chunk → 双端DOM
确认speech → Markdown正文规范化 → 完整自然句即时onSentence → 原TTS队列
Game协议和未确认结果 := 原GM流程确认后再释放，不混入普通正文与朗读
完成 := 仅尾段/权威快照收尾，不重复发布；取消按原代次隔离
测试边界 := 本机SSE夹具尚未completed时DOM与首段合成已出现；非真机扬声器性能测量
```


## Responses真实分块计时伪代码（2026-10-22）

```text
目标 := 当前192.168.1.39:8083/v1/responses，不重启/切换传输/修改账号
输入 := doubao与aasc-qwen-flash交替；每个模型独立新会话，后两轮携带各自previous_response_id
计时 := performance.now请求前起点 → 首个非空output_text.delta首字 → 最后非空delta正文结束 → response.completed请求完成
成功 := 六次有正文+completed；豆包ready/node-http三轮、Qwen实际Qwen3.7三轮
结果 := 豆包平均2077/3233/5245ms，Qwen1281/2186/2352ms；32与11个实际正文分块
隔离 := 仅两个独立API测试会话，不写入当前AASC聊天或游戏；不恢复整个会话JSON集合，不删除用户历史
边界 := 服务当前缓存状态的小样本端到端时间；非冷启动/模型推理单独耗时，不断言上游固定速度
```

## 豆包与Qwen流式路径伪代码（2026-10-22）

```text
当前聊天入口 := server-app普通聊天及game-chat-session/game-chat-bridge → llm-service.chatStream → Responses/OpenAI请求显式stream=true；tierOverride客户端stream同样强制true
其它入口 := 公共API按调用者参数；普通chat方法保留stream=false；llm.chat任务按postStream能力选择
豆包 := Node HTTP2收到响应头 → 返回原始/解压数据流 → 逐SSE事件解析 → CHUNK_DELTA或STREAM_CHUNK产出新增正文
国内Qwen := 逐SSE事件读取messages中的最长文本 → 比较已输出长度 → 立即yield新增后缀
流式 := request.stream=true → 消费适配器迭代器 → 逐块response.output_text.delta → 最终response.completed
非流式 := 消费完适配器数据流并累计正文 → 完整body返回
证据边界 := 本轮只读代码核对，不声称测量真实网络每块时间；分块粒度和首字延迟由上游及传输影响
```


> 本文保留 2026-08-31 全局 Responses 迁移的过程伪代码。当前 profile 级配置和请求归属以 `docs/spec/chat-system.md` 为准。

## 配置伪代码

```text
chat.llmProfiles[]:
    protocol = "openai-responses"
    apiUrl = Chat Completions API 地址
    apiKey = 当前 LLM 服务器凭据
```

```text
normalizeChatTransport(profile, runtime):
    protocol = 保留 Responses 或 Chat Completions
    configured = 去掉尾斜杠和 /chat/completions
    读取服务端按实际监听协议和端口生成的 localLlmBaseUrl
    如果服务地址是回环 HTTP(S) 且配置为回环或本机 IP 且有效端口相同:
        当 Offline 原有规则命中，或桌面配置匹配本机网关路径且无凭据、查询和片段:
            baseUrl = localLlmBaseUrl
            requestUrl = baseUrl + /chat/completions
            仅本机 HTTPS 回环沿用自签证书选项
            返回本机 transport，Responses 客户端追加 /responses
    其余情况保留配置的 transport，不因 TLS 错误重试 HTTP，不改写持久化配置
```

## 统一 Responses 客户端伪代码

```text
createAascResponsesClient(options):
    request(requestBody, requestOptions):
        生成 POST /v1/responses 请求
        附加 Content-Type 和可选 Authorization
        读取 JSON response
        response.error 存在 -> 抛出可识别错误
        返回 response

    stream(requestBody, onEvent, requestOptions):
        生成 POST /v1/responses 请求且 stream=true
        按 SSE 行读取 data JSON
        对每个 Responses 事件调用 onEvent
        [DONE] -> 正常结束
        HTTP 错误或 response.failed -> 抛出错误
```

## 普通聊天 Responses 状态伪代码

```text
loadChatResponseState(sessionKey):
    读取 chat-responses-sessions 集合
    返回 sessionKey 对应状态或空

buildResponsesRequest(messages, state, options):
    fingerprint = profile + template + systemPrompt + model
    如果 state 缺失或 state.fingerprint != fingerprint:
        input = messages
        不携带旧 response id
    否则:
        input = 当前新增消息
        携带 state.conversationId 或 state.latestResponseId
    返回 model、input、temperature、max_output_tokens、stream

saveChatResponseState(sessionKey, response, fingerprint):
    保存 conversation.id、response.id、model、fingerprint、updatedAt
```

```text
selectProviderMessages(session, inputMessages):
    如果 session.providerId 对应的 nativeState 包含可续接标识:
        返回 inputMessages
    否则:
        返回 session.history + inputMessages
```

```text
chat(userMessage, options):
    如果 active profile 是 Pi Agent:
        转入 chatStream 的 Pi 分支
    messages = buildMessages(userMessage, options)
    profile = 读取 activeProfile
    transport = normalizeChatTransport(profile)
    如果 transport 是 Responses:
        state = loadChatResponseState(sessionKey)
        body = buildResponsesRequest(messages, state, options)
        response = client.request(body)
        text = response.output_text
        saveChatResponseState(sessionKey, response, fingerprint)
    否则:
        执行旧 Chat Completions 请求
    写入本地聊天历史并返回 text
```

```text
chatStream(userMessage, options, callbacks):
    messages = buildMessages(userMessage, options)
    如果 transport 是 Responses:
        state = loadChatResponseState(sessionKey)
        streamBody = buildResponsesRequest(messages, state, options)
        client.stream(streamBody, event):
            response.output_item.added(message/function_call) -> 建立 output item
            response.output_text.delta -> onChunk(delta)
            response.function_call_arguments.delta/done -> 传递工具参数增量
            response.output_item.done -> 结束文本或工具 output item
            response.output_text.done -> 更新完整文本
            response.completed -> 保存 response/conversation 状态
            response.failed -> onError(error)
    否则:
        执行旧 Chat Completions SSE 流程
    按现有句子切分、历史保存和完成回调返回
```

## Pi Provider 伪代码

```text
createChat2ApiCompatibleProvider():
    api = openAIResponsesApi()
    tracker = createResponsesContinuationTracker()
    model.api = "openai-responses"
    model.baseUrl = 去掉 profile.apiUrl 的 "/chat/completions" 后缀
    api.stream / api.streamSimple:
        按 Pi sessionId 查找最近 responseId 和已发送消息快照
        只比较 role、content、工具调用名称/参数和调用 ID 等语义字段
        忽略 api、provider、model、usage、timestamp、stopReason 等运行时字段
        快照匹配当前上下文前缀 -> 只发送新增消息并附 previous_response_id
        快照不匹配 -> 清除旧 responseId，发送完整上下文并使用 piSessionId 对应 conversation
        previous_response_id 和 conversation 不能同时发送
        Responses SSE 完成后保存新的 responseId 和上下文快照
        请求 metadata 写入 aasc_context_owner=pi、aasc_pi_session_id、aasc_pi_context_mode

Chat2API Responses 服务收到 aasc_context_owner=pi:
    如果 mode == snapshot 且已有 Provider nativeState:
        只使用 Pi 传入的完整 input
        清空 responseSession.nativeState，创建新的 Provider 原生会话
    否则:
        有 Provider nativeState -> 只使用本次 input 增量
        无 Provider nativeState -> 按普通规则重放本地历史
    记录 conversationId、Provider sessionId 和 piSessionId，但不重复拼接 Pi 完整历史
    Responses message output -> Pi assistant event stream
    Responses function_call output -> Pi toolCall
    Responses output_item 事件必须先于 delta 事件建立对应内容块
    Provider 不支持原生 function tool 时:
        由核心适配层统一将已授权工具的名称、参数和 Chat2API 标签格式加入首个 system 消息
        保存工具提示指纹；同一原生会话的后续增量请求不再重复注入
        旧原生会话没有指纹时，按已有会话已注入过提示处理，避免重复 System
        从请求中移除 tools 和 tool_choice，Provider 只接收 managed_xml 文本协议
        仅解析白名单工具标签，其他标签报错
    未识别工具事件 -> 返回 error，不加入普通文本
```

## Chat2API 公共工具提示伪代码

```text
prepareManagedToolRequest(request, responseSession):
    tools = 过滤有效 function 工具
    tools 为空 -> 原样返回 request
    prompt = 使用统一 managed_xml 协议渲染工具定义
    promptHash = 对规范化工具定义计算稳定指纹
    promptExists = 扫描 system/user 消息中的协议标记和工具提示签名
    nativeState = responseSession.nativeState

    如果 promptExists:
        nativeState.managedToolPromptHash = promptHash
    否则如果 nativeState.managedToolPromptHash == promptHash:
        不注入 prompt
    否则如果存在旧 Provider 原生会话但没有 managedToolPromptHash:
        不注入 prompt，并记录 promptHash，兼容旧会话避免重复 System
    否则:
        将 prompt 追加到首个 system 消息，或新建 system 消息
        nativeState.managedToolPromptHash = promptHash

    返回复制后的 request.messages、删除 tools 和 tool_choice 的请求
```

## 单次 LLM 任务伪代码

```text
llm.chat.run(context):
    messages = 根据 promptFormat 生成 system/user 消息
    profile = 读取 activeProfile
    如果 profile.protocol 是 Responses:
        response = responsesClient.request({ baseUrl: profile.apiUrl, apiKey: profile.apiKey, model, input: messages, stream })
        非流式返回 response.output_text
        流式把 response.output_text.delta 转成 taskIO chunk
    否则:
        保持旧 Chat Completions 请求
```

## 外部实例停用伪代码

```text
switchToResponsesAndStopExternal():
    确认内置 8083 /health 为 running
    保存当前 profile.protocol = "openai-responses"
    重启 AASC 主服务
    执行真实普通、流式、Pi 工具和重启续聊测试
    精确查找命令路径为 /mnt/Chat2API 的进程树
    发送 TERM，等待退出，必要时只对同一进程树发送 KILL
    再次检查 8083 /health
```

## 错误和回退

```text
Responses 返回 404 conversation_not_found:
    删除本地 Responses 状态
    使用本地历史重新发送完整 input

Responses 返回 401/403/5xx:
    保留旧 profile 配置
    返回原有聊天错误，不回退到外部 /mnt/Chat2API

Pi 工具事件无法解析:
    不把 JSON/工具参数输出到文本
    返回 Pi 可识别错误并保留本地历史一致性
```

## 测试契约

```text
统一客户端:
    非流式读取 output_text
    流式读取 delta/done/completed
    发送 conversation/previous_response_id
    HTTP 错误转换

普通聊天:
    首轮完整 input
    第二轮同 session 只发当前输入
    Provider 已有原生会话时，核心适配器只接收当前新增消息
    Provider 无原生会话时，核心适配器重放保存的历史
    profile/template 改变后创建新 Responses 会话
    重启后加载本地状态继续

Pi:
    api == openai-responses
    文本回复正常
    同一 Pi session 后续请求携带 previous_response_id 和消息增量
    Pi 上下文压缩或分支变化后自动重新建立 Responses 链
    工具调用和 function_call_output 闭环
    控制端带 displayId 时通过 chatMessage 收到 chatChunk 和 chatResponse
    两轮真实控制端请求能从同一 Pi session 读取首轮上下文

停用:
    外部 Chat2API 进程不存在
    内置 8083 仍健康
    外部配置目录仍存在
```
