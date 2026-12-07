# 自测记录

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

## 应龙关采集提示的模板与 OCR 联合确认（2026-12-07）

- 通过 Agent CLI 回放现场新 JPEG 的萤壳虫和矿石击碎后 PNG 的中黯石，均返回 `confirmed`，并携带模板边界及文字证据。未击碎矿石、萤壳虫拾取回执及日常页均返回 `absent`。
- 新增 5 项测试覆盖模板歧义、OCR 矛盾和异常、图片尺寸与同帧裁剪。HIE 相关共 33 项通过、导航包校验和构建通过。AASC Agent 全量 59 项通过。
