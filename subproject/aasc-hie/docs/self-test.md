# 自测记录

## 异环日常入口与就绪标记（2027-01-01）

- `npm run daily-check`：8份配置结构通过。
- `npm run test:daily`：28文件、221项通过，包含新增8条异环分类回归。新标记、认证与付费优先级、首页和未知页面均覆盖；测试使用合成OCR，不连接手机。
- 修改前同一专项为213项全部通过；修改后仅运行上述必要回归。没有新增截图回放、实机自动提交或专项性能压测。
- 本轮正常日常核到异环实际启动入口、手机面板和赏令文字。默认OCR一次7721毫秒成功返回25框；人工缩短至5000毫秒的超时不作为服务不可用结论。更新后的就绪分类待下一次正常日常实机复核，不为测试额外开云。

## 四款游戏战斗脚本（2026-12-29，未执行）

`test/runtime/combat-scripts.test.js` 使用模拟视觉、按键适配器和可控时钟。计划覆盖四种数据输入、整份拒绝非法指令、时间与槽位边界、高层只读和独立运行时。还包括终末地的就绪超时与施放确认、等待中取消，二重螺旋单键间隔和按住时长，异环的触控映射与技能消耗，以及蓝色星原队伍优先级、切人反馈、前台变更和余额不足。

兼容性用例区分浏览器领奖与 PC 单场战斗，并覆盖旧执行器不支持脚本的情况。按本轮确认范围只编写用例，未运行测试、构建或实机操作，未采集额外样本。

## 纯 JS 原生战斗入口（2026-12-29，未执行）

新增 `test/runtime/native-combat.test.js`，计划用内存画面、可控时钟和模拟设备调用真实的日常调度、战斗感知、状态机、排轴与输入映射。覆盖内置配置标识和设备隔离、父级只读、四帧预览、连续入战、锁敌与连携、成功和失败、旧结算及冲突文字、目标丢失、异常帧、超时、取消和并发。另覆盖旧通道拒绝、账号未核实、缺少结算 OCR 和普通手机日常。

保留 `test/runtime/combat-runtime.test.js` 作为已有策略和跨端输入的兼容性用例。按本次要求未运行任何验证，未连接设备或打开游戏。历史记录中的通过数只对应当时的版本。

## 七项手机日常指引核对（2026-12-29）

从[当天计划](usage/daily-automation.md#当天计划)按序读取七份 goal 的长期指引，与 `npm run daily-check` 和手机配置比对。七个入口、24 个领奖模块、11 项限量操作及 31 项待标定内容对应一致。另核对广告的 `watch_ads`、官方蓝色星原包名、终末地与蓝色星原升级对象。所有本周记录与本次编辑前一致。

用内存模拟画面和拒绝输入的驱动调用 `executeGoal`，逐项检查会话、领奖和退出策略。24 个模拟领奖请求均停在只读预览，三个免费档模块缺少同行免费标识时均不生成领取动作。广告保留客户端，其余六项仅预览退出。驱动写入 0 次。`npm run test:daily` 通过 26 个文件、164 项测试。以上均为离线结果，未进行实机标定。

## 游戏日常配置与 P0、P1、P2（2026-12-29）

Node v26.8.1，全部使用本地文件、模拟设备、离线帧和现有测试的本地服务。未连接手机或远端游戏，未登录、看广告或消费。复测方法见[使用说明](usage/daily-automation.md)。

| 检查 | 结果 |
| --- | --- |
| `npm run build` 与逐文件 `node --check` | 通过，待提交版本共 55 个 JavaScript 文件 |
| `npm run daily-check` 与逐包 `npm run nav-check -- --file <导航包>` | 8 份配置通过，6 个导航包均返回空诊断 |
| 从 Git 候选内容导出到临时目录的 `npm run test:daily` | 26 个文件、164/164 项通过。相邻依赖使用 Git 已跟踪的 aasc-agent 源码和 aasc-game 脚本 |
| 候选版本单测 `project-shell`、`image-decoder`、`image-matcher`、`progress-store`、`combat-engine` | 5 个文件、23/23 项通过 |
| 执行 `node --test test/computation/spatial-3d-localization.test.js test/recognition/vision-api-yolo.test.js` | 5/5 项通过。这两份文件由 Node 原生测试器收集 |

专项覆盖同一账号跨端防重、重启和中途换号、上限与材料不足、三类蓝色星原对象、数量和队列验证、广告秒数与余额、领取弹窗和未达档位、浏览器保留与原生客户端复停。验证无坐标文字、歧义控件及未标定滚动时不下发输入。

本地合成异环城市标记正反例经 `nav-observe` 和 `daily-replay` 检查，已识别页面在遮罩后仍可重识别，未知页面仅保留诊断。模板偏移 0.06 会生成待复核候选，未命中、相同参考帧和不可信文件不能产生修订。复测过命令冷启动，按需加载后普通导航与配置校验的独立进程内均无 OpenCV 模块。实际匹配继续使用 OpenCV。


全量 `npm test` 改动前为 61/65 个文件、281/283 项通过。最终为 64/68 个文件、335/337 项通过，新增 54 项均通过。命令最终仍以非零状态退出。与基线一致的四份文件如下。

- `test/package/honor-of-kings-package.test.js` 缺少 `data/datasets/honor-of-kings/manifest.jsonl`。
- `test/package/navigation-package-assets.test.js` 读取王者荣耀导航包的素材数为 0。
- `test/computation/spatial-3d-localization.test.js` 和 `test/recognition/vision-api-yolo.test.js` 使用 Node 原生测试器，Vitest 提示未找到测试套件，单独执行通过。

## 游戏自动化中层 Phase 2（领奖器、会话守护与多游戏配置，2026-12-28，`arch0` 192.168.1.39，Node v26.8.1）

- Phase 0 + MVP-1A + MVP-1B + Phase 2 专项测试：`npx vitest run test/recognition/vision-pipeline.test.js test/recognition/image-decoder.test.js test/recognition/image-matcher.test.js test/recognition/screenshot-export.test.js test/execution/remote-gamepad-client.test.js test/execution/adb-client.test.js test/computation/world-state.test.js test/computation/progress-store.test.js test/computation/combat-engine.test.js test/runtime/combat-runtime.test.js test/runtime/daily-middle-layer.test.js test/runtime/reward-claim-executor.test.js test/runtime/session-guard.test.js` **13/13 文件、57/57 用例全部通过**，`npm run build` 通过。
- 新增 Phase 2 场景覆盖：
  - `RewardClaimExecutor`：邮件一键领取→记录并关闭“获得物品”弹窗→严防“删除/购买礼包”危险按钮→落盘 UID 纯黑脱敏回放目录（通过 `loadReplayTrace` 复读）；探索指南粉色高亮礼物色带判定与默认 `dryRun=true` 零点击；环期赠礼/集市分福多标签切换与黑底红点异常帧熔断；
  - `SessionGuard` + `GoalOrchestrator`：息屏 `KEYCODE_WAKEUP` 唤醒→云排队 25s 保活轮询不重启→关闭无害“登录赠”弹窗→就绪态；认证/付费提示 `handoff-human`、网易云广告遇运行中云游停手、黑底红点 `abort-handoff`；`adb-force-stop` 二次复停、`browser-cloud-exit` 三星浏览器退回启动页、`keep-client` 保留客户端三种退出策略与 `ensureSession + claim_rewards` 串联；
  - 跨端多游戏战斗与配置校验：蓝色星原与异环通过 `android-adb` 触控映射运行 `priority-switch` 切人+终结技闭环、二重螺旋 PC 通过 `windows-vd` 运行 `periodic-skill` 定时放技能挂机与尾部 `ReleaseAll`，以及全部 7 份日常配置 + 4 份战斗配置 JSON Schema 与 UID 脱敏字段校验。
- `aasc-hie` 全量回归：`npm test` **61/65 文件、281/283 用例通过**，0 新增回归（4 项失败均为既有基线无关项）；`aasc-agent` 全量 `npm test` **59/59 全部通过**。
- 实机边界说明：全程基于离线合成帧与 Mock ADB/WS，未启动真实游戏或消耗资源；真机 ROI 与模板微调列于 `todo.md`。

## 游戏自动化中层增强与纯原生战斗引擎（2026-12-28，`arch0` 192.168.1.39，Node v26.8.1）

- Phase 0 + MVP-1A + MVP-1B 专项测试：`npx vitest run test/recognition/vision-pipeline.test.js test/recognition/image-decoder.test.js test/recognition/image-matcher.test.js test/recognition/screenshot-export.test.js test/execution/remote-gamepad-client.test.js test/execution/adb-client.test.js test/computation/world-state.test.js test/computation/progress-store.test.js test/computation/combat-engine.test.js test/runtime/combat-runtime.test.js test/runtime/daily-middle-layer.test.js` **11/11 文件、49/49 用例全部通过**，`npm run build` 通过。
- 关键场景覆盖：
  - `RemoteGamepadClient` Mock WS 协议 v2 全套键鼠（`MouseMove`/`MouseDown`/`MouseUp`/中键锁敌/`MouseRelative`/`Scroll`/`ReleaseAll`）与延迟松键保护；
  - `AdbClient` 息屏检测、`KEYCODE_WAKEUP` 唤醒与首次强停进程重现后的二次 `force-stop --user 0` 复查闭环；
  - `VisionPipeline` 黑底红点异常帧拦截、过期帧拒收、RGBA/PNG 双契约、HSV/RGB 色带与敌方血条检测、ROI OCR dHash 缓存命中及多目标 NMS 模板匹配；
  - 纯原生战斗核心：`FreezeAwareClock` 冻结扣除、`ElementCombatModel` 四元素反应与连击池、`CombatStateTracker` 两帧入战/宽限脱战/印记消抖、`RotationDslEngine` 终末地排轴跳过阵亡槽位、`PrioritySwitchPlanner` 定位/低血切人、`CombatRuntime` 经 Mock `VirtualDesktop` WS 完成“入战→连携→大招→战技→结算”且尾部强制 `ReleaseAll`；
  - 日常中层原语：`ScrollListTraverser` 判底与去重、终末地干员“别礼”查找→详情核验→`42→43` 精确升 1 级并落盘 UID 纯黑脱敏回放目录（通过 `loadReplayTrace` 复读）、终末地祀装备武器 `60/60` 满级拦截不突破、禁止词拦截、结果未明返回 `uncertain` 绝不重试、蓝色星原“兰香子→所装备灵子来者何人”联动 dryRun 验证。
- `aasc-hie` 全量回归：`npm test` **59/63 文件、273/275 用例通过**，0 新增回归（4 个失败均为既有基线无关项：`spatial-3d-localization.test.js` 与 `vision-api-yolo.test.js` 使用 `node:test`，以及 `honor-of-kings-package.test.js`、`navigation-package-assets.test.js` 的王者包基线缺口；既有 `image-decoder.test.js` 已修复）。
- `aasc-agent`：`npm test` **59/59 全部通过**；5 款云游戏日常导航包 `nav-check` 均返回 `[]`。
- 实机边界说明：本轮测试全部基于合成帧、Mock WS/ADB 与 `dryRun`，未启动真实游戏或消耗游戏资源；本机 Windows 终末地的实机 ROI 微调与干跑验证列于 `todo.md` 后续推进。

## 小地图长距离实测（2026-12-07）

- 正式训练入口完成 5 次校准移动，进入未测格后的回撤因 `movement-still-changing` 停止。未写入该格。
- 使用现有 HIE 定位与执行会话，在已知路线上尝试多轮浅水弯、矿区往返。第一段运行 68 秒，16 次移动，混合定位轨迹累计约 52.99 地图像素，其中 3 步以小地图定位，13 次大地图复核。到浅水弯和矿区入口均判定到达，返程因估计越界停止。
- 对返程停点独立复核，小地图估计与大地图落脚差约 0.33 地图像素，两者跨过同一网格边界。新增先开图复核的分支。
- 第二段运行 35 秒，10 次移动，混合定位轨迹累计约 31.51 地图像素，其中 5 步以小地图定位，5 次大地图复核。末步返回 `map-position-disagrees-with-step`，多轮目标未达成。
- 轨迹长度包含定位修正，只作为调试量度。地图 revision 8、15 格保持，末位姿 `(532.709, 373.523)` 在已知格。退出后确认野外 HUD。相关 53 项测试和构建通过，长距离稳定性未通过。

## 小地图连续定位与勘测（2026-12-07）

- 历史实机 13 步数据拟合二维坐标变换，残差均方根约 0.58 地图像素。模拟测试覆盖跨关键帧、多步累计、回访校正、旧帧拒绝、失证及单方向标定退化。
- 正式入口现场从矿区附近标定。4 个样本后启用小地图坐标，3 轮探索调度共执行 4 个小地图定位步骤，另有 7 次大地图检查（含标定）。越过允许走廊时自动结束，未保存未经确认的新格。恢复后坐标约 `(534.47, 361.71)`，位于已知格。
- HIE 相关 53 项、Agent 全量 59 项通过，构建通过。当前验证范围为固定视角下的短程运行。真实悬崖、长距离累计误差、旋转或缩放后的重定位仍待验收。

## 应龙关未知边界勘测（2026-12-07）

- 61 从浅水弯启动 `--endfield-explore`。向北实测落脚 `(538.282, 351.682)`，首次因回撤目标贴近格线而停步。用原始报告复核版本和现场位置，随后成功回撤，保存 revision 5。
- 第二次直接由常规入口进入东侧未测格 `(540.875, 352.034)`，两次短步回到浅水弯，退出后确认野外 HUD。地图保存为 revision 6，13 个网格和 4 条新增有向边。
- 用勘测文件重建比较格、边和实测点，复查原路线和两个新增落脚点均可由浅水弯双向规划。实测新格仅连接核验过的边。
- HIE 相关 55 项、Agent 全量 59 项及构建通过。回退、回撤失证、续跑位置不一致和并发写入均有回归检查。真实悬崖的回退采样仍待验收。

## 应龙关中层实机导航与回退核验（2026-12-07）

- 61 实机运行最终 Agent 入口。13 次有界移动到达矿区入口并返回浅水弯，两端偏差 0.82、1.80 地图像素。113 帧小地图定位样本，步内帧间隔中位数 199 毫秒，退出后复核野外 HUD。
- 保存 13 个通过双重核验的落脚点并重建 revision 4，11 个已知网格，六个已有路线及采集点的起点双向规划通过。
- 模拟持续前进、原地停滞、位置回退、回退未归位、样本缺失和错位。用 WebSocket 服务模拟按键确认延迟，松键仍先发送。回退测试核对仅封锁有证据的方向。
- HIE 相关 45 项、Agent 全量 59 项、HIE 构建通过。HIE 全量有 5 个失败文件，与从 Git 基线复现的失败一致，涉及王者资源、JPEG 旧断言和两组 Vitest 收集方式。真实悬崖回退待采样。

## 导航调试截图脱敏与回放（2026-12-07）

- 用真实 Windows JPEG 的萤壳虫、历史 PNG 的中黯石、拾取回执及日常页验证 Agent 采集 CLI。四帧黑框均为不透明纯黑，区域外像素与解码原图逐点一致，JSON 中原帧和导出帧摘要匹配，叠图使用安全副本。
- 用两张脱敏正样本回放，仍分别确认萤壳虫与中黯石。HIE `nav-observe` 用原 JPEG 经模板识别出 `pickup-glowbug`，保存模板位置和脱敏截图。
- HIE 新增 10 项测试，相关测试共 43 项通过。Agent 全量 59 项通过，导航包校验及 HIE 构建通过。

## 应龙关南侧采集与建图（2026-12-07）

- 按 [路线](design/endfield-yinglongguan-south-mineral.md) 实机采集与返回。矿区 4/8→0/8，中黯石至少到账 ×2，两处萤壳虫各到账 ×3。
- `npm run nav-map-build` 生成 11 个网格。加载持久化 NavMesh，核对四个接近或交互点到起点双向可达，越界时拒绝。
- 使用实机末帧和人工复核的两个地标偏移，通过通用导航宿主回放双地标定位。距起点 1 地图像素，输出停止指令。
- `npm test -- test/computation/navigation/pathfinder.test.js test/computation/navigation/localizer.test.js test/computation/navigation/navigation-chain.test.js` 共 16 项通过，`npm run build` 通过。

## 应龙关野外采集提示（2026-12-07）

- `nav-observe` 在 1280 × 800 当前实机新帧识别 `pickup-glowbug`，相似度约 0.989。换视角采样也能识别。中黯石历史帧回放识别 `pickup-mid-onyx`，预计刷新后需补一个独立实机样本。
- 五张负样本包含未击碎结晶、三张拾取回执及领奖后的日常页，均未识别为采集提示。两个已识别状态输出的可点击项为空。
- `nav-check` 通过。`npm test -- test/recognition/navigation-page-recognizer.test.js test/integration/package-step.test.js test/runtime/navigation-runtime.test.js` 共 28 项通过，`npm run build` 通过。

## 应龙关地图短步试跑（2026-12-07）

- Windows 双地标配准得到岩坡至路网内四个落脚点。HIE 按新位置规划并自动执行两步，最终距起点 1.44 地图像素，返回 `target-reached`。
- `nav-map-build` 生成 revision 2，11 个网格保持连通，新增 3 个路网内读点。存储后验证矿点双向可达，岩坡单向样本起点仍返回 `start-outside-navmesh`。当前试跑未采到带步中峰值的回退帧。
- 独立往返试跑中，初次地标匹配失败只触发重抓。程序随后完成双向共 12 步并自动停步。revision 3 保留 11 个已知可通行网格，重读后对两个末帧验证到达，双向路径均通过。

## 应龙关采集提示的模板与 OCR 联合确认（2026-12-07）

- 通过 Agent CLI 回放现场新 JPEG 的萤壳虫和矿石击碎后 PNG 的中黯石，均返回 `confirmed`，并携带模板边界及文字证据。未击碎矿石、萤壳虫拾取回执及日常页均返回 `absent`。
- 新增 5 项测试覆盖模板歧义、OCR 矛盾和异常、图片尺寸与同帧裁剪。HIE 相关共 33 项通过、导航包校验和构建通过。AASC Agent 全量 59 项通过。

## 云游戏导航整理与页面识别（2026-12-01）

- `npm test -- test/recognition/navigation-page-recognizer.test.js`：5项通过。覆盖六包解析、五包真实内嵌模板匹配、候选歧义、缺失/禁用素材、全部标记约束、去重及按钮作用域、异常传播、WorldStateStore接入。
- `npm run nav-observe -- data/packages/cloud-huanta-daily.nav.md /tmp/aasc-hie-mia-marker.png`：使用现有米娅标题模板作样本，返回mia、约0.99999988置信度；仅验证识别接线，不代表动态完整截图已验收。
- `npm run build`：通过。
- `npm test`：220项中218通过，2项失败为王者测试，分别缺失 `data/datasets/honor-of-kings/manifest.jsonl` 及旧测试要求王者内嵌assets数量大于0。该包当前assets为0；本次未修改范围外文件或放宽断言。
- 设备端日常操作、手机到Windows缩放、游戏版本变化、未知广告落地页仍待实机采样验证。
# 2026-12-02 历史截图页面识别

- 异环环期赠礼、幻塔七日签到、终末地通行证任务的历史原图分别识别为 `event-period-gift`、`welfare-signin`、`pass-tasks`；异环集市分福与幻塔通行证原图未误认，终末地日常原图仍识别为 `daily`。三包 `nav-check` 无诊断。
- 正样本也是模板来源，仅验证接线，不证明泛化；活动、版本、其他分辨率和实际执行待实机验证。

2026-12-02 动作素材：异环 `guide-intro`、幻塔 `welfare-signin`、终末地 `pass-tasks` 历史原图均识别对应入口按钮；异环每日已领奖截图识别为 `daily`。三包 `nav-check` 通过，未执行点击。

2026-12-02 包单步执行：`npm test -- test/integration/package-step.test.js test/runtime/navigation-runtime.test.js test/recognition/navigation-page-recognizer.test.js` 共 28 项通过；`npm run build` 通过。仅模拟设备，不代表实际游戏动作或跨设备适配通过。


2026-12-11 无限暖暖导航知识同步：`npm run nav-check -- --file data/packages/netease-cloud-infinity-nikki.nav.md` 无诊断，`npm run build` 通过；导航识别测试通过。资源与识别两组共 7 通过、1 失败，失败为现有王者导航包内嵌资源数为 0，而测试要求大于 0；暖暖包实际加载 18 个资源、8 条知识。未实机验证自动识别或执行。

- 2026-12-11：五个云游戏和广告导航包分别执行 `npm run nav-check -- --file ...` 均无诊断。`navigation-data-service.test.js` 通过；`navigation-package-assets.test.js` 的既有王者荣耀包素材数量断言失败：该包当前解析素材为 0，暖暖为 18、旧幻塔 weekly 为 9；与本次五包无关。本次未做设备端中层自动闭环验证。

## 鸣潮 PC

运行 `npm run test -- test/runtime/wuwa.test.js`。模拟时钟、OCR、颜色、日志和 VD 设备，核对三人切换、技能优先级、按键释放、只读、活跃度、首领接敌与两轮吸收、定额领取、扣费不符、重复占位、异常帧、超时、切号和取消。无需连接游戏，不能据此判断 HUD 区域准确率。运行 `npm run daily-check` 核对内置配置。

鸣潮的队伍识别回归通过实际 OcrClient 校验短边参数，仅模拟 HTTP 响应。实机回放若停留在公告或资源下载页，应判为未就绪并保持零输入。

## 指定子显示端 OCR

运行 `npm run test -- test/recognition/ocr-client.test.js test/runtime/wuwa.test.js`，确认旧请求不新增字段，指定目标的 read 和 recognize 均发送 displayId，空值、错误或缺失回执、离线请求均停止。联调使用合成数字图和脱敏回放，分别记录响应设备、请求耗时和文字正确性。收到 HTTP 200 不能单独证明识别准确。
