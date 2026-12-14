# 2026-12-13 MMD-AR 通用 MD 布料 Phase 1 过膝袜闭环

## 任务描述
按 [mmd-ar-md-cloth.md](../design/mmd-ar-md-cloth.md)（v0.3）实施 Phase 1：在 `3rd/mmd-ar-test/md-cloth/` 新增裁片装配、JS 基准 XPBD 求解器（含 `fitMode: 'tight'` `O(1)` 局部三角面爬山与鞋内锚定）及独立网页按需加载的「MD布料」面板，让 **Miya** 与 **雪初音** 能直接穿上自动量体缝合的 MD 裁片过膝袜，支持动作跟随与拉扯回弹。

## Design 需求与 Spec 设计
- `md-pattern-editor.mjs`：
  - 校验与序列化 `PatternDocument`，内置 `createPatternHistory` 撤销/重做；
  - `createOverKneeStockingPattern(collider, options)`：基于 `BodyCollider` 的 `leg-l`/`leg-r` 顶点切片自动量体，生成左右腿各 2 片前/后对称 MD 裁片（预张力 0.88、两侧缝线、顶部袜口 `elasticEdges`）；
  - `buildGarmentFromPattern(patternDoc, collider)`：生成模拟网格、经纬/剪切边与图着色分组 `colorGroups`、按弧长缝线配对与反向检测、初始摆放坐标。
- `md-cloth-solver.mjs`：
  - JS 基准 XPBD 求解器：支持经纬距离、剪切、渐进缝线收紧、弹性边高张力、`fitMode: 'tight'` 跳过弯曲约束与 `O(1)` 局部三角面爬山体表推出、`layerOrder` 安全间隙及 `in-shoe` 锚定；
  - 支持外部抓取点拉扯与松手回弹，输出统一 `SurfaceState`（`stretch`、`airGap`、`pressure`）并同步更新 Three.js `BufferGeometry` 与顶点法线。
- `md-cloth-ui.mjs` + `build.js`：
  - 独立网页工具栏新增「MD布料」按钮，点击后按需动态导入 `md-cloth-ui.mjs`；
  - 复用 `window.DisplayMmd.getEditorBridge()`，提供穿上/脱下过膝袜、袜口高度（大腿/过膝/膝下）、预张力、拉扯交互及分区诊断开关，角色切换时自动重建。

## 受影响的功能模块与代码
- 新增：`3rd/mmd-ar-test/md-cloth/md-pattern-editor.mjs`
- 新增：`3rd/mmd-ar-test/md-cloth/md-cloth-solver.mjs`
- 新增：`3rd/mmd-ar-test/md-cloth/md-cloth-ui.mjs`
- 新增：`tests/mmd-ar-md-cloth-solver.test.js`
- 修改：`3rd/mmd-ar-test/build.js`（仅复制 `md-cloth/*.mjs` 并挂载按需加载入口按钮，不改正式端 `display.html`）

## 自测用例与验收标准
1. 裁片与缝线：验证 2D 裁片网格生成、图着色分组无共享顶点冲突、按弧长缝线匹配与方向翻转告警、JSON 往返与历史撤销/重做。
2. Miya 与雪初音自动量体过膝袜：执行预热缝合 + 步进，验证缝线收敛、无 NaN、95 分位体表穿透 ≤ `0.1% H`。
3. 拉扯与回弹：施加抓取位移，验证 `airGap` 与 `stretch` 增大；释放后步进回弹，残余位移收敛。
4. 独立网页构建：`npm run build:web:mmd-ar-test` 通过，`web-dist/js/md-cloth/` 包含全部模块且语法检查通过。

## 预计工时
- 1 人日（含核心算法、UI 挂载、双模型自测与构建验证）。

## 实测验收结果（2026-12-13）
- 语法校验：`node --check` 检查 `md-pattern-editor.mjs`、`md-cloth-solver.mjs`、`md-cloth-ui.mjs`、`build.js` 全部通过。
- 单元测试：`node --test tests/mmd-ar-md-cloth-solver.test.js` 2/2 通过：
  - `PatternDocument` 校验、JSON 往返、撤销/重做、不同点数边按弧长配对、反向缝线告警、图着色同组无共享顶点冲突全部通过。
  - **Miya 实测**：`garmentVerts=364, seams=52`，预热 `116.3ms`，`p95Pen=0.00000`，`maxSeamGap=0.0000`，`localWalk=100.0%`，拉扯 `pulledGap=0.8821` → 松手回弹 `reboundGap=0.0000`。
  - **雪初音实测**：`garmentVerts=364, seams=52`，预热 `180.2ms`，`p95Pen=0.00000`，`maxSeamGap=0.0000`，`localWalk=100.0%`，拉扯 `pulledGap=0.9915` → 松手回弹 `reboundGap=0.1982`。
