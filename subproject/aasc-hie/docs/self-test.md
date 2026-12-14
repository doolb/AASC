# 自测记录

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
