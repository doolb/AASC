# 在 AASC 中使用已有战斗脚本

这四个入口使用 AASC 的 JS 运行时和本地输入映射。宿主将排轴、技能参数或自定义方案作为数据传给当前单场目标。它们不会访问上游仓库、启动 Python、运行工坊 ZIP、代选副本或自动重新挑战。代码已写入，本次未做离线测试或实机标定。

## 先选择宿主和游戏

| 游戏 | `profileId` | 宿主 | `combatScript.format` |
| --- | --- | --- | --- |
| 终末地 | `endfield-pc-combat` 或 `endfield-pc-daily` | Windows 键鼠 | `ok-end-field` |
| 二重螺旋 | `dna-pc-periodic-combat` | Windows 键鼠 | `ok-duet-night-abyss` |
| 异环 | `yihuan-cloud-android-combat` 或 `cloud-yihuan-daily` | 云异环触控 | `ok-nte` |
| 蓝色星原 | `blue-star-cloud-android-combat` 或 `cloud-blue-star-daily` | 官方《云·蓝色星原》触控 | `aasc-blue-star` |

使用已建立连接的 `remote` 或 `adb`。二者不能混用。`contextProvider` 从当前设备核对日期、账号、游戏和状态。手机还要核对包名及剩余分钟数。真实执行要求正数余额，设备适配器需要提供 `foregroundPackage()`。蓝色星原的队伍证据见下文。

~~~js
import { createDailyRuntime } from './src/index.js';

const controller = new AbortController();
const signal = controller.signal;

// 从四款示例中选择一个目标，交给对应的宿主。示例都使用只读预览。
async function preview(device, target, signal) {
  const runtime = await createDailyRuntime({ ...device, ocrClient, contextProvider });
  return runtime.executeGoal({
    ...target, kind: 'run_combat', signal,
    constraints: { dryRun: true, maxDryRunFrames: 4 },
  });
}
~~~

也可选择 `run_dungeon_combat`。`executeDaily` 使用对应的日常 ID，脚本只放在明确的战斗步骤上，不能挂在整个计划或 `constraints` 上。二重螺旋 PC 使用单场入口，三星浏览器日常只沿用原来的操作。普通日常计划不会加载这些方案。

## 终末地固定排轴

~~~js
const target = {
  profileId: 'endfield-pc-combat',
  combatScript: { format: 'ok-end-field', sequence: '3, e, sleep_0.3, ult_2, normal_2' },
};
const result = await preview({ remote }, target, signal);
~~~

按[上游固定排轴格式](https://github.com/AliceJump/ok-end-field/blob/master/docs/zh-CN/%E6%8E%92%E8%BD%B4.md)读取英文或中文逗号分隔的字符串。`1` 至 `4` 对应四个干员槽位的战技，`ult_1` 至 `ult_4` 对应终结技，`e` 为连携，`sleep_n` 等待 n 秒，`normal_n` 临时调用原有普通战斗策略 n 秒。完成一轮后从头循环。此入口只识别固定排轴。

战技等待技力下降，连携或终结技等待对应就绪标记熄灭。等待就绪达到五秒时，本场切换到原有策略。已经下发且五秒未见效果的动作会以 `uncertain` 停止。临时普通战斗的时间必须大于零。

## 二重螺旋自动战斗参数

~~~js
const target = {
  profileId: 'dna-pc-periodic-combat',
  combatScript: {
    format: 'ok-duet-night-abyss',
    settings: { 技能: '战技', 释放间隔: 0.5 },
  },
};
const result = await preview({ remote }, target, signal);
~~~

从[上游自动战斗配置](https://github.com/BnanZ0/ok-duet-night-abyss/blob/master/src/tasks/trigger/AutoCombatTask.py)取出这两个字段。可选 `普攻`、`按住普攻`、`战技`、`终结技`，间隔为 0.1 至 30 秒。每次操作结束后重新计时，间隔内不补普攻。按住普攻使用有界按压，每次按住时长取间隔与一秒中的较小值，便于重新检查画面和取消。

## 异环文字出招表

~~~js
const target = {
  profileId: 'cloud-yihuan-daily',
  combatScript: { format: 'ok-nte', combo: 'skill, wait(0.2), l_click(0.6), l_hold(0.4), ultimate' },
};
const result = await preview({ adb }, target, signal);
~~~

[上游出招表](https://github.com/BnanZ0/ok-nte/blob/main/src/char/custom/CustomChar.py)中可直接映射的指令用英文逗号或换行分隔。`skill` 点击战技，`skill(n)` 按住战技，`ultimate` 释放当前角色终结技。`l_click` 点击一次普攻，`l_click(n)` 在 n 秒内按新帧节奏重复点按。`l_hold(n)` 按住普攻，省略时长默认半秒。`wait(n)` 只等待。手机长按由 `adb.swipe` 在同一点限时完成，最多两秒。右键、弧盘、任意键盘输入、条件分支和 Python 角色代码均未映射，含有这些指令的整份方案会被拒绝。

## 蓝色星原三人队伍

~~~js
const target = {
  profileId: 'cloud-blue-star-daily',
  combatScript: {
    format: 'aasc-blue-star',
    plans: [
      { id: 'lan-first', team: ['兰香子', null, null], sequence: 'attack, skill, link' },
      { id: 'any-team', team: [null, null, null], sequence: 'attack, wait(0.4)' },
    ],
  },
};
const result = await preview({ adb }, target, signal);
~~~

参考[上游按队伍选方案的方式](https://github.com/longer-sausage/ok-ap/blob/main/docs/index.md)，这里使用 AASC 自有数据结构。宿主的 `contextProvider` 必须提供按画面槽位排列的三个真实角色名 `context.team`，确认过才填写 `context.teamVerified = true`。请勿根据方案里的角色名推断当前队伍。只接受官方包 `com.manjuu.promilia.cloud`。

逐槽匹配，取列表中首个符合条件的方案。`null` 只表示该槽位允许任意已核实的角色。需要通用方案时，可像示例一样显式放在最后。支持 `attack`、`skill`、`ultimate`、`link`、`dodge`、`wait(n)` 和 `switch(1)` 至 `switch(3)`。切人后须等主控槽位变化。每场最多 16 个候选方案，`id` 使用不超过 48 个英文字母、数字、连字符或下划线且不得重复。工坊的可执行角色模块无法直接导入。

## 限制和返回值

- 每个序列不超过 4096 个字符和 128 条指令。时长单位为秒，最多三位小数，等待与连续点按最多 30 秒。只接受所列字段与指令，拒绝只有等待的空转方案。无法解析时返回 `blocked`。
- 只读在第一个计划动作后结束，第一步可能是锁敌。没有动作时查看 `result.script.waitingFor`、`result.reason` 与帧数。`result.script.step` 从 1 开始，`planId` 仅在选择了队伍方案后出现，`mode` 可区分脚本和普通模式回退。
- 只有在获准的当前战斗中才显式设置 `constraints.dryRun` 为 `false`，上层只读始终有效。保持场景、账号及前台可信，使用 `AbortController` 取消。真实动作会等待设备返回，已交给设备的单次长按会按原定时长结束。
- [原生战斗入口](native-combat.md)说明真实上下文、结果和退出机制。低层独立调用可用 `combat.runBattle(profile, { combatScript, context, dryRun: true })`。真实脚本也需要账号及场景证据、可识别结算的视觉管线。结果未确认时不自动再战。

示例中的参数仅演示格式，未依据实际队伍优化。手机识别区域和输入效果留到正常授权任务随场景标定。
