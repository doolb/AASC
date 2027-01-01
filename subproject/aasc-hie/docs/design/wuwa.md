# 鸣潮 Windows 原生任务

用现有 HIE 视觉、目标调度、战斗和键鼠适配器实现纯 JS 任务。参考 [ok-ww](https://github.com/ok-oldking/ok-wuthering-waves/tree/master/src/task) 的 AutoCombatTask、BaseCombatTask、DailyTask 和 FarmEchoTask 的行为边界。独立实现三槽按定位轮换、技能冷却、索拉指南日常领取、定额副本与指定首领声骸循环。无 Python、外部进程、上游素材和新生产依赖。

以已登录中文 PC 客户端为起点。只读观察默认开启，真实操作沿用账号、日期和游戏核验。默认不消耗波片，付费、补充体力、重复按钮、无战斗证据或无结果证据均停止。传送只支持指南中可见且可唯一定位的目标，地图寻路、全角色专属连招与逐个首领地形适配待样本验证。

## 交付范围

已接入 createDailyRuntime 与 GoalOrchestrator，使用 wuwa-pc-daily、wuwa-pc-combat。宿主按目标显式执行，默认日常只检查并领取活跃度，指定正预算后才执行副本。首领只支持可见分类及落点朝向目标的短距离接敌。实机未标定，参阅[使用说明](../usage/wuwa.md)。

## 队伍识别兼容性

队伍区域通过 HIE 的 OcrClient 读取。客户端要求请求短边为零或 256 至 2048 像素。选取允许的最小非零值，保留原有高置信度、双键唯一性和无缓存限制。仅用于有敌人证据的画面。

## 指定子显示端进行 OCR

宿主为鸣潮单独创建带 displayId 的 OcrClient，交给日常和战斗共用的视觉管线。使用已有 /api/vision/ocr 的 displayId 字段，设备选择由当前宿主负责，不修改全局配置。指定设备的客户端在每次请求中绑定同一个 ID，要求服务端回传相同的执行端，目标离线、缺少执行端或设备不符时终止识别。其他客户端省略 ID 时沿用默认路由。设备标识不写入通用代码。
