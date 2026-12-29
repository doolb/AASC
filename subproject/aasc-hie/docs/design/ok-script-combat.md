# Windows 终末地可选 ok-script 战斗通道

2026-12-29 确认先实现代码，暂不验证。本设计补充[原方案第 4.2 节及第 6.1 节](game-automation-middle-layer-and-ok-script-bridge.md)。默认继续使用原生 `CombatRuntime`。原方案中“按环境自动路由”的设想由宿主显式选择取代。

## 范围与入口

- 仅支持 `windows-vd` 上的 `endfield-pc-daily` 和 `endfield-pc-combat`。宿主在终末地 Windows 电脑上创建 `OkScriptMcpBridge` 并交给 `GoalOrchestrator`。`run_combat` 和 `run_dungeon_combat` 逐次指定 `combatBackend = 'ok-script'`，不能仅凭存在外部进程切换。手机、浏览器及七项日常不自动调用桥接。
- 外部项目由使用者单独准备和启动。AASC 使用标准库访问同机回环服务，不新增监听端口、远端配置接口或 Python 依赖。运行在另一台 Linux 机器上的宿主不能直接连接 Windows 的回环地址。
- 参照上游 [MCP 服务](https://github.com/ok-oldking/ok-script/blob/master/ok/core/mcp_server.py)和[任务执行器](https://github.com/ok-oldking/ok-script/blob/master/ok/core/mcp_runner.py)的接口。`list_tasks` 发现注册任务，`run_task` 接收专用任务文件的绝对路径。注册 ID 不等于可运行文件。宿主将已审查的单场战斗文件映射到 `taskKey`，目标不能提供脚本内容、文件路径或远端地址。
- 受信文件应定义同步的 `Task(BaseTask)`，负责准备、核对起始状态、执行一场及清理。外部进程拥有本机权限，宿主只配置不含购买、自动续战或未授权资源消耗的文件。桥接无法约束 Python 文件内部行为。

## 会话与副作用

1. 只读预览仅检查平台和任务别名，不启动或停止任务。任务发现与查询是单独的只读请求。未明确指定外部通道时保持原生行为，外部失败也不转交原生重打一场。
2. 只读选定项目下的连接文件，精确限定回环地址、端口、路径和进程。多个有效实例要求指定 PID。会话使用 [Streamable HTTP](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) 的 JSON 响应和协商后的协议版本。只开放列举、执行指定文件、查询及合作取消。令牌、任务源码、目录、原始异常和第三方返回的日志不进入目标结果或追踪。
3. 执行前核对当天账号、游戏、当前状态及稳定的 `requestId`。借用 `DailyJournal` 的同账号同游戏日独占占位，收到 `run_id` 后立即留存以备恢复。启动应答丢失时保留占位，不重发。已有请求只查状态，不根据旧的成功状态推断当前画面。
4. 中断或超时只对本次取得的运行标识请求停止，`stopping` 继续等待。停止不能确认时交接，禁止把已发取消等同于已停止。
5. 任务返回 `succeeded` 只说明脚本结束。前后使用同一个 AASC 视觉源，在终末地结算区域读取明确的成功提示。缺少新帧、仅有“结算／领取奖励”、状态冲突或无视觉源时保留未确认。仅通过已有脱敏追踪器记录可信结算帧，不调用会另存原图的外部截图接口。

[实现伪代码](../spec/ok-script-combat.md) · [使用说明](../usage/ok-script-combat.md) · [任务范围](../task/2026-12-29_ok-script战斗桥接.md)
