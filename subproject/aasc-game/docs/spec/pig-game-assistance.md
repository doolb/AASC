# 迷途猪自由游玩辅助与暂停伪代码

对应设计见 ../design/pig-game-assistance.md。用户已确认合并方案；以下伪代码先于程序维护，并与实现同步。

## 已有声明

- 引擎：movePig、cloneState、state.pigs/ducks/failed/exitCount/remainingScissors。
- 游戏：level.steps、cursor、history、apply、undo、seek、playing、activeOverlays、moving。
- 提示：hintId、showGuideHand、guideText；界面：2D 棋盘与主 3D canvas、既有失败/胜利弹窗。
- 启动、介绍与创作：统一 busy 状态；存档仅保存已提交棋盘，不保存提示或撤回历史。

## 新增定义

```text
Assistance = { idleMilliseconds, threshold: 15000, autoHintId, message, boardRevision, analysis, lastPromptedBoard }
ActionAnalysis = { directExits, safeProgress, stuck }
ForcedTutorial = 第 1 关且存在参考步骤且 cursor 位于前两步
FreePlay = 非 ForcedTutorial；参考数据存在或提示开关不影响普通手动游玩
ActiveHintId = 自动提示目标优先，其次已开启的参考目标
Interactive = playing 且非手动暂停、非后台、非 busy、非过渡动画、非失败、非通关
Recovery = { open, canUndo, action: restart/undo }
ManualPause = { open, resumeAnimation, actions: resume/restart/menu }
PausePriority = 已有结果/卡死/介绍/设置/创作优先；手动暂停仅在可操作游戏打开
```

## 操作流程

```text
进入可操作游戏 → 清除自动提示 → idleMilliseconds 归零 → 分析当前棋盘
游戏点击或执行键盘/步骤操作 → 清除旧提示并归零空闲计时
    状态成功提交 → 更新 boardRevision → 重新分析
    状态未变的误点 → 仅重置空闲，不重复扫描棋盘
手动暂停/后台/创作/介绍/动画 → 不累计空闲时间 → 恢复操作时从零开始

棋盘分析 → 遍历尚未离场动物 → 用现有 movePig 模拟其点击
    不可行动或模拟导致失败 → 忽略
    本次行动直接离场 → 加入 directExits 与 safeProgress
    活跃动物位置变化或其他动物/小鸭离场 → 加入 safeProgress
    仅炸弹数字变化或弹回原位 → 不算推进
    真实 state/history/倒计时保持不变 → 缓存结果
尚未结束 且 safeProgress 为空 → stuck
只按位置、离场与机关布局变化失效分析缓存；计时秒数变化不重复扫描

Interactive 且 FreePlay → 累计真实可操作时间
空闲达到 15000 且未显示提示 → 读取当前缓存分析
    directExits 非空 → 选择一只动物 → 自动提示 ID 与文字 → 2D/3D 显示原有高亮/手势
    directExits 为空 且 safeProgress 非空 → 显示先调整位置的提示
    stuck → 转入恢复提示
同一轮空闲已提示 → 保持提示，不每秒重复通知

卡死结果 → 等待启动/介绍/创作/手动暂停关闭 → 按棋盘身份去重 → 显示原风格恢复弹窗
棋盘改变 → 清除上一次卡死身份，回退后再次走入死局仍可提示
弹窗已显示 → 暂停游戏规则、倒计时和场景推进，保留弹窗交互
    history 为空 → 回退一步按钮禁用
    点击重新开始 → 关闭弹窗 → seek 起点 → 清提示/空闲 → 重算棋盘
    点击回退一步 → 关闭弹窗 → undo → 清提示/空闲 → 重算棋盘
    回到同一已提示死局且没有可回退历史 → 保留重开路径，避免连续自动弹窗
失败/胜利 → 使用既有结果 UI，不叠加卡死弹窗
分享/原版/新版 → 共用分析，不变更地图 URL 或存档格式

点击 2D/3D 暂停按钮 或在正常游戏按 P/Escape → 检查其他界面优先级
    可暂停 → ManualPause.open → 保留最后游戏画面与视角 → 显示遮罩和面板
    busy 加入 rescue（手动暂停与恢复弹窗共用） → 阻止游戏动作与倒计时 → 暂停动画/环境/音频 → 冻结空闲时钟
    已有界面或输入框消费快捷键 → 不打开新的暂停面板
    先检查 event.defaultPrevented，编辑器用 Escape 退出后，不再把同一按键解释为游戏暂停
    面板显示不创建新 canvas；暂停渲染后仍须保持面板可见、按钮可操作

暂停面板选择：
    继续旅途 或 P/Escape → 关闭面板 → 仅清除 rescue busy
        无其他暂停来源 → 恢复动画/环境/音频 → 空闲从零累计，不补算暂停时间
    重新开始 → 关闭面板 → 取消未完成动画 → 原有 seek 起点 → 清除旧提示并重算
    返回主菜单 → 取消未提交过渡 → 保存已提交棋盘 → 将 startup 设为 busy
        更新菜单继续目标及可用性 → 关闭暂停面板 → 显示开始菜单
        继续入口恢复当前棋盘；开启旅途创建当前套第 1 关新状态
    切后台再回来 → 保留 ManualPause.open，不自动继续
多轮暂停/恢复 → 复用计时器与主 renderer，保持状态与撤回栈一致
```

## 已确认的实现补充

```text
动作分析 = assistance.mjs → 用现有 movePig 对快照模拟 → 每约 8ms 让出主线程 → 校验分析代次
棋盘缓存键包含位置、离场、鸭子、解锁状态、炸弹碰撞计数与失败；排除纯倒计时变化
新的分析取代旧分析 → 旧结果不提交；正在分析时不提示上一个棋盘
可操作且自由模式时，即使分析未完成也累计空闲时间；达到阈值后等待当前结果，不额外重计 15 秒
空闲/炸弹共用 250ms 调度 → 累计真实可操作毫秒 → 炸弹按完整秒扣减，暂停期间不补扣
自动提示变更 → 合并微任务重绘；2D 离场动画期间推迟重绘，避免替换动画 DOM

game-dialogs.mjs 创建单个原风格 DOM dialog → pause/stuck 两种内容 → 复用统一 busy
    主 canvas 仅作为冻结背景，不创建 renderer；关闭前后保留场景、视角与撤回栈
setBusy/visibility → 同步主视图、音频与 2D Animation.pause/play；恢复时重置空闲
3D HUD 增加暂停按钮，并开放设置/选关遮罩状态及动作动画状态给 app
返回菜单 → 取消过渡 → 保存棋盘 → playing 置否、startup busy → 更新菜单目标
    开启旅途不复用已玩过的第 1 关棋盘；继续恢复当前棋盘
```

## 自测契约

```text
可操作自由模式 → 分析待完成时仍累计 14999ms → 结果完成 → 再过 1ms → 出现可直接离场提示
误点/暂停/后台 → 空闲归零；普通关卡参考提示开/关都能自动提示，强制教学不被自动目标覆盖
双向相对但有间隙 → 可位移，不弹卡死；位移后堵住 → 弹卡死 → 回退/重开恢复
原地炸弹碰撞/弹回原位/锁住且无其他推进 → 不算安全出路
暂停 → 对比倒计时、2D Animation.currentTime、环境时钟、相机、AudioContext.currentTime → 均冻结
继续 → 原动画和音频恢复；菜单 → 取消未提交动作 → 继续保留棋盘和撤回栈 → 新建回第一关
输入框/设置/编辑优先 → Escape 退出编辑 → 已消费事件不触发暂停
旧关卡、启动存档、创作、四格、3D/2D 与手机布局 → 全部既有回归保持通过
```


## 普通关卡计时修复（2026-11-26，已实现）

```text
已有声明：level.steps、cursor、ui.hint.checked、Interactive、assistance.tick、自动提示与参考提示
新增定义：
    ForcedTutorial = 第 1 关且参考步骤存在且 cursor 位于前两步
    IdleHintEligible = 非 ForcedTutorial；不以参考数据或参考提示开关决定是否手动游玩
    ActiveHintId = 自动提示目标优先，其次已开启的参考提示目标
操作流程：
    每次调度 → Interactive 且 IdleHintEligible → 累计真实可操作时间
    普通关卡 cursor 为 0 或仍符合参考步骤 → 同样累计，不要求先偏离
    参考提示开/关 → 都不会关闭 15 秒自动提示
    ForcedTutorial → 继续教学提示，不用普通自动分析目标覆盖允许点击的动物
    满 15000ms → 沿用已校验的直接离场分析 → 合并为一个 ActiveHintId → 2D/3D 同一目标
    点击/动作/暂停/菜单/后台/动画 → 沿用已有清除、重计与不累计契约
验收：普通第 2 关参考提示开/关真实等待，2D/3D 单一高亮及文案；教学、暂停和自定义地图回归
```
