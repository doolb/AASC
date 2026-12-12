# 显示端聊天与 VRM/MMD 同位分层实现规格

## 输入框上方的上下文统计（2026-10-21）

```text
聊天输入区 → 整行显示上下文≈50%与对话12/100，输入框独占一行，下一行横排清空/附件/发送
请求统计 → 当前mode/target/sessionId/displayId + 独立requestId → 复用现有WebSocket
历史、回复、清空及会话变化 → 刷新统计；断线或换范围立即清除旧值，重连重新查询
收到chatContextUsage → 查询回包匹配最新编号和范围；实时推送匹配当前流式聊天编号且未被清空忽略 → 更新文本和估算说明
只读取服务端聊天管理的数字，不从界面气泡数估算历史，不修改对话上限
```

## 游戏期间的聊天层级（2026-10-21）

```text
游戏显示且聊天关闭 → 游戏层49 < 交互入口层50 → 聊天入口可点击
聊天入口点击 → 复用 setChatVisible(true) → body 具有 display-chat-open → 游戏层14 < 聊天层15或20
聊天打开 → 聊天窗口接收输入、发送与关闭操作，棋局仍保留且不发送隐藏棋盘指令
聊天关闭 → 移除 display-chat-open → 游戏层恢复49 → 原棋盘继续按回合及空位响应点击
角色层序设置与舞台旋转 → 沿用原实现；游戏层只随已有聊天可见性状态改变层级
```

## 清空当前聊天后的刷新（2026-10-21）

```text
用户确认清空 → 生成独立清空请求编号 → 保存当前会话范围 → 使此前历史查询失效
发送 clearChatHistory { source:displayChat, requestId, mode, target, sessionId, displayId }
发送失败 → 保留当前消息并显示错误
服务端沿用清空业务 → 显示端来源仅返回该范围历史 + 同一requestId + cleared:true
服务端失败 → chatHistoryError回传同一requestId；其他来源保留原回包语义
收到清空回包 → 只匹配待处理编号及当前范围；清空失败或已切换范围不擦除界面
有效成功 → 标记当前旧消息请求为忽略 → 清除旧流式状态 → 采用权威范围历史重新渲染 → 作废更早历史查询
旧请求的迟到输入、分片、协议提示和完成回包 → 忽略，不把已清空内容重新插入
```

> 本文只使用伪代码描述实现流程；当前按同一 `display.html` 拆分 JS/CSS 模块的方案实现，不使用 iframe。

## 1. 状态模型

```text
结构 DisplayLayerState
  mediaVisible = true
  chatVisible = false
  mmdVisible = true
  mmdOrder = "under-chat"
  viewportWidth
  viewportHeight
  devicePixelRatio
  keyboardInset = 0

结构 ChatTarget
  targetId
  targetType = "role | assistant | private | group"
  title
  avatar
  modelResourceId 可为空
  availableSessions

结构 ChatContext
  targetId
  targetType
  roleId 可为空
  sessionId
  mode
  templateTarget
  displayId 可为空
  historyVersion
  requestIds

结构 ModelProfile
  resourceId
  version
  sha256
  localUrl
  sourceUrl
  modelId
  characterId
  modelUrl
  cacheKey
  fallbackResourceId 可为空
  license
  author

结构 MmdActionPlan
  planId
  roleId
  sessionId
  priority
  interruptPolicy
  steps
  fallbackAction
  expiresAt

结构 DisplayModuleBus
  publish(type, payload)
  subscribe(type, handler)
  unsubscribe(type, handler)

结构 DisplayStageRefs
  mediaLayer
  mmdLayer
  broadcastLayer
  chatLayer
  interactionLayer
  mmdCanvas
  chatPanel
  voiceTextDisplay
  mmdVisibilityControls
```

## 服务端权威 MMD 显隐与初始化消息暂存（2026-10-14）

```text
过程 updateDisplayMmdVisibility(display, visible)
  验证 display 存在且 visible 为布尔值，否则返回错误
  normalized = 规范化后的 visible
  尝试 config.updateDisplayStateById(displayId, ip, { mmdVisible: normalized }, { requireSave: true })
  如果持久化失败
    返回保存错误，不更新内存，不发送成功广播
  display.state.mmdVisible = normalized
  向该 displayId 的显示端发送 control/mmdVisibility(normalized)
  向控制端广播 mmdVisibilityChanged(displayId, normalized)
  返回权威值

显示端收到 control/mmdVisibility
  如果 DisplayStage 已注册
    调用 DisplayStage.setMmdVisible(value)
  否则
    将布尔值写入 pendingDisplayMmdVisibility

DisplayStage 创建初始状态
  如果 pendingDisplayMmdVisibility 是布尔值
    使用它作为 mmdVisible 并清除待处理值
  否则
    使用明确默认值 true
显示端初始化时将 mmdVisible 应用到角色层、控件和指针路由
重连时服务端从 displayState 按 displayId 补发权威值
```

## 2. 显示端舞台初始化

```text
过程 initializeDisplayStage()
  读取现有媒体层，不改变媒体播放状态
  创建 mediaLayer、mmdLayer、broadcastLayer、chatLayer、interactionLayer
  将 mediaLayer 放到层级 0
  将 mmdLayer 放到层级 10
  将 broadcastLayer 放到层级 15
  将 chatLayer 放到层级 20
  将 interactionLayer 放到层级 30
  设置舞台高度为当前 visualViewport 的动态高度
  设置安全区内边距
  绑定 visualViewport resize、orientationchange、ResizeObserver
  连接现有 display WebSocket
  请求当前聊天快照、角色列表和会话列表
  默认显示媒体层、MMD 舞台和聊天入口；聊天面板按入口单独打开
```

```text
过程 resizeDisplayStage(viewport)
  更新 CSS 舞台宽高为 viewport 的布局尺寸
  更新 state.viewportWidth、state.viewportHeight
  更新 state.keyboardInset 为 visualViewport 与 layoutViewport 的差值
  聊天输入区只使用 keyboardInset 调整底部内边距
  MMD Canvas 的 CSS 尺寸跟随舞台
  MMD Canvas 的实际像素尺寸乘以受限的 devicePixelRatio
  灯光面板读取 MMD Canvas 绘制缓冲宽高，展示当前实际渲染分辨率
  Canvas 宽高属性变化时同步更新文字，模型加载前后与窗口/方向变化都保持一致
  不因为键盘或 devicePixelRatio 改变模型的逻辑缩放
```

```text
过程 initializeDisplayModules()
  等待 DOMContentLoaded，确保所有 defer 模块已完成注册
  创建同页 DisplayModuleBus
  创建 DisplayStageRefs 并传给聊天模块和 MMD 模块
  创建 displayChatController(root=chatLayer, bus, sendWebSocket)
  创建 displayMmdController(canvas=mmdCanvas, bus, resourceResolver)
  聊天模块不创建第二条 WebSocket
  MMD 模块不直接读写聊天历史
  父页面的 WebSocket 消息按类型发布到 DisplayModuleBus
  模块销毁时取消所有订阅和 pointer 监听
```

```text
过程 renderDisplayLayerOrder()
  将媒体层设置为基础层
  将 render-display 覆盖层设置为媒体层之上
  将 MMD、聊天和交互控制层设置为 render-display 之上
  不允许 render-display 覆盖聊天输入、会话菜单或显示端开关
```

```text
过程 renderHtmlDropdown(kind, items, selectedValue)
  使用 button 作为当前值入口
  使用同页 div[role=listbox] 和 button[role=option] 渲染选项
  点击选项后更新状态并调用既有 selectTarget 或 selectSession 流程
  点击外部区域或 Escape 时关闭菜单
  不创建 select 元素，不触发系统原生选择器
  菜单颜色从根元素主题变量读取

过程 styleHtmlDropdownOption(option)
  未选中状态直接使用 card-background，与主题预览小卡片保持同一底色，不使用透明背景或 target-kind 染色
  悬停或键盘聚焦状态使用比未选中略深的浅主题强调色背景
  aria-selected=true 或 is-selected 状态使用独立的选中背景、主文字、加粗和左侧标记
  已选中状态再次悬停或聚焦时使用 selected-hover 背景，不被普通 hover 覆盖
  选中项追加 ✓ 视觉标识
  group 和 assistant 只覆盖选中背景，不覆盖未选中背景
  浅色主题通用 button 渐变为 important 时，使用 :root[data-theme-mode="light"] button.display-chat-dropdown-option 的 important 状态规则覆盖它
  保证未选中、交互中和已选中状态具有可见颜色差异
```

```text
过程 layoutFullscreenChat()
  将聊天层和聊天窗口尺寸设置为舞台宽高的 100%
  将聊天窗口根背景设置为透明，不使用模糊和卡片阴影
  将顶部栏、状态栏和输入区设置为实色主题背景
  将消息列表背景保持透明，使媒体通过空白区域可见
  将消息气泡、输入框、按钮和下拉菜单保持实色主题控件
  使用安全区和键盘内缩，不改变媒体与 MMD 的逻辑尺寸
  将 compose 设置为单列布局：统计、附件预览、输入框、操作区依次独占一行
  操作区横向排列清空、附件、发送，三按钮等宽且不换行
  在窄屏下允许网格及附件预览收缩，禁止输入框与按钮横向溢出
```

```text
过程 layoutDisplayInteractionControls()
  将聊天和 MMD 两个显示开关固定在交互层左下角
  保留左侧和底部安全区内边距
  键盘弹出时将底部内边距增加 keyboardInset
  不改变媒体、MMD 和聊天面板的层级关系
```

```text
过程 setChatLayerVisible(visible)
  如果 visible 为 true
    chatLayer 显示
    页面设置 display-chat-open 状态类
    voiceTextDisplay 隐藏，但不停止 TTS 音频播放
    broadcastLayer 中标记为 chat-suppressible 的播报弹窗隐藏，但不删除节点或重置过期计时
    chatLayer 默认不拦截透明区域的 pointer 事件
    chatLayer 内实际面板、输入和按钮允许接收 pointer 事件
  否则
    chatLayer 隐藏并设置 aria-hidden
    页面移除 display-chat-open 状态类
    voiceTextDisplay 按当前 voice-text-visible 状态恢复
    broadcastLayer 中仍存在且未到期的 chat-suppressible 播报弹窗恢复显示
    释放输入焦点
    mmdLayer 恢复完整 pointer 事件
  不销毁聊天上下文或 MMD 模型
```

```text
过程 updateVoiceTextVisibility(chatVisible)
  如果 chatVisible 为 true
    voiceTextDisplay 设置为隐藏状态
    voiceTextDisplay.dataset.chatSuppressed 设置为 "true"
    不清理 voiceTextDisplay 当前文本
    不停止 TTS 音频、队列或播放回调
  否则
    voiceTextDisplay.dataset.chatSuppressed 设置为 "false"
    如果 voiceTextDisplay 仍有当前播报文本
      恢复 voice-text-visible 状态
    否则
      保持 voice-text-hidden 状态
  showTtsText 在 chatVisible 为 true 时只更新缓存文本，不显示 DOM 文字
```

```text
过程 handleMmdPointerEvent(event)
  如果 chatLayer 可见且命中实际聊天控件
    由聊天控件处理
    返回
  如果 MMD 当前不可见
    返回
  若非同一指针轻点抬起则返回
  计算抬起位置的 Canvas 内部坐标
  如果本地 three-vrm 运行时已就绪，使用 Raycaster 检测当前模型可交互网格
  否则使用受限的 Canvas 占位命中区，不读取外部资源
  如果没有命中模型
    返回
  根据网格/骨骼映射得到 hitPart
  仅在 pointerup 且未达到拖动阈值时执行 hitPart 对应的本地预置动作或表情
  此时发布 mmd.interaction，包含 roleId、hitPart、gesture 和时间戳
```

```text
过程 handleMmdPointerDown(event)
  如果 MMD Canvas 不可交互或不可见
    返回
  缓存画布边界，resizeCanvas 时失效
  startPoint = 用边界和舞台旋转映射计算坐标
  保存 pointerId 和 startPoint 作为轻点候选，不检测网格
  无论是否命中角色，都保存旋转拖动的 pointerId、startPoint、lastPoint、didRotate=false
  捕获当前 pointerId，保证移出 Canvas 后仍可结束拖动

过程 handleMmdPointerMove(event)
  若不是已跟踪的触点、平移或旋转指针，在读取布局前返回
  currentPoint = 复用缓存边界计算坐标，失效时重新读取
  双指和平移沿用原手势处理后返回，只有首次进入拖动时添加样式
  deltaX = currentPoint.x - lastPoint.x
  deltaY = currentPoint.y - lastPoint.y
  总位移未达到 8 像素拖动阈值
    返回
  首次达到拖动阈值时清空角色触摸候选，并将 didRotate 设为 true
  将 deltaX 转为 Y 轴转身弧度
  将 deltaY 转为 X 轴俯仰弧度
  调用 runtime.rotateModelBy(yawRadians, pitchRadians)
  runtime 更新旋转枢轴的目标 Y 轴与受限 X 轴俯仰，X 轴限制在 -45° 到 45°
  更新 lastPoint
  PMX 每帧复用局部 Euler 和四元数，依次计算相机空间重力转世界、叠加手动旋转及角度差

过程 handleMmdPointerUpOrCancel(event)
  如果 event.pointerId 属于当前旋转拖动
    释放 pointer capture
    如果 didRotate 为 true
      调用 runtime.finishModelRotation() 标记角度收敛后的阴影范围刷新
      清空拖动和触摸候选，不发布 mmd.interaction
      返回
    清空拖动状态
  如果事件是 pointerup，同一指针仍有候选且总位移小于 8 像素，检测抬起点一次，命中时
    执行既有角色触摸互动
  如果事件是 pointercancel，不触发角色触摸互动
  清空按下状态
```

```text
过程 createModelRotationPivot(model)
  bounds = 计算归一化且贴地模型的包围盒
  pivot.position = bounds.center
  保持 model 当前世界变换，将 model 挂到 pivot
  返回 pivot

过程 updateModelRotation(delta)
  targetYaw 和 targetPitch 保存拖动目标角度
  easing = 1 - exp(-每秒缓动系数 * delta)
  pivot 的 X/Y 角度按 easing 逼近目标角度
  当 X/Y 均进入收敛阈值
    写入最终角度
    如果等待阴影刷新
      按 pivot 的最终范围更新阴影相机

过程 finishModelRotation()
  标记等待旋转收敛后的阴影刷新
  保持渲染循环直到完成收敛
```

```text
过程 handleMmdInteraction(event)
  校验 roleId、hitPart、gesture 和时间戳
  如果当前角色或会话不匹配
    忽略聊天联动
    返回
  如果当前角色配置未开启 chatLink
    只保留本地动作结果
    返回
  按冷却时间和 requestId 去重
  将允许的交互映射为固定聊天事件
  不直接拼接任意用户可执行文本
```

```text
过程 dispatchDisplayServerMessage(message)
  如果 message.type 是 displayId
    更新 DisplayStageState.displayId
  如果 message.type 属于聊天、角色、会话或动作计划消息
    通过 DisplayModuleBus 发布给对应模块
  如果消息未被舞台模块消费
    交回现有媒体消息处理流程
  不为聊天模块创建第二条 WebSocket
```

```text
过程 setMmdLayerVisible(visible)
  更新 mmdLayer 的 aria-hidden 和可见状态
  如果 visible 且 chatVisible 为 false
    开启 MMD Canvas pointer 事件
  否则
    关闭 MMD Canvas pointer 事件
  保留模型、动作和聊天上下文，不因隐藏释放资源
```

## 3. 对象选择和会话切换

```text
过程 openChatEntry()
  请求或读取服务端权威 ChatTarget 列表
  显示角色、助手、群聊和私聊对象
  对没有 modelResourceId 的对象显示“仅聊天”标识
  打开 chatLayer
  保持 mediaLayer 原有播放状态
```

```text
过程 selectChatTarget(targetId)
  从权威 ChatTarget 列表查找 targetId
  如果找不到
    显示对象不可用错误
    保持当前 ChatContext 不变
    返回
  计算默认会话键
    角色使用 role:<roleId>:<sessionId>
    私聊使用 private:<targetId>:<sessionId>
    群聊使用 group
  发送带 type 的 chatSession 请求
  等待服务端返回 chatSession 和 chatHistory
  只在服务端确认后替换当前 ChatContext
  渲染目标标题、顶部会话选择器和历史
  如果 target 有模型
    请求按需加载模型
  否则
    隐藏 mmdLayer
```

```text
过程 switchChatSession(sessionId)
  检查 sessionId 属于当前 ChatTarget 的权威列表
  如果不属于
    忽略选择并显示短暂错误
    返回
  发送带 type 的 chatSession 切换消息
  收到服务端确认前冻结重复切换操作
  收到 chatSession 后更新 ChatContext.sessionId
  收到 chatHistory 后清空当前消息视图并渲染新历史
  清理旧会话未完成的动作计划引用
  保留输入草稿，但不自动发送到新会话
```

```text
过程 normalizeAssistantNames(assistantConfig)
  candidates = []
  依次加入 defaultName、assistants[].name 或 assistants[] 字符串、assistantName、name
  删除空值并按名称去重
  如果 candidates 为空
    返回 ["助手"]
  返回 candidates
```

```text
过程 buildDisplayChatTargets(assistantConfig, roleList)
  targets = [{ value: "group", title: "群聊", kind: "group" }]
  对 normalizeAssistantNames(assistantConfig) 的每个 assistantName
    添加 { value: "private:" + assistantName, title: assistantName, kind: "assistant" }
  对 roleList 的每个角色
    添加 { value: "role:" + role.name, title: role.name, kind: "assistant" }
  按显示名称去重，保留内部路由值和目标类型
  返回 targets
```

```text
过程 requestScopedChatHistory()
  如果 currentContext.mode == "role"
    发送现有 WebSocket roleHistory { role: currentContext.roleTarget }
    返回
  发送现有 WebSocket 消息 {
    type: "chatHistory",
    source: "displayChat",
    mode: currentContext.mode,
    target: currentContext.mode == "private" ? currentContext.privateTarget : null,
    sessionId: currentContext.mode == "private" ? currentContext.privateSessionId : "default"
  }
  不读取本机聊天目录，不拼接 Android filesDir 或 HOME 路径
```

```text
过程 handleScopedChatHistory(snapshot)
  如果 snapshot.type == "roleHistory"
    仅当 snapshot.role == currentContext.roleTarget 时替换角色历史
    返回
  如果 snapshot 不是当前对象和会话的响应
    忽略或放入后台缓存
    返回
  清空当前消息视图
  只渲染 snapshot.history
```

```text
服务端 handleChatHistoryRequest(data)
  如果 data.source == "displayChat"
    scope = { mode: data.mode || "group", target: data.target, sessionId: data.sessionId }
    history = chat.getHistory(scope + { preserveThink: true })
  否则
    history = chat.getHistory({ preserveThink: false })
  通过当前 WebSocket 返回 chatHistory
```

## 23. code v30 发布验证（2026-09-22）

```text
构建 Offline code-only 更新包
  使用当前已发布清单作为基线
  codeVersion = 30
  requiredDependencyVersion = 5
  保留 apkMin.versionCode = 33
  签名并校验 code/dependencies lock 指纹

发布到局域网和外网
  原子上传 code/code-v30.zip
  保留 dependencies/dependencies-v5.zip 和 apk/aasc-display-offline-min-v33.apk
  原子替换 manifest.json
  校验两端清单签名、版本和 Content-Length
  校验本地与远端文件 SHA-256
  精确删除旧 code-v* 版本，不触碰模型、日志、配置和非版本资源
```

```text
过程 controlHandleChatSession(snapshot)
  用服务端 session 覆盖本地 session
  更新模式和会话选择器
  重新执行 renderHistory()
  如果当前页面未拥有对应历史快照
    通过现有历史接口请求，而不是访问文件
```

## 4. 聊天同步

```text
过程 sendDisplayChatMessage(text)
  如果 text 为空
    返回
  生成全局唯一 requestId
  使用当前 ChatContext 组装 chatMessage
  将 requestId 加入待确认集合
  通过现有 WebSocket 发送
  服务端负责写入历史、调用 LLM 和向控制端/显示端广播
```

```text
过程 handleChatChunk(message)
  如果 requestId 已经完成或片段序号已处理
    忽略重复片段
  如果 message.sessionId 不是当前 ChatContext.sessionId
    写入对应后台会话缓存，不显示到当前气泡
    返回
  将正文片段追加到正文缓冲
  将 think 片段追加到 think 缓冲
  使用现有过滤规则更新显示端消息气泡
  不把动作计划字段写入正文
```

```text
过程 handleChatResponse(message)
  按 requestId 完成待确认集合
  将服务端最终正文、think、usage 和错误状态写入当前会话
  如果存在 mmd.action.plan
    丢给 MmdActionController
  TTS 只接收正文分流结果
  向聊天气泡提交正文和 think 的最终状态
```

```text
过程 handleChatHistory(snapshot)
  校验 snapshot.type、targetId、sessionId 和 historyVersion
  如果 snapshot 不是当前请求或当前上下文
    放入后台会话缓存
    返回
  用服务端历史替换本地历史
  重建 requestId 去重集合和未完成响应状态
```

## 5. 分层开关

```text
过程 setChatVisible(visible)
  state.chatVisible = visible
  更新 chatLayer 的可见性和 pointer-events
  如果 visible
    body 设置 display-chat-open
    interactionLayer.zIndex = 14
    确保 interactionLayer 低于 chatLayer（under-mmd 时为 15，否则为 20）
  否则
    body 移除 display-chat-open
    interactionLayer.zIndex 恢复为 50
    清除输入焦点和键盘 inset
  不停止 mediaLayer 或 mmdLayer
```

```text
过程 setMmdVisible(visible)
  state.mmdVisible = visible
  更新 mmdLayer 的可见性
  如果 visible
    恢复模型渲染循环和动作时钟
  否则
    暂停渲染循环、动作采样和非必要骨骼计算
  不清理已缓存的模型资源
```

```text
过程 sendSelectedDisplayMmdVisibility(visible)
  如果当前没有选中的 displayId
    显示“请先选择显示端”
    返回
  发送 { type: "control", displayId, action: "mmdVisibility", value: visible }
  控制端更新对应按钮的 active 状态
```

```text
过程 handleDisplayControl(message)
  如果 message.type 不是 control 或 message.action 不是 mmdVisibility
    交回已有控制消息处理流程
    返回
  调用 DisplayStage.setMmdVisible(message.value === true)
  更新显示端角色按钮文字、aria-expanded 和 MMD pointer 状态
  返回 control ack，不改变媒体播放状态
```

实现约束：`body.display-chat-open` 和 `#voiceTextDisplay[data-chat-suppressed="true"]` 都使用 `display: none !important`。这样即使现有 TTS/语音识别流程重新设置 `voiceTextDisplay.className` 或行内布局，也不会在聊天打开期间显示播报文字。

实现映射（2026-10-29 更新）：`display-chat.css` 负责输入区单列及按钮横排；`display-stage.js` 维护聊天可见性和字幕抑制状态；`controls.js`/`websocket.js` 负责控制端按钮和 ACK；`display.html` 处理 `mmdVisibility` 并回传状态。

```text
过程 setMmdOrder(order)
  如果 order 不是 under-chat 或 over-chat
    使用 under-chat
  state.mmdOrder = order
  如果 order 是 under-chat
    mmdLayer 的视觉层级低于 chatLayer
  如果 order 是 over-chat
    mmdLayer 的视觉层级高于 chatLayer
    聊天关闭时 interactionLayer 保持最高交互层级
    聊天打开时 interactionLayer 仍低于 chatLayer
  保存为显示端本地偏好或通过既有远端配置流程保存
```

## 6. VRM 资源加载

```text
过程 loadVrmForTarget(target)
  读取 target.modelProfile.sourceUrl
  校验 sourceUrl 的协议为 https 且主机为 hub.vroid.com
  解析 /characters/{characterId}/models/{modelId}
  请求同源 /api/vrm/model?url={sourceUrl}
  服务端校验模型 ID 并返回 modelId、characterId、modelUrl 和 cacheKey
  浏览器优先从 Cache API 读取 modelUrl
  缓存未命中时请求同源 /api/vrm/model/file?modelId={modelId}
  服务端向 VRoid optimized_preview 请求 X-Api-Version=11
  服务端只跟随 hub.vroid.com 到受控 CloudFront 资源的有限重定向
  校验响应状态、MIME 和下载大小上限
  使用 AES-256-CBC 解包响应头中的 IV/Key，再用 zstd 解压并校验 GLB 头
  如果 GLB 包含 PIXIV_vroid_hub_preview_mesh 5.0 扩展
    根据最终 optimized_preview 资源路径和扩展时间戳生成确定性种子
    恢复 POSITION accessor 的三个坐标分量
  使用 GLTFLoader + KTX2Loader + VRMLoaderPlugin 创建 VRM
  清理不必要顶点和关节
  应用 VRM0 朝向修正、角色缩放和默认表情
  将 VRM 绑定到当前 roleId 和 modelId
  释放旧角色的动作、表情、场景和事件监听
  启动待机动作
```

```text
过程 handleVrmLoadFailure(error)
  记录 sourceUrl、modelId、错误分类和 requestId
  如果 Cache API 中存在已下载的 modelUrl 响应
    回退缓存并标记为 stale
  否则
    显示角色占位状态
    保持聊天和媒体可用
```

```text
过程 proxyVroidModel(request, response)
  解析并校验 modelId 为数字字符串
  构造 https://hub.vroid.com/api/character_models/{modelId}/optimized_preview
  带 X-Api-Version=11、Referer 和固定 User-Agent 发起请求
  最多跟随 3 次重定向
  只允许 hub.vroid.com 或 cloudfront.net 目标
  校验下载大小不超过上限
  读取 AES-CBC + zstd 载荷并校验解压结果为 GLB
  以 model/gltf-binary 返回恢复后的模型，并设置短期公共缓存
  非 2xx、超时或超出大小限制时返回可观察的错误
```

## 7. 动作计划和低级命令

```text
过程 executeMmdActionPlan(plan)
  校验 plan.roleId 和 plan.sessionId 等于当前上下文
  校验 priority、expiresAt、step 数量和资源引用白名单
  按 interruptPolicy 处理正在播放的动作
  对每个 step
    将语义动作映射到预置 motionResourceId
    校验时长、强度、表情和骨骼范围
    加入对应动作轨道
  同步执行可并行的表情和口型轨道
  失败时执行 fallbackAction
  只向动作状态面板报告错误，不修改聊天正文
```

```text
过程 executeMmdAgentCommand(command)
  校验 command.type 和 command.args
  如果 command.type 是 MOTION_ADD
    将资源 ID 映射为 VMD/VRMA/FBX
    交给动作播放器
  如果 command.type 是 MOTION_DELETE
    停止指定动作轨道
  如果 command.type 是 MODEL_BINDFACE
    将 morph 名称映射为 VRM expression
    限制权重在允许范围
  如果 command.type 是 MODEL_BINDBONE
    将骨骼名称映射为 normalized bone
    限制旋转和位移范围
  如果 command.type 未知
    返回可观察的 unsupported_command 错误
  不执行 command 中的脚本、URL 或文件系统路径
```

## 8. VMD、表情和口型

```text
过程 loadVmdMotion(resourceId, model)
  读取已校验的 VMD 二进制资源
  用 mmd-parser 解析骨骼、表情和相机数据
  只保留允许的骨骼和表情轨道
  将 MMD 骨骼映射到 VRM normalized bones
  将 MMD morph 映射到 VRM expressions
  生成浏览器 AnimationClip
  交给动作播放器，禁止直接修改全局场景
```

```text
过程 applyTtsLipSync(audioTimeline)
  从现有 TTS 音频时间线取得基础口型事件
  将事件映射为 VRM vowel expression
  与当前动作表情按优先级叠加
  音频结束后平滑回到默认表情
```

## 9. 异步复杂动作生成

```text
过程 submitComplexMotionRequest(description, context)
  将自然语言转换为结构化动作描述
  生成带 context、roleId、sessionId 的 mmd.motion.generate 请求
  通过现有任务执行链路异步提交
  聊天正文立即继续显示，不等待动作文件
  服务端生成、重定向、校验并缓存 VMD 或等价资源
  完成后广播 motionResourceReady
```

```text
过程 handleMotionResourceReady(message)
  校验资源哈希、角色兼容性和会话上下文
  如果资源属于当前会话
    将资源加入动作计划缓存
    按用户可见的计划状态决定是否播放
  否则
    只缓存资源元数据，不自动播放
```

## 10. 断线、错误和性能

```text
过程 handleDisplayReconnect()
  重新连接现有 WebSocket
  请求服务端权威聊天、角色和会话快照
  先恢复 ChatContext，再恢复消息列表
  丢弃无法确认的旧流式片段
  对待发送草稿提示用户确认后重发
```

```text
过程 onStageVisibilityChanged(visible)
  如果页面不可见或 mmdVisible 为 false
    暂停 MMD 渲染循环和动作采样
  否则
    按当前时间戳恢复动作时钟
  媒体层按原有可见性策略运行
```

```text
过程 releaseRoleRuntime(roleId)
  停止角色动作轨道和音频口型绑定
  移除 VRM scene、Canvas 引用和 ResizeObserver
  清理当前运行时缓存，但保留已校验磁盘资源
  确认旧角色不再接收新的 action plan
```

## 11. 静态模型资源代理

```text
声明 MmdModelProfile { resourceId, fileName, version, sha256, modelUrl }
声明 MmdAssetSource { baseUrl = "http://c.aasc.us/mnt/mmd/", fileName }

过程 createStaticMmdModelProfile(fileName, metadata)
  校验 fileName 只包含安全的单层文件名和允许的 vrm/glb/vrm.zst/glb.zst 扩展名
  生成 resourceId、version、sha256 和同源 modelUrl
  不把任意外部 URL 写入模型配置
  返回 MmdModelProfile
```

```text
过程 resolveMmdAssetUrl(baseUrl, fileName, dnsLookup)
  解析 baseUrl 并确认协议为 http、主机为 c.aasc.us、路径为 /mnt/mmd/
  解析 c.aasc.us 的 IPv4 地址
  用解析后的 IP 替换 URL 主机
  不设置 Host 请求头
  拼接经过校验的 fileName 并返回资源 URL
```

```text
过程 proxyStaticMmdModel(request, response)
  读取并校验 fileName 或 resourceId
  通过 resolveMmdAssetUrl 得到 IP 资源地址
  请求静态资源并限制重定向、响应大小和响应类型
  校验 GLB/VRM 文件头和可选 sha256
  以 model/gltf-binary 通过本地 HTTPS 同源接口返回
  失败时返回可观察错误并保留聊天、媒体和占位角色
```

```text
过程 loadDefaultMmdModel()
  使用 default-vroid.vrm.zst 创建 MmdModelProfile
  通过 /api/vrm/model/static?file=default-vroid.vrm.zst 获取模型
  将模型 URL 交给 three-vrm 运行时
  后续收到 mmd.model.profile 或 vrm.model.profile 时按 fileName 切换模型
```

## 2026-09-21 聊天层隐藏恢复与语音聊天同步

```text
过程 setDisplayChatVisible(visible)
  只切换 displayChatLayer 的可见状态和 aria-hidden
  不重建聊天 DOM，不清空 state.session、state.history 或 state.streaming
  如果 visible 为 true
    用当前 state.session 渲染对象、角色和会话选择器
  如果 visible 为 false
    释放输入焦点，但保留当前对象、角色和会话选择
```

```text
过程 handleDisplayChatInput(message)
  校验 requestId、displayId 和 content
  如果 displayId 属于当前显示端
    追加用户气泡
    创建 requestId 对应的“正在思考”流式气泡
    将 requestId 保存到 streaming
```

```text
过程 sendVoiceChatUpdate(displayId, message)
  向控制端广播 message
  同时向 displayId 对应的显示端发送 message
  仅用于语音输入触发的聊天消息，不改变普通语音命令的目标
```

```text
过程 setVoiceTextVisible(text, visible)
  更新 voiceTextDisplay 的文本和语音状态 class
  如果 displayChatLayer 可见
    写入 chatSuppressed=true
    使用最高优先级隐藏 voiceTextDisplay
  否则
    清除 chatSuppressed
    按当前播放/识别状态恢复文字显示
```

## 2026-09-21 聊天层联动语音监听会话

```text
声明 DisplayChatVoiceContext { visible, mode, target }
声明 VoiceConversationState { state, target, expiresAt, timerPaused, remainingMs }

函数 getDisplayChatVoiceContext()
  如果 session.mode == "private"
    返回 { mode: "private", target: session.privateTarget }
  如果 session.mode == "role"
    返回 { mode: "private", target: session.roleTarget }
  返回 { mode: "group", target: null }
```

```text
过程 syncDisplayChatVoiceContext(visible)
  context = getDisplayChatVoiceContext()
  通过当前显示端 WebSocket 发送
    { type: "displayChatVisibility", visible, mode: context.mode, target: context.target }

过程 onDisplayChatTargetChanged()
  如果聊天层可见
    syncDisplayChatVoiceContext(true)
```

```text
过程 handleDisplayChatVisibility(displayId, message)
  校验 visible 为布尔值
  校验 mode 只能是 group/private；private 必须有非空 target
  记录当前显示端 chatLayerVisible
  如果显示端未启用语音监听
    不修改 disabled 会话状态
    返回
  如果 visible == true
    取得当前 active 会话剩余时间；没有 active 会话时使用当前会话窗口时长
    清除服务器计时器
    设置 activeGroup 或 activePrivate、target、timerPaused=true、remainingMs
    广播权威 voiceConversationState
  如果 visible == false 且当前会话 timerPaused == true
    使用 remainingMs 创建新的服务端到期时间
    设置 timerPaused=false
    广播权威 voiceConversationState
```

```text
过程 resumeDisplayConversationTimer(displayId, preserveRemaining)
  如果 preserveRemaining 且 remainingMs 有效
    expiresAt = 当前时间 + remainingMs
  否则
    expiresAt = 当前时间 + 当前会话窗口时长
  由服务端 setTimeout 负责到期迁移到 waitingWake
  显示端只按 expiresAt/remainingMs 更新倒计时 UI
```

## 13. Android 入口与聊天下方语音 UI 层级

```text
常量 DISPLAY_STAGE_Z_INDEX = 3000
常量 DISPLAY_VOICE_STATUS_Z_INDEX = 2000
常量 DISPLAY_MMD_Z_INDEX = 10
常量 DISPLAY_BROADCAST_Z_INDEX = 15
常量 DISPLAY_CHAT_Z_INDEX = 20

过程 layoutControlEntry()
  controlToggleButton.gravity = TOP | START
  controlToggleButton.marginLeft = 12dp
  controlToggleButton.marginTop = 12dp
  折叠状态仍使用左侧窄把手；展开状态仍使用完整「控制端」按钮

过程 renderDisplayVoiceLayers()
  displayStageLayers.zIndex = DISPLAY_STAGE_Z_INDEX
  voiceStatusRow.zIndex = DISPLAY_VOICE_STATUS_Z_INDEX
  displayMmdLayer.zIndex = DISPLAY_MMD_Z_INDEX
  displayBroadcastLayer.zIndex = DISPLAY_BROADCAST_Z_INDEX
  displayChatLayer.zIndex = DISPLAY_CHAT_Z_INDEX
  voiceTextDisplay 挂在 displayBroadcastLayer 内并使用绝对定位
  voiceConversationCountdown 与 voiceConversationConfirmationCountdown 继续沿用原有位置、旋转和计时刷新
  因 displayChatLayer 高于 displayBroadcastLayer，聊天层始终覆盖 TTS 文字与天气详情
  聊天打开时 displayInteractionLayer.zIndex = 14，低于聊天层的 15/20
  聊天关闭时 displayInteractionLayer.zIndex 恢复为 50，保持原有控件层级
  聊天打开或异步 TTS 文本更新时，不改变倒计时状态，不允许语音文字越过聊天层
```

## 14. 播报辅助层与聊天层语音自动发送

```text
声明 DisplayBroadcastLayer { mmdBelow, chatAbove, popupNodes }

过程 appendChatAwareWeatherPopup(popup)
  将 popup 放入 displayBroadcastLayer
  标记 popup 为 chat-suppressible
  popup 的生命周期计时继续运行

过程 appendChatAwareResponsePopup(popup)
  将普通 response 类型的 TTS popup 放入 displayBroadcastLayer
  标记 popup 为 chat-suppressible
  popup 的生命周期计时继续运行

过程 setDisplayChatVisible(visible)
  切换 body.display-chat-open
  如果 visible == true
    隐藏 displayBroadcastLayer 中的 chat-suppressible 天气弹窗
    隐藏 displayBroadcastLayer 中的 chat-suppressible 普通 TTS 弹窗
    隐藏 voiceTextDisplay
  如果 visible == false
    恢复仍存在且未到期的天气弹窗
    恢复仍存在且未到期的普通 TTS 弹窗
    恢复仍为 voice-text-visible 的 TTS 文字
```

```text
过程 processDisplayVoiceInput(displayId, finalText)
  读取当前显示端 chatLayerVisible 和聊天监听上下文
  如果 chatLayerVisible == true 且 finalText 为最终识别文本
    绕过普通语音对话确认拦截
    使用当前聊天会话调用 handleChatMessage
    sendToControl 同时发送给控制端和发起语音的显示端
  否则
    沿用原有 voiceCommand 唤醒、确认和指令路由
```

```text
过程 handleVoiceChatResponse(message)
  向控制端广播 chatInput/chatChunk/chatResponse
  如果来源是显示端语音输入
    额外向来源 displayId 发送同一消息
  显示端聊天窗口按 requestId 更新用户气泡和流式回复
```

```text
过程 sendVoiceChatCompletionFallback(displayId, fullMessage, speech)
  如果来源显示端具有 voicePlayback 能力
    不发送 voiceCommand/action=response 兜底弹窗
    由 tts/playAudio 和聊天气泡展示本次回复
    返回
  如果来源显示端不具有 voicePlayback 能力
    发送 voiceCommand/action=response
    detailText 使用 speech 或 fullMessage
    由显示端播报辅助层显示文字兜底
```

实现约束：聊天打开时不停止天气/TTS 音频；弹窗隐藏使用 CSS 状态而不是删除 DOM，
以便聊天关闭后按原计时自动恢复或自然过期。

## 15. 普通聊天回复的语音能力兜底（2026-09-21）

- 普通语音聊天完成回传按来源显示端的 `voicePlayback` 能力分流。
- 有语音播放能力的显示端只接收 TTS 音频/播报文字和聊天同步消息，不再重复创建 response 弹窗。
- 没有语音播放能力的显示端继续接收 `voiceCommand/action=response`，作为文字显示兜底。
- 语音实际切换到其他显示端播放时，兜底判断仍基于来源显示端能力，不改变既有播放目标选择规则。

## 16. 天气播报的语音能力兜底（2026-09-21）

```text
过程 sendWeatherResult(displayId, speechText, detailText, weather)
  如果来源显示端具有 voicePlayback 能力
    由 tts/playAudio 播报 speechText
    不发送 voiceCommand/action=weatherResult
    返回
  如果来源显示端不具有 voicePlayback 能力
    发送 voiceCommand/action=weatherResult
    text 使用 speechText
    detailText 使用 detailText
    由显示端播报辅助层显示天气详情文字兜底
```

- 天气实际 TTS 目标选择仍由现有通用语音路由决定；只按来源显示端能力决定是否发送天气详情兜底弹窗。
- 天气详情弹窗仍使用 `displayBroadcastLayer` 和 `chat-suppressible` 状态；聊天打开时隐藏，关闭后按原生命周期恢复。

## 17. TTS 播报文字自适应布局（2026-09-21）

```text
过程 getVoiceTextAdaptiveMetrics(rotationLayout, text)
  shortSide = min(rotationLayout.layoutWidth, rotationLayout.layoutHeight)
  edgeMargin = clamp(round(shortSide * 0.04), 8, 32)
  availableWidth = max(rotationLayout.layoutWidth - edgeMargin * 2, 1)
  viewportScale = clamp(shortSide / 720, 0.6, 1)
  widthScale = clamp(availableWidth / 720, 0.6, 1)
  textScale = clamp(1 - max(text.length - 60, 0) / 500, 0.65, 1)
  fontSize = clamp(36 * min(viewportScale, widthScale) * textScale, 16, 36)
  返回 edgeMargin、availableWidth、fontSize、maxHeight
```

```text
过程 applyVoiceTextAdaptiveLayout(rotationLayout)
  设置 voiceTextDisplay 的 font-size 为 metrics.fontSize
  设置 max-width 为 metrics.availableWidth
  设置 max-height 为旋转逻辑画布高度减动态安全边距
  设置 overflow-wrap、word-break 和 overflow-y，保证长文本不越出视口
  90/270 度旋转时使用同一 edgeMargin 作为左右侧边距
```

- 字号和边距使用 CSS 像素逻辑视口计算，不依赖设备物理 DPI；300% Android 缩放后仍按 WebView 实际可用区域适配。
- 自适应只改变播报文字视觉布局，不改变 TTS 音频队列、聊天隐藏逻辑和旋转方向。

## 18. TTS/天气弹窗逻辑视口边距适配（2026-09-22）

```text
过程 getVoicePopupAdaptiveMetrics(rotationLayout)
  logicalWidth = max(rotationLayout.layoutWidth, 1)
  edgeGap = clamp(round(logicalWidth * 0.05), 12, 64)
  maxWidth = max(logicalWidth - edgeGap * 2, 1)
  maxHeight = max(rotationLayout.layoutHeight - edgeGap * 2, 1)
  返回 edgeGap、maxWidth、maxHeight
```

```text
过程 applyRotationPopupLayout(rotationLayout)
  对每个 voice-response-popup
    使用 border-box，确保 padding 计入 maxWidth
    设置 --popup-edge-gap = metrics.edgeGap
    设置 maxWidth = metrics.maxWidth
    设置 maxHeight = metrics.maxHeight
    保持当前旋转角度和纵向滚动
```

- TTS 和天气详情共用同一组弹窗宽度/边距规则，左右空隙按旋转后的当前逻辑视口宽度的 5% 计算，并限制在 12px–64px。
- 边距使用当前 CSS/逻辑视口计算，不直接使用物理分辨率或首次加载的固定像素，避免 Android 200%/300% WebView 缩放时固定边距占据过大比例。
- 弹窗的聊天隐藏、旋转层级和生命周期不变。

## 19. 聊天下拉选项状态对比（2026-09-22）

```text
过程 renderDropdown(items, selectedValue)
  对每个 option
    selected = item.value 等于当前选中值
    设置 aria-selected = selected
    设置 data-selected = selected
    selected 时增加 is-selected 状态标记
```

- 未选中项使用浅色菜单表面和次要主题文字；选中项使用较深的主题强调背景、主文字、加粗和左侧状态标记。
- 悬停/聚焦样式不能覆盖选中项的最终状态，避免选中和未选中显示成同一种颜色。
- 角色对象下拉菜单和聊天会话下拉菜单必须共用同一套 HTML option 状态样式，不能只有其中一个下拉框区分选中状态。

## 20. 聊天输入操作区位置（2026-10-29 更新）

```text
  已有声明 := compose、textarea、attachments、display-chat-compose-actions
  新增定义 := 单列输入区、横向等宽按钮行
  操作流程 := 上下文统计 → 附件预览 → 全宽 textarea → 清空/附件/发送按钮行
  compose 网格列 := minmax(0, 1fr)
  附件容器 := 最小宽度0，允许长文件名预览在当前行内收缩
  操作区 := 横向、不换行；三按钮各占相同份额
  发送按钮保留主题强调色
  软键盘与安全区 := 沿用现有底部内缩；所有布局仍随聊天舞台旋转
```

- 输入框独占一行，三个按钮在下一行按清空、附件、发送横向等宽排列；窄屏保持相同顺序。
- 附件、清空和发送按钮复用原有事件与 WebSocket 协议，只调整布局。

## 21. 聊天对象标签和目标类型样式（2026-09-22）

```text
过程 buildTargets()
  创建目标 { value: "group", title: "群聊", kind: "group" }
  将默认助手和角色列表转换为 { value, title: assistantName, kind: "assistant" }
  按 title 去重，避免同一助手同时显示 role/private 两个重复选项
  不把所有角色、私聊或角色等路由提示拼接到 title
```

```text
过程 renderTargetOptions()
  对每个 target
    label = target.title
    kind = target.kind
  调用 renderDropdown(items, selectedValue)

过程 renderDropdown(items, selectedValue)
  将 item.kind 写入 option.dataset.targetKind
  保留 value、aria-selected、data-selected 和 is-selected
```

- 群聊选项的显示文字必须严格为“群聊”；助手/角色选项只显示名称。
- 群聊使用 `data-target-kind="group"`，助手/角色使用 `data-target-kind="assistant"`；两类选项的未选中和选中背景均需有可辨识差异。
- `parseTarget()` 保留现有 `group`、`role:<name>` 和 `private:<name>` 内部路由，不因显示文字简化而改变聊天目标。
- 会话下拉菜单不设置目标类型，继续使用通用下拉样式。

## 22. Android 控制端收起入口边缘吸附（2026-09-22）

```text
过程 setControlButtonState(state)
  设置入口 gravity = TOP | START
  如果 state == COLLAPSED
    width = 42dp
    leftMargin = -21dp
    topMargin = 0dp
    保留约半个窄把手可见
  否则
    恢复 leftMargin = 12dp
    topMargin = 12dp
    显示完整控制端按钮
```

- 负边距只用于收起态，展开态继续保留安全边距和原有点击状态机。
- 不改变控制端入口的可见性判断、页面展开逻辑或显示端 WebView 布局。

## 19. MMD 可见性双向同步与显示端状态持久化（2026-09-22）

```text
结构 DisplayState
  mmdVisible = true
  其他已有媒体、旋转、裁剪、播放和语音状态字段保持不变
```

```text
过程 toggleControlMmdVisibility()
  如果 currentDisplayId 不存在
    显示“请先选择显示端”
    返回
  如果 Controls.mmdVisible 不是布尔值
    显示“正在同步 MMD 状态”
    返回
  desiredVisible = not Controls.mmdVisible
  发送 { type: "control", displayId: currentDisplayId,
         action: "mmdVisibility", value: desiredVisible }
```

```text
过程 applyMmdVisibilityState(displayData, desiredVisible)
  如果 desiredVisible 不是布尔值
    返回失败
  displayData.state.mmdVisible = desiredVisible
  使用 updateDisplayStateById(displayData.displayId, displayData.ip,
    { mmdVisible: desiredVisible }) 持久化
  发送 { type: "control", action: "mmdVisibility", value: desiredVisible }
    到目标显示端
  广播 { type: "mmdVisibilityChanged", displayId: displayData.displayId,
         visible: desiredVisible } 到所有控制端
  返回成功
```

```text
过程 handleDisplayMmdVisibilityRequest(displayId, visible)
  由显示端手动切换产生 mmdVisibilityRequest 消息
  服务端按 displayId 找到 displayData
  调用 applyMmdVisibilityState(displayData, visible)
  显示端按服务器广播的 control/mmdVisibility 应用最终状态
```

```text
过程 setDisplayMmdVisibility(visible)
  state.mmdVisible = visible === true
  更新 displayMmdLayer 的 is-visible 和 aria-hidden
  更新 displayMmdToggle 的 aria-expanded 和按钮文字
  调用 DisplayMmd.setVisible(state.mmdVisible)
  按 mmdVisible 与 chatVisible 更新 MMD pointer 路由
```

```text
过程 clickDisplayMmdToggle()
  desiredVisible = not DisplayStage.state.mmdVisible
  如果 display WebSocket 已连接
    发送 { type: "mmdVisibilityRequest", displayId, visible: desiredVisible }
    先应用本地视觉状态
  否则
    保持现状并显示连接错误
```

```text
过程 restoreDisplayMmdVisibility(displayState)
  显示端连接时服务端读取 displayStates[displayId].mmdVisible
  缺失字段按 true 兼容旧状态
  服务端发送 control/mmdVisibility
  显示端按服务器值更新按钮和 MMD 层
```

控制端只保留一个切换按钮；控制端、显示端和多个控制端最终都以服务端保存并广播的
`mmdVisible` 为准。状态按 `displayId` 隔离，不新增 HTTP 配置接口，不改变模型加载、动作
上下文和聊天会话生命周期。

## 23. 显示端交互舞台旋转适配（2026-09-23）

```text
过程 getRotationStageGeometry(viewportWidth, viewportHeight, rotation, keyboardInset)
  angle = rotation 规范化到 0、90、180 或 270
  如果 angle 是 90 或 270
    logicalWidth = viewportHeight
    logicalHeight = viewportWidth
  否则
    logicalWidth = viewportWidth
    logicalHeight = viewportHeight
  按 angle 将物理 safe-area 四边映射到逻辑 top/right/bottom/left
  将物理键盘遮挡量映射到旋转后对应的逻辑边
  返回 { rotation: angle, logicalWidth, logicalHeight, safeAreaSources, keyboardInsets }
```

```text
过程 applyStageRotation(rotation)
  geometry = getRotationStageGeometry(visualViewport.width, visualViewport.height,
    rotation, physicalKeyboardInset)
  保持 displayStageLayers 和播报辅助层为物理视口大小
  对 displayMmdLayer、displayChatLayer、displayInteractionLayer、displayArCalibration 分别设置
    逻辑宽高、居中锚点和同一旋转角度
  设置 displayStageLayers 的 data-rotation，供各层映射安全区 CSS 变量
  设置逻辑安全区、面板最大宽高和键盘边距 CSS 变量
  将 displayArTrackingVideo 设为同一逻辑宽高并绕物理视口中心旋转 angle
  调用 DisplayChat.resize()
  调用 DisplayMmd.resize(logicalWidth, logicalHeight)
```

```text
过程 applyRotation()
  更新 window.currentRotation
  更新媒体、既有语音文字和弹窗旋转
  调用 DisplayStage.setRotation(currentRotation)
```

```text
过程 getCanvasPoint(pointerEvent)
  physicalPoint = pointerEvent.clientX/clientY 相对 Canvas 变换后包围盒的位置
  angle = window.currentRotation
  按 angle 的逆变换将 physicalPoint 映射为 Canvas 逻辑 x/y
  normalizedX = x / canvasLogicalWidth * 2 - 1
  normalizedY = -(y / canvasLogicalHeight * 2 - 1)
  返回 { x, y, normalizedX, normalizedY }
```

```text
过程 getCalibrationPoint(pointerEvent)
  rect = calibrationCanvas.getBoundingClientRect()
  按旋转角度从 rect.width/height 还原 Canvas 逻辑宽高
  logicalPoint = mapViewportPointToStage(pointerEvent.clientX/clientY, rect, angle, logicalWidth, logicalHeight)
  返回将 logicalPoint 除以逻辑宽高并限制在 0..1 的选区坐标
```

- `getRotationStageGeometry` 返回逻辑宽高、安全区来源和软键盘边缘映射；`applyStageRotation` 为 MMD、聊天、交互控件、AR 校准及 AR 视频分别设置旋转几何，不创建新的包裹层，保留原 z-index 顺序。
- 各自应用相同旋转变换的层包括 MMD Canvas、聊天层、右上角灯光/定位入口与设置面板、底部聊天/角色/停止播报按钮。
- 播报辅助层继续留在物理视口坐标，因为 TTS/天气元素已由 `applyRotation()` 独立旋转。
- 仅改变渲染尺寸、位置和指针坐标；不改变聊天状态、MMD runtime 生命周期、语音队列、AR 权限或服务端状态协议。

## 24. 显示端 MMD 面板横屏布局与共用透明度（2026-09-29）

```text
过程 resizeDisplayStage(viewportWidth, viewportHeight, rotation)
  geometry = getRotationStageGeometry(viewportWidth, viewportHeight, rotation)
  logicalLandscape = geometry.logicalWidth > geometry.logicalHeight
  将 logicalLandscape 写入 displayStageLayers.dataset.panelOrientation
  如果 logicalLandscape
    按逻辑宽度与按钮列、安全边距计算面板宽度，上限 320px
    面板最大高度 = min(620px, 逻辑高度 - 逻辑安全区上下边距 - 24px)
  否则
    沿用竖屏面板宽度与高度计算

过程 layoutMmdPanel(panel, lightingControl, panelOrientation)
  如果 panelOrientation == landscape
    panel 设置为绝对定位
    panel.top = 0
    panel.right = lightingControl 按钮列宽 + 8px
    所有面板使用同一锚点，位于按钮列左侧
  否则
    panel 恢复原有按钮列纵向布局
  panel 使用 max-height 和 overflow-y:auto 限制短屏内容

过程 initializeSharedMmdPanelOpacity(panels)
  opacity = 从 localStorage 读取 aasc.display.mmdPanelOpacity.v1
  opacity = 校验后限制在 0..100；存储不可用或值非法时默认为 50
  对每个 panel
    在顶部添加面板不透明度 range 输入和百分比 output
    将 range.value 设置为 opacity
  设置 displayStageLayers 的 --display-mmd-panel-opacity = opacity%
  range input 变化时
    opacity = 当前 range.value
    同步三个 range 和 output
    更新 displayStageLayers 的 --display-mmd-panel-opacity
  range change 时
    同步上述值并尝试写回 localStorage；失败时保留本页内存状态
  CSS 将不透明度应用于面板、分类卡片和分类/子分类标题背景
  浅色主题仅在三面板展开按钮覆盖普通button重要渐变，背景保持transparent，文字使用主题色
  旧式group-header和details直接summary复用同一背景alpha，保留折叠事件
  CSS 不改变文本、表单控件和图标的不透明度，原禁用控件弱化保持
```

- 灯光、动作/物理、定位三个面板共用一份透明度状态；关闭后切换另一个面板时读取同一数值，刷新后恢复本地保存值。
- 面板定位使用逻辑舞台方向和旋转后的安全区，不依赖设备物理宽高顺序；测试网页构建副本使用相同的横屏锚点与不透明度语义。
- 不改变面板开合互斥、控件事件、MMD/AR runtime、聊天或服务端状态协议。

## 2026-09-29 MMD 角色平移与连续缩放（伪代码）

```text
状态 MmdPointerState 增加
  activeTouchPointers: pointerId -> canvasPoint
  touchGesture: null | { pointerIds, lastCentroid, lastDistance, didManipulate }
  translationDrag: null | { pointerId, lastPoint, didMove }

过程 handlePointerDown(event)
  如果 MMD 不可见或 pointerEnabled 为 false，返回
  point = 转换为舞台逻辑坐标
  如果 event.pointerType 是 touch
    记录 pointerId 与 point，并捕获 pointer
    如果当前只有一个 touch，按既有流程开始单指旋转并记录角色点击候选
    如果当前恰好有两个 touch
      清除点击候选和单指旋转状态
      用两点创建 centroid 与 distance 基线
    如果当前超过两个 touch，清除点击候选并忽略该组手势直到全部结束
    返回
  如果 event.button 是右键，开始平移、清除点击候选并捕获 pointer
  如果 event.button 是主键，沿用旋转和角色点击候选流程

过程 handlePointerMove(event)
  如果 pointerId 属于双指手势
    更新对应 point，计算当前两点中点 centroid 与间距 distance
    调用 runtime.translateModelByPixels(centroid - lastCentroid)
    调用 runtime.zoomCameraBy(distance / lastDistance)
    保存新的 centroid 与 distance，清除点击候选并标记手势已操作
    返回
  如果 pointerId 属于右键平移，调用 runtime.translateModelByPixels(point - lastPoint)，更新 lastPoint
  否则沿用既有单指/左键旋转流程

过程 handleWheel(event)
  如果 MMD 不可见或 pointerEnabled 为 false，返回
  阻止浏览器默认滚动
  factor = exp(-event.deltaY * 0.001)
  调用 runtime.zoomCameraBy(factor)

过程 handlePointerUpOrCancel(event)
  释放当前 pointer capture 并清理其状态
  双指手势任一 pointer 结束时清理整组；剩余 pointer 不转成旋转或点击
  右键拖动只结束平移，不触发角色互动
  仅单指/左键未超过 8 像素阈值的 pointerup 可触发角色点击
  pointercancel 不触发角色点击，并清除相关手势状态

过程 runtime.translateModelByPixels(deltaX, deltaY)
  依据当前相机朝向、模型深度、画布 CSS 高度计算屏幕平面世界位移
  调用 arFootAnchor.translateBy(worldDelta)

过程 runtime.zoomCameraBy(factor)
  拒绝非有限或非正倍率
  将相机距离倍率限制在 0.1 至 10
  普通模式更新轨道相机距离；MindAR 模式在最新跟随相机位置与定位图中心之间应用倍率
  不改变模型根缩放和定位锚点矩阵

过程 runtime.setArCameraPose({ anchorMatrix, projectionMatrix })
  从透视投影矩阵反解并保留 far
  固定 near = 1，重建深度裁剪矩阵项；保留视场角、长宽比和偏移项
  将规范化投影写入正式 PMX 相机，并保存为最后一次有效 pose

过程 arFootAnchor.setPose(pose, calibration)
  从独立 posePosition 计算跟踪校正，不把 manualOffset 混入脚底对齐误差
  自动尺度目标 = 基准尺度 * pose.scale * calibration.scale
  保存 posePosition 后再应用 manualOffset 到模型根位置

过程 arFootAnchor.reset()
  将根位置/尺度还原到模型基准值
  清空 manualOffset，供停止定位或更换模型使用
```

## 监听开关与单次输入入口（2026-10-09）

```text
DisplayStage 初始化独立 DisplayVoiceControls，注入 DisplayVoiceRuntime 和现有总线/传输
DisplayChat 发送及收到 chatInput -> 发布 chat.activity(active=true)
DisplayChat 收到 chatResponse 或丢弃流 -> 发布 chat.activity(active=false)
单次有效文本 -> DisplayChat.sendVoiceMessage -> 当前对象的统一 chatMessage
持续采集保持原语音会话门控；手动 ASR 只回传，避免服务端和页面重复执行
```

完整模式保存与资源生命周期伪代码见 [display-voice-controls.md](display-voice-controls.md)。

## 2026-10-09 重开后的聊天对象权威恢复（已实现并发布code50）

```text
chatSession默认字段增加roleTarget=null
setChatSession(session):
    按现有流程更新模式、私聊目标、会话ID
    如果输入含roleTarget:
        roleTarget = 输入为字符串且去空白后非空 ? 去空白字符串 : null
    使用已有saveSession写入chat-session.json
    返回完整权威会话
显示端接收chatSession:
    previousScope = 当前聊天范围
    session = normalizeSession(服务端会话)
    服务端含roleTarget时采用权威值（包含null）
    服务端缺roleTarget且mode==role时兼容保留当前角色
    范围改变时清理旧消息；面板可见才查询历史及通知可见会话
    不改变面板visible、不自动展开聊天
新页面初始化:
    默认关闭 -> 原有getChatSession -> 恢复privateTarget/privateSessionId/roleTarget
单次语音:
    按当前恢复后的session发送chat或roleChat，不依赖面板打开
```

2026-10-09 本轮修复已提交origion/master并发布code50至LAN/WAN，50项定向自测通过；签名、所有组件HTTP大小/SHA-256及精确清理通过。Android实际录音与重开验收待设备验证。
## 2026-10-10 右下入口与首次历史加载（聊天规则沿用code57，布局已更新code58）

```text
已有声明
  舞台逻辑尺寸与旋转安全区
  当前权威会话及聊天消息容器
  灯光组入口、底部聊天/角色/监听按钮

新增定义
  历史请求范围 = 模式、目标、会话标识
  灯光组底边 = max(12px, 逻辑安全底边) + 键盘底边避让

操作流程
  灯光组定位到逻辑右下安全边距
  面板放在入口组左侧，从下向上显示，允许覆盖顶部文字；限制可用高度并内部滚动
  聊天从关闭变为展开
    恢复隐藏期间保存的选择（如有）
    用当前会话范围查询历史；私聊同时查询会话列表
    展示当前已有消息，保留流式回复
  收到历史
    检查响应范围是否仍为当前会话
    过期范围响应不改写当前消息
    有效范围历史更新；流式回复保留并继续接收
  初始化恢复及重连
    以权威会话为准查询，避免默认群聊历史替换已恢复的私聊
```

实现补充（先于源码修改）：

```text
初始化快照请求仅在聊天模块已初始化且连接可用时发送
  请求角色、助手配置、权威会话；移除默认群聊历史请求
断线清除快照已请求标记；重连重新请求权威会话
首次收到会话或范围改变时（即使面板关闭）
  清除旧范围流式消息；按当前范围请求历史
每次从隐藏展开
  恢复隐藏选择并刷新标题；统一请求一次当前历史及私聊列表
历史请求增加 display-history 序列标识并保存最新标识
服务端现有 chatHistory 成功/失败和 roleHistory 成功消息回传显示端请求标识
  角色注册适配层及通用回退分支使用同一回传语义
收到带标识的历史仅在等于最新请求标识时应用
  旧服务端无标识时允许兼容；全部为其他会话的非空历史不清空当前消息
刷新历史前保存当前流式消息节点，刷新后接回原节点
  当前流式用户文本若已是历史末条用户消息则只保留历史中的一份
完成回复时让此前历史请求失效，避免旧快照擦除刚完成的回复
右下入口使用安全区及键盘底边/右边，不再额外上移
  面板相对入口组 absolute 定位，bottom=0，right=入口组实际宽度+8px
  横竖屏共用左侧底部锚点，面板从下向上显示
  展开任何设置面板时舞台 z-index=10001，按钮组 z-index=60，覆盖顶部普通文字及弹窗
  聊天打开时交互层整体降至 z-index=14，仍低于聊天层；聊天关闭后恢复默认 z-index=50
  舞台按逻辑高度扣除上下安全区与键盘计算面板最大高度
```

验证：9文件32项定向通过、零跳过，旧MMD夹具失败与HEAD基线相同（12项），无新增失败。服务包code-v57.zip（16,937,454字节，SHA-256 e1080872da7d6a3250b9a360accbb99021b2e3260eb185e89ce522a15ea22454）已发布LAN/WAN；签名及全部组件HTTP大小/SHA-256验证通过，两端清单字节一致、代码目录均仅保留code-v57.zip，精确清理无错误。源提交d2b72842，dependencies6/min34/种子39/dataRepair2复用；servicePackage=false，minApk=true/dependenciesPackage=false保持。 Android现场验收待完成。

## 2026-10-10 入口贴底与面板从下向上（已实现并发布code58）

```text
右下入口 bottom = max(12px, 逻辑安全底边) + 键盘底边
  删除原有58px底部按钮避让，不影响左下聊天/角色/监听按钮
所有设置面板相对入口组 absolute 定位
  top = auto，bottom = 0，right = 入口组实际宽度 + 8px
  横屏与竖屏共用此锚点，从下向上展开且不覆盖右侧入口
面板最大宽度 = min(320px, 舞台逻辑宽度 - 两侧安全/键盘边距 - 76px入口预算 - 8px间隔)
面板最大高度 = min(620px, 舞台逻辑高度 - 上下安全/键盘边距)
  高度随内容自然展开，超出则内部滚动
保持面板展开时舞台10001层、入口组60层；关闭恢复原3000层
右下角色常驻状态默认不显示；独立模型加载进度条保持
  加载失败状态只在上方显示，避免错误被静默吞掉
浏览器断言改为面板底部与入口底部对齐，右边在入口左边8px之外
  四向旋转、短屏、键盘、安全区、圆钮与下方按钮、最上层命中一并验证
```

最新布局5文件20项通过、零跳过；code-v58.zip（16,937,493字节，SHA-256 fe9ec07e287beef054023f49d509b2b30101f3c8fa2c38c76201deedb2771e93）已发布LAN/WAN；全部组件HTTP大小/SHA-256及RSA验证通过，清单字节一致，两端代码目录仅code-v58.zip，精确清理无错误。源提交7139b266，dependencies6/min34/种子39/dataRepair2复用，servicePackage=false、minApk=true/dependenciesPackage=false保持。

## TTS 三行滚动字幕伪代码（2026-10-13，已实现，待设备验收）

```text
已有声明 := voiceTextDisplay、showTtsText、hideTtsText、updateVoiceTextDisplay、DisplayStage、旋转布局
新增定义 := SubtitleState { historyLines, hideTimer, generation, scrollFrame, source, viewport }
常量 := visibleRows=3、maxHistoryLines=100、idleMs=30000、backgroundAlpha=0.1、blurPx=8
准备播报 := 读取DisplayLipSyncAudio当前来源 → 保存文字与来源代次，不提前显示
音频playing/timeupdate := 来源匹配 → 按可用宽度测量拆行
  累计字符数/全文字符数×真实音频时长 = 每行估算开始时刻
  当前时间进入下一行 → 只追加当前一行 → 保留最近100个已显示行
  用textContent与DocumentFragment批量刷新历史 → 显示外层 → 下一帧向上滚动
  重设30秒隐藏计时，回调检查内容来源与代次
暂停/等待 := 不推进字幕；来源清除/错误/停止 := 取消未显示行
无逐字时间戳 := 按字符长度估算，不声称逐字精确对齐
字幕布局 := 字号仅按逻辑视口适配；宽度为可用宽度；内部高度=字号×1.4×3
  外层加上下padding → 黑色上下渐隐背景（alpha最高0.2） → backdrop-filter blur(4px)
闲置隐藏/主动停止 := 取消计时与滚动 → 隐藏外层 → 保留全部有界历史
普通句结束 := 保留字幕和计时 → 继续音频队列
ASR/模型提示 := 非空提示取消TTS旧任务与待显示行 → 切换来源 → 用原样式更新提示；历史保留
空提示清理 := 来源不是提示则忽略 → 否则隐藏，避免旧提示回调隐藏TTS
聊天抑制 := 缓存与计时继续 → 复用DisplayStage隐藏 → 关闭时仅恢复仍可见状态
布局/方向变化 := 重排后重新定位最新行，不刷新闲置计时
```

代码映射：`js/display-tts-subtitles.js`负责历史/计时/滚动；`display.html`接入显示和停止/ASR事件；`css/display.css`负责三行与模糊背景。

补充确认：用户选择按播报进度逐行显示；使用现有音频来源记录及playing/timeupdate事件，按时长和字符数估算行时机。暂无逐字时间戳；暂停不推进，下一条来源替换未显示内容。

## TTS主题对比度伪代码历史（2026-10-13，v72，后由白字主题色细描边方案替代）

```text
已有主题状态 := UiTheme初始化/权威通知设置根data-theme-mode；缺少状态使用深色默认值
TTS默认样式 := 白色文字 + 黑色边缘阴影 + 黑色背景RGB
TTS浅色样式 := 根data-theme-mode=light → 深色文字 + 白色边缘阴影 + 白色背景RGB
字幕背景 := 纵向渐变，顶部alpha0 → 18%处alpha0.1 → 82%处alpha0.1 → 底部alpha0
背景模糊 := backdrop-filter blur(8px)，文字不参与filter
主题切换 := CSS自动更新颜色/渐变；字号、分行宽度、音频进度、历史与30秒计时保持
作用范围 := 仅voiceTextDisplay的tts模式，ASR/状态提示继续现有样式
自测提示 := 按主题核对颜色、边缘与渐变；命令发送成功不代表视觉验收通过
代码映射 := css/display.css与js/self-test.js；复用ui-theme.js，不新增配置或接口
```

```text
实现验收 := 40项既有主题/旋转/DPI通过；四种主题计算色与36px/151.1875px三行高度一致
设备验收 := API28/min40/code72健康 → 真实TTS播报 → dark白字黑边 → 恢复mint深字白边
时间与历史 := 闲置超过30秒截图隐藏 → 新短句截图仍含前两行历史；源码保留100行上限
发布验收 := code72 CRC/源码/两文件差异通过 → LAN/WAN全组件HTTP大小SHA256通过 → 精确清理旧code71
```

## TTS白字主题色细描边伪代码（2026-10-13，已实现并发布v73）

```text
输入 := TTS模式节点、既有主题accent-color、现有字幕布局
文字 := 时间文本同款白色rgba(255,255,255,0.9)，所有主题使用相同填色
细描边 := 0.5px × 主题accent-color，默认#00d2ff；paint-order=stroke fill保留白色字面
阴影 := 复用时间文本主题色下沿和2px/2px/8px黑色阴影；支持color-mix时主题下沿为65%主题色
背景 := 黑色纵向渐变，alpha0/0.3/0.3/0对应0%/18%/82%/100%；backdrop blur8px
主题更新 := 仅既有accent-color改变描边和下沿；填色、黑色背景、字号、字重和历史不变
作用范围 := 仅voiceTextDisplay的tts模式；ASR提示/时间文本样式沿用既有规则
字幕生命周期 := 三行/音频逐行推进/100行/30秒隐藏保留均复用既有模块
自测提示 := 核对白字、主题色细边和0.3模糊背景；命令发送不等于视觉通过
```

```text
样式验收 := 四主题填色与时间一致、阴影与时间一致、stroke0.5px匹配accent、alpha峰值0.3/blur8px、三行字号不变
设备验收 := API28/min40/code73健康提交 → 实际TTS播报 → 主题切换只改变细边 → 恢复原mint
发布验收 := code73 CRC/源码/与72仅两文件差异通过 → LAN/WAN全组件HTTP大小SHA256通过 → 精确清理旧code72
```

## TTS背景最高alpha 0.2（2026-10-13，已实现并发布v75）

```text
已有声明 := TTS模式节点、当前白字/主题色细边/三行进度模块与display.css
新增定义 := 字幕背景峰值alpha=0.2
背景色阶 := 黑色alpha0/0.2/0.2/0 → 0%/18%/82%/100%
背景模糊 := backdrop blur4px；文字与描边沿用时间文本样式
操作流程 := 更新两处渐变峰值及中文注释 → 同步自测显示提示 → 标记servicePackage=true
发布流程 := 构建最新服务代码包 → 成功后servicePackage=false → 发布内外网并验证
边界 := 当前节点整体opacity沿用显隐逻辑；不将0.2设为整个字幕元素透明度
```

用户进一步要求模糊强度减半，当前8px降至4px，与alpha0.2合并发布；此前8px描述保留为v73历史。

最终服务75已发布LAN/WAN，17721484字节/SHA256 16ad6ebdbb949598f561e34b301b8222d060999fb3b09615920e8b269a915dd1；签名清单SHA256 111499d8855d1dabf6dbac6bc27fcdf284af434edad6712a02b8eeb5bb93a163。CRC/最新源码对应、完整HTTP组件验证和精确清理通过。最终0.2/4px继续包含在配套登录服务76中；本次没有新增或运行自动化测试。

## 显示端聊天 Markdown 列表缩进（2026-10-15）

```text
ChatMarkdown.render
  无序 Markdown 列表输出 ul/li；有序 Markdown 列表输出 ol/li
  保持现有受控标签与文本转义

显示端聊天气泡样式
  display.css 全局重置已清除默认 margin/padding
  仅选择 .display-chat-message-body 下的 ul 与 ol
  设置 padding-inline-start = 24 CSS px，使正文缩进且标记位于气泡背景内
  设置列表块间距；不影响控制端列表或媒体文本列表

显示端只读自测
  获取 /css/display-chat.css
  检查气泡 ul/ol 规则包含 24 CSS px 起始缩进
  不请求聊天接口，不创建消息，不改变会话
```
