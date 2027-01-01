# 变更日志

### 鸣潮 Windows 原生自动化

- ✅ [2027-01-01] OcrClient 通过可选 displayId 指定子显示端并校验回执。更新 ocr-client.js、ocr-client.test.js 及[宿主示例](usage/wuwa.md)。其他实例仍用默认路由，未改服务端、生产依赖或 Offline 产物。
  - build 和日常加 OCR 回归 30 个文件 245 项通过。鸣潮下载页脱敏回放四次均由 display-umwo5k6l 执行，耗时 963 至 5850 毫秒，读到公告及唤取，未识别为可操作会话。离线目标返回错误，无服务器回退。
  - 干净数字图四次均正确，加噪后四次仅大图正确。队伍数字仍待游戏内复核，未操作游戏。

- ✅ [2027-01-01] 修复队伍 OCR 短边 192 低于客户端下限的问题。wuwa-sensor.js 改为 256，wuwa.test.js 使用真实裁剪与参数校验，修复前复现异常，修复后鸣潮、原生战斗和 OCR 三组 30 项通过。
  - 资源下载页回放中会话、战斗和独立队伍区域请求均超过试跑的 30 秒时限。随后用合成图调用相同接口，1728×972、3.18 MB、短边 512 耗时 1396 毫秒，212×573、0.29 MB、短边 256 耗时 362 至 516 毫秒。仅验证请求延迟，未确认原超时根因或游戏内识别准确率。无 Offline 产物变化。

- ✅ [2027-01-01] 接入[鸣潮 PC 任务](usage/wuwa.md)，支持三槽战斗、活跃度领奖、定额副本和可见首领声骸循环。
  - 新增 wuwa 配置、wuwa-sensor.js、wuwa-strategy.js、wuwa-task.js 和 wuwa.test.js，更新策略注册、运行时绑定、配置校验、测试与文档。独立 HIE 子工程无新依赖，不涉及 Offline 产物。
  - build、daily-check 九份配置、test:daily 232 项通过，含鸣潮 11 项。未操作游戏，实机识别和路线待标定。
  - 全量 Vitest 403 项通过。王者荣耀清单缺失、导航包 assets 为空导致两项失败，另两个 node:test 文件未被 Vitest 识别，独立 node --test 五项通过。

### 游戏日常自动化中层

- ✅ [2027-01-01] 按已确认方案修正异环实际启动入口与游戏手机面板／赏令页就绪文字。
  - `data/profiles/cloud-yihuan-daily.profile.json` 使用 `client_core.LaunchActivity`，保留原标记并增加都市大亨、环期赏令、环期任务、常规猎人补给。沿用认证／付费优先交接，未知和云首页仍不放行，无消费或导航扩权。
  - `test/runtime/session-guard.test.js` 增加8条合成OCR分类回归；`npm run daily-check` 八份配置通过，`npm run test:daily` 28文件221项全部通过。
  - 同步 `design/daily-automation.md`、`spec/daily-automation.md` 伪代码、`usage/daily-automation.md`、任务、自测和待办；使用说明终末地对象更新为佩丽卡。七项日常实际结果另记对应goal，仅保留本周执行记录。
  - 默认OCR现场7.721秒成功，5秒超时不代表服务不可用；无新增脱敏回放样本，不宣称实机视觉标定通过。未改变80/100只观察、升级次数及战斗阈值；本次只改独立中层配置与测试文档，不影响Offline产物，发布状态保持原值。

### 纯 JS 原生战斗

- ✅ [2026-12-29] 写入[四款游戏的单场脚本支持](usage/combat-scripts.md)，保留无脚本日常流程。终末地支持固定排轴，二重螺旋支持定时技能，异环支持文字出招表子集，蓝色星原独立实现三槽队伍优先级。
  - 新增 `src/computation/combat/script-compiler.js` 和 `script-strategy.js`，修改 `strategy-registry.js`。按格式与配置解析全部动作，等待和限频期间继续观察画面，对战技、连携、终结技和切人进行效果确认。
  - 修改 `src/runtime/native-combat.js`、`daily-runtime.js`、`goal-orchestrator.js`、`combat-runtime.js`、`src/execution/input-action-mapper.js` 及 `data/combat/` 下四份配置。区分 PC、浏览器与手机，手机动作前复核前台，通过限时触控实现长按。未引入第三方可执行脚本。
  - 更新子项目设计、伪代码、任务、使用说明、待办和自测记录，新增 `test/runtime/combat-scripts.test.js`。按确认范围未运行构建、测试或实机验证。

- ✅ [2026-12-29] 完成[终末地 PC 单场战斗入口](usage/native-combat.md)的代码编写，撤销 `aebeaf8ac` 引入的 MCP 客户端、战斗桥接器、外部调度及配套用例与说明。
  - `src/runtime/native-combat.js`、`daily-runtime.js`、`goal-orchestrator.js`、`profile-registry.js`、两个 `index.js` 导出入口及 `data/profiles/endfield-pc-daily.profile.json` 接通内置配置和宿主设备。单场和日常计划都须显式指定战斗，默认只读。
  - `src/runtime/combat-runtime.js`、`src/computation/combat/combat-state.js`、`src/recognition/combat-sensor.js` 和 `data/combat/endfield/pc.profile.json` 处理新帧入战、锁敌重试、目标丢失、取消、超时、结算判定与松键。
  - 同步设计、伪代码、任务、使用说明、待办和自测记录，新增 `test/runtime/native-combat.test.js`。按用户要求未构建、未执行测试或实机验证。

### 游戏日常自动化中层

- ✅ [2026-12-29] 将新版中层调用方法、每日核验步骤、退出策略和各自的待标定项写入[七份手机 goal](usage/daily-automation.md#当天计划)。
  - 更新 `goal/` 下云幻塔、网易广告、终末地、无限暖暖、二重螺旋、异环和蓝色星原的执行指引。蓝色星原沿用旧文件名，入口限定官方客户端。仅复用正常日常的脱敏证据，退出或对账后离线复核，按原样保留本周记录。
  - 同步 `design/daily-automation.md`、`spec/daily-automation.md`、`usage.md`、`usage/daily-automation.md`、`todo.md` 和 `self-test.md`。离线核对 24 个领奖模块和 31 项待标定内容，专项测试 164/164 通过。未连接手机，未更改程序或配置。
- ✅ [2026-12-29] 实施方案 C，更新七项日常的手机配置、终末地独立 PC 配置、六个关联导航包和两份战斗截图遮罩。
  - `data/profiles/*.profile.json`、`data/packages/*.nav.md` 和 `data/combat` 补充实测区域、当前对象、成本和待标定项。蓝色星原只使用官方客户端。终末地当前目标为祀装备的武器和别礼，满级跳过，单次替代不继承。
  - P0 在 `src/execution/input-guard.js`、`src/runtime/daily-journal.js`、`safe-increment-executor.js`、`reward-claim-executor.js`、`cloud-exit.js`、`session-guard.js` 实现默认只读、防重复提交、消费预览、领奖验证、异常交接、云端退出和余额复核。
  - P1 在 `profile-registry.js`、`daily-runtime.js`、`goal-orchestrator.js`、`entity-locator.js`、`quantity-controller.js` 和 `netease-cloud-ad-time.js` 实现跨端选择、逐步计划、列表与归属验证、精确数量和广告结果对账。沿用工作区已存在的视觉、输入及战斗基础模块。
  - P2 在 `src/recognition/daily-calibration.js`、`daily-evidence.js`、`execution-trace-recorder.js`、`screenshot-export.js`、`scripts/nav-observe.js`、`src/cli.js` 和 `package.json` 接入分场景脱敏、离线回放、标注比较、漂移建议和按游戏汇总。
- ✅ [2026-12-29] 修复导航命令提前初始化视觉运行时导致的启动超时。调整 `src/recognition/opencv-runtime.js` 和命令入口，保留原有超时与断言。
  - 构建和 55 个 JavaScript 文件的语法检查通过。8 份配置、6 个导航包校验通过。独立副本专项测试 164/164，补充回归 23/23。全量 Vitest 为 335/337，保留已知的两份 Node 测试收集问题和两条王者荣耀素材失败。Node 原生单跑 5/5。详见[自测](self-test.md)和[采样清单](usage/daily-automation.md)。
  - 仅做离线验证，未额外消耗游戏资源或云时长。未更改战斗颜色阈值及 Offline 发布状态。


### 游戏自动化中层与纯原生战斗引擎

- ✅ [2026-12-28] 完成 Phase 2：实现通用领奖循环器、表驱动会话守护器、其余 5 款云游戏日常配置及蓝色星原/异环/二重螺旋原生战斗配置，并接入 `GoalOrchestrator`。
  - **核心模块**：新增 `src/runtime/reward-claim-executor.js`（`RewardClaimExecutor`：付费/删除黑名单拦截、显式可领白名单与高亮宝箱色带判定、逐帧抗重排、弹窗留证与终态核验）、`src/runtime/session-guard.js`（`SessionGuard`：表驱动恢复与退出策略，覆盖息屏唤醒、云排队保活、无害弹窗关闭、黑底红点熔断、认证/付费人工交接、ADB 二次复停/浏览器退回启动页/保留客户端）；增强 `src/runtime/goal-orchestrator.js`（接入 `claim_rewards`/`ensure_session`/`shutdown_session`/`run_dungeon_combat` 与前置会话守护）及 `src/runtime/index.js`、`src/index.js` 导出。
  - **游戏配置**：新增 `data/profiles/{cloud-huanta-daily,cloud-yihuan-daily,cloud-infinity-nikki-daily,cloud-dna-daily,netease-cloud-ad-time}.profile.json`，补齐 `data/profiles/{endfield-pc-daily,cloud-blue-star-daily}.profile.json` 的领奖与会话段；新增 `data/combat/{blue-star/cloud-android,yihuan/cloud-android,dna/pc-periodic}.profile.json`。
  - **验证结果（`arch0` 192.168.1.39，Node `v26.8.1`）**：`aasc-hie` `npm run build` 通过；13 组专项测试文件（含新增 `test/runtime/reward-claim-executor.test.js`、`test/runtime/session-guard.test.js` 与扩充后的 `test/runtime/combat-runtime.test.js`）**57/57 用例全部通过**；`aasc-hie` 全量回归 **61/65 文件、281/283 用例通过**（0 新增回归）；`aasc-agent` 全量 **59/59 通过**。未启动真实游戏或消耗资源。

- ✅ [2026-12-28] 实现 Phase 0（底层输入/帧流/视觉管线加固）、MVP-1A（AASC 纯 JS 原生战斗引擎与本机 Windows 终末地配置）及 MVP-1B（通用日常中层原语、脱敏回放与终末地/蓝色星原配置），彻底不依赖原版 `ok-script`。
  - **Phase 0 改动**：增强 `src/execution/remote-gamepad-client.js`（补齐 `VirtualDesktop.Server` v2 鼠标移动/点击/中键/相对视角/滚轮/文本/防卡键 `releaseAll`）、`src/execution/adb-client.js`（超时保护、`isScreenOn`/`wakeup`/`pidof`/`isPackageStopped`/`forceStopAndVerify`）、`src/recognition/adb-video-frame-source.js`（180s 自动续流、分辨率缩放、`frameSeq` 与可选 PNG 兼容）、`src/recognition/image-matcher.js`（ROI 裁剪、多目标 NMS `matchMany`、SHA-256 有界 LRU 缓存）、`src/recognition/screenshot-export.js`（支持归一化与分辨率无关脱敏区）、`src/computation/world-state.js`（快照/事件队列上限）、`src/computation/progress-store.js`（可配置游戏重置时区/时刻）及 `subproject/aasc-agent/src/game-nav-host.js`（修复 `maxModelTurns`/`returnAfterToolBatch`/`imageDataUrl` 与 `goalOrchestrator` 挂载）；新增 `src/recognition/vision-pipeline.js`；修复 `test/recognition/image-decoder.test.js` 旧 `.jpg` 断言。
  - **MVP-1A 新增**：`src/recognition/combat-sensor.js`、`src/computation/combat/{freeze-clock,combat-state,rotation-dsl,switch-planner,strategy-registry}.js`、`src/execution/{input-action-mapper,combat-executor}.js`、`src/runtime/combat-runtime.js`、`data/combat/endfield/pc.profile.json`。
  - **MVP-1B 新增**：`src/recognition/execution-trace-recorder.js`、`src/runtime/{scroll-list-traverser,entity-locator,safe-increment-executor,goal-orchestrator}.js`、`data/profiles/{endfield-pc-daily,cloud-blue-star-daily}.profile.json`，并补齐各子目录与 `src/index.js` 导出。
  - **验证结果（`arch0` 192.168.1.39，Node `v26.8.1`）**：`aasc-hie` `npm run build` 通过；11 组相关测试文件（49/49 用例，含新增 `vision-pipeline.test.js`、`combat-engine.test.js`、`combat-runtime.test.js`、`daily-middle-layer.test.js`）全部通过；`aasc-hie` 全量回归 59/63 文件、273/275 用例通过（0 新增回归，4 个失败均为既有基线无关项）；`aasc-agent` 全量 59/59 通过；5 款云游戏导航包 `nav-check` 均返回 `[]`。未启动真实游戏或消耗资源。

- ✅ [2026-12-27] 完成 AASC 游戏自动化中层增强与纯原生战斗引擎方案设计（不依赖原版 `ok-script`，首个目标定为本机 Windows 终末地；代码待用户确认）。
  - 实测核验 `arch0`（`192.168.1.39`，Node `v26.8.1`）现有基线：`aasc-hie` `build` 通过、Vitest 54/59 文件（255/258 用例）通过且复现 5 项已知基线失败，`aasc-agent` 59/59 全部通过，5 个云游戏日常包 `nav-check` 均返回 `[]`；核实本机 Windows（`192.168.1.61`）已运行 `VirtualDesktop.Server` 且原生支持全套键鼠/滚轮/释放与抓帧/视频流。
  - 深入分析 `ok-script` 生态 7 个仓库及 `MaaEnd`/`MaaFramework`/`Whimbox` 源码调用链与许可证约束，按用户确认切换为 100% AASC 纯 JS 洁净室原生战斗引擎 + 声明式排轴 DSL 方案。
  - 新增并更新 [`design/game-automation-middle-layer-and-ok-script-bridge.md`](design/game-automation-middle-layer-and-ok-script-bridge.md)、[`spec/game-automation-middle-layer-and-ok-script-bridge.md`](spec/game-automation-middle-layer-and-ok-script-bridge.md)、[`task/2026-12-27_游戏自动化中层增强与ok-script迁移方案.md`](task/2026-12-27_游戏自动化中层增强与ok-script迁移方案.md)，同步 `design.md`、`spec.md`、`todo.md`；未修改任何业务源码，未启动游戏或消耗游戏资源。

### 云游戏中层导航

- ✅ [2026-12-23] 终末地每日武器目标改为祀当前装备的武器，保留每次仅升一级、上限时跳过及中断复核；同步 goal、设计和伪代码，历史执行记录保持原样。文档核对完成，未执行游戏升级。
- ✅ [2026-12-11] 更新云异环、云幻塔、终末地及网易云签到广告导航知识，新增蓝色星原人工交接导航包；终末地武器目标改为庄方宜当前装备，保留单次一级及中断复核。
  - 五包 `nav-check` 均通过，既有页面素材及单步动作保留；导航数据服务测试通过。素材测试中既有王者荣耀包解析素材为 0，断言失败，已列待排查；蓝色星原未进行中层自动闭环实机验证。

### 导航调试与回放

- ✅ [2026-12-07] 截图 UID 遮挡方案调整到 AASC 的截图产物链路。参考 ok-script 的运行记录和回放工作流，整理 [调试方案](design/navigation-debug-and-replay.md) 与伪代码草案。
- ✅ [2026-12-07] 完成导航调试截图脱敏与单帧证据导出。
  - `screenshot-export.js` 按终末地导航包给 AASC 截图副本打黑框。HIE `nav-observe`、Agent 采集 CLI 支持 `--evidence-dir` 和 `--debug-overlay`，按次保存回放 PNG、JSON 和可选叠图。Agent 终末地附件使用同一脱敏规则。
  - 四张 Windows 实机正负样本通过逐像素检查，萤壳虫和中黯石脱敏回放结果一致。HIE 相关 43 项、Agent 59 项、构建与导航包校验通过。

### 终末地图采集

- ✅ [2026-12-07] 实测小地图长距离连续运行，发现格线复核和位姿一致性限制。
  - 已知路线最长连续 68 秒、16 次移动，其中 3 次用小地图定位。补充小地图估计越出允许格时先读大地图复核后，第二段 35 秒、10 次移动，其中 5 次用小地图定位，因位姿与指令不一致停步。地图仍为 revision 8，15 格，长距离验收未通过。
  - `endfield-map-patrol.js` 增加格线复核与校正差值记录，相关 53 项测试、构建通过。角色留在已知格，野外 HUD 已确认。

- ✅ [2026-12-07] 接入小地图跨步定位和连续勘测入口 `--endfield-train`。
  - 新增 `endfield-minimap-localizer.js` 与 `endfield-map-training.js`，在线标定坐标变换、保留有限关键帧、共享单帧解码并跨轮选择未知边。仍在新增格、采样失证和误差超限时读取大地图。
  - 61 实机取得四个非共线标定样本，执行 4 次小地图定位移动，落脚复核越界时停步，本轮未写入新格，已退回已知网格。相关 HIE 53 项、Agent 59 项自测通过。长距离连续勘测和旋转、缩放后的恢复仍待验收。


- ✅ [2026-12-07] 接入终末地未知相邻格自主勘测。`--endfield-explore` 复用现有程序定位，增加边界选点、回撤续跑、实测有向边与版本写入保护。
  - 61 实机新增浅水弯北侧和东侧 2 格，正反向共 4 条实测边，地图 revision 6 共 13 格。北侧用原始落脚报告续跑回撤，东侧由常规入口一次完成。HIE 相关 55 项、Agent 全量 59 项及构建通过。

- ✅ [2026-12-07] 接入终末地应龙关中层实机导航与位置回退判定。
  - Agent `game-nav-cli.js` 提供实机入口。HIE `remote-gamepad-client.js` 和 `endfield-map-tracker.js` 接入限时键盘、大地图双地标与小地图连续位移，`movement-verifier.js` 与 `pathfinder.js` 核验回退和有向封锁。
  - 61 实机最终版本自动往返 13 步，矿区入口和回程起点偏差 0.82 与 1.80 地图像素。写入 13 个核验落脚点，导航 revision 4 保持 11 个格。相关 45 项 HIE 自测、Agent 59 项自测与 HIE 构建通过，真实回退待实机验证。

- ✅ [2026-12-07] 61 实机验证纯程序定位与中层寻路往返浅水弯、矿区入口。12 步均从地图地标和箭头重新估计位置，两个目标自动停步。落脚轨迹写入导航 revision 3，11 个已验证网格保持可规划。

- ✅ [2026-12-07] 在 61 实机试跑短步勘测。双地标校对后三步进入已有路网，HIE 重规划两步抵达起点附近，偏差 1.44 地图像素。写入导航 revision 2，新增 3 个路网内采样；岩坡进路保留为单向观测，旧采集路线双向规划通过。

- ✅ [2026-12-07] 终末地采集提示接入 OpenCV 模板与局部 OCR 联合确认。
  - `endfield-collection-recognizer.js` 复用现有提示模板，命中后对同一局部图 OCR。Agent 宿主输出 `collectionPrompt`，CLI 提供 `--endfield-collection`。
  - Windows 新 JPEG 确认萤壳虫，历史 PNG 确认中黯石。未击碎矿石、拾取回执及日常页未触发。HIE 相关 33 项测试、Agent 59 项测试及构建通过。

- ✅ [2026-12-07] 核对采集提示的视觉能力。AASC OCR 正确识别两个实机局部样本的资源名，确认通用 YOLO 类表缺少交互提示类别，补充接入设计与伪代码草案。

- ✅ [2026-12-07] 接入 Windows 萤壳虫、中黯石拾取提示观察状态。
  - `cloud-endfield-daily.nav.md` 新增两张局部模板和两个状态。萤壳虫通过现场新帧验证，中黯石通过实机历史帧回放。未击碎矿物、拾取回执及日常页未误识别。
  - 导航包校验、28 项识别与运行时测试及构建通过。

- ✅ [2026-12-07] 实机采集应龙关南侧中黯石和萤壳虫，保存并复走浅水弯至矿区的局部路线。
  - 新增 `endfield-yinglongguan-south-mineral.json` 勘测数据及同名 `.navmesh`。矿区可采 4/8→0/8，至少核实中黯石 ×2，萤壳虫两点到账共 6 只。回程角色距起点 1 地图像素。
  - 验证四个接近或交互点双向可达、走廊外拒绝规划和通用导航宿主双地标回放停止。HIE 导航相关 16 项测试及构建通过。

### 晶树采集自动执行方案

- ✅ [2026-12-02] 完成中层晶树采集的方案与伪代码整理，程序待用户确认后实现。
  - 新增 `design/local-star-collection.md`、`spec/local-star-collection.md` 和对应 task，明确插件 JPG 帧源、Windows 输入、局部目标短步反馈、ROI OCR 和采集证据边界；更新设计/实现索引与 todo。
  - 核对现有 FrameSource、CommandExecutor、NavigationRuntime、MapNavigator、Localizer 和 OCR 接口；未修改代码、依赖、导航数据及远端服务，未声称自动采集已通过实机验收。

### 云异环每日导航

- ✅ [2026-12-02] 同步用户补货要求：导航包及入口设计、伪代码明确关闭自动补货，每次手动选择 24 小时，并核验相关 20 活跃任务；导航包 `nav-check` 通过，待下次实机验证。
- ✅ [2026-12-02] 从历史截图补充云异环环期赠礼、幻塔七日签到和终末地通行证任务页的局部模板及页面状态；三包 `nav-check` 通过，历史截图正样本识别成功，各选一张其他页面负样本未误认。未验证跨分辨率及当前版本，不代表流程可独立运行。
- ✅ [2026-12-02] 三个云游戏导航包分别补充每日栏、福利通行证和通行证奖励入口按钮与单步动作；补充异环每日专属图标解决历史截图页面混淆。三包结构校验、历史源页和按钮识别通过，异环历史每日页仍可识别；动作未做实机执行，运行时尚未串联 flowId。
- ✅ [2026-12-02] `UiNavigator` 和 `NavigationRuntime` 增加显式包单步执行：校验来源页面、按钮、当前帧及执行开关后最多点击一次，再取新帧验证或人工交接；模拟设备与原有运行时、页面识别共 28 项测试通过，构建通过。真实设备与完整每日流程尚待验证。

### 无限暖暖导航

- ✅ [2026-12-11] 同步 Windows 人工实测的快捷挑战、图册点赞、摇铃、摆饰、委托续派及五档领奖知识。
  - `netease-cloud-infinity-nikki.nav.md` 更新人工接续和 `operationalKnowledge`，同步设计、伪代码、任务、使用和自测；保留原有识别与动作边界。导航包校验和构建通过，相关测试 7 通过、1 项因现有王者包资源数为 0 失败；暖暖包加载 18 个资源。

- ✅ [2026-11-30] 在 `data/packages/netease-cloud-infinity-nikki.nav.md` 补充实测签到、每日和委托路线，以及待验证步骤；导航包 `nav-check` 校验通过。新增对应设计和伪代码，未新增自动点击。

### 云游戏导航与中层识别

- ✅ [2026-12-01] 整理异环、幻塔、终末地、无限暖暖及网易云公共入口/广告时长，覆盖六个导航包（含幻塔旧周常包）。
  - 各包新增 operationalKnowledge 与人工接续说明，保留实测、用户要求和待验证的证据边界；终末地武器目标读取最新指定的艾尔黛拉，暖暖补入朝夕心愿100档、委托中断及Windows截图尺度边界。
  - 新增 `src/recognition/navigation-page-recognizer.js` 并从 index 导出，支持批量模板去重、全部标记命中、页面候选差距判定、当前页面按钮矩形及未知/异常处理；新增 `scripts/nav-observe.js` 和 npm `nav-observe`。
  - 新增5项识别自测通过；五个有模板导航包的真实内嵌图片匹配成功，无模板广告包保持未知；幻塔米娅模板通过命令识别。`npm run build` 通过，全量220项测试中218通过，2项失败涉及范围外王者（缺少manifest.jsonl、旧断言要求内嵌图片数量大于0），未改动王者或猪了个猪。
  - 同步 design/spec/task/todo/usage 与自测说明；尚未进行设备每日和跨分辨率实机验收，不把模板自匹配当作真实完整页面覆盖率证明。
