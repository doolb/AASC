# 纯 JS 原生战斗

[四款游戏的战斗脚本与调用示例](combat-scripts.md)覆盖终末地固定排轴、二重螺旋定时技能、异环文字出招表和蓝色星原三人队伍方案。以下说明以终末地默认策略为例。

## 从终末地 PC 宿主接入

宿主先确认 Windows 前台为目标游戏，复用已有的远程桌面连接、画面源、OCR 和现场上下文。`run_combat` 与 `run_dungeon_combat` 均接管当前场景中的一场战斗。选关、开始挑战、消耗确认、领取奖励与再次挑战由调用方另行处理。七项手机日常没有新增战斗步骤。

以下示例在 `subproject/aasc-hie` 中使用。`remote` 提供帧源和键鼠输入，也可通过 `frameSource` 单独提供画面。`contextProvider(profile, goal)` 读取当次游戏现场。示例默认只读，仍会读取当前画面。

~~~js
import { createDailyRuntime } from './src/index.js';

const runtime = await createDailyRuntime({ remote, ocrClient, contextProvider });
const controller = new AbortController();
const result = await runtime.executeGoal({
  profileId: 'endfield-pc-daily',
  kind: 'run_dungeon_combat',
  constraints: { dryRun: true, maxDryRunFrames: 4, maxDryRunSteps: 1 },
  signal: controller.signal,
});
~~~

- 单场也可指定 `endfield-pc-combat`，由 `endfield-pc-daily` 提供账号约束及遮罩。`executeDaily` 使用日常 ID，并在 `steps` 显式加入战斗目标。上层保持只读时，单步无法开启输入。预览结束后计划停止。
- 仅在已授权的单场任务中才设置 `constraints.dryRun` 为 `false`。宿主须提供现场核实的 `date`（配置时区当天，格式 `YYYY-MM-DD`）、`gameId`（`endfield`）、非空 `account`、`accountVerified` 与 `stateVerified`。后两项须为真。真实战斗还需要可用的结算 OCR。旧外部通道选择或 `taskKey` 将被拒绝。
- 可在停止按钮或失去前台时调用 `controller.abort()`。在采帧及识别后重新核对取消信号和时限，已发出的设备动作由驱动结束。每个宿主同时只接管一场。可用 `timeoutMs`、`maxSteps` 和 `maxFrames` 收紧限制。默认时限 180 秒，最多 2000 步。只读默认最多观察四帧或生成一个动作。
- 终末地连续两帧确认敌方证据后才出手。未锁定时最多连续尝试三次，每次间隔至少 300 毫秒。丢失目标时暂停动作，默认脱战宽限 1.5 秒。真实战斗在退出时释放按键，预览不发送任何设备输入。
- `result.actions` 保存这一场的动作和执行结果，`steps` 与 `frames` 分别记录动作步数与观察帧数。配置 `outputRoot` 后沿用当前目标的脱敏追踪。日常执行记录仅摘录状态、原因和已确认结果，不复制原始画面、账号或 OCR 文字。

## 如何解释返回值

| 高层状态 | 含义 |
| --- | --- |
| `dry-run` | 有限只读观察结束。`steps` 为零时没有计划动作 |
| `completed` | 本轮入战后出现明确胜利文字 |
| `failed` | 本轮出现明确失败文字 |
| `uncertain` | 已有结算页、结算含义不明或持续无法确认锁敌 |
| `ended` | 战斗证据消失，结果未确认 |
| `stopped`、`cancelled`、`aborted` | 达到上限、收到取消信号或帧异常 |
| `blocked`、`handoff-ai` | 身份、配置、并发或运行条件不允许继续，查看 `reason` |

## 独立原生调用

需要独立组装时，从 `src/index.js` 导入 `loadNativeCombatProfile` 与 `createNativeCombatRuntime`。按固定 ID 取配置，传入同平台设备和 `vision`，再调用 `runBattle()`。低层预览成功返回 `dry-run-completed`。低层调用方自行管理前台、身份及授权。宿主已有 `combatRuntime` 时可继续注入。

~~~js
import { loadNativeCombatProfile, createNativeCombatRuntime } from './src/index.js';

const profile = await loadNativeCombatProfile('endfield-pc-combat');
const combat = createNativeCombatRuntime(profile, { remote, vision, dryRun: true });
const preview = await combat.runBattle();
~~~

独立配置还包括 `dna-pc-periodic-combat`、`blue-star-cloud-android-combat` 和 `yihuan-cloud-android-combat`。显式提供 `combatScript` 时也能从日常宿主的单场入口选用这三份配置。Windows 传 `remote`，Android 传 `adb`，每次只传一种设备。以上入口均未在本次改动中运行或实机标定。
