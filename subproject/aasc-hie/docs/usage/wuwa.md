# 鸣潮 PC 原生任务

从 HIE 宿主调用，要求 Windows VD 键鼠、中文画面和 OCR。无需安装原版 ok-ww。游戏自动化存在账号处罚风险。当前只做模拟测试，区域、按键、中文文案和路线都需用客户端画面复核。

```js
import { createDailyRuntime } from './src/runtime/index.js';

import { OcrClient } from './src/recognition/ocr-client.js';

// 本次指定的子显示端。设备变更后按 /api/vision/status 返回的在线 OCR 设备更新。
const ocrClient = new OcrClient({ displayId: 'display-umwo5k6l' });
// 设备、持久化目录与现场账号核验由宿主提供。
const runtime = await createDailyRuntime({ remote, ocrClient, journalDir, contextProvider });
const preview = (kind, constraints = {}) => runtime.executeGoal({
  kind, profileId: 'wuwa-pc-daily', constraints: { ...constraints, dryRun: true },
});
await preview('run_combat');
await preview('wuwa_daily');
await preview('wuwa_stamina', { category: '模拟领域', target: '共鸣强化', rounds: 1, cost: 40, budget: 40 });
await preview('wuwa_echo', { category: '强敌讨伐', target: '无冠者', rounds: 2 });
```

以上示例由 Linux 宿主连接本地 AASC 服务。其他主机需传入 baseUrl。指定 displayId 后，图像经 AASC 转发到该设备，离线或响应设备不符时停止，不会改发 server-gpu。省略 displayId 保留默认路由。若宿主自行构造 VisionPipeline，需将此 ocrClient 传给该管线。设备选择按实例生效，无全局切换。

示例名称与价格只用于说明参数，需要与画面完全一致。预览只输出当前可确认的下一步。真实执行必须明确传入 `constraints.dryRun = false`，并由宿主持续提供设备日期、账号、accountVerified、gameId 为 wuwa 和 stateVerified。每个目标开始前应处于对应游戏窗口。未实现自动登录或切换客户端。

| 目标 | 起点与结果 |
| --- | --- |
| run_combat / run_dungeon_combat | 已接敌的单场，也可用 wuwa-pc-combat。三槽顺序为主输出、副输出、治疗。通过两位后台数字键反推在场槽，按 R、Q、E、普攻及轮换决策。没有专属角色识别或 Python 脚本导入。 |
| wuwa_daily | 大世界 F1 或已打开指南，默认只领可领取的活跃度奖励。传入与副本相同的正预算及目标可先刷副本再领奖。 |
| wuwa_stamina | 模拟领域、凝素领域或无音区。需要可见的分类与目标、传送、开始挑战、成功结算、领取和余额回执。限定单次成本与总预算，最多 240。 |
| wuwa_echo | 强敌讨伐或声骸追踪。指定可见首领，支持落点正对首领的短距离接敌。只有看到 F 吸收和吸收回执才计入轮次。 |

每次任务最多 20 轮。波片领取要求 journalDir 或已注入日志。账号、游戏日、同名目标和轮次相同的记录会阻止重放，不能把单次预算当成全账号每日总上限。遇到不确定结果先人工核对，勿删除占位重试。暂不支持跨地图自动寻路、滚动搜索、复杂副本弹窗、补充波片或自动复活。
