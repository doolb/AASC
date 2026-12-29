# AASC 游戏自动化中层增强与原生战斗引擎设计方案

2026-12-29 补充[Windows 终末地可选战斗桥接](ok-script-combat.md)。第 4.2 节的原生引擎仍为默认。第 5.2、6.1 节列出的自动路由及多游戏桥接属于早期规划。本次只有宿主显式指定才使用外部进程，代码未验证。

2026-12-29 的日常配置、只读保护、恢复、结果核验及持续标定详见 [日常增强设计](daily-automation.md)，优先于下文早期方案。

状态：**Phase 0 + MVP-1A（纯原生战斗引擎与本机终末地配置）+ MVP-1B（通用日常中层原语、脱敏回放）+ Phase 2（`RewardClaimExecutor`、`SessionGuard`、7 款游戏日常配置与 4 款原生战斗配置）均已实现并通过离线自动化验收（2026-12-28）**；后续重点为本机 Windows 终末地与云游戏设备的只读/干跑实机 ROI 与模板标定。

> [!IMPORTANT]
> 1. 本方案仅使用正常截图/视频帧视觉识别与常规输入操作（`VirtualDesktop.Server` 键鼠、ADB 触控），不涉及游戏内存读取、进程注入或反作弊绕过。
> 2. 按用户明确要求（2026-12-27）：**不依赖原版 `ok-script` 进程/Python 底座，将战斗与日常核心能力以纯 JS 洁净室方式原生迁入 `subproject/aasc-hie` 架构**；首个原生战斗与日常验证目标定为 **本机 Windows 终末地（`192.168.1.61`）**，由 Linux 宿主机 `192.168.1.39`（Node `v26.8.1`）运行 AASC 中层驱动。

---

## 1. 现有 AASC 能力与缺口清单

基于对 `subproject/aasc-hie/`、`subproject/aasc-agent/`、`subproject/remote-gamepad/` 及 `subproject/aasc-game/` 源码、导航包与自测记录的逐项核实，区分如下：

### 1.1 分层能力现状矩阵

| 模块 / 路径 | 当前能力 | 状态分层 | 核实依据与已知限制 |
| --- | --- | --- | --- |
| `aasc-hie/src/execution/adb-client.js` | `AdbClient`：`listDevices`/`screenshot`/`shell`/`uiHierarchy`/`foregroundPackage`/`tap`/`swipe`/`back`/`launch`/`forceStop`/`startActivity` | **已实现并有单测** | 仅支持 `adb exec-out screencap`（约 300ms+）与单指 `input tap/swipe`；**无多点触控、无长按保持（`sendevent`/虚拟摇杆持续按压）、无息屏状态检测与 `KEYCODE_WAKEUP`、无 `force-stop --user 0` 复查闭环** |
| `aasc-hie/src/recognition/adb-video-frame-source.js` | `AdbVideoFrameSource`：`adb exec-out screenrecord --output-format=h264` + `ffmpeg` 解码 RGBA 流，队列长度上限 2 丢弃旧帧 | **已实现（受限）** | FPS 上限硬编码 `<= 10`；180 秒 `--time-limit` 类内未自动重连（仅 `hok-state-preview.js` 外层重连）；**关键接口不兼容**：产出 `buffer: Buffer.alloc(0)` + `image` RGBA，与期望 `frame.buffer` 的 `OpenCvImageMatcher`/`NavigationPageRecognizer`/`OcrClient`/`YoloDetector` 不直接兼容；无帧差分去重 |
| `aasc-hie/src/recognition/image-matcher.js` + `opencv-runtime.js` | `OpenCvImageMatcher`：WASM `@techstark/opencv-js` 灰度 `TM_CCOEFF_NORMED` 模板匹配与 ORB 特征匹配；支持同帧 `matchAll` 与 `templateCache` | **已实现并有单测** | **仅返回单峰 `minMaxLoc`（无多目标匹配+NMS，无法同屏定位多个“领取”或网格卡片）**；**无 ROI 裁剪与多分辨率缩放**；缓存键每次对模板全量 `toString('base64')` 且无 LRU 上限；无 HSV 色带检测封装 |
| `aasc-hie/src/recognition/ocr-client.js` | `OcrClient`：HTTP/HTTPS 调用本地 AASC `/api/vision/ocr`（`shortSide` 可配置，默认 60s 超时） | **已实现并实机验证** | **无 ROI 局部裁剪封装**（调用方需手工用 `pngjs` 裁剪，如 `netease-cloud-ad-time.js`、`endfield-collection-recognizer.js`）、**无帧哈希/局部变化缓存** |
| `aasc-hie/src/recognition/yolo-detector.js` + `yolo-client.js` | `YoloDetector`（`onnxruntime-web` 本地推理 + `VisionApiYoloBackend` 远端推理） | **已实现并有单测** | 仅有通用 COCO 80 类（`yolo11n.classes.json`），缺少游戏专用目标（血条、敌人、交互提示、红点、锁敌圈）模型 |
| `aasc-hie/src/recognition/navigation-page-recognizer.js` | `NavigationPageRecognizer`：读取 `.nav.md` 中 `states.markers` 与内嵌 Base64 PNG，批量去重匹配、候选置信度差距判定（`minMargin`）、页面内 `matches` 按钮定位 | **已实现并有单测** | 仅识别静态页面与单步按钮；**不能读取列表条目、数值（等级/材料/活跃度/次数）、滚动进度或动态弹窗** |
| `aasc-hie/src/recognition/screenshot-export.js` | `prepareScreenshot`（按分辨率黑框脱敏 UID）与 `writeReplayEvidence`（输出 `frame.png` + `observation.json` + `debug.svg`） | **已实现并实机验证** | 目前仅终末地 `1280x800` 配置了 `screenshotExport`；未接入 `NavigationRuntime.executePackageGoal` 前后帧自动留证 |
| `aasc-hie/src/runtime/navigation-runtime.js` + `computation/navigation/ui-navigator.js` | `NavigationRuntime`：`tickOnce`、状态融合、`executePackageGoal`（单步点击 + 新帧核验 + 人工交接） | **已实现（仅单步）** | `UiNavigator.planPackageStep` **强制仅支持单步 `action -> manual handoff`**，无法连续执行多步流程、分支状态机、条件循环或滚动查找；现有三款云游戏日常包中仅各有 1 条 flow 声明了 `matches` 按钮并通过 `planPackageStep`；`WorldStateStore` 历史 `snapshots[]`/`events[]` 无上限增长；`ProgressStore` 按 UTC 切日而非游戏本地重置时点（04:00/05:00） |
| `aasc-hie/src/runtime/netease-cloud-ad-time.js` | `NeteaseCloudAdTime`：无障碍节点优先 + 局部 ROI OCR 回退的状态循环，支持广告/商店/安装器分支与余额核对 | **已实现并部分实机验证** | 为网易云广告硬编码状态机（大段 `if` 分支），未抽象为通用中层状态执行器；小圆 X / 右下“关闭”仍待扩展 |
| `aasc-hie/src/computation/battle-navigator.js` + `recognition/battle-hud-recognizer.js` | `BattleNavigator`（低血撤退 / 攻击确认目标的抽象策略适配器）+ `BattleHudRecognizer`（固定分辨率绿/蓝条占比） | **仅基础框架/单测** | 面向 MOBA/抽象单元测试；**不具备 ARPG/小队切人、技能 CD/能量识别、连招/排轴、红黄光闪避弹反、索敌/追击与脱战宽限** |
| `aasc-hie/src/execution/remote-gamepad-client.js` | `RemoteGamepadClient`：连接 `ws(s)://.../session` 协议 v2（`session.authenticate`、`desktop.snapshot`、`input.send`、`hold`/`tap`） | **已实现并实机验证** | **注意协议边界**：该客户端实际对接 `subproject/virtual-desktop-server`（协议 v2），**并非** `subproject/remote-gamepad`（raw TCP `VGP2`/`VGK3`/`VDF1`/`VGM3`）；仅单帧 JPEG 快照，非视频流 |
| `aasc-hie/src/execution/browser-executor.js` | `BrowserExecutor`：接收宿主注入 `driver` 执行 `tap`/`type`/`key` | **仅接口壳子** | 无内建 CDP/Playwright 驱动实现，也未适配手机三星浏览器云游戏 |
| `aasc-hie/src/execution/endfield-map-*.js` + `recognition/endfield-*.js` | 终末地应龙关双地标定位、小地图局部定位、巡逻/勘测与采集提示识别 | **已实现（野外采矿专用）** | 仅覆盖 Windows `1280x800` 应龙关局部探索，不含日常 UI/干员升级/战斗 |
| `aasc-agent/src/game-nav-host.js` + `agent.js` | 高层 `ResponsesModel` + 中层观察 + 5 种高阶工具（`run`/`tap`/`camera_turn`/`back`/`wait`） | **已实现（缺混凝土执行器）** | 无内建 ADB/Windows 执行器与帧源；`createGameNavAgent` 传入的 `maxChatTurns`/`maxCommandsPerTurn` 参数名与 `Agent` 实际参数（`maxModelTurns`/`returnAfterToolBatch`）不一致；无跨进程缺口持久化 |
| `remote-gamepad/`（Windows C# + Android + Linux） | Windows ViGEmBus Xbox 360 虚拟手柄（`VGP2` 62.5Hz）、`SendInput` 键鼠含原始相对鼠标（`VGK3`）、`VDF1` 单帧抓图；Linux X11 HTTP+WS MJPEG + XTest（`26800`） | **部分实机验证** | Windows 侧为无鉴权原始 TCP，无 Node/HTTP API，且 `VDF1` 仅单帧无视频流；Android App 是“手控 PC 的客户端”，**不是被控端**；Linux Web 远控无虚拟手柄与相对鼠标 |
| `aasc-game/scripts/` | 猪了个猪 Linux X11 专用抓图/点击与求解器 | **专用实现** | 仅适用于桌面 X11 猪了个猪，不具备跨游戏通用性 |

### 1.2 离线导航包实测核验结果（2026-12-27）

本轮对 `subproject/aasc-hie/data/packages/*.nav.md` 共 10 个文件执行了离线脚本校验（解析全部 `navigation-json` 代码块、统计状态/标记/按钮/流程/目标、校验内嵌 Base64 PNG IHDR 合法性与 `screenshotExport` 脱敏配置）：

| 导航包文件 | JSON 块 | States | Markers | Matches(按钮) | Flows | Goals | 合法 PNG | 脱敏配置 | 当前定位 |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | --- |
| `cloud-endfield-daily.nav.md` | 3 | 7 | 7 | 1 | 2 | 2 | 9/9 | 是（仅1280×800） | 4个日常页+2个野外采集+1关闭动作，无升级/找人闭环 |
| `cloud-huanta-daily.nav.md` | 2 | 6 | 6 | 1 | 3 | 3 | 9/9 | 否 | 6个历史2220×1080页面+1入口动作 |
| `cloud-yihuan-daily.nav.md` | 2 | 7 | 8 | 1 | 4 | 4 | 12/12 | 否 | 7个历史2220×1080页面+1入口动作 |
| `netease-cloud-infinity-nikki.nav.md` | 1 | 7 | 8 | 2 | 8 | 3 | 18/18 | 否 | 含网易云入口，缺朝夕心愿/星海/美鸭梨稳定模板 |
| `netease-cloud-blue-star-daily.nav.md` | 1 | 0 | 0 | 0 | 1 | 1 | 0/0 | 否 | 纯人工交接知识，无模板无状态 |
| `netease-cloud-ad-time.nav.md` | 1 | 4 | 0 | 0 | 1 | 1 | 0/0 | 否 | 实际逻辑在 `netease-cloud-ad-time.js` |
| `cloud-dna-daily`（云·二重螺旋） | — | — | — | — | — | — | — | — | **尚无导航包** |
| `tower-of-fantasy-weekly.nav.md` | 1 | 3 | 4 | 0 | 4 | 4 | 9/9 | 否 | 旧版2026.09周常参考包 |
| `honor-of-kings.nav.md` | 1 | 29 | 0 | 0 | 0 | 0 | 0/0 | 否 | 复现 `todo.md` 已知问题：内嵌 PNG 为 0 |
| `example.nav.md` / `pig-game.nav.md` | 1 | 2 / 0 | 0 | 2 / 0 | 2 / 0 | 2 / 1 | 0/2 / 0 | 否 | 示例与猪关卡 |

> [!NOTE]
> **实机测试基线核验（2026-12-27，`arch0` 192.168.1.39，Node `v26.8.1`）**：
> - `aasc-hie`：`npm run build` 通过；`vitest run` **54/59 测试文件通过、255/258 用例通过**；5 项既有失败均为基线已知问题（`spatial-3d-localization.test.js` 与 `vision-api-yolo.test.js` 使用 `node:test` 未迁移 Vitest，`image-decoder.test.js` 仍断言 `.jpg` 报错，`honor-of-kings-package.test.js` 缺本地数据集，`navigation-package-assets.test.js` 断言王者内嵌资源 > 0）。
> - `aasc-agent`：`npm test` **59/59 全部通过**。
> - 五款云游戏日常导航包 `nav-check`（`cloud-endfield-daily`、`netease-cloud-blue-star-daily`、`cloud-yihuan-daily`、`cloud-huanta-daily`、`netease-cloud-infinity-nikki`）全部返回 `[]`（零诊断错误）。
> - 本机 Windows（`192.168.1.61`）实查确认已运行 `VirtualDesktop.Server`、`VirtualDesktop.Streamer` 与 `adb`，其 `DesktopInput.cs` 已原生支持 `KeyDown/KeyUp`、`MouseDown/MouseUp`（左/右/中键）、`MouseMove`（归一化坐标）、`MouseRelative`、`Scroll`、`Gamepad`、`ReleaseAll` 及 `desktop.snapshot`/`video.start`；仅需在 `aasc-hie/src/execution/remote-gamepad-client.js` 补齐鼠标/滚轮/释放包装方法即可零额外驱动控制本机终末地。
> - 手机 `192.168.1.6:5555`（SM_N9500）在 `arch0` 上 `adb devices -l` 在线，后续无缝复用同一套中层引擎。

### 1.3 核心缺口总结（对应 10 项中层能力目标）

1. **缺通用多步流程引擎**：现有 `NavigationRuntime` 仅支持单步 `action -> manual handoff`，无法承接“AI 下达一个语义目标 → 中层连续完成 5~20 步操作 → 仅未知/风险边界回交 AI”。
2. **缺列表/网格/分页遍历原语**：所有游戏选人、选武器、选奇波、翻任务/邮件/活动列表目前都靠 AI 逐张截屏滑动，极耗 Token 与云游戏分钟数。
3. **缺实体查找与详情页二次核验器**：没有“列表初筛（名字/头像/等级）→ 点选 → 详情页 OCR/模板交叉核对”的标准能力，导致极易误升他人或误吞装备。
4. **缺数值读取与精确增量消费闸门**：缺少统一的数字/进度解析（`lv 42 -> 43`、`份数 1`、`代理次数 12 -> 1`、`活力 360 -> 330`）与幂等防重（断线恢复先查状态再决定是否操作）。
5. **缺通用领奖循环器**：签到、邮件、日常/周常任务、活跃度宝箱、通行证免费档存在列表重排、一键批领、红点≠可领、付费档误触风险，目前无通用领取状态机。
6. **缺云游戏会话守护与输入抽象**：息屏唤醒、排队保活（20~30s 轮询不重开）、加载等待、断线检测、黑底红点画面异常检测（2026-12-26 云异环/云蓝色星原均实机发生）、云菜单退出 + `force-stop --user 0` 复查尚未沉淀为通用底座。
7. **缺高性能帧管线与识别节流**：缺少统一帧变化检测（Frame Diff）、ROI 裁剪、模板多尺度缓存与局部 OCR 缓存。
8. **缺实时战斗执行架构与外部脚本桥接**：现有 `BattleNavigator` 无法支撑真实 3D 动作游戏战斗，也尚无接入 `ok-script` 成熟战斗脚本的桥接层。

---

## 2. 七项日常操作的中层下沉对照表

基于 `goal/*.md` 中 2026-12-21 至 2026-12-27 的连续实机执行记录，拆解每项日常的下沉边界与收益：

| 日常目标 (`goal/*.md`) | 当前高频耗时操作（AI 逐帧瓶颈） | 可下沉至中层程序执行的部分 | 保留在高层 AI / 人工交接的边界 | 预期收益（时间 / Token / 云时长） |
| --- | --- | --- | --- | --- |
| **1. 云幻塔日常**<br>`cloud-huanta-daily.md`<br>(`com.pwrd.cloud.huanta.laohu`) | 进场排队/卡标题重连、切特别行动/福利签到/通行证、米娅逐次品尝等弹窗、次元历练把默认 12 次调为 1 次、周常重排逐项领、邮件、强停复查 | ① `SessionGuard`：唤醒、启动、云登录15分钟弹窗、卡加载超时重连、云菜单退出 + `force-stop --user 0` 复查；② `RewardClaimExecutor`：供给/签到/通行证免费档/邮件/周常活跃档；③ `SafeIncrementExecutor`：米娅按当前剩余次数循环品尝、次元历练代理次数精准设为 `1`（读活力消耗并确认非12次） | 新版本活动入口变更、选服/登录验证、付费时长弹窗、未知奖励弹窗、在线时长任务策略取舍 | AI 调用次数减少 **70%~80%**；单次云时长从 ~8-12 分钟压缩至 **3-5 分钟** |
| **2. 网易云广告时长**<br>`netease-cloud-ad-time.md`<br>(`com.netease.android.cloudgame`) | 每日福利签到 + 广告倒计时监控、识别“去浏览15秒/我要加速”、处理三星商店/安装器取消、等待结果页布局稳定后点“继续观看”、刷新“我的”核对余额 | ① 扩展现有 `NeteaseCloudAdTime` 为通用状态表驱动；② 下沉“每日福利→签到”与双余额（手游/端游）读取；③ 下沉倒计时停滞超时检测（2026-12-23~26 多次发生倒计时卡 20s/24s）；④ 补齐小圆 X / 右下关闭按钮识别 | 未知新型互动/试玩广告、陌生第三方落地页跳出、登录验证码、检测到已有云游戏运行时立即中止 | 已有中层基础，补齐后可实现 **85%+** 自动化，几乎零 AI Token 消耗 |
| **3. 云终末地日常**<br>`cloud-endfield-daily.md`<br>(网易云手游 / Windows PC) | 网易云历史区上滑找图标、进场关云打卡/公告、干员列表找祀及当前武器升 1 级、网格找别礼/秋栗升 1 级、简易制作芽针粉末 1 份、行动手册领 4 项及 20/40/60/80 档、邮件/通行证、直接退出+强停 | ① `EntityLocator`：干员网格遍历查找“祀”与指定干员（如“别礼”），详情页核验名字/武器/当前等级；② `SafeIncrementExecutor`：武器/干员精确点 1 次 `+` 并核验预览 `+1`（遇上限如 `60/60` 或 `40/40` 自动跳过不突破）、芽针粉末核验份数 `1`；③ `RewardClaimExecutor`：日常任务/活跃档/邮件/通行证免费档；④ PC/云端副本战斗通过 `ok-end-field` 桥接 | 是否允许精英化/突破（如 2026-12-25 别礼 40/40 转化菌类突破需明确授权）、更换每日升级目标角色、新限时活动签到 | **云手游最紧缺免费时长**（常仅剩 10~30 分钟）；下沉后单轮日常从 ~10-13 分钟压至 **3-4 分钟**，AI 仅需 1~2 次指令 |
| **4. 网易云无限暖暖**<br>`cloud-infinity-nikki-daily.md`<br>(网易云手游 / Windows PC) | 美鸭梨挖掘一键收获 + 续派 2 项 20h（核对队列 2/4 与噗灵）、魔物试炼爆裂快速挑战 4 次 / 祝福闪光 1 次、朝夕心愿 500 档领奖、星绘图册点赞、云退出后免费抽奖 | ① `SafeIncrementExecutor`：美鸭梨一键收获 + 校验队列后精准续派 20h 委托、快捷挑战精准设次数（如 4 次消耗 160 能量）；② `RewardClaimExecutor`：朝夕心愿/星海档位/邮件/版本签到；③ `EntityLocator`：星绘图册首页点赞（区分拇指点赞与收藏心形）；④ Windows 端星忆晶树采集与常规日常参考 `local-star-collection` / `Whimbox` | 星海每日随机任务（合照、摆饰、流星定位、碎片投递）、活动礼包码兑换决策、手机端 3D 自由寻路 | 常规核心部分（美鸭梨+快捷挑战+朝夕心愿+邮件）下沉 **75%**，云手游时长节省 **50%+** |
| **5. 云·二重螺旋**<br>`cloud-dna-daily.md`<br>(三星浏览器 `com.sec.android.app.sbrowser`) | 浏览器打开 `dna.yingxiong.com/cloudgame/`、领 15 分钟、水仙平原出勤、回归签到/任务、漫游巡礼、吟游诗集免费档、备忘手记领 40/80 档、邮件、云菜单退出 | ① `SessionGuard`：浏览器启动/页面健康校验/退出回启动页并核对剩余分钟；② `RewardClaimExecutor`：出勤/回归签到/漫游巡礼/诗集免费档/备忘手记/邮件；③ **战斗分流**：PC 原生或支持键鼠的云端通过 `ok-duet-night-abyss` 桥接委托挂机 | 三星浏览器当前无可靠虚拟摇杆/移动控制，**禁止在手机浏览器硬跑自动战斗/委托**；魔之楔强化/武器突破等消耗决策 | 纯领奖部分下沉 **80%**；避免在手机浏览器端无效尝试战斗浪费云时长 |
| **6. 云异环日常**<br>`cloud-yihuan-daily.md`<br>(`com.pwrd.cloud.yh.laohu`) | 云排队 60~140 人等待、黑底红点画面检测、手机面板→都市大亨→一咖舍（关自动补货→选 24h→核对普通方斯送货上门→提取收益）、面板第二页→探索指南→每日 70 活跃→20/40/60 档、邮件、环期赠礼、强停复查 | ① `SessionGuard`：排队监测 + 黑底红点异常帧识别（立即中止不盲操作）+ 强停复查；② `SafeIncrementExecutor`：一咖舍“确保自动补货关闭 → 选 24h → 校验仅扣普通方斯 → 确认库存充足 → 提取收益归零”；③ `RewardClaimExecutor`：面板翻页校验（分页圆点）+ 每日卡片重排领取 + 礼物档 + 邮件 + 环期赠礼；④ PC/云端副本战斗通过 `ok-nte` 桥接 | 需选角色的活动（如 2026-12-27“零度同行”）、付费补签/扩建/商品替换决策、黑底红点故障人工介入 | 排队与主流程下沉 **85%**；AI 仅在入场前发一次目标与异常时接管，Token 消耗下降 **85%+** |
| **7. 官方云·蓝色星原**<br>`netease-cloud-blue-star-daily.md`<br>(`com.manjuu.promilia.cloud`) | 蛮啾登录弹窗 15 分钟、黑底红点显示异常检测、分别找到兰香子、其装备灵子“来者何人”、奇波“苗鸡”各升 1 级（核对星脉结晶/淡味星语果）、日常 80/100 四个宝箱、周活跃、邮箱、结束串流 + 二次强停复查 | ① `SessionGuard`：黑底红点异常检测 + 二次 `force-stop --user 0` 复查（2026-12-26/27 均出现首次强停进程重现）；② `EntityLocator` + `SafeIncrementExecutor`：兰香子/灵子/奇波查找、详情页核验与精确 +1 级；③ `RewardClaimExecutor`：日/周活跃与宝箱/邮箱；④ PC/云端战斗与家园收菜通过 `ok-ap` 桥接 | 首次采集各页面脱敏模板、变更养成目标对象、未确认新活动页面、系统级显示异常恢复 | 养成与领奖下沉 **85%**，单轮耗时从 ~12 分钟压至 **3-4 分钟**，成为首个手机端闭环 MVP 候选 |

---

## 3. ok-script 生态及相关开源项目源码深度分析

本轮通过 GitHub API 与源码直读，逐仓库检查了 7 个 `ok-script` 生态仓库及 4 个周边代表项目（均核对至 2026-12-27 最新提交）。

### 3.1 许可证与合规边界（架构选型的硬约束）

| 仓库 | 默认分支 | 许可证 | 关键条款与对 AASC 的约束 |
| --- | --- | --- | --- |
| [ok-oldking/ok-script](https://github.com/ok-oldking/ok-script) | `master` | **Apache-2.0 + Commons Clause v1.0 + Additional Terms**（[LICENSE.txt](https://github.com/ok-oldking/ok-script/blob/master/LICENSE.txt)） | 允许内部及商业产品集成，**禁止出售 ok-script 本身或同类竞品**，**强制保留可见署名链接**（`ok-script.com` 或 GitHub）；Qt UI 另受 PyQt-Fluent-Widgets 约束 |
| [ok-oldking/ok-wuthering-waves](https://github.com/ok-oldking/ok-wuthering-waves) | `master` | **AGPL-3.0**（[LICENSE.txt](https://github.com/ok-oldking/ok-wuthering-waves/blob/master/LICENSE.txt)） | **强传染性 Copyleft**：直接翻译/复制源码或同进程链接将要求衍生品（含网络服务）按 AGPL-3.0 开源 |
| [AliceJump/ok-end-field](https://github.com/AliceJump/ok-end-field) | `master` | **AGPL-3.0**（[LICENSE](https://github.com/AliceJump/ok-end-field/blob/master/LICENSE)） | 同上（AGPL-3.0） |
| [BnanZ0/ok-nte](https://github.com/BnanZ0/ok-nte) | `main` | **GPL-3.0**（[LICENSE](https://github.com/BnanZ0/ok-nte/blob/master/LICENSE)） | **强 Copyleft**：直接移植或静态/进程内链接将触发 GPL-3.0 开源义务 |
| [BnanZ0/ok-duet-night-abyss](https://github.com/BnanZ0/ok-duet-night-abyss) | `master` | **AGPL-3.0**（[LICENSE](https://github.com/BnanZ0/ok-duet-night-abyss/blob/master/LICENSE)） | 同上（AGPL-3.0） |
| [longer-sausage/ok-ap](https://github.com/longer-sausage/ok-ap) | `main` | **AGPL-3.0**（[LICENSE](https://github.com/longer-sausage/ok-ap/blob/master/LICENSE)） | 同上（AGPL-3.0） |
| [ok-oldking/ok-manager](https://github.com/ok-oldking/ok-manager) | `main` | **AGPL-3.0**（[LICENSE](https://github.com/ok-oldking/ok-manager/blob/master/LICENSE)） | 同上（AGPL-3.0） |
| [MaaXYZ/MaaFramework](https://github.com/MaaXYZ/MaaFramework) | `main` | **LGPL-3.0** | 动态库/进程边界调用相对友好；自带 `MaaAdbControlUnit`/`MaaWin32ControlUnit`/`MaaBrowserControlUnit`/`MaaAgentServer` |
| [MaaEnd/MaaEnd](https://github.com/MaaEnd/MaaEnd) | `v2` | **AGPL-3.0** | 终末地视觉自动化（4,835 stars），**罕见提供 `assets/resource_adb`（559 项手机 ADB 资源）** + Go/C++ 服务 |
| [nikkigallery/Whimbox](https://github.com/nikkigallery/Whimbox) | `main` | **GPL-3.0** | 无限暖暖 LLM + 视觉识别代理（443 stars），含 `whimbox/task`（45 文件）、`whimbox/assets`（447 文件） |
| [babalae/better-genshin-impact](https://github.com/babalae/better-genshin-impact) | `refactor/20260930` | **GPL-3.0** | C# 原神自动化（19,263 stars），设计参考价值高（独立进程/子会话） |

> [!CAUTION]
> **合规结论**：AASC 主体不得直接拷贝或逐行翻译 AGPL-3.0 / GPL-3.0 仓库的 Python 源码与私有模板素材进 AASC 闭源/非 GPL 代码树。合法且工程高效的路径有两条且可并行：
> 1. **独立进程 + 标准化 RPC/MCP 边界调用**（由用户本机安装并运行原版开源脚本，AASC 作为编排调用方通信）；
> 2. **Clean-room（洁净室）算法与机制吸收**：借鉴公开设计思想（如冻结时间补偿、云游戏锁敌金色像素占比判定、两帧消抖、暗态 CD OCR），用 AASC 自主代码和自采脱敏样本原生实现。

### 3.2 各仓库源码调用链与可复用能力矩阵

#### (1) `ok-oldking/ok-script`（底座框架，488 文件 / 396 `.py`）
- **核心文件与类**：
  - [`ok/task/TaskExecutor.py`](https://github.com/ok-oldking/ok-script/blob/master/ok/task/TaskExecutor.py)：`TaskExecutor`（主调度线程、`ExecutorJob` 支持 per-job `capture`/`interaction` 覆写、OCR 懒加载、错误自动截图 `error_screenshot_name`、支持 `BlurOverlayProcessor` 脱敏遮罩）
  - [`ok/task/task.py`](https://github.com/ok-oldking/ok-script/blob/master/ok/task/task.py)：`ExecutorOperation` / `BaseTask` / `TriggerTask`（1469 行，提供 `find_one`/`find_feature`/`ocr`/`wait_until`/`next_frame`/`click_relative`/`send_key`/`box_of_screen_scaled`/`adb_ui_dump`）
  - [`ok/feature/FeatureSet.py`](https://github.com/ok-oldking/ok-script/blob/master/ok/feature/FeatureSet.py)：COCO 标注驱动的模板加载与按比例缩放匹配（1166 行）
  - [`ok/device/capture_methods/browser.py`](https://github.com/ok-oldking/ok-script/blob/master/ok/device/capture_methods/browser.py) & [`interaction_methods/browser.py`](https://github.com/ok-oldking/ok-script/blob/master/ok/device/interaction_methods/browser.py)：`BrowserCaptureMethod` 支持 WGC 与 **WebRTC `<video>`/PeerConnection 直接抽帧**，并注入 **`FAKE_POINTER_LOCK_JS`** 绕过后台窗口 PointerLock 失败；`BrowserInteraction` 走 CDP 键鼠事件
  - [`ok/device/capture_methods/adb.py`](https://github.com/ok-oldking/ok-script/blob/master/ok/device/capture_methods/adb.py) & [`interaction_methods/adb.py`](https://github.com/ok-oldking/ok-script/blob/master/ok/device/interaction_methods/adb.py)：`ADBCaptureMethod` 仅 `adb screencap`（注释明确标注 `takes 300ms per frame`）；`ADBInteraction` 支持 `NemuIpcCaptureMethod`、`uiautomator2` 滑动插值（`swipe_u2`）与 `adb shell input`
  - [`ok/core/mcp_server.py`](https://github.com/ok-oldking/ok-script/blob/master/ok/core/mcp_server.py)：**内置 `LocalMcpServer`**（`127.0.0.1` Streamable HTTP MCP，Bearer 令牌，连接文件 `logs/mcp/connections/*.json`），原生暴露 `list_tasks`、`run_task`、`run_code`、`get_run_status`、`stop_task`、`reload_tasks`、`screenshot`、`exit_process`，且支持 `headless_app` 无界面模式！
- **对 AASC 的核心价值**：**无需从零发明 RPC 协议**——`ok-script` 自身已具备完整的本地 MCP 进程控制接口，可被 AASC 直接作为外部执行进程编排。

#### (2) `ok-oldking/ok-wuthering-waves`（鸣潮，899 文件 / 206 `.py` / 60+ 角色）
- **核心文件、类与调用链**：
  - [`src/combat/CombatCheck.py`](https://github.com/ok-oldking/ok-wuthering-waves/blob/master/src/combat/CombatCheck.py)：`CombatCheck`（511 行）——最成熟的**云游戏战斗适应**样本：`CLOUD_HEALTH_LOST_GRACE=3s`、`CLOUD_LOCK_GOLD_RATIO=0.02`（视频压缩导致模板分数差仅 0.01，改为模板定位+金色像素占比判锁）、`CLOUD_RETARGET_INTERVAL=0.8s`/`CLOUD_RETARGET_SETTLE=0.4s`（防中键切换振荡）、`CLOUD_HEALTH_BAR_FILL=0.6`
  - [`src/task/BaseCombatTask.py`](https://github.com/ok-oldking/ok-wuthering-waves/blob/master/src/task/BaseCombatTask.py)：`BaseCombatTask`（1439 行）——`add_freeze_duration`/`time_elapsed_accounting_for_freeze`（扣除卡肉与大招动画冻结时间）、`refresh_cd`/`_cd_ocr_text`（白字/暗态自适应二值化单帧一次 OCR 读 CD）、`send_key_and_wait_animation`
  - [`src/char/BaseChar.py`](https://github.com/ok-oldking/ok-wuthering-waves/blob/master/src/char/BaseChar.py) + [`src/char/CharFactory.py`](https://github.com/ok-oldking/ok-wuthering-waves/blob/master/src/char/CharFactory.py)：`BaseChar`（1064 行，`CharType`/`SwitchPriority`/协奏能量/入场技/增益计时器 `has_buff`）+ 60 余名角色子类覆写 `do_perform()`
  - [`src/cloud_compat.py`](https://github.com/ok-oldking/ok-wuthering-waves/blob/master/src/cloud_compat.py) & [`src/cloud_input.py`](https://github.com/ok-oldking/ok-wuthering-waves/blob/master/src/cloud_input.py)：`BackBrake`（防云端 ESC 误触连按）、`CloudCursor`（隐藏光标）、`middle_click_in_place`（原地锁敌不移鼠标）
- **实机边界**：深度绑定 Windows PC 键鼠或浏览器云游戏 16:9 画面，**不支持手机触控 UI**。

#### (3) `AliceJump/ok-end-field`（终末地，1051 文件 / 558 `.py` / 117 `.json`）
- **核心文件、类与调用链**：
  - [`src/tasks/mixin/battle_mixin.py`](https://github.com/AliceJump/ok-end-field/blob/master/src/tasks/mixin/battle_mixin.py)：`BattleMixin`（1792 行）——4 人小队头像模板+并查集聚类识别（`detect_team`/`detect_team_stable`）、主控箭头槽位识别（`detect_current_char_index`）、4K 基准三格技力条精细浮点进度（`_resolve_skill_bar_progress` 0..3 仅 3 次满格+1 次部分颜色检测）、无 OCR 几何特征检测顶部“离目标太远”（`_measure_combat_too_far_text_band`）、连携技/推荐技能/终结技脉冲检测（`use_link_skill`/`use_recommend_skill`/`use_ult`）、`approach_enemy`
  - [`src/tasks/onetime/AutoCombatLogic.py`](https://github.com/AliceJump/ok-end-field/blob/master/src/tasks/onetime/AutoCombatLogic.py)：`AutoCombatLogic`（710 行）——支持普通模式、条件排轴 AST（`src/core/rotation_ast.py` + `_TaskProbe`）、伤害优先自动排轴（`src/data/skill_rotation.py`）、协议空间热启动 vs 普通冷启动判定
  - [`src/data/combat_model.py`](https://github.com/AliceJump/ok-end-field/blob/master/src/data/combat_model.py)：`EnemyCombatState` / `TeamCombatState` / `ReactionRule`（完整的四元素法术附着互斥模型、法术爆发/燃烧/导电/冻结/腐蚀反应规则与物理破防/连击共享池）
  - [`src/tasks/onetime/BattleTask.py`](https://github.com/AliceJump/ok-end-field/blob/master/src/tasks/onetime/BattleTask.py)（1323 行）& [`DailyTask.py`](https://github.com/AliceJump/ok-end-field/blob/master/src/tasks/onetime/DailyTask.py)（624 行）：覆盖刷体力本、换队、挡遮脱离（`ESCAPE_ATTEMPTS`）、收邮件、帝江号、造装备、日常奖励等，但**不含“指定单个干员/武器精确升 1 级”的云手游省时轻量流程**
  - [`assets/data/character_builds/`](https://github.com/AliceJump/ok-end-field/tree/master/assets/data/character_builds)：含 `last_rite.json`（别礼）、`si.json`（祀）、`akekuri.json`（秋栗）、`zhuang_fangyi.json`（庄方宜）等结构化角色/武器/技能配置数据
  - [`src/interaction/EfInteraction.py`](https://github.com/AliceJump/ok-end-field/blob/master/src/interaction/EfInteraction.py)：强依赖 Windows `win32gui`/`PostMessage`/`ClipCursor`/`mouse_event`（键位 `1-4`/`f8`/`u`/鼠标左右中键）
- **实机边界**：Windows PC 客户端（16:9）强耦合；**手机云手游（2220×1080 触控 UI）无法直接运行**，但 Windows PC 客户端（如本机 `192.168.1.61`）可直接通过独立进程/MCP 复用其刷体力与自动战斗能力。

#### (4) `BnanZ0/ok-nte`（异环，656 文件 / 274 `.py`）
- **核心文件、类与调用链**：
  - [`src/combat/CombatCheck.py`](https://github.com/BnanZ0/ok-nte/blob/master/src/combat/CombatCheck.py)：`CombatCheck`（746 行）——三态入/脱战状态机（`IN_COMBAT`/`UNCERTAIN`/`VERIFY_TARGET`）、异步 LV 识别 + OpenVINO 目标检测 + HSV 血条矩形检测、`target_enemy(turn=True)` 转向重锁
  - [`src/combat/BaseCombatTask.py`](https://github.com/BnanZ0/ok-nte/blob/master/src/combat/BaseCombatTask.py)：`BaseCombatTask`（1292 行）——6 色元素环合反应追踪（`element_ring`/`element_reactions`）、`SoundCombatContext` 音效触发、队伍存活状态
  - [`src/combat/planner/core.py`](https://github.com/BnanZ0/ok-nte/blob/master/src/combat/planner/core.py)：`CombatPlanner`（1335 行）——声明式动作注册、Tag 评分切人、`FieldClaim` 抢场、`SwitchInGuard` 延迟切入、`strict route` 锁定轴，堪称 `ok-script` 生态中最工程化的规划器
  - [`src/tasks/daily/CoffeeTask.py`](https://github.com/BnanZ0/ok-nte/blob/master/src/tasks/daily/CoffeeTask.py) & [`DailyRoutineTask.py`](https://github.com/BnanZ0/ok-nte/blob/master/src/tasks/daily/DailyRoutineTask.py)：**已完整实现一咖舍（`CoffeeRuntime`：24 小时补货、送货上门、提取收益）**及日常聚合报告模板
  - [`src/interaction/NTEInteraction.py`](https://github.com/BnanZ0/ok-nte/blob/master/src/interaction/NTEInteraction.py)：Windows `PostMessageInteraction` + `CursorSync` + `MouseInputBlocker`（强绑定 Win32 + F5 快捷键）
- **实机边界**：PC 原生端高度成熟；手机云异环（无 F5、触控面板）不可直接跑其输入层，但可吸收其三态战斗检测、一咖舍 24h 状态流与 `CombatPlanner` 评分思想。

#### (5) `BnanZ0/ok-duet-night-abyss`（二重螺旋，166 文件 / 50 `.py`）
- **核心文件、类与调用链**：
  - [`src/tasks/BaseCombatTask.py`](https://github.com/BnanZ0/ok-duet-night-abyss/blob/master/src/tasks/BaseCombatTask.py)（104 行）& [`src/tasks/trigger/AutoCombatTask.py`](https://github.com/BnanZ0/ok-duet-night-abyss/blob/master/src/tasks/trigger/AutoCombatTask.py)（90 行）：极简挂机战斗循环（按配置间隔 `>=0.1s` 施放普攻/按住普攻/战技/终结技），不涉及复杂角色切人排轴
  - [`src/tasks/CommissionsTask.py`](https://github.com/BnanZ0/ok-duet-night-abyss/blob/master/src/tasks/CommissionsTask.py)（895 行）及 `src/tasks/fullauto/`（`AutoDefence`/`AutoExploration_Fast`/`AutoEscortTask_Fast`/`AutoTheatreTask` 等）：侧重委托副本自动进出、清波与重复挑战
- **实机边界**：完全依赖 PC 键鼠与 `pynput`；在当前三星浏览器云端（无移动控制）无法执行委托战斗，但 PC 端或具备完整键鼠支持的云端可直接低成本复用。

#### (6) `longer-sausage/ok-ap`（蓝色星原：旅谣，1706 文件 / 483 `.py` / 20+ 测试夹具集）
- **核心文件、类与调用链**：
  - [`src/combat/combat.py`](https://github.com/longer-sausage/ok-ap/blob/master/src/combat/combat.py)（1047 行）+ [`combat_state.py`](https://github.com/longer-sausage/ok-ap/blob/master/src/combat/combat_state.py)（133 行）+ [`default_scheduler.py`](https://github.com/longer-sausage/ok-ap/blob/master/src/combat/default_scheduler.py)（84 行）：最干净的模块化战斗引擎——`CombatState`（共享槽位时钟、元素印记两帧确认消抖、Boss 破盾事件）、`DefaultScheduler`（开局首发 + 优先级与最久未上场轮换）、`uninterruptible()` 不可打断区间、`FlashDefensePreempted` 抢占中断
  - [`src/combat/flash_defense.py`](https://github.com/longer-sausage/ok-ap/blob/master/src/combat/flash_defense.py)（244 行）：`CombatFlashDefense` 支持 **60Hz~120Hz 高频闪光采样**，识别红光闪避/黄光弹反并低延迟抢占按键（同时兼容 `GameInteraction`/`GameChildSessionInteraction`/`CloudInteraction`）
  - [`src/char/base_char.py`](https://github.com/longer-sausage/ok-ap/blob/master/src/char/base_char.py)（284 行）+ 25 名角色（含 [`lan_xiangzi.py`](https://github.com/longer-sausage/ok-ap/blob/master/src/char/lan_xiangzi.py) 兰香子等）：`action_frames()` 逐帧交付 + `cast_skill_once()`（确认充能熄灭防连耗）+ `hold_attack(release_when=...)`
  - [`src/interaction/cloud_game.py`](https://github.com/longer-sausage/ok-ap/blob/master/src/interaction/cloud_game.py)（384 行）：`CloudCapture`（WebRTC 帧流）+ `CloudInteraction`（CDP 键鼠 + Welink 云滚轮节流 `CLOUD_WHEEL_TICK_BUDGET=0.04s` + `key_deadline` 防卡键）
  - [`src/tasks/onetime/daily_task.py`](https://github.com/longer-sausage/ok-ap/blob/master/src/tasks/onetime/daily_task.py)（162 行）：家园每日、孵化奇波、委托每日、每日收菜（邮件/活跃/月卡），但**不含手机云端“兰香子/灵子/奇波各升 1 级”流程**
- **实机边界**：极强参考价值！其 `CloudInteraction` 明确针对 **PC 网页云游戏（Welink SDK + Chromium CDP）**；而 60Hz 红黄光弹反在手机 ADB 2~10Hz 串流下物理不可行（详见第 4.4 节）。

#### (7) `ok-oldking/ok-manager`（脚本管家，C# .NET，365 文件）
- **核心架构**：[`src/ScriptManager.Core/Services/`](https://github.com/ok-oldking/ok-manager/tree/master/src/ScriptManager.Core/Services) 中的 `ChildSessionScriptRunner.cs`、`OkScriptTaskService.cs`、`MaaFrameworkRunAdapter.cs`、`RunFrameRecorder.cs`、`ParallelQueue.cs`、`DailyResetSchedule.cs`。
- **启示**：证明了**多生态脚本统一编排**（ok-script + MaaEnd + Whimbox + BetterGI）在工业实践上最稳妥的范式是**进程级 RunAdapter + 统一报告/帧录制 + 隔离桌面（ChildSession）**，而非把所有脚本塞进同一个语言运行时。

### 3.3 能力复用总矩阵

| 战斗/日常能力 | ok-ww | ok-end-field | ok-nte | ok-dna | ok-ap | MaaEnd | Whimbox | 对 AASC 复用方式 |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | --- |
| 入战/脱战状态识别 | ★★★★★（含云宽限） | ★★★★☆ | ★★★★★（三态） | ★★☆☆☆ | ★★★★★（入严出宽） | ★★★★☆ | ★★☆☆☆ | PC/浏览器端直接进程复用；手机端吸收算法原生实现 |
| 队伍/角色识别与切换 | ★★★★★（60+人） | ★★★★★（4人+箭头） | ★★★★★（Planner） | ★☆☆☆☆ | ★★★★★（25人） | ★★★★☆ | — | PC 端进程复用；手机端按目标游戏做轻量头像/OCR识别 |
| 技能 CD / 能量 / 印记 | ★★★★★（暗态OCR+冻结） | ★★★★★（浮点技力+元素反应） | ★★★★☆（6色环合） | ★★☆☆☆ | ★★★★★（2帧消抖+充能确认） | ★★★★☆ | — | 核心算法 clean-room 沉淀进 AASC `CombatSensor` |
| 连招 / 排轴 / 角色策略 | ★★★★★ | ★★★★★（AST+伤害轴） | ★★★★★（Tag评分） | ★★☆☆☆（定时单键） | ★★★★★（Scheduler） | ★★★☆☆ | — | **优先通过独立进程/MCP 复用上游，避免维护百个角色脚本** |
| 闪避 / 弹反 / 音效触发 | ★★★☆☆ | ★★★☆☆ | ★★★★☆（音频） | — | ★★★★★（60Hz红黄光+WASAPI） | — | — | **仅 PC 原生 / 低延迟桌面云有效**；手机 ADB 云游降级为安全连招+治疗 |
| 副本进出与结算核对 | ★★★★★ | ★★★★★ | ★★★★★ | ★★★★★ | ★★★★★ | ★★★★★ | ★★★☆☆ | PC 端进程复用；手机端结合导航包与数值核验器原生执行 |
| 手机端 ADB 资源/支持 | ✗（无） | ✗（无） | ✗（无） | ✗（无） | ✗（无） | **✓（`resource_adb` 559项）** | ✗（PC为主） | 终末地手机端可参考 MaaEnd ADB 适配思路，模板仍由 AASC 自采脱敏 |
| 精确“单级养成/省时日常” | ✗ | ✗（偏全套刷本） | 部分（一咖舍✓） | ✗ | 部分（收菜✓） | 部分 | 部分 | **AASC 中层核心差异化能力，必须原生实现** |

---

## 4. 迁移方案比较与推荐架构

### 4.1 五种迁移路线全面对比

| 评估维度 | 方案 A：AASC 实现 ok-script API 兼容层（JS 跑/模拟 ok API） | 方案 B：保留 Python 脚本，独立进程 + MCP/RPC 接入 AASC | 方案 C：Python 游戏逻辑全部翻译为 JS | 方案 D：提取素材/策略转为 AASC 原生导航包/插件 | **方案 E（推荐）：混合分层架构（原生日常中层 + 独立进程桥接战斗 + 逐步原生化）** |
| --- | --- | --- | --- | --- | --- |
| **代码复用率** | 中（仍需桥接 Python 生态库：cv2/pywin32/onnx/PyQt） | **极高（95%+ 直接复用上游战斗与角色库）** | 低（人工/AI 翻译数百文件，极易失真） | 中（仅复用数据与状态机思想） | **高（战斗 90%+ 借力上游，日常 100% 原生复用）** |
| **开发成本** | 极高（需复刻 1400+ 行 `BaseTask`、COCO、Win32/CDP/Qt 钩子） | **低（`ok-script` 已内置 `LocalMcpServer`，仅需写轻量 Adapter）** | 极高（仅 4 款游戏合计 >1300 个 `.py` 文件） | 中高（每个游戏需重采模板、重写角色逻辑） | **可控（分阶段演进，首期 2-3 周即可落地闭环）** |
| **运行性能** | 差（跨语言高频帧传递开销大） | **高（PC 战斗在原进程 30~120Hz 闭环，零跨进程逐帧拷贝）** | 中（JS OpenCV WASM 较原生 C++/cv2 慢 3~5x） | 中高（针对手机端轻量识别与 ROI 裁剪极快） | **最优（高频战斗留在原生进程，中低频日常在 Node 中层低开销执行）** |
| **运行依赖** | 重（Node + Python 桥 + 原生依赖） | 中（PC 战斗节点需 Python venv；纯手机日常节点仍纯 Node.js） | 轻（纯 Node.js） | 轻（纯 Node.js + AASC OCR） | **按节点按需隔离**：Linux/手机端纯 Node.js；Windows 战斗机可选挂 Python Worker |
| **维护难度** | 极高（上游 `ok-script` 持续重构，兼容层持续破碎） | **低（上游更新只需 `git pull` / 更新 venv）** | 极高（每次游戏大版本出新角色都要手动重译） | 中（仅维护数据结构与通用引擎） | **低（通用引擎稳定 + 战斗跟上游 + 手机端轻量适配包）** |
| **跨平台能力** | 差（大量游戏脚本硬依赖 `win32gui`/`pynput`） | 中（Python 战斗仅限 Windows/浏览器云；Linux ADB 仍需原生中层） | 中（但仍解决不了手机与 PC UI 布局根本差异） | **强（统一适配 ADB/Windows/浏览器）** | **最强（Android ADB、三星浏览器、Linux 主机、Windows PC 全覆盖）** |
| **许可证风险** | 高（混入 AGPL/GPL 代码） | **低（严格进程边界 + 标准 MCP/HTTP 协议通信，无代码耦合）** | **极高（直接产生 AGPL-3.0 / GPL-3.0 衍生品）** | 低（洁净室重写 + 自采脱敏素材，不拷贝上游代码/图片） | **低且合规（进程隔离外部 AGPL/GPL 脚本 + 内部洁净室原生实现）** |
| **跟随上游更新成本** | 极高 | **极低（零翻译成本）** | 极高 | 中（仅跟进核心机制变化） | **低（战斗自动随上游迭代，日常仅微调游戏适配包）** |

### 4.2 最终采纳架构（纯 AASC 原生升级版：方案 D+，彻底不依赖原版 ok-script）

按用户 2026-12-27 明确决策：**放弃外部 `ok-script` Python 进程/MCP 桥接，将战斗与日常核心能力统一以纯 JS 洁净室方式原生迁入 `subproject/aasc-hie`**。

核心原则：
1. **一套原生引擎，双端配置适配**：不再依赖原版 `ok-script`、Python、PyQt 或 `pywin32`；通过 `InputActionMapper` + 游戏配置包（`data/combat/<game>/` 与 `data/profiles/`），同一套 AASC 原生引擎同时支持 **本机 Windows PC（`VirtualDesktop.Server` 协议 v2 键鼠+快照/视频流）** 与 **Android 手机云游戏（ADB / `AdbVideoFrameSource`）**。
2. **算法原生化 + 策略数据/DSL 化（拒绝逐行翻译）**：
   - 不翻译上游数百个角色 Python 类，而是洁净室重写**通用战斗引擎核心**（冻结补偿时钟、三态入/脱战机、云端锁敌金圈占比与 settle 防振荡、两帧消抖、暗态/亮态 CD OCR、条件排轴 DSL `rotation-dsl.js`、表驱动评分切人调度器 `switch-planner.js`）；
   - 各游戏只维护声明式配置与主力队伍策略插件（首期聚焦 **本机 Windows 终末地**，天然数据驱动：4 人槽位+主控箭头、三格技力条纯像素浮点探测、连携/推荐/终结技点亮、条件排轴与四元素附着模型）。
3. **严格合规（洁净室）**：仅借鉴公开算法思想，全部代码在 AASC 内自主编写，模板素材从本机实机画面自采并脱敏，不复制任何 AGPL-3.0 / GPL-3.0 源码或上游 PNG。
4. **表驱动零长 `if-else`**：目标分派、异常恢复、战斗感知、策略规则与输入映射全部采用 `Map`/配置表注册。

```mermaid
flowchart TD
    subgraph L3["高层 AI 决策层 (aasc-agent / Codex)"]
        G["声明式目标 DSL<br/>如: 找别礼核对等级并升1级 / 进入指定副本战斗1次并核对结算"]
        H["异常裁决 & 新流程学习<br/>仅处理 unknown / 风险确认 / 缺口"]
    end

    subgraph L2["中层通用与原生战斗引擎 (subproject/aasc-hie, 纯 JS)"]
        ORCH["GoalOrchestrator<br/>目标拆解 / 预算与幂等 / 回交控制"]
        GUARD["SessionGuard<br/>唤醒 / 排队 / 加载 / 弹窗 / 黑屏异常 / 强停复查"]
        VISION["VisionPipeline<br/>帧差分去重 + ROI裁剪 + 多目标匹配 + 按需OCR"]
        subgraph DAILY["通用日常原语"]
            TRAV["ScrollListTraverser<br/>列表/网格/分页遍历"]
            LOC["EntityLocator<br/>查找 + 详情页二次核验"]
            INC["SafeIncrementExecutor<br/>单级/单次/定量消耗闸门"]
            CLAIM["RewardClaimExecutor<br/>签到/邮件/任务/宝箱/通行证"]
        end
        subgraph COMBAT["AASC 原生战斗引擎 (零 ok-script 依赖)"]
            CSEN["CombatSensor<br/>血条/技力条/锁敌金圈/槽位/技能就绪/CD"]
            CSTATE["CombatState + FreezeClock<br/>入严出宽三态机 / 冻结扣除 / 2帧消抖"]
            CPLAN["RotationDsl + SwitchPlanner<br/>条件排轴DSL / 评分切人 / 元素附着模型"]
            CRUN["CombatRuntime<br/>高频本地循环 + 结算核验 + 超时护栏"]
        end
        PKG["GameAdapterPackage (.nav.md + profile.json + combat/*.json)<br/>终末地(首个) / 蓝色星原 / 异环 / 二重螺旋 / 幻塔 / 暖暖"]
        TRACE["ExecutionTraceRecorder<br/>脱敏截图 + 识别证据 + 前后帧回放"]
    end

    subgraph L1["底层统一传输与输入层"]
        MAP["InputActionMapper<br/>语义动作(attack/skill/ult/link/switch/lock/dodge/move)"]
        WIN["WindowsRemoteTransport<br/>VirtualDesktop.Server v2 (192.168.1.61)<br/>Key/MouseClick/Move/Relative/Scroll/ReleaseAll + Snapshot/Video"]
        ADB["AndroidAdbTransport<br/>192.168.1.6:5555<br/>screencap / screenrecord流 / tap / swipe / force-stop"]
    end

    G --> ORCH
    ORCH -->|未知状态/风险边界| H
    ORCH --> GUARD
    ORCH --> DAILY
    ORCH --> CRUN
    DAILY --> VISION
    CRUN --> CSEN --> CSTATE --> CPLAN --> MAP
    CSEN --> VISION
    ORCH --> PKG
    ORCH --> TRACE
    VISION --> WIN
    VISION --> ADB
    MAP --> WIN
    MAP --> ADB
```

### 4.3 典型数据流（以“找到干员别礼，核对当前等级并升一级”为例）

```mermaid
sequenceDiagram
    participant AI as 高层 AI (aasc-agent)
    participant Orch as GoalOrchestrator
    participant Vis as VisionPipeline
    participant Loc as EntityLocator
    participant Inc as SafeIncrementExecutor
    participant Dev as AdbTransport
    participant Rec as TraceRecorder

    AI->>Orch: 目标 { op: "upgrade_once", game: "endfield", target: { kind: "operator", name: "别礼" }, guard: { maxDelta: 1, allowBreakthrough: false } }
    Orch->>Dev: 采集帧 + 检查前台/会话健康
    Orch->>Vis: 帧差分 + 页面模板识别 (无全屏OCR)
    Vis-->>Orch: 页面 = main-hud -> 自动导航至 operator-grid
    Orch->>Loc: 查找实体("别礼")
    loop 网格分页/滚动遍历 (最多 maxSwipes 次)
        Loc->>Vis: ROI 卡片识别(名字OCR/头像特征) + 底部签名对比
        alt 未找到且未到底
            Loc->>Dev: 安全滚动 (留 20% 重叠区)
        else 命中候选卡片
            Loc->>Dev: 点击候选卡片 -> 打开详情页
            Loc->>Vis: 详情页 ROI 二次核验(姓名="别礼", 当前等级=42/60)
        end
    end
    Loc-->>Orch: verified { name: "别礼", level: 42, cap: 60 }
    Orch->>Inc: 执行受控单步升级 (expectedDelta: +1, forbidCapBreak: true)
    Inc->>Dev: 点"等级提升+" -> 点"+"1次
    Inc->>Vis: 预览页核验(42->43, 非一键满级, 仅消耗经验材料)
    Inc->>Dev: 点击"升级"
    Inc->>Vis: 等待新帧核验结果(当前等级=43/60)
    Inc->>Rec: 写入脱敏前后帧 + OCR依据 + 数值差分 JSON
    Orch-->>AI: status="completed", before=42, after=43, evidenceDir="..."
```

### 4.4 跨平台、输入映射与战斗实时性关键技术分析

> [!WARNING]
> **切勿默认 PC 自动战斗脚本可直接用于手机云游戏！** 两者在画面布局、输入语义、帧率延迟和识别鲁棒性上存在本质鸿沟。

#### (1) 四类运行环境的能力与约束矩阵

| 运行环境 | 画面采集方式与实际 FPS | 端到端输入延迟 | 输入能力 | 战斗代码可运行性 |
| --- | --- | :---: | --- | --- |
| **Windows PC 原生客户端**（如本机 `192.168.1.61`） | WGC / DXGI / BitBlt：**30~120 FPS** | **15~40 ms** | 完整键鼠（相对鼠标视角、多键并发、后台 `PostMessage` / ChildSession） | **可直接进程级复用** `ok-end-field`/`ok-nte`/`ok-ap`/`ok-dna`/`ok-ww` 全部战斗与刷本能力 |
| **桌面浏览器云游戏**（PC Chrome/Edge + CDP/WebRTC） | `BrowserCaptureMethod`（WGC / WebRTC track）：**20~60 FPS** | **80~220 ms** | CDP 键鼠 + `FAKE_POINTER_LOCK_JS`（需按 `ok-ww`/`ok-ap` 做锁敌 settle 与滚轮节流） | **可带云适配参数直接复用** `ok-ww`/`ok-ap`（已有 `cloud_input`/`CloudInteraction`） |
| **Linux 主机 + ADB 手机原生 / 手机云游戏**（网易云、云幻塔、云异环、官方云蓝色星原） | `screencap` 约 **1.5~3 FPS**；`screenrecord` H.264 管道约 **8~15 FPS**（带 150~350ms 编码缓冲） | **250~700 ms**（ADB 命令启动 40~100ms + 云编码/网络 RTT 120~400ms） | 单指 `input tap/swipe`；连续摇杆/多点触控需 `sendevent` 或 `scrcpy-server` 控制通道（当前 `AdbClient` 未实现） | **不可直接跑 PC 脚本**；① 16:9 与 2220×1080（~2.05:1）HUD 位置完全不同；② 触控按钮与键盘键位不同；③ 无法支撑 60Hz 红黄光弹反 |
| **手机三星浏览器云游戏**（如云·二重螺旋 `dna.yingxiong.com/cloudgame/`） | 同 ADB（**2~10 FPS**） | **350~800 ms** | 实测**无可靠虚拟移动摇杆**，仅稳定支持 UI 菜单点击与滚动 | **仅支持日常签到/领奖/邮件**，禁止在此通道运行自动战斗 |

#### (2) PC 键鼠操作到手机触控的抽象映射层（`InputActionMapper`）

为让高层与中层策略不再感知底层是键盘还是触控，定义**语义化动作原语**（而非 raw keycode），由各游戏的 `inputProfile` 表驱动映射：

| 语义动作 (`SemanticAction`) | Windows PC / 桌面云映射 | 手机触控（ADB / Scrcpy 控制）映射 | 约束与边界 |
| --- | --- | --- | --- |
| `combat.normal_attack(count/hold)` | 鼠标左键点击 / `mouse_down('left')` | 触控区 `btn_attack` 点击 / 长按 swipe 原地保持 | 连点频率受 ADB 延迟限制（建议间隔 >= 150ms） |
| `combat.skill(slot)` / `combat.ult(slot)` / `combat.link()` | 键盘 `E`/`Q`/`R`/`1-4` | 对应触控按钮 ROI 中心点击（受画面状态确认） | 必须先由 `CombatSensor` 确认该按钮亮起/非 CD |
| `combat.switch_char(index)` | 键盘 `1`/`2`/`3`/`4` | 右侧/左侧队伍槽位 `slot[index]` 点击 | 切人后增加 `switchSettleMs`（云端 400~600ms）防连切 |
| `combat.dodge()` / `combat.lock_target()` | `lshift` / `mouse_middle` | 闪避键点击 / 锁敌图标点击 | 锁敌在云端遵循 `ok-ww` 原则：点击后至少等 400ms 新帧再判，且用金色像素占比替代纯模板分 |
| `move.vector(dx, dy, durationMs)` | `W/A/S/D` 组合按键 hold | 左下虚拟摇杆中心向 `(dx, dy)*radius` 按住拖动；若需**移动+同时普攻/闪避**，必须使用多点触控通道（`scrcpy`/Linux `monkey`/`sendevent` MT Protocol B），`adb shell input swipe` 无法并发多指 | `adb shell input swipe` 仅适合串行非并发移动；真并发触控需在 Phase 3 引入 `scrcpy-server` 控制通道 |
| `camera.turn(yawDelta, pitchDelta)` | `MouseRelative(dx, dy)` | 右半屏安全区（避开技能键）水平/垂直拖动 | 视角拖动灵敏度需按设备分辨率标定 |

#### (3) 战斗代码的三级分类（直接运行 / 复用算法 / 必须重适配）

1. **可直接运行（独立进程/MCP 桥接，仅限 Windows PC 原生或桌面浏览器云）**：
   - `ok-end-field`：`BattleTask` / `AutoCombatLogic` / `BattleMixin`（刷体力本、4 人小队识别、自动排轴、脱困）
   - `ok-ap`：`Combat` / `DefaultScheduler` / `CombatFlashDefense` / `CloudInteraction`（角色轮换、红黄光闪避弹反、委托每日）
   - `ok-nte`：`BaseCombatTask` / `CombatPlanner` / `CoffeeTask`（异环副本战斗、一咖舍 24h）
   - `ok-duet-night-abyss`：`CommissionsTask` / `AutoCombatTask`（二重螺旋各委托挂机）
   - `ok-wuthering-waves`：`BaseCombatTask` / 60+ 角色战斗与云端兼容逻辑
2. **只能复用算法与状态机思想（需洁净室重写进 AASC JS 中层）**：
   - 冻结时间扣除时钟（`ok-ww` `time_elapsed_accounting_for_freeze`）
   - 暗态/亮态自适应 CD 读取（`ok-ww` `_cd_ocr_text`）
   - 云游戏压缩流下的锁敌颜色占比判定 + 失锁宽限期 + 防重锁振荡（`ok-ww` `CombatCheck`）
   - 入战从严 / 脱战从宽三态检测（`ok-nte` `CombatDetectPhase`、`ok-ap` `_battle_evidence`/`_keep_evidence`）
   - 元素印记两帧确认消抖（`ok-ap` `CombatState.read_hud`）与四元素互斥附着模型（`ok-end-field` `combat_model.py`）
   - 无 OCR 几何特征检测（`ok-end-field` 技力条 3 次满格+1 次部分探测、“离目标太远”白字几何签名）
   - 角色评分切人调度框架（`ok-nte` `CombatPlanner`、`ok-ap` `DefaultScheduler`）
3. **必须针对手机云游戏重新适配（不可照搬 PC 实现）**：
   - 所有 16:9 PC 固定归一化 ROI 坐标（手机横屏常为 2220×1080 等超宽屏，左右两侧安全区与技能环位置完全不同）
   - 依赖 `win32gui`、`PostMessage`、`pynput` 全局钩子、WASAPI 音频监听的模块
   - 60~120Hz 红黄光瞬时弹反（ADB 手机云延迟 250~700ms，已超出 200~350ms 弹反判定窗，手机端应自动降级为“安全周期闪避 + 护盾/治疗优先 + 稳定技能循环”）
   - 手机云游戏特有外围流程（网易云/官方云客户端登录弹窗、排队等待、黑底红点画面检测、直接退出 + `force-stop --user 0` 复查）

#### (4) 过期画面（Stale Frame）与延迟治理机制

- 每帧携带单调递增 `frameSeq`、`capturedAt`、`sourceLatencyMs` 与 `frameHash`。
- 每次动作（`actionCompletedAt`）完成后，核验阶段**硬性要求** `verifyFrame.capturedAt >= actionCompletedAt + settleMs` 且 `verifyFrame.frameSeq > beforeFrame.frameSeq`，拒绝消费在途缓冲旧帧。
- 对消费性操作（升级、制作、代理挑战、补货付款）实行**双帧稳定确认**：动作前状态稳定确认 + 动作后新帧数值变化确认；若动作后超时未见变化，**禁止盲目重试**，必须先查当前数值/库存/任务进度后再判定是否已生效。

---

## 5. 中层通用能力接口与核心模块设计

所有详细伪代码见配套实现文档 [`docs/spec/game-automation-middle-layer-and-ok-script-bridge.md`](../spec/game-automation-middle-layer-and-ok-script-bridge.md)。此处汇总模块边界与高层 Goal 契约：

### 5.1 高层声明式目标契约（`HighLevelGoal`）

高层 AI 不再逐张截图发 `tap(x,y)`，而是直接下发结构化目标，由中层连续执行并在完成或遇未知边界时返回完整证据包：

```json
{
  "goalId": "endfield-20261227-op-upgrade",
  "gameId": "cloud-endfield",
  "transport": "adb",
  "kind": "upgrade_entity_once",
  "target": {
    "entityType": "operator",
    "name": "别礼",
    "verifyDetail": true
  },
  "constraints": {
    "exactLevelDelta": 1,
    "allowBreakthrough": false,
    "forbidConsumeEquipment": true,
    "maxSteps": 25,
    "timeoutMs": 90000
  }
}
```

支持的通用高层目标族（通过 `GoalHandlerRegistry` 表驱动派发，无 `if-else` 长链）：
- `locate_entity`：查找并选中指定角色/装备/灵子/奇波/材料/任务，返回详情页核验结果。
- `upgrade_entity_once`：查找对象 → 详情核验 → 精确升 N 级（默认 1 级，遇上限不突破，自动跳过并报告）。
- `upgrade_equipped_item_once`：查找指定角色 → 进入其当前装备武器/灵子 → 精确升 1 级。
- `craft_exact_count`：进入制作页 → 选中目标配方 → 精确核对份数 N（默认 1）→ 制作并核验库存增量。
- `claim_all_rewards`：遍历签到、邮件、日常/周常任务、活跃度宝箱、通行证免费档（严禁触碰付费/购买入口）。
- `run_dungeon_combat`：进入指定副本 → 设精确次数（如代理 1 次或自动战斗 1 次）→ 执行战斗（原生或 `OkScriptMcpBridge`）→ 核对结算与体力变化。

### 5.2 八大核心中层组件（均置于 `subproject/aasc-hie/src/`）

| 组件 | 拟定路径 | 核心职责 | 复用现有模块 |
| --- | --- | --- | --- |
| **视觉管线与帧差分** | `src/recognition/vision-pipeline.js` | 连续帧获取、ROI 裁剪、dHash/像素差分变化门控、模板多尺度缓存、按需局部 OCR 缓存、黑底红点/纯黑异常帧检测 | `image-decoder.js`、`image-matcher.js`、`ocr-client.js`、`adb-video-frame-source.js` |
| **列表/网格/分页遍历器** | `src/runtime/scroll-list-traverser.js` | 统一驱动垂直/水平列表、二维网格、分页圆点；通过前后帧内容签名（可见卡片文本+缩略图哈希）自动判定到底、重复与滚动无效；安全步长留 20% 重叠防遗漏 | `VisionPipeline`、`DeviceTransport` |
| **实体查找与二次核验器** | `src/runtime/entity-locator.js` | 列表阶段按名称 OCR / 头像模板 / 等级过滤候选；点选进入详情页后强制二次核验（姓名、所属角色、当前等级/上限、装备状态） | `ScrollListTraverser`、`VisionPipeline` |
| **精确增量消费执行器** | `src/runtime/safe-increment-executor.js` | 控制“只升 1 级 / 只制作 1 份 / 代理次数从默认 N 调至目标 K / 补货选 24h 且仅扣普通货币”；执行前读基线、动作前核验预览、动作后强制新帧确认数值变化；异常绝不盲重试 | `EntityLocator`、`VisionPipeline`、`ExecutionTraceRecorder` |
| **通用领奖执行器** | `src/runtime/reward-claim-executor.js` | 表驱动遍历签到/邮件/任务/活跃宝箱/通行证免费档；处理一键批领、列表重排重扫、红点≠可领、勾选确认与付费按钮黑名单拦截 | `ScrollListTraverser`、`VisionPipeline` |
| **会话守护器** | `src/runtime/session-guard.js` | 唤醒亮屏、前台校验、云排队轮询保活、加载/动画等待、已知促销弹窗关闭、黑底红点/断线恢复、云菜单退出 + `force-stop --user 0` 间隔复查 | `AdbClient`（增强）、`VisionPipeline` |
| **统一战斗编排与 ok-script 桥** | `src/runtime/combat-orchestrator.js`<br>`src/execution/ok-script-mcp-bridge.js`<br>`src/execution/input-action-mapper.js` | 统一战斗状态机（入战/循环/结算/脱战宽限）；按运行环境自动路由至 **PC/桌面云 `OkScriptMcpBridge`**（连接 `ok-script` `LocalMcpServer`）或 **AASC 原生轻量战斗引擎**；语义动作到键鼠/触控映射 | `BattleNavigator`、`WorldStateStore`、`RemoteGamepadClient` |
| **脱敏证据链与回放器** | `src/recognition/execution-trace-recorder.js` | 扩展 `screenshot-export.js`，将目标、前后帧脱敏截图、ROI 叠图、OCR/模板依据、数值差分、动作历史、失败原因打包为可离线回放的回归用例目录 | `screenshot-export.js`、`NavigationPageRecognizer` |

---

## 6. 分阶段实施计划、工作量、风险与验收标准

### 6.1 分阶段路线图（共 5 阶段，预计 8~11 人日）

| 阶段 | 核心交付内容 | 预计工时 | 验收标准（量化） |
| --- | --- | :---: | --- |
| **Phase 0：底座加固与测试基线** | 增强 `AdbClient`（唤醒、`force-stop --user 0` + `pidof`/`dumpsys` 复查、超时与屏幕状态）；修复 `aasc-agent/src/game-nav-host.js` 参数名对齐；扩展 `VisionPipeline`（ROI 裁剪、帧差分、异常黑屏/红点检测、脱敏配置多分辨率支持）；修复 `honor-of-kings` 旧测试基线 | 1.5~2 人日 | Linux 宿主机 `vitest` 全绿；离线样本实测 ROI 裁剪+帧差分减少 >=60% OCR 调用；`force-stop` 复查单测覆盖进程重现二次复停 |
| **Phase 1（MVP-1）：实体查找 + 单级控制 + 离线回放** | 实现 `ScrollListTraverser`、`EntityLocator`、`SafeIncrementExecutor`、`ExecutionTraceRecorder`；补齐 **终末地角色/武器查找核验** 与 **蓝色星原三项养成状态核验/单级控制** 适配配置（优先离线截图回放 + dry-run 验证） | 2~2.5 人日 | ① 终末地离线/干跑准确找到“别礼”与“祀当前装备武器”，详情页核验错误率 0%；② 遇满级/上限（如 `60/60`/`40/40`）100% 拒绝升级；③ 蓝色星原三项（兰香子/来者何人/苗鸡）单级控制与前后帧脱敏证据完整输出 |
| **Phase 2：通用领奖与会话守护（全 7 项日常下沉）** | 实现 `RewardClaimExecutor` 与 `SessionGuard`；统一抽象 `NeteaseCloudAdTime`；逐步接入云终末地、云蓝色星原、云异环（一咖舍 24h）、云幻塔（米娅+代理1次）、无限暖暖（美鸭梨+快捷挑战）、云二重螺旋（浏览器纯领奖）的适配包 | 2~3 人日 | 每项日常单轮人工/AI 干预次数下降 >=70%；列表重排不误点；严禁触碰付费/突破/删邮件按钮；云时长单轮消耗较纯 AI 实机记录下降 >=50% |
| **Phase 3：`ok-script` 战斗能力 MCP 桥接（PC/桌面云）** | 实现 `OkScriptMcpBridge`（发现 `logs/mcp/connections/*.json`、Bearer 认证、`list_tasks`/`run_task`/`get_run_status`/`stop_task`/`screenshot`）与 `CombatOrchestrator` 外部路由；优先在 Windows 机验证 `ok-end-field` 与 `ok-ap` 自动战斗与副本结算回传 AASC | 1.5~2 人日 | AASC 下发 `run_dungeon_combat` 目标，独立进程完成 1 次战斗并返回结构化结算报告与脱敏证据；支持中途 `stop_task` 与超时兜底；无任何 AGPL/GPL 源码合入 AASC 仓库 |
| **Phase 4：手机端原生轻量战斗与多点触控探索（可选增强）** | 实现 `InputActionMapper` 手机触控/虚拟摇杆适配（基于 `scrcpy-server` 控制通道替代阻塞式 `adb swipe`），并沉淀云端延迟补偿原生战斗策略（借鉴 `ok-ww` 云锁敌与 `ok-ap` 槽位轮换，洁净室实现） | 2 人日 | 手机端普通材料本/低难战斗能完成入战→技能循环→结算退出闭环，不依赖 60Hz 瞬时弹反 |

### 6.2 风险评估与缓解措施

| 风险项 | 等级 | 影响 | 缓解措施 |
| --- | :---: | --- | --- |
| **游戏更新/分辨率差异导致模板失效** | 高 | 误识别或识别率下降 | 多尺度缩放匹配 + 模板与局部 OCR 联合核验（复用 `EndfieldCollectionRecognizer` 双重确认思路）+ 置信度低于阈值或候选歧义立即停止回交 AI |
| **消费类操作重复执行（连升两级/买重/代理12次）** | 极高 | 不可逆消耗游戏稀有资源 | `SafeIncrementExecutor` 强制四步闸门（基线读取→预览确认→单次点击→新帧变化核验）；任何不确定状态禁止重试，直接回报 `uncertain` 交人工/AI 复查 |
| **云游戏画面异常（黑底红点/串流卡帧/延迟）** | 高 | 盲操作或误判脱战 | `VisionPipeline` 内置画面熵/色块异常检测（拦截黑底红点）+ 帧序/时间戳新鲜度门槛 + 云端动作 `settleMs` |
| **AGPL-3.0 / GPL-3.0 许可证传染** | 高 | 合规风险 | 外部 `ok-script` 生态脚本严格采用独立进程 + MCP/HTTP 边界调用，由用户侧自行安装；AASC 原生代码仅洁净室实现算法、自采脱敏素材 |
| **手机 ADB 延迟与单指输入限制** | 中高 | 无法运行高精度闪避/弹反或并发移动+攻击 | 明确划分战斗通道：高难/高频战斗走 Windows PC/桌面云 `OkScriptMcpBridge`；手机端只运行轻量技能循环或代理作战 |
| **云端免费时长耗尽/退出未停计费** | 中 | 额外耗尽时长 | `SessionGuard` 实时记录开始时长与硬超时预算；结束必须走游戏/云客户端“直接退出”再执行 `force-stop --user 0` 间隔复查 |

---

## 7. 首个最小可行验证（MVP-1：本机 Windows 终末地优先）

结合用户确认（**纯 AASC 原生架构 + 本机 Windows 终末地优先**），调整 MVP 推进顺序如下（先离线回放 + 单元测试 + `dryRun` 干跑验证，再进入受控实机验证）：

1. **Phase 0：底座加固 + Windows `RemoteGamepadClient` 键鼠补全（1.5~2 天）**
   - 补全 `remote-gamepad-client.js` 对本机 `VirtualDesktop.Server`（`192.168.1.61`）已支持的 `mouseMove`/`mouseDown`/`mouseUp`/`click`/`middleClick`/`scroll`/`releaseAll` 封装；
   - 实现 `VisionPipeline`（ROI 裁剪、HSV 色带/像素比例统计、dHash 帧差分、黑屏/黑底红点异常帧检测、多目标 NMS 模板匹配、按需局部 OCR 缓存）；
   - 增强 `AdbClient`（`wakeup`、`forceStopAndVerify`）、修复 `AdbVideoFrameSource` 180s 自动续流与统一帧契约、修复 `WorldStateStore`/`ProgressStore` 与 `aasc-agent/src/game-nav-host.js` 参数错配。
2. **MVP-1A：本机 Windows 终末地 — 通用原生战斗引擎 + 终末地战斗配置（2.5~3.5 天）**
   - 洁净室实现 `combat-sensor.js`（4 人槽位、主控箭头、三格技力条 0..3 浮点颜色探测、连携/推荐/终结技点亮、敌方血条/“离目标太远”白字几何签名）、`freeze-clock.js`、`combat-state.js`、`rotation-dsl.js`、`switch-planner.js`、`input-action-mapper.js`、`combat-runtime.js`；
   - 编写本机 Windows 终末地战斗配置 `data/combat/endfield/pc.profile.json`（含自采脱敏模板占位、1280×800 / 1920×1080 归一化 ROI、键位 `1-4`/`left`/`right`/`middle`/`lshift` 映射与默认伤害优先排轴 DSL）；
   - 全流程先通过**离线截图回放 + Mock `VirtualDesktop` WS 服务单测 + `dryRun` 干跑**验收，不消耗游戏资源。
3. **MVP-1B：终末地日常中层原语 + 蓝色星原养成验证（2~2.5 天）**
   - 实现 `ScrollListTraverser`、`EntityLocator`、`SafeIncrementExecutor`、`ExecutionTraceRecorder`、`GoalOrchestrator`；
   - 同步覆盖本机终末地“找干员别礼/祀当前装备武器精确升 1 级（满级跳过不突破）、芽针粉末 1 份”与手机云蓝色星原“兰香子/灵子来者何人/苗鸡各升 1 级 + 黑屏/二次强停复查”。
4. **Phase 2~3：通用领奖/会话守护下沉全 7 项日常 + 扩展蓝色星原/异环/二重螺旋原生战斗配置**。

---

## 8. 拟新增与修改文件清单（纯原生架构，等待用户确认后开始编码）

严格遵守 `AGENTS.md`：以下文件清单为实施阶段拟改动范围，**当前尚未修改任何源码文件**，待您确认后再按阶段执行。

| 阶段 | 文件路径（相对 `subproject/aasc-hie/`，跨子工程已注明） | 拟定改动 |
| --- | --- | --- |
| **Phase 0** | `src/execution/remote-gamepad-client.js` | 补齐 `VirtualDesktop.Server` 已原生支持的 `mouseMove`、`mouseDown`、`mouseUp`、`click`、`middleClick`、`scroll`、`releaseAll`、`mouseRelative` 包装与按键防卡死释放 |
| **Phase 0** | `src/execution/adb-client.js` | 新增 `wakeup()`、`isScreenOn()`、`forceStopAndVerify(pkg, { userId, retries, delayMs })`、`shellTimeoutMs` |
| **Phase 0** | `src/recognition/adb-video-frame-source.js`<br>`src/recognition/image-matcher.js` | 修复 `AdbVideoFrameSource` 180s 自动续流与 RGBA/Buffer 统一契约；为 `OpenCvImageMatcher` 补充 ROI 匹配、多目标 NMS、LRU 模板缓存键优化 |
| **Phase 0** | `src/recognition/vision-pipeline.js`（新增） | 统一帧获取、ROI 裁剪、HSV/RGB 色带与像素占比探测、dHash 帧差分、黑底红点/黑屏异常检测、按需局部 OCR 缓存 |
| **Phase 0** | `src/recognition/screenshot-export.js` | 扩展多分辨率/按比例脱敏配置支持，新增前后帧对比证据导出接口 |
| **Phase 0** | `src/computation/world-state.js`<br>`src/computation/progress-store.js`<br>`../aasc-agent/src/game-nav-host.js` | `WorldStateStore` 历史队列上限；`ProgressStore` 支持游戏本地重置时刻；修复 `game-nav-host.js` `maxModelTurns`/`returnAfterToolBatch` 参数对齐与 `imageDataUrl` |
| **MVP-1A（原生战斗）** | `src/recognition/combat-sensor.js`（新增） | 通用战斗感知器：入/脱战三态信号、血条/技力条浮点探测、锁敌金圈占比、技能亮灭、暗态/亮态 CD OCR、队伍槽位与主控位识别 |
| **MVP-1A（原生战斗）** | `src/computation/combat/freeze-clock.js`（新增）<br>`src/computation/combat/combat-state.js`（新增）<br>`src/computation/combat/rotation-dsl.js`（新增）<br>`src/computation/combat/switch-planner.js`（新增）<br>`src/computation/combat/strategy-registry.js`（新增） | AASC 纯 JS 原生战斗决策核心（冻结补偿时钟、入严出宽状态机与 2 帧消抖、终末地风格条件排轴 DSL、四元素附着模型、评分切人规划器、策略注册表，零 `if-else` 长链） |
| **MVP-1A（原生战斗）** | `src/execution/input-action-mapper.js`（新增）<br>`src/execution/combat-executor.js`（新增）<br>`src/runtime/combat-runtime.js`（新增） | 语义动作到 PC 键鼠 / 手机触控映射、云端锁敌 settle 防振荡、原生战斗主循环与结算核验 |
| **MVP-1A（原生战斗）** | `data/combat/endfield/pc.profile.json`（新增） | 本机 Windows 终末地原生战斗配置（1280×800 / 1920×1080 归一化 ROI、键位映射、默认排轴 DSL 与脱敏配置） |
| **MVP-1B（日常中层）** | `src/runtime/scroll-list-traverser.js`（新增）<br>`src/runtime/entity-locator.js`（新增）<br>`src/runtime/safe-increment-executor.js`（新增）<br>`src/recognition/execution-trace-recorder.js`（新增）<br>`src/runtime/goal-orchestrator.js`（新增） | 通用列表/网格遍历、对象查找与详情页二次核验、单级/单次精确消费闸门、脱敏回放证据链、高层声明式 Goal 编排器 |
| **MVP-1B（日常中层）** | `data/profiles/endfield-pc-daily.profile.json`（新增）<br>`data/profiles/cloud-endfield-daily.profile.json`（新增）<br>`data/profiles/cloud-blue-star-daily.profile.json`（新增） | 终末地（PC + 手机云）与官方云蓝色星原日常适配配置 |
| **Phase 2** | `src/runtime/reward-claim-executor.js`（新增）<br>`src/runtime/session-guard.js`（新增）<br>`data/profiles/cloud-{yihuan,huanta,nikki,dna}-daily.profile.json`<br>`data/combat/{blue-star,yihuan,dna}/` | 通用领奖器、会话守护器与其余云游戏日常及原生战斗配置扩展 |
| **各阶段** | `src/cli.js`、`src/index.js`、`test/**/*.test.js` | 导出新模块、增加干跑/离线回放 CLI 入口、全套 Vitest 单元测试与离线回放回归测试（并修复 `image-decoder.test.js` 等基线测试） |
