# 游戏日常中层使用说明

在 `subproject/aasc-hie` 运行下列命令。使用本地已有依赖、内置配置、模拟驱动和本地样本即可。两个 daily 命令没有设备执行入口。

~~~sh
npm run build
npm run daily-check
npm run test:daily
npm run daily-replay -- --file /tmp/aasc-daily-evidence
~~~

`daily-check` 列出每份配置的入口、带标记的页面数、消费与领奖模块和待标定项。缺少实机图标或页面标记时，看见配置通过只代表结构和关联有效。没有样本的目录会返回 `no-samples`。

## 当天计划

按表中顺序打开各项 goal，先读文件顶部的中层入口和“下次日常顺手标定”。同一批次在开云前运行一次 `npm run daily-check`，按 `profileId` 核对模块和待标定项。若已有云会话，优先接续，离线检查留到退出后。终末地手机和 PC 分开，网易云游戏需核对具体游戏。多个选择条件必须共同命中唯一配置。

| 顺序 | 入口与配置 | 本轮固化的行为 | 下次自然经过时补证 |
| --- | --- | --- | --- |
| 1 | [云幻塔](../../../../goal/cloud-huanta-daily.md) `cloud-huanta-daily` | 米娅次数减一，难度一按最小值后复核一次、30 活力，社交进入邮件 | 社交入口、签到、代理结算 |
| 2 | [网易云游戏广告时长](../../../../goal/netease-cloud-ad-time.md) `netease-cloud-ad-time` | 签到与广告分开，有运行中会话时停止，网易结果与刷新余额共同核验 | 结果层右上关闭、倒计时及左右跳过 |
| 3 | [终末地 · 网易云游戏官服](../../../../goal/cloud-endfield-daily.md) `cloud-endfield-daily` | 别礼与佩丽卡当前装备“遗忘”各最多一级；武器无法升级时按 goal 核对其他角色当前武器，全日武器合计最多一次；芽针粉末一份产二 | 加载、干员、装备归属、材料与制作确认 |
| 4 | [无限暖暖 · 网易云游戏官服](../../../../goal/cloud-infinity-nikki-daily.md) `cloud-infinity-nikki-daily` | 爆裂挑战 4 次共 160 能量，20 小时挖掘核对队列与费用 | 个人页、日历、委托选中态、右侧礼物 |
| 5 | [二重螺旋 · 三星浏览器](../../../../goal/cloud-dna-daily.md) `cloud-dna-daily` | 手记、免费诗集、巡礼、回归及邮件，按当日卡片核验，返回后保留浏览器 | 云浮标、巡礼和回归卡片 |
| 6 | [云异环](../../../../goal/cloud-yihuan-daily.md) `cloud-yihuan-daily` | 仅手动 24 小时、普通方斯，送货与营收分开，活跃和逐格颜色共同判断 | 80、100 档正反例和选中时长 |
| 7 | [官方云·蓝色星原](../../../../goal/netease-cloud-blue-star-daily.md) `cloud-blue-star-daily` | 仅 `com.manjuu.promilia.cloud`，兰香子、当前灵子来者何人、奇波苗鸡分别验证 | 头像、纵列与六列网格滚动、灵子入口与选择层、奇波入口、宝箱 |
| 单独使用 | Windows 终末地 `endfield-pc-daily` | 干员 C、日常 F8、通行证 F9、活动 F7、背包 B、菜单 ESC | 仅当另有正常 PC 任务时，核对网格、装备、升级和制作 |

蓝色星原旧导航文件名和包 ID 仅保留引用兼容。还没有可靠的该游戏页面模板。不要从名称推导网易入口。战斗阈值、滚动步长、未到档礼物和缺少正反样本的控件待实测。不得因采样增加进入次数、等待时长、广告、战斗、制作、升级或补货。

### 如何接续每份 goal

1. 宿主从 `src/index.js` 导入 `createDailyRuntime`。准备好当前设备的 ADB、OCR、动态上下文、同账号共用的持久记录目录和本机私有脱敏目录，再调用 `await createDailyRuntime({ adb, ocrClient, contextProvider, journalDir, outputRoot })`。命令行检查不会运行手机日常。
2. 按当日情况逐步调用 `await runtime.executeGoal({ profileId, kind, ...params })`。`kind` 是动作名，领奖时 `params` 中传 `moduleId`，消耗时按下表传目标或基线。先核对页面，只有入口未覆盖时才人工导航，回到可识别页立即接续中层。付费、登录、协议、材料不明和结果不明等拦截不能绕过。
3. 只用本来就要读取的画面验证结果，结束时核对退出策略及余额。批量计划检查返回的 `exit`，单步执行按需调用 `shutdown_session`，不重复退出。只在退出或广告对账后离线回放。按 goal 中的标定项名称记录观察、缺少的证据和待复核差异，缺样不追加动作。

### 只读接入

宿主提供视觉管线与驱动，也可传入 `adb` 或 `remote` 及 `ocrClient`。优先采用注入的 `vision` 或 `frameSource`。下例的视觉接口返回模拟页面，若运行时尝试输入会立即报错。

~~~js
import { createDailyRuntime } from './src/index.js';

const runtime = await createDailyRuntime({
  platform: 'android-adb',
  driver: { tapPoint: async () => { throw new Error('禁止输入'); } },
  vision: {
    captureFresh: async () => ({ width: 1000, height: 500, frameSeq: 1, anomaly: 'none' }),
    readRoiOcr: async () => ({
      text: '备忘手记 全部领取',
      boxes: [{ text: '全部领取', score: .99, bounds: { x: 570, y: 400, width: 40, height: 20 } }],
    }),
  },
});
const report = await runtime.executeDaily({
  profileId: 'cloud-dna-daily',
  steps: [{ kind: 'claim_rewards', moduleId: 'memo_notes' }],
});
console.log(report.summary);
~~~

`executeGoal` 执行一个目标，`executeDaily` 按同一游戏的 `steps` 顺序执行，默认在安全条件下收尾。只读预览遇到需要输入的步骤即返回，不打开下个页面。父级只读限制不能被子步骤解除。配置检查与离线样本回放不需要设备。直接对真机做只读采集仍可能占用已开启的云会话，须结合正常日常。

| 目标 kind | 宿主需要提供的证据 |
| --- | --- |
| `ensure_session`、`shutdown_session` | 在可识别的会话页面运行，退出前需看到云菜单或可确认的首页，不能猜测云浮标位置 |
| `claim_rewards` | 用 `moduleId` 或 `moduleIds` 指定已到达或有可靠入口的模块，可用名称见 `daily-check` |
| `locate_entity`、`upgrade_entity_once` | `target` 含 `entityType`、`name`，可注入经核对的头像模板，详情仍须匹配 |
| `upgrade_equipped_once` | `ownerTarget`、`equippedType` 和 `itemTarget.name`，先读持有人当前装备，再进物品详情 |
| `craft_exact_count`、`mia_kitchen` | `beforeSnapshot` 分别提供品名和制作前库存 `name, stock` 或当前剩余次数 `remaining` |
| `proxy_battle`、`quick_challenge` | `beforeSnapshot.balance` 为现场核对的活力或能量，按配置限量 |
| `dig_commission`、`restock` | `beforeSnapshot.name` 为委托品名或商店名，委托还须提供 `queueCount, queueCapacity` |
| `watch_ads` | 需要网易配置、ADB 与 OCR，`reportedRewards` 记录结果页秒数，`rewards` 仅记录已对账的秒数 |

真实执行由宿主显式选择 `constraints.dryRun = false`，并在每个步骤前提供已核对的 `context` 或 `contextProvider(profile, goal)`。推荐动态提供者，消费提交前会重新核对。日期 `date` 按配置的当地自然日使用 YYYY-MM-DD，账号用两端一致的稳定标识 `account`，另需 `accountVerified`、`stateVerified` 两个真值、`gameId`、云端的 `packageName` 和当时的 `remainingMinutes`。日期、账号和游戏状态必须来自当前设备。中层无法仅凭历史记录验证这些值。

米娅的每次品尝都须重新提供当前剩余次数。遇到中断，首次重入仅复核上一笔，待取得新页面证据再决定是否继续。05:00、12:00、18:00 只用于解释余额增加，不能按时间推定有次数。

消费目标还需要持久化 `journalDir`，同账号跨端使用同一可独占创建文件的目录。占位按游戏重置日、游戏、账号、动作与对象计算。中断后只根据当下结果复核，切勿通过清除占位恢复提交。没有可靠结果时保留 `uncertain`。遇登录验证、协议、余额不足、材料不明、对象冲突或画面异常，按返回原因交回。供宿主写入当周 goal 的是 `summary`，完整内存结果可能包含 OCR 文字，禁止直接导出或上传。

## 脱敏证据与复核

正常任务中可为运行时传入本机私有 `outputRoot`。对已有的本地帧，也可执行以下命令。首行仅处理已有文件。导出目录不得提交 Git。

~~~sh
npm run nav-observe -- data/packages/cloud-yihuan-daily.nav.md /tmp/saved-frame.png --evidence-dir /tmp/aasc-daily-evidence --debug-overlay
npm run daily-replay -- --file /tmp/aasc-daily-evidence
~~~

回放接收单条 `trace.json` 或 `observation.json` 的所在目录，也接收直接包含多条记录子目录的父目录。每条记录独立核验文件名、文件类型及脱敏图摘要。遇未知画面只留诊断，不输出图片或调试图。标注可选，在对应记录的同一目录写 `labels.json`。以下仅展示格式，帧号、坐标及结论须对应实际复核证据。

~~~json
{
  "samples": [
    { "kind": "gift", "index": 1, "moduleId": "explore_guide_daily", "id": "gift-20", "activity": 70, "expected": "claimable" },
    { "kind": "gift", "index": 2, "moduleId": "explore_guide_daily", "id": "gift-20", "activity": 70, "expected": "claimed" },
    { "kind": "template", "index": 2, "reference": 1, "templateRoi": [0.675, 0.75, 0.725, 0.85], "expected": "present", "path": "increments.restock.confirmPoint" }
  ]
}
~~~

- `index` 使用记录中的帧序号。单条导航观察为 1。导航标签示例为 `{"kind":"navigation","index":1,"expected":"city"}`。模板参考帧与待测帧必须不同。
- 礼物重算支持 `claimable`、`claimed`、`not-reached`、`unknown`。若无人工活跃数，采用当帧记录的数值。80、100 档在取得可靠样本前只观察。
- `outcome` 用于人工核对原记录，未注入本地识别器时标记 `recordedOnly`。模板未命中、歧义和自匹配不能生成建议。漂移默认按归一化距离 0.018 提醒，超过 0.20 或越界不建议具体新坐标。
- `games` 的完成率分母为明确执行的目标记录，预览和导航观察单列。没有执行时完成率为 `null`。人工接管、标注数、误识别数和耗时分别汇总。只看本次离线结果无法推算真机成功率。
- `review` 提示有标注差异或坐标偏移，`invalid` 的错误记录单列。任何建议都需人工复核，工具不改写配置。实机样本不足时，继续保留 `calibrationPending`，等待下次授权的正常日常。

## 2027-01-01 现场复核

异环使用 `com.pwrd.cloudgame.client_core.LaunchActivity` 启动；游戏手机面板的“都市大亨／环期赏令”和赏令页的“环期任务／常规猎人补给”纳入会话就绪文字。认证、付费、排队、加载仍先分类，云首页及未知页面不因此放行。这些标记只解决已进入页面的会话分类，不代表导航、补货或领奖已能全自动完成。

现场默认 OCR 一次耗时 7721 毫秒并返回 25 个框；先前人为设为 5000 毫秒的一次超时不能说明服务不可用。优先沿用客户端默认超时，未修改 OCR 实现。无新增脱敏帧可回放，异环 80/100 档、选中时长颜色、蓝色星原相似头像反例及滚动、战斗颜色等继续待标定。结构校验和合成 OCR 回归均不替代实机标定。
