# ok-script 战斗桥接伪代码

本页补充[原生战斗引擎伪代码](game-automation-middle-layer-and-ok-script-bridge.md)。只在高层战斗目标显式选择外部通道时生效。

## 已有声明和新增定义

```pseudocode
已有 GoalOrchestrator.executeGoal、withInputMode、DailyJournal、VisionPipeline、ExecutionTraceRecorder
新增 OkScriptMcpBridge { projectDir, taskFiles, pid, journalDir, vision, pollIntervalMs, rpcTimeoutMs, stopTimeoutMs }
目标 { kind, combatBackend, taskKey, requestId, context, constraints, signal }
运行摘要 { runId, state }，结算摘要 { matched }
```

## 目标路由和进程通信

```pseudocode
GoalOrchestrator
    战斗目标只接受 native 和 ok-script，默认 native，未知值拒绝
    native 保留现有原生配置、运行时和追踪
    ok-script 先检查 PC 终末地配置与宿主注入，拒绝手机或浏览器
    转交任务别名、请求标识、当日上下文、动态复核、只读作用域、取消信号和时限
    记录脱敏终态，不切换到另一通道补打

回环 MCP 客户端
    读取指定工程 logs/mcp/connections/*.json 及兼容 connection.json
    筛除越界、链接、无效进程、非本机 HTTP /mcp 和错误工程
    按 PID 过滤，对同一实例去重，多个实例或冲突凭据拒绝
    初始化和发送 initialized 通知，按协商版本与会话标识发送 JSON RPC
    校验响应长度、请求序号、工具错误，解包 structuredContent 或 JSON 文本
    仅允许 list_tasks、run_task、get_run_status、stop_task
    无论正常或异常均有界关闭本次协议会话，不终止外部进程
```

## 单次提交与恢复

```pseudocode
OkScriptMcpBridge.runBattle
    使用父级与本次 dryRun 的并集，默认只读
    核对游戏、平台、宿主别名，预览返回计划，不建立连接
    以当前上下文和请求标识生成独占票据，冲突或无上下文时拒绝
    已有提交只读原记录，有运行标识可查询，绝不重新提交或接管取消
    限定任务为可信项目内已配置的普通 Python 文件，禁止链接和目录穿越
    若有视觉源则读取开战前结算区域，已有结算或画面异常即停止
    协商连接后再核对账号、日期、状态及取消信号
    独占创建票据，调用一次 run_task，取得 run_id 即持久化未确认状态
    轮询 get_run_status，校验运行标识，停止请求后仍要等到终态
    取消或限时到达时用独立清理时限请求 stop_task，不对其他任务发出输入
    未知状态、响应丢失、失联或停止未确认时持久保留未确认状态
    任务失败或已取消时返回相应终态，不报告游戏通关
    succeeded 后复核当前上下文及新帧，只有明确成功才记录脱敏结算并完成票据
    上报状态、原因、运行标识和结算标志，不回传原始响应或 OCR 内容
```

## 单独只读与取消入口

```pseudocode
listTasks → 返回注册任务标识、类型及本机允许的任务别名，二者分开
getRunStatus → 核对运行标识，返回受限状态字段
stopTask → 默认预览，显式执行仅通知本桥接实例仍持有的运行，实际停止结果由原调用返回
```
