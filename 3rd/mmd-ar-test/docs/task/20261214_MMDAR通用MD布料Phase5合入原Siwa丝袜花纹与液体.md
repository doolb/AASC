# 2026-12-14 MMD-AR 通用 MD 布料 Phase 5：合入原 Siwa 丝袜款式花纹与表面液体流体

## 1. 任务描述
将原 `subproject/siwa` 中剩余全部丝袜特色能力以纯 ESM 重构并合入 `3rd/mmd-ar-test/md-cloth/`：
1. **16 款原 `siwa` 丝袜款式与 5 套程序化花纹**（`md-hosiery-styles.mjs`）：10 款经典纯色/油亮丝袜 + 6 款镂空/花纹丝袜（细渔网、大渔网、植绒波点、显瘦竖条纹、哥特蕾丝、洛丽塔蕾丝）及油亮光泽控制。
2. **四通道表面液体流体求解器**（`md-surface-flow.mjs`）：`96×144` UV 网格四储层（`surface`、`soaked`、`foam`、`slime`），质量守恒平流扩散、按黏度重力下滑、织物吸水与蒸发、喷洒/淋湿/烘干。
3. **湿透水膜/泡沫/黏液光学与阴影默认 150%**（`md-material-layers.mjs`）：吸水变深、湿透增透、水膜 Fresnel/GGX 高光与细小水珠、绵密泡沫气泡边光、高光黏液，以及默认 `uShadowStrength = 1.50`。

## 2. 受影响模块与文件
- 新增：`3rd/mmd-ar-test/md-cloth/md-hosiery-styles.mjs`、`3rd/mmd-ar-test/md-cloth/md-surface-flow.mjs`
- 修改：`3rd/mmd-ar-test/md-cloth/md-material-layers.mjs`、`md-cloth-ui.mjs`
- 新增测试：`tests/mmd-ar-md-surface-flow.test.js`

## 3. 自测、兼容性与性能验收
- 自测：16 款丝袜预设完整且含花纹参数；表面液体无蒸发时质量守恒残差 `≤ 0.5%`；重力向下流动；水/泡沫/黏液流动速率严格递减；一键烘干归零；默认 `uShadowStrength === 1.5`。
- 兼容性：纯 ESM + WebGL1/2 兼容，Canvas 贴图按需懒加载缓存，Node 无 DOM 环境安全回退。
- 性能：`96×144` 流体网格静止零更新（`active === false` 时 0 CPU/GPU 开销），活跃流动单帧 `< 1.0 ms`。
