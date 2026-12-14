# 2026-12-06 QuadriFlow C++ 重拓扑后端接入

## 1. 任务描述

在 `192.168.1.39` 独立编译开源 QuadriFlow（不安装系统包、不污染 Git），新增零依赖 Node HTTP 重拓扑服务 `web/contour-lab-3d/server/quadriflow-server.mjs`，并在单档网页 `low-only.html` / `low-only.js` 中接入：
- 自动探测后端在线状态，在线时默认使用 **QuadriFlow C++ 工业级全四边引擎**，离线时自动回退本地引擎。
- 界面支持在 **QuadriFlow C++ / 纯 JS 方向场 / 旧版 CSI 低模** 之间一键切换对比。
- 复用 `universal-repair.js` 对脏输入做前置清洗与多壳体隔离，使 QuadriFlow 能够稳定处理含非流形/翻转/多壳体的任意模型。
- 返回的四边网格无缝复用前端 UV 展开、原高模颜色贴图烘焙与 OBJ/ZIP/四视图导出。

## 2. Design 与 Spec 关联

- 设计文档：[universal-quad-remesh.md](../design/universal-quad-remesh.md)
- 实现规格（伪代码）：[universal-quad-remesh.md](../spec/universal-quad-remesh.md)

## 3. 受影响的文件

- 远端独立编译目录：`/home/as/tools/quadriflow/build/quadriflow`（不在 Git 仓库内）
- 新增：`web/contour-lab-3d/server/quadriflow-server.mjs`
- 修改：`web/contour-lab-3d/low-only.html`、`web/contour-lab-3d/low-only.js`
- 新增测试：`web/contour-lab-3d/tests/quadriflow-server.cjs`
- 重新打包：`web/contour-lab-3d/dist/low-only.html`

## 4. 验证计划

- `GET /health` 健康检查返回可用二进制路径与版本信息。
- `POST /api/remesh` 跨品类实测：`shoulder.json`、`gap-slab.json`、带孔圆环、有机起伏球体、多壳体组合、含非流形/重面/翻转脏网格。
- 量化对比 QuadriFlow vs 旧版 `legacy-csi`（四边比例、奇点率、畸变内角率、P95/max 表面误差、耗时）。
- 复跑 `low-only.cjs`、`low-budget.cjs`、`quad-remesh.cjs` 与 `build.mjs`。

## 5. 实际验证结果（2026-12-06）

- QuadriFlow 编译：在 `192.168.1.39` 独立目录 `/home/as/tools/quadriflow/build/quadriflow` 编译通过（871K，Release，CMake `-DCMAKE_POLICY_VERSION_MINIMUM=3.5`）。
- 后端常驻服务：`server/quadriflow-server.mjs` 已在 `192.168.1.39:8790` 监听，`GET /health` 返回正常。
- 跨品类实测 `tests/quadriflow-server.cjs` 全部通过（100% 全四边、流形有效）：
  - 带孔圆环：288 四边（目标 240），奇点 0（0.0%），畸变角 0.0%，P95 0.83%，Max 0.98%，533ms
  - 有机起伏球体：240 四边（目标 240），奇点 8（3.3%），畸变角 0.0%，P95 0.92%，Max 1.52%，424ms
  - 脏拓扑方盒（含非流形/重面/退化/翻转）：117 四边（目标 120），奇点 6（4.5%），畸变角 3.0%，P95 0.76%，150ms
  - 真实高模肩甲 `shoulder.json`（4600 三角）：328 四边（目标 320，等价三角 -85.7%），奇点 16（4.8%），畸变角 0.6%，P95 1.16%，Max 4.42%，1131ms（全面超越旧版 `legacy-csi` 的 9.4% 畸变角、66.4% 奇点率与 1.23% P95）
  - 真实样本 `gap-slab.json`：154 四边（目标 160），奇点 8（5.1%），畸变角 0.0%，P95 0.16%，Max 0.32%，289ms
- 离线打包：`dist/low-only.html` 已更新（919,826 字节），支持三引擎切换与后端在线自动探测。

