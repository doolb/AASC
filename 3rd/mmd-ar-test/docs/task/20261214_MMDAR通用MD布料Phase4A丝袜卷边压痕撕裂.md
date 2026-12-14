# 2026-12-14 MMD-AR 通用 MD 布料 Phase 4A：丝袜卷边穿脱、袜口压痕、勾丝撕裂与阴影强度

## 1. 任务描述
在 Phase 0–2 基础上，为独立网页端 `3rd/mmd-ar-test` 实现丝袜进阶交互与视觉闭环：
1. **阴影强度控制**：在主 PBR 与多 Pass 毛绒着色器中增加 `uShadowStrength`（`0%–150%`），可实时调浅或加深丝袜/毛绒阴影。
2. **渐进卷边穿脱**：支持滑块与纵拖手势将袜筒从腿部平滑卷起/拉高，已褪下布料在当前袜口处形成随卷起长度增厚的立体螺旋卷边环。
3. **袜口勒肉压痕**：在活跃袜口处叠加丝袜收边微阴影，并可选对角色 `leg-l`/`leg-r` 袜口环带皮肤施加极小可控法向微凹（`≤ 0.45% H`），脱下或切换角色时 100% 无损复原。
4. **勾丝与撕裂破洞**：通过 `256×256` 动态 `uDamageMap` 支持点击/划过丝袜表面生成真实破洞、纵向抽丝拉丝与破口卷边，并提供「一键修复」按钮。

## 2. Design 需求与 Spec 设计
- 对应设计文档：`3rd/mmd-ar-test/docs/design/mmd-ar-md-cloth.md`（Phase 4 丝袜卷边/压痕/撕裂）
- 对应实现文档：`3rd/mmd-ar-test/docs/spec/mmd-ar-md-cloth.md`（第 10 节）

## 3. 受影响模块与文件
- 新增：`3rd/mmd-ar-test/md-cloth/md-hosiery-extras.mjs`
- 修改：`3rd/mmd-ar-test/md-cloth/md-siwa-hosiery.mjs`、`md-material-layers.mjs`、`md-cloth-solver.mjs`、`md-cloth-ui.mjs`
- 新增测试：`tests/mmd-ar-md-hosiery-extras.test.js`

## 4. 自测、兼容性与性能验收
- 自测：卷边进度 `0.0 → 0.85` 顶点有限无 NaN 且卷边环半径单调增大；皮肤压痕在 `restore()` 后逐顶点误差 `0.0`；破洞/抽丝写入与一键修复后全清零；阴影强度单调性校验。
- 兼容性：纯 WebGL1/2 兼容，不改动正式端 `display.html`，Miya / 雪初音 / 西施原皮通用适配。
- 性能：`uDamageMap` 仅在点击/划破时上传 GPU；皮肤压痕仅遍历袜口窄带顶点，常规静止帧增量耗时 `< 0.2 ms`。

## 5. 风险评估与预计工时
- 风险：皮肤压痕直接改写 `mesh.geometry.attributes.position` 若未正确还原会污染模型 → 通过强约束 `restore()` 挂载到 `releaseSession()` 与角色切换回调兜底。
- 预计工时：1 小时。
