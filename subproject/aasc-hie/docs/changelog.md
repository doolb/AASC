# 变更日志

### 导航调试与回放

- ✅ [2026-12-07] 截图 UID 遮挡方案调整到 AASC 的截图产物链路。参考 ok-script 的运行记录和回放工作流，整理 [调试方案](design/navigation-debug-and-replay.md) 与伪代码草案。
- ✅ [2026-12-07] 完成导航调试截图脱敏与单帧证据导出。
  - `screenshot-export.js` 按终末地导航包给 AASC 截图副本打黑框。HIE `nav-observe`、Agent 采集 CLI 支持 `--evidence-dir` 和 `--debug-overlay`，按次保存回放 PNG、JSON 和可选叠图。Agent 终末地附件使用同一脱敏规则。
  - 四张 Windows 实机正负样本通过逐像素检查，萤壳虫和中黯石脱敏回放结果一致。HIE 相关 43 项、Agent 59 项、构建与导航包校验通过。

### 终末地图采集

- ✅ [2026-12-07] 接入终末地未知相邻格自主勘测。`--endfield-explore` 复用现有程序定位，增加边界选点、回撤续跑、实测有向边与版本写入保护。
  - 61 实机新增浅水弯北侧和东侧 2 格，正反向共 4 条实测边，地图 revision 6 共 13 格。北侧用原始落脚报告续跑回撤，东侧由常规入口一次完成。HIE 相关 55 项、Agent 全量 59 项及构建通过。

- ✅ [2026-12-07] 接入终末地应龙关中层实机导航与位置回退判定。
  - Agent `game-nav-cli.js` 提供实机入口。HIE `remote-gamepad-client.js` 和 `endfield-map-tracker.js` 接入限时键盘、大地图双地标与小地图连续位移，`movement-verifier.js` 与 `pathfinder.js` 核验回退和有向封锁。
  - 61 实机最终版本自动往返 13 步，矿区入口和回程起点偏差 0.82 与 1.80 地图像素。写入 13 个核验落脚点，导航 revision 4 保持 11 个格。相关 45 项 HIE 自测、Agent 59 项自测与 HIE 构建通过，真实回退待实机验证。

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
