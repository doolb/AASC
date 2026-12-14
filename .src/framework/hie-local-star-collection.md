#skill: ai-code-translation

# framework：HIE 局部晶树采集

确认来源：用户选择实施方案的选项1。目标 Node.js；按用户已确认的 `subproject/aasc-hie/src` 结构落代码，不另建平台目录。完整流程与接口见 `subproject/aasc-hie/docs/spec/local-star-collection.md`。

## 已有声明

- FrameSource.next、OcrClient.read、NavigationRuntime.acceptObservation、NavigationGapQueue.report
- 子工程 recognition、execution、computation/navigation、runtime 及 CLI

## 新增定义

- RemoteDesktopClient { endpoint, token, timeoutMs, pending, socket }
- WindowsInteractiveInput { host, user, processName, timeoutMs, spawn, active }
- LocalCollectionRecognizer { profile, ocr, previousFrame }
- LocalCollectionNavigator { profile, noProgress, searchCount, sweepCoverage }
- InfinityNikkiStarCollection { frameSource, recognizer, executor, navigator, deadline, events }

## 操作流程

- 先建立插件单帧会话并校验来源和次序 // 旧画面不能核验后续动作
- 解码 JPG、PNG、BMP，按已支持尺度识别 HUD 或面板 // 不盲用手机坐标
- 优先局部图像模板和颜色连通区，数值必要时裁剪 OCR 区域 // 遵守低 OCR 优先级
- 以一次有限输入接近目标，再从新帧反馈修正 // 不回放固定绕树按键顺序
- 以阶段规则表串联观察、接近、查看、摇铃、拾取和复查 // 共用执行边界
- 通过插件或 SSH 交互式任务注入已校验动作，在远端 finally 释放 // 控制超时也不能留下按住状态
- 单次 I/O 默认60秒，短步默认上限800毫秒 // 区分请求超时和运动时长
- 分别记录树内清空、地面覆盖和入账差额 // 缺少背包基线时保持入账数量未知
- 在失焦、旧帧、未知场景、卡住或预算耗尽时停止并提交缺口 // 接收确认不能当成执行成功
- 退出时关闭本次连接并清理本次临时任务 // 不干扰其他 agent 的服务
