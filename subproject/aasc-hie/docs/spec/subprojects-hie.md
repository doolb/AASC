# HIE 子工程与游戏任务桥接伪代码

## 猪关卡目标导航伪代码（进行中）

高层未知机制处理 := 导航采集返回候选与截图 → 高层 AI 提交绑定首屏的完整布局，或提交棋盘内单步试探与原因 → 宿主校验当前关卡、窗口与棋盘边界并保存动作前画面 → 执行一次点击 → 保存动作后画面及结构化结果 → 重新采集，旧布局与路线不再复用 → AI 根据反馈修正假设并继续；禁止道具区域与任意命令。自动计划仍必须通过已支持机制的完整求解和独立重放；未知规则先通过试探验证，再接入对应求解器，不能将模型的猜测当成已验证事实。

```
加载 pig-game 导航包 → 校验目标与步骤 → 设置当前关卡目标及隔离的进度存储
采集步骤 → GameTaskBridge 仅观察当前 X11 窗口 → 保存原图及候选 → 记录采集完成
布局步骤 → 仅接受明确复核、绑定当前采集截图摘要、无未建模物件的布局 → 否则上报缺口并阻塞
求解步骤 → 固定命令调用 pig_locked_candidate.py --strategy auto → 独立重放完整计划 → 保存计划与布局摘要
执行步骤 → 验证计划摘要、关卡与原始截图一致 → 验证棋盘范围不会触及底部道具 → 既有 X11 执行器逐步匹配并确认 → 仅胜利截图确认后记录执行和完成
中断、错误、机制未建模或部分计划 → 保留证据并阻塞；不使用底部道具，不伪造胜利
目标 success 为完成条件，不是前置条件；condition/when 为前置条件，保留原条件判断
```

游戏宿主 → GameTaskBridge.run → 收集退出码及实际证据；脚本维护工具仅限 HIE scripts 现有 JavaScript 文件，原文件摘要一致后更新 → 语法检查和可运行的 HIE 自测（排除缺失数据集及导航资源的两组）→ 失败恢复原内容并返回错误。

GameTaskBridge.run(inspectOnly=true) → 向固定游戏脚本传入 --inspect-only → 只采集首屏及候选、记录零点击并停止；省略时保持既有调用兼容。

工程路径 := AASC/subproject 下 HIE、retop、remote-gamepad 实际目录
旧 HIE 路径 → HIE 实际目录；旧 retop 路径 → retop 实际目录
关卡证据目录 → 读取识别、计划、结果 → 组装观察与反馈 → 非通关结果映射 NavigationGap → 可选报告到队列
显式启用 → 验证关卡、窗口和显示参数 → 固定脚本与参数数组启动游戏任务 → 返回退出状态；默认不启动

统一仓库 := 将 HIE 与 retop 的嵌套 Git 元数据移出工作树 → 子工程文件由 AASC 主仓库管理 → 源代码和必要文档纳入主仓库；模型、运行日志、设备数据和构建产物按路径忽略并保留本地 → 不自动提交。旧提交历史不要求合入主仓库。

仓库 references 规则 := 各层 references 目录匹配 Git 忽略 → 已跟踪 references 文件仅从索引退出并保留本地文件 → 历史提交与远端现状不变；脚本依赖的模板及测试数据由本地提供。

中层优先调度伪代码:
    默认行为保持三层全部调用；显式启用中层优先时先运行本能与肌肉记忆
    两层没有可用计划，或存在明确需要 intelligence 的缺口 → 调用 intelligence
    否则跳过 intelligence，仍按优先级选择计划并保留安全层结果
猪关卡复核伪代码:
    捕获首屏与候选 → 固定中层适配器匹配同关历史胜利证据及完全一致的棋盘像素
    有可信历史复核布局 → 绑定当前截图摘要，固定求解并独立重放
    识别冲突、未知物件、未验证机制或搜索失败 → 保留证据并报告结构化缺口；不可将候选伪造为已复核

## 新 Vulkan YOLO 后端与 3D/2.5D 地形定位导航伪代码

```text
VisionApiYoloBackend (src/recognition/yolo-client.js):
    id = 'vision-api-yolo11'
    detect(frameBuffer, model, options):
        POST {AASC_URL || 'https://127.0.0.1:8081'}/api/vision/yolo
            body = { imageBase64, model: model.modelId || model.id || 'yolo11n', confidence, iou, displayId? }
        校验 HTTP 2xx 且 payload.status !== 'error'
        将 detections[{classId, className, confidence, left, top, right, bottom}] 映射为标准检测框:
            { label, classId, confidence, bbox: [x, y, w, h], center: [cx, cy] }

Localizer (src/computation/navigation/localizer.js):
    update(observation, map):
        1. 若 observation.position 有效 → 直接定位，同时更新 yaw（若提供）并检测卡墙
        2. 否则若 observation.landmarks 命中 map.landmarks（支持多地标置信度加权平均；若含相对偏移 offset 则按 known.position - offset 反推自身位置）→ 定位并更新 yaw
        3. 否则若 observation.motion 可用 → 按速度 × durationMs 航位推算
        4. 卡墙检测（stuck）: 若 observation.moving === true 且连续 >= stuckFrameLimit 帧位移 < stuckEpsilon → stuck = true, stuckFrames 递增；否则重置
        5. 均不可用 → lostFrames++，超过 lostFrameLimit 时 requiresStop = true

TerrainObserver (src/recognition/terrain-observer.js):
    observe({ detections, depthMap?, imageWidth, imageHeight, position?, yaw?, obstacleLabels? }):
        1. 将 YOLO 检测框中属于障碍物类别的框按底边 y 占比估算近景距离（越靠底边越近）与水平角度，投影到 [left, center, right] 三个扇区占据度
        2. 若注入了可选 depthMap（DepthSource 输出的 2D/行均值深度或悬崖/近障标记），融合更新三扇区最小距离与悬崖阻断标记
        3. 输出:
            sectors: { left, center, right }（各含 blocked, clearance, obstacleCount）
            preferredTurn: 'straight' | 'left' | 'right' | 'back'
            obstacles: 基于当前位置/朝向（若可用）投影出的世界坐标障碍观测数组（可直接传入 NavMeshBuilder）

Spatial3dNavigator (src/computation/navigation/map-navigator.js):
    generateInstruction(worldState, plan):
        1. 继承基类世界路径向量 vector = (dx, dz, dy?)
        2. 若 worldState.localization.stuck === true 或 worldState.terrain.sectors.center.blocked === true:
            按 terrain.preferredTurn 输出局部绕障/脱困指令（action='avoid', control='left-joystick', vector, reason='avoid-obstacle' 或 'unstuck'）
        3. 若 worldState.self.yaw / worldState.map.yaw 有效:
            计算目标世界航向 targetYaw = atan2(dx, dz) 与航向差 deltaYaw = normalizeAngle(targetYaw - yaw)
            若 |deltaYaw| > cameraTurnThresholdRad → 先输出 action='camera-turn', control='right-drag', deltaYaw, direction='left'|'right'
            否则按 yaw 旋转世界向量至相机局部坐标系 (localX, localZ) 并输出 control='left-joystick'
        4. 若 3D 高度差 dy > jumpHeightThreshold 且 <= maxClimbHeight → 附带 verticalAction='jump'；若 dy > maxClimbHeight → verticalAction='climb-or-detour'
```
