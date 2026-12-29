# 官方《云·蓝色星原》日常

## 下次执行优先使用 AASC 日常中层

**只用官方《云·蓝色星原》，禁止使用网易云游戏。** 本文件和导航包沿用旧名，仅为兼容引用。导航包暂无可靠页面标记。

[中层用法](../subproject/aasc-hie/docs/usage/daily-automation.md) · [手机配置](../subproject/aasc-hie/data/profiles/cloud-blue-star-daily.profile.json) · [导航包](../subproject/aasc-hie/data/packages/netease-cloud-blue-star-daily.nav.md)　`profileId` = `cloud-blue-star-daily`，`gameId` = `blue-star`，包名 `com.manjuu.promilia.cloud`。

1. 先读 [AGENTS.md](../AGENTS.md)。开云前在 `/mnt/AASC/subproject/aasc-hie` 运行 `npm run daily-check`，同批离线检查一次。若已在计时，先接续日常，检查留到退出后。核对本机当地日期、前台包、账号、剩余免费云时长和当天游戏内状态，不沿用历史记录。
2. 按[接入步骤](../subproject/aasc-hie/docs/usage/daily-automation.md#如何接续每份-goal)用 `createDailyRuntime` 创建运行时。逐步调用 `runtime.executeGoal({ profileId, kind, ...params })`。先用 `ensure_session` 核对会话，到对应页后用 `claim_rewards` 和下列 `moduleId` 领奖，新帧确认到账或已领标记。同一配置也可用 `executeDaily` 编排，已收尾就不重复退出。
3. 默认 `dryRun` 只读。由 `contextProvider` 逐步提供已核实的当天上下文，仅对已授权且确有需要的步骤显式设 `constraints.dryRun = false`。消费复用持久化 `journalDir`，中断只复核，不得清除记录后重提。仅在入口未覆盖时按新帧人工导航，随后回到中层。遇登录验证、须本人确认的协议交用户处理，识别不清或 `uncertain` 则停该项并记录，不能盲点或重试。

## 中层执行顺序

先在官方云首页核对账号、当天赠时和免费／付费余额。进入角色场景后核对当日活跃与三项升级任务的进度，`signin` 只领星临旅记等已开放的免费签到。

**每项独立判断，只有仍为 0/1 才考虑升级。** 先用 `locate_entity` 或升级步骤自带的定位核对详情姓名、等级、经验和上限。逐项核对材料名、库存、所需数量和费用，仅选能使预览恰好 **+1 级** 的材料，提交一次后重读实际等级和任务进度。已完成、满级、缺料、归属不符或结果不清时跳过该项，不突破、不换装、不替换对象。

| 顺序与对象 | 中层调用字段 | 提交前核对 |
| --- | --- | --- |
| 1. 兰香子 | `upgrade_entity_once`，`target` 为 `{ entityType: 'character', name: '兰香子' }` | 仅普通星脉结晶和银币，不沿用上次用量 |
| 2. 兰香子当前灵子“来者何人” | `upgrade_equipped_once`，`ownerTarget` 同上方兰香子的 `target`，`equippedType` 为 `lingzi`，`itemTarget.name` 为“来者何人” | 总览已装备与详情一致，只用普通星脉结晶及银币，不消耗其他灵子 |
| 3. 奇波苗鸡 | `upgrade_entity_once`，`target` 为 `{ entityType: 'kibo', name: '苗鸡' }` | 只喂淡味星语果，不动潜能果或源脉 |

- `daily_tasks` 领取已达成的登录、升级等奖励，按左下实际活跃值逐个确认每日宝箱。用 `mail` 核对附件。未达档位不额外战斗、养成或消耗资源。
- 在官方云菜单用 `shutdown_session` 选择退出游戏／结束串流，认准“结束串流并关闭云游戏”再确认。首页结算可能延迟，连续两次核对免费余额稳定后记下免费及付费余额，再按配置强停。复查无主子进程、前台已切出且 User 0 `stopped=true`。

## 下次日常顺手标定

- `avatar-templates` 将自然出现的兰香子、苗鸡头像和已核实的姓名详情配对，保留可区分相似头像的反例。`character-scroll` 看左侧角色纵列，`kibo-scroll` 看奇波六列网格。只有正常找目标确需翻页时才对照前后同一项的位移。未标定前禁用自动滚动，不凭历史槽位点选。
- `lingzi-entry` 核对兰香子装备栏到“来者何人”详情的路径。`lingzi-selection` 区分材料说明、实际选材层、强化预览和确认。`kibo-entry` 核对奇波入口、苗鸡详情及喂食页的名称和等级。
- `chest-icons` 对照活跃数与各宝箱的未达、可领、已开状态。`combat-hsv` 留给另有授权的正常战斗，非战斗画面只可作反例，不据此调整[战斗配置](../subproject/aasc-hie/data/combat/blue-star/cloud-android.profile.json)。

只复用正常日常已有的前后帧，不为取样滚动、换人、升级、喂食或进入战斗。不为标定重进或延长停留，不额外消耗云时长和游戏资源。检查左下宽 24% 的 UID 区、右下编号和云端通行证已遮挡。本机私有 `outputRoot` 只留脱敏证据，遮挡不可靠时只记原因。

退出云会话后，若有样本，再离线运行 `npm run daily-replay -- --file "$EVIDENCE_DIR"`（`EVIDENCE_DIR` 指向本次脱敏记录目录）。人工复核差异，不自动改配置。将实际完成项、未完成原因、前后余额、退出结果和标定结论写入本周执行记录。未遇到的项目保留待标定，执行记录只留当地自然周（周一至周日）。

## 本周执行记录

- 2026-12-25：使用官方云·蓝色星原（游戏 UID 14017829642）；兰香子16→17，灵子来者何人15→16，各消耗普通星脉结晶1；苗鸡17→18，消耗淡味星语果2。登录及三项升级任务领取，日活跃80/100，20/40/60/80宝箱已领，获得秘虹晶30等，100档未达；周活跃累计登录5天及20档已领，获秘虹晶20等；邮箱全部领取，额外活动未全面核验。云侧选择结束串流并关闭，回到首页显示免费时长182分钟。

- 2026-12-21：兰香子15→16（普通星脉结晶2），灵子来者何人14→15（普通星脉结晶2），苗鸡16→17（淡味星语果2）；登录及三项升级任务批量领取，活跃80，20/40/60/80宝箱已开，100未达；活动未检查。网易云选择仍要退出，客户端复停后无PID且stopped=true。







