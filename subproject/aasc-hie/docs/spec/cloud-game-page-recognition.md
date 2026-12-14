# 云游戏中层页面识别伪代码

```text
历史截图补充 = 裁剪不含账号信息的稳定页面标识 → 加入所属游戏导航包的素材和页面状态 → 用原截图和同游戏其他截图验证识别与误匹配
异环活动 = 环期赠礼标题 → event-period-gift 页面候选；活动及领取状态随时间变化，不据此自动领奖
终末地通行证 = 通行证任务选中标签 → pass-tasks 页面候选；不据此认定免费奖励已领取
幻塔福利签到 = 七日签到标题 → welfare-signin 页面候选；奖励状态需现场核验
历史动作补充 = 异环探索指南首栏 → 识别每日栏入口；幻塔签到页 → 识别通行证入口；终末地通行证任务页 → 识别通行证奖励入口
每个入口 = 确认源页面和按钮模板 → 声明一次点击 → 人工交接核验新页面；不从历史画面推断当前可领状态
异环每日页 = 原标题标记 + 活跃度专属图标同时匹配；避免与探索指南首栏混淆
识别边界 = 模板只供同尺度观察；未知或冲突 → 交由调用方核验；导航包流程不因此自动执行
```

已有声明：NavigationPackageRepository.load；OpenCvImageMatcher.matchAll；NavigationRuntime.recognizer.observe。
新增定义：NavigationPageRecognizer { navigationPackage, matcher, minMargin, now }；输出 { ui, confidence, candidates, buttons, unknowns, observedAt, source }。

```text
导航包 → 建立素材索引（禁用 .disabled 素材不参与）
当前帧 + 所有状态 markers → 按素材与阈值去重 → 一次 matchAll 共享帧解码和模板缓存
每个状态全部 marker 命中 → 最低 marker 分数作为页面置信度 → 候选按分数降序
无候选或前两候选差距小于 minMargin → ui=[]、confidence=0、unknowns说明原因
唯一可信候选 → ui=[{id:topmost,confidence}]；识别只描述画面，不认定日常完成
当前状态 matches → 仅识别本页按钮 → 返回实际矩形、分数与 gotoFlow 建议；不执行点击
缺失素材 → 不认定相关状态并输出 unknowns；匹配异常向调用方抛出
调用方显式传入该观察器到 NavigationRuntime；目标完成仍由新帧和领取状态证明
```

模板采用原始像素尺度；不同分辨率、缩放和版本须重新验证，未实现自动缩放。
网易云广告包无模板，交接现有 NeteaseCloudAdTime 节点/OCR 控制器。

命令入口 = npm run nav-observe -- <导航包路径> <当前截图路径> → 加载并校验包 → 读取截图 → observe → 输出JSON → finally dispose；失败返回非零，不注入设备输入。

```text
包单步计划 = 包 goal.flowId → 唯一 flow → start 指向 action → 下一步必须为 manual handoff
当前观察 + 世界状态 → 页面唯一且与 step.stateId 一致 → 页面 matches 中 assetId / gotoFlow 唯一 → 同帧按钮矩形有效 → clickPoint 相对矩形转整数坐标 → 含 stateVersion 的 tap 命令；任何缺项或歧义阻止执行
包单步执行 = 显式调用 runtime.executePackageGoal(goalId) → 占用运行时单次执行锁 → 新帧观察并更新状态 → 创建单步计划 → 默认执行开关和命令校验 → 最多发一次输入
执行成功 → 再取新帧观察 → 时间戳不晚于执行前、识别失败或不符预期则返回未核验并停止；符合 nextStateId 则报告验证通过，无 nextStateId 则交接核验；任何情况不自动重试或继续下一动作
旧目标、旧规划和普通 runtime tick 行为不变；包必须由调用方显式传入，设备适配器和执行开关沿用现有配置
```
