# 晶树采集的中层自动执行伪代码

状态：用户已选择选项1实施，2026-12-02；实现与验证进行中。目标 Node.js，沿用本子工程既有 src 分层；翻译与自测伪代码见根目录 `.src/framework/hie-local-star-collection*.md`。

## 已有声明

```text
帧源 := FrameSource.next
页面观察 := NavigationPageRecognizer.observe
运行时观察入口 := NavigationRuntime.acceptObservation
缺口队列 := NavigationGapQueue.report
现有单步入口 := NavigationRuntime.executePackageGoal
文字读取 := OcrClient.read，默认请求超时 60000 毫秒
```

## 新增定义

```text
RemoteDesktopClient { endpoint, credentialSource, capture, quality, requestTimeoutMs, sessionId }
WindowsInteractiveInput { host, user, credentialSource, processSelector, allowedActions, taskId }
CollectionObservation { frameId, capturedAt, source, scene, confidence, target, drops, motion, treeCounts, inventoryCount }
LocalCollectionProfile { frameSize, sceneMarkers, treeProbes, dropProbes, textRegions, keys, movementBudget, searchBudget }
LocalCollectionState { phase, previousFrame, targetHistory, sweepCoverage, noProgress, actionBudget, deadline }
CollectionResult { status, reason, treeCleared, groundChecked, droppedCount, collectedCount, inventoryDelta, evidence, gap }
```

## 操作流程

```text
运行参数 := 读取命令和明确指定的设备、插件地址、输入后端及私有凭据来源
配置 := 加载暖暖局部采集配置与导航包，校验尺寸、区域、阈值和预算
执行模式 := 显式启用执行，否则只观察
远端会话 := 使用现有插件认证协议建立会话，禁止把凭据写入证据
输入通道 := 按明确的后端选择插件或 SSH 交互式原生输入
阶段 := 观察；操作预算 := 配置预算；运行截止 := 本次启动时间加总时长限制

重复直到结果确定或预算用尽：
  原始帧 := 远端会话请求当前单帧，单次 I/O 超时 60000 毫秒
  当前帧 := 解码 JPG/PNG/BMP，绑定设备来源、帧序号和采集时间
  帧检查 := 核对来源、尺度、非过期及晚于前次动作完成时间
  帧检查失败 → 释放输入，保存证据，结果 := stopped

  场景 := 匹配配置的 HUD 或晶树面板标记
  当前观察 := 在场景对应区域识别目标、交互、掉落和运动反馈
  当前阶段确实需要数值且图像探针不足 → 仅裁剪对应 ROI 调用文字读取
  观察状态 := 将当前观察送入运行时观察入口
  干跑模式 → 返回当前阶段、证据和下一项计划，不发送任何输入

  下一项计划 := 依据阶段规则、当前观察及上次反馈选取一个动作
  计划无足够证据 → 在预算内等待或有限转向；预算耗尽则提交缺口并停止
  下一项计划需要输入 → 校验场景、当前目标、时长上限和最新帧
  输入结果 := 通过明确输入后端发送一个有限动作
  无论成功、失败或取消 → 释放该动作持有的按键和鼠标
  后续帧 := 重新采集；动作核验 := 比较后续观察与预期变化
  输入被接收不等于动作核验通过
  连续没有进展 → 在预算内退让后重新观察，仍无进展则停止
  不因发送超时重放未知是否已经执行的收获动作

阶段规则 := 按阶段名称选择规则，避免长串条件分支
  观察：确认晶树附近场景，建立背包计数基线；目标不在视野内则有限转向搜索
  接近：依据晶树/交互目标相对位置生成短步，初始单段移动不超过 800 毫秒
  查看：确认 F 交互后按 F，等新帧确认晶树面板
  读数：读取待收和储存量；均为零则进入复查，不能为了采集而盲走
  摇铃：重新确认面板及收获按钮，点击一次并观察待收变化和掉落
  拾取：按可见掉落生成局部目标；无可见目标则有限转向和分段绕行检查
  绕行：每段后更新相对目标、运动反馈与覆盖记录，不按固定 WASD 方形回放
  复查：再次查看面板，使用不同新帧复核零待收、零储存及地面检查覆盖
  入账：有有效背包基线则读取采集后数值并核对差额，否则实际入账数量保持未知

树已清空 := 两次新帧均确认待收 0 且储存 0
地面已检查 := 绕行与视角覆盖符合配置且连续检查无可见掉落
实际入账量 := 可靠的背包差额，否则未知
最终状态 := 按树、地面和入账各自证据产生 completed、partial 或 stopped
证据 := 保存状态、动作、新旧帧关系和停止原因，不含凭据
清理 := 释放本次输入、关闭本次会话、移除本次 SSH 临时任务
失败或不确定 := 通过缺口队列报告，保留后续重新观察所需信息
```
