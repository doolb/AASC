# Windows 终末地的可选 ok-script 战斗桥接

2026-12-29 首版代码已写入，按要求未构建、未测试、未连接真实服务。下面介绍宿主接口。项目未附带第三方脚本、Python 运行环境或可直接开战的终末地任务文件。

## 准备

在运行 ok-script 的同一台 Windows 电脑使用 AASC-HIE。默认原生通道仍然可用。七份手机 goal 无需变更。Linux 上的进程不能直接使用 Windows 的 `127.0.0.1`。

1. 由使用者准备可信项目，按项目自身方式开启其本机 MCP 服务。桥接器从工程目录下的 `logs/mcp/connections/*.json` 和兼容的 `logs/mcp/connection.json` 读取连接。多个实例时在构造器传整数 `pid`。不要复制令牌或将连接文件提交到 Git。
2. 宿主在 `taskFiles` 内登记项目目录下的相对路径。文件需定义同步的 `Task(BaseTask)`，实现 `reset_to_start`、`verify_start_state` 和 `run`。脚本运行在外部 Python 进程中，仅允许已审查且限定一场的文件。注册的常驻触发器不能直接当作单场任务。
3. 实际执行时，使用本机私有、跨重启复用的 `journalDir`。提供宿主当前的 `contextProvider` 和视觉源。若调用 `createDailyRuntime`，可将 `okScriptBridge` 与原有设备适配器一起传入，复用运行时的 `vision`。桥接器自身仍须有 `journalDir`。

## 默认预览

下例从 `subproject/aasc-hie` 导入。路径和别名都是占位示例。预览不读连接文件、不启动 Python、不调用游戏。

~~~js
import { GoalOrchestrator, OkScriptMcpBridge } from './src/index.js';

const bridge = new OkScriptMcpBridge({
  projectDir: 'C:/Games/ok-end-field',
  taskFiles: { 'endfield-once': 'ok_tasks/endfield_once.py' },
  journalDir: 'C:/AASC/private/combat',
});
const runtime = new GoalOrchestrator({
  platform: 'windows-vd',
  okScriptBridge: bridge,
});
const goal = {
  profileId: 'endfield-pc-daily',
  kind: 'run_dungeon_combat',
  combatBackend: 'ok-script',
  taskKey: 'endfield-once',
  requestId: 'example-one-battle',
  constraints: { dryRun: true, timeoutMs: 180000 },
};
const preview = await runtime.executeGoal(goal);
~~~

也可用 `run_combat`。若宿主已加载 `data/combat/endfield/pc.profile.json`，可用 `profile` 传入该对象，省去 `profileId`。`combatBackend` 省略时沿用原生战斗。外部桥接失败不会自动转入原生战斗。不要在 `constraints` 内传入路径或工具名。

## 宿主接口

| 用法 | 行为 |
| --- | --- |
| `await bridge.listTasks()` | 只读连接。`tasks` 为上游注册的任务标识和类型，`taskKeys` 为本机允许的别名。二者没有自动映射 |
| `bridge.activeRunId` | 本实例持有的正在运行的任务标识。启动尚无回执或轮询已经结束时为空 |
| `await bridge.getRunStatus(runId)` | 读取指定运行的 `state`。服务重启后上游可能已不认识该标识 |
| `await bridge.stopTask(runId, { dryRun: false })` | 对本实例仍持有的运行请求取消，最终状态以原 `executeGoal` 返回值为准 |
| `signal` | 给目标传入 `AbortSignal` 可取消正在等待的调用。已发送的启动请求先等有界回执，以便获得准确的停止对象 |

只有真实授权且已核对当前设备时才显式设置 `constraints.dryRun = false`。按[日常上下文约定](daily-automation.md)提供当日 `date`、稳定的 `account`、`accountVerified`、`gameId` 和 `stateVerified`。执行前及结算前会调用动态上下文提供者复核。单个授权使用稳定的 `requestId`，同一请求恢复时保留原值。任务别名和请求标识可用英文字母、数字、点、下划线及短横线，首字符为字母或数字，最多 96 个字符。

默认单次 RPC 限时 5 秒，状态轮询间隔 500 毫秒，战斗期限 180 秒，取消清理期限 5 秒。可在桥接器设置 `rpcTimeoutMs`、`pollIntervalMs`、`stopTimeoutMs`。宿主自行提供的设备采集、OCR 和上下文读取也应有超时限制。

## 结果与人工接续

- `completed` 需要 `succeeded` 和新的明确成功结算帧。使用桥接器或宿主提供的 `vision.captureFresh`、`vision.readRoiOcr` 读取现有 PC 配置的结算区域。只确认通关，不自动点击领取、重开或恢复理智。
- `already-completed` 表示同一游戏日、账号和请求已有完成票据。`blocked` 或 `handoff-ai` 表示条件不符或缺少桥接。检查项目路径、实例、任务别名和当日上下文。
- `uncertain` 包括未收到启动回执、脚本结束但看不到成功画面、停止未确认等情况。保留票据，在外部项目核对原任务和游戏状态。不得清空记录或更换请求标识来自动重试。
- `stopping` 表示请求已发出，只有 `cancelled` 才表示取消已确认。`failed` 表示脚本失败，游戏可能已发生操作。断线后禁止同时调用原生战斗补打。
- AASC 追踪不保存上游令牌、返回的文件路径、原始错误或任务输出。上游自身产生的日志、截图和文件由其本地项目管理。

接口依据为上游 [MCP 服务](https://github.com/ok-oldking/ok-script/blob/master/ok/core/mcp_server.py)、[任务执行器](https://github.com/ok-oldking/ok-script/blob/master/ok/core/mcp_runner.py)和 [MCP 生命周期](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle)。本实现限定本机 JSON 响应模式，不对外提供通用工具代理。
